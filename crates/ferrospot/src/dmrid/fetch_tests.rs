//! The download against scripted local HTTP and HTTPS servers.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use ferrospot_config::source_url::HttpUrl;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpListener;

use super::super::fetch::{
    AddressPolicy, Call, Consumer, FetchError, Outcome, Request, Timeouts, admit, call, fetch,
};
use crate::feed::tls_tests::Ca;

/// What the server does with one connection.
#[derive(Debug, Clone)]
pub(crate) enum Reply {
    /// Send these bytes, then close.
    Bytes(Vec<u8>),
    /// Send `head`, then each chunk after `delay`, then close.
    Trickle {
        head: Vec<u8>,
        chunks: Vec<Vec<u8>>,
        delay: Duration,
    },
    /// Never answer.
    Silent,
    /// Close as soon as the request is read.
    Close,
}

type Script = dyn Fn(usize, &str) -> Reply + Send + Sync;

/// A scripted HTTP/1.1 server on loopback.
pub(crate) struct Server {
    pub port: u16,
    /// Request heads, lower-cased, in order.
    pub requests: Arc<Mutex<Vec<String>>>,
}

impl Server {
    /// Answer connection `n` with `script(n, request head)`.
    pub(crate) async fn start(
        script: impl Fn(usize, &str) -> Reply + Send + Sync + 'static,
    ) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&requests);
        let script: Arc<Script> = Arc::new(script);
        tokio::spawn(async move {
            let mut n = 0;
            while let Ok((stream, _)) = listener.accept().await {
                let seen = Arc::clone(&seen);
                let script = Arc::clone(&script);
                let i = n;
                n += 1;
                tokio::spawn(async move { serve(stream, i, &*script, &seen).await });
            }
        });
        Self { port, requests }
    }

    /// The same reply for every connection.
    pub(crate) async fn always(reply: Reply) -> Self {
        Self::start(move |_, _| reply.clone()).await
    }

    pub(crate) fn url(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}{path}", self.port)
    }

    pub(crate) fn request(&self, i: usize) -> String {
        self.requests.lock().unwrap()[i].clone()
    }

    pub(crate) fn count(&self) -> usize {
        self.requests.lock().unwrap().len()
    }
}

async fn serve<S>(mut stream: S, n: usize, script: &Script, seen: &Mutex<Vec<String>>)
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let mut head = Vec::new();
    let mut buf = [0u8; 1024];
    while !head.windows(4).any(|w| w == b"\r\n\r\n") {
        match stream.read(&mut buf).await {
            Ok(0) | Err(_) => return,
            Ok(k) => head.extend_from_slice(&buf[..k]),
        }
    }
    // And the body, for the keyed calls' shapes (`bm_api`).
    let text = String::from_utf8_lossy(&head).to_lowercase();
    let length = text.lines().find_map(|l| l.strip_prefix("content-length:"));
    let want = text.find("\r\n\r\n").unwrap_or_default()
        + 4
        + length.and_then(|v| v.trim().parse().ok()).unwrap_or(0);
    while head.len() < want {
        match stream.read(&mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(k) => head.extend_from_slice(&buf[..k]),
        }
    }
    let head = String::from_utf8_lossy(&head).to_lowercase();
    seen.lock().unwrap().push(head.clone());
    match script(n, &head) {
        Reply::Bytes(b) => {
            let _ = stream.write_all(&b).await;
        }
        Reply::Trickle {
            head,
            chunks,
            delay,
        } => {
            let _ = stream.write_all(&head).await;
            for c in chunks {
                tokio::time::sleep(delay).await;
                if stream.write_all(&c).await.is_err() {
                    return;
                }
            }
        }
        Reply::Silent => {
            tokio::time::sleep(Duration::from_secs(30)).await;
        }
        Reply::Close => {}
    }
    let _ = stream.shutdown().await;
}

/// A 200 with `body`, an `ETag` and a `Last-Modified`.
pub(crate) fn ok(body: &str, etag: &str) -> Reply {
    Reply::Bytes(
        format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nETag: {etag}\r\nLast-Modified: Sat, 19 Dec 2026 05:01:55 GMT\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .into_bytes(),
    )
}

pub(crate) fn status(code: u16, extra: &str) -> Reply {
    Reply::Bytes(
        format!("HTTP/1.1 {code} X\r\n{extra}Content-Length: 0\r\nConnection: close\r\n\r\n")
            .into_bytes(),
    )
}

fn quick() -> Timeouts {
    Timeouts {
        connect: Duration::from_secs(5),
        response: Duration::from_secs(5),
        idle: Duration::from_secs(5),
        body: Duration::from_secs(10),
    }
}

fn request(url: &str) -> Request {
    Request {
        url: HttpUrl::parse(url).unwrap(),
        user_agent: "FerroSpot-test/1".into(),
        accept: super::super::fetch::ACCEPT_CSV,
        etag: None,
        last_modified: None,
        ca_file: None,
        timeouts: quick(),
        max_body: 1024 * 1024,
        addresses: AddressPolicy::Any,
    }
}

/// Collects the body; can be told to fail.
#[derive(Debug, Default)]
struct Collect {
    data: Vec<u8>,
    fail_push: bool,
    fail_finish: bool,
}

impl Consumer for Collect {
    type Output = Vec<u8>;
    type Error = String;

    fn push(&mut self, chunk: &[u8]) -> Result<(), String> {
        if self.fail_push {
            return Err("push refused".into());
        }
        self.data.extend_from_slice(chunk);
        Ok(())
    }

    fn finish(self) -> Result<Vec<u8>, String> {
        if self.fail_finish {
            return Err("finish refused".into());
        }
        Ok(self.data)
    }
}

async fn get(req: &Request) -> Result<Outcome<Vec<u8>>, FetchError> {
    fetch(req, || Ok(Collect::default())).await
}

async fn body(req: &Request) -> Vec<u8> {
    match get(req).await.unwrap() {
        Outcome::Fetched(f) => f.value,
        Outcome::NotModified => panic!("304"),
    }
}

async fn error(req: &Request) -> String {
    get(req).await.unwrap_err().to_string()
}

#[tokio::test]
async fn downloads_with_validators_and_identifies_itself() {
    let s = Server::always(ok("RADIO_ID,CALLSIGN\n1,K1A\n", "\"v1\"")).await;
    let req = request(&s.url("/static/user.csv?x=1"));
    match get(&req).await.unwrap() {
        Outcome::Fetched(f) => {
            assert_eq!(f.value, b"RADIO_ID,CALLSIGN\n1,K1A\n");
            assert_eq!(f.etag.as_deref(), Some("\"v1\""));
            assert_eq!(
                f.last_modified.as_deref(),
                Some("Sat, 19 Dec 2026 05:01:55 GMT")
            );
        }
        Outcome::NotModified => panic!("304"),
    }
    let head = s.request(0);
    assert!(
        head.starts_with("get /static/user.csv?x=1 http/1.1\r\n"),
        "{head}"
    );
    assert!(head.contains("user-agent: ferrospot-test/1\r\n"), "{head}");
    assert!(
        head.contains(&format!("host: 127.0.0.1:{}\r\n", s.port)),
        "{head}"
    );
    assert!(head.contains("accept-encoding: identity\r\n"), "{head}");
    assert!(!head.contains("if-none-match"), "{head}");
}

#[tokio::test]
async fn sends_the_saved_validators_and_takes_a_304() {
    let s = Server::start(|_, head| {
        if head.contains("if-none-match: \"v1\"\r\n") && head.contains("if-modified-since: sat") {
            status(304, "")
        } else {
            ok("changed", "\"v2\"")
        }
    })
    .await;
    let mut req = request(&s.url("/u.csv"));
    req.etag = Some("\"v1\"".into());
    req.last_modified = Some("Sat, 19 Dec 2026 05:01:55 GMT".into());
    assert!(matches!(get(&req).await.unwrap(), Outcome::NotModified));
    // A validator that can't be a header value is left out.
    req.etag = Some("bad\u{7f}".into());
    assert_eq!(body(&req).await, b"changed");
}

#[tokio::test]
async fn follows_up_to_three_redirects() {
    let s = Server::start(|n, _| match n {
        0 => status(302, "Location: /moved\r\n"),
        1 => status(301, "Location: http://127.0.0.1:1/never\r\n"),
        _ => ok("x", "\"e\""),
    })
    .await;
    let mut req = request(&s.url("/a"));
    req.etag = Some("\"v1\"".into());
    // The second hop goes to port 1, where nothing listens.
    assert!(error(&req).await.contains("connecting to 127.0.0.1"));
    let head = s.request(1);
    assert!(head.starts_with("get /moved "), "{head}");
    assert!(
        !head.contains("if-none-match"),
        "validators belong to the first URL: {head}"
    );

    let s = Server::always(status(307, "Location: /again\r\n")).await;
    assert_eq!(error(&request(&s.url("/"))).await, "too many redirects");
    assert_eq!(s.count(), 4);

    let s = Server::start(|n, _| match n {
        0 => status(308, "Location: /b\r\n"),
        _ => ok("after", "\"e\""),
    })
    .await;
    assert_eq!(body(&request(&s.url("/"))).await, b"after");

    let s = Server::always(status(303, "")).await;
    assert!(
        error(&request(&s.url("/")))
            .await
            .contains("no Location header")
    );
    let s = Server::always(status(302, "Location: ftp://elsewhere/\r\n")).await;
    assert!(
        error(&request(&s.url("/")))
            .await
            .contains("must start with https://")
    );
}

#[tokio::test]
async fn reports_refusals_and_rate_limits() {
    let s = Server::always(status(429, "Retry-After: 120\r\n")).await;
    match get(&request(&s.url("/"))).await.unwrap_err() {
        e @ FetchError::RateLimited {
            status: 429,
            retry_after: Some(d),
        } => {
            assert_eq!(d, Duration::from_secs(120));
            assert!(e.to_string().contains("retry after 120 s"), "{e}");
        }
        other => panic!("{other:?}"),
    }
    let s = Server::always(status(
        503,
        "Retry-After: Sat, 19 Dec 2026 07:00:00 GMT\r\n",
    ))
    .await;
    match get(&request(&s.url("/"))).await.unwrap_err() {
        e @ FetchError::RateLimited {
            status: 503,
            retry_after: None,
        } => assert_eq!(e.to_string(), "the server asks to wait (HTTP 503)"),
        other => panic!("{other:?}"),
    }
    let s = Server::always(status(429, "Retry-After: 9999999\r\n")).await;
    assert!(matches!(
        get(&request(&s.url("/"))).await.unwrap_err(),
        FetchError::RateLimited { retry_after: Some(d), .. } if d == Duration::from_hours(24)
    ));
    let s = Server::always(status(404, "")).await;
    assert_eq!(
        error(&request(&s.url("/"))).await,
        "the server answered HTTP 404"
    );
}

#[tokio::test]
async fn limits_the_body() {
    let mut req;
    let s = Server::always(ok(&"x".repeat(100), "\"e\"")).await;
    req = request(&s.url("/"));
    req.max_body = 10;
    assert_eq!(error(&req).await, "the file is larger than 0 MiB");
    // Without a length: counted while it arrives. Trailers are skipped.
    let chunked = Reply::Bytes(
        b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nTrailer: X-T\r\n\r\n6\r\nabcdef\r\n6\r\nghijkl\r\n0\r\nX-T: 1\r\n\r\n".to_vec(),
    );
    let s = Server::always(chunked).await;
    req = request(&s.url("/"));
    assert_eq!(body(&req).await, b"abcdefghijkl");
    req.max_body = 10;
    assert!(matches!(
        get(&req).await.unwrap_err(),
        FetchError::TooLarge(10)
    ));
}

#[tokio::test]
async fn reports_broken_and_slow_servers() {
    // Cut short.
    let s = Server::always(Reply::Bytes(
        b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nonly ten b".to_vec(),
    ))
    .await;
    assert!(
        error(&request(&s.url("/")))
            .await
            .contains("reading the body")
    );
    // Closed before answering.
    let s = Server::always(Reply::Close).await;
    assert!(
        error(&request(&s.url("/")))
            .await
            .starts_with("HTTP with 127.0.0.1")
    );
    // No answer.
    let s = Server::always(Reply::Silent).await;
    let mut req = request(&s.url("/"));
    req.timeouts.response = Duration::from_millis(200);
    assert_eq!(error(&req).await, "timed out");
    // A pause in the body longer than the idle limit.
    let slow = |delay| Reply::Trickle {
        head: b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\n".to_vec(),
        chunks: vec![b"ab".to_vec(), b"cd".to_vec()],
        delay,
    };
    let s = Server::always(slow(Duration::from_millis(400))).await;
    let mut req = request(&s.url("/"));
    req.timeouts.idle = Duration::from_millis(100);
    assert_eq!(error(&req).await, "timed out");
    // A body that takes longer than the whole-body limit.
    let s = Server::always(slow(Duration::from_millis(150))).await;
    let mut req = request(&s.url("/"));
    req.timeouts.body = Duration::from_millis(200);
    assert_eq!(error(&req).await, "timed out");
    // Nothing listening.
    let port = {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap().port()
    };
    let e = error(&request(&format!("http://127.0.0.1:{port}/"))).await;
    assert!(e.starts_with("connecting to 127.0.0.1: "), "{e}");
}

/// A keyed call goes over HTTPS or to this machine: plain HTTP elsewhere
/// is refused before connecting (TEST-NET-1 would hang or fail otherwise).
#[tokio::test]
async fn a_keyed_call_is_refused_over_plain_http_elsewhere() {
    let keyed = Call {
        method: hyper::Method::GET,
        bearer: "planted",
        json: None,
    };
    let got = call(&request("http://192.0.2.1/v2"), &keyed).await;
    assert!(matches!(got, Err(FetchError::NotHttps)), "{got:?}");
    let s = Server::always(status(204, "")).await;
    assert_eq!(call(&request(&s.url("/v2")), &keyed).await.unwrap(), 204);
    assert!(s.request(0).contains("authorization: bearer planted"));
}

/// The public-only policy refuses this machine, private networks, the local
/// link and cloud metadata, by what the host resolves to, and before any
/// connection: the server never hears from it.
#[tokio::test]
async fn public_only_refuses_local_addresses_before_connecting() {
    let s = Server::always(ok("secret", "\"e\"")).await;
    let port = s.port;
    for (url, host, what) in [
        (s.url("/"), "127.0.0.1", "a loopback address"),
        // Names and number forms are judged by their address.
        (
            format!("http://localhost:{port}/"),
            "localhost",
            "a loopback address",
        ),
        (
            format!("http://2130706433:{port}/"),
            "2130706433",
            "a loopback address",
        ),
        (format!("http://[::1]:{port}/"), "::1", "a loopback address"),
        (
            format!("http://[::ffff:127.0.0.1]:{port}/"),
            "::ffff:127.0.0.1",
            "a loopback address",
        ),
        (
            "http://169.254.169.254/latest/meta-data/".into(),
            "169.254.169.254",
            "a cloud metadata address",
        ),
        (
            "http://[fd00:ec2::254]/".into(),
            "fd00:ec2::254",
            "a cloud metadata address",
        ),
        (
            "https://192.168.1.1/hosts.txt".into(),
            "192.168.1.1",
            "a private network address",
        ),
        (
            "http://10.0.0.5:8080/".into(),
            "10.0.0.5",
            "a private network address",
        ),
        (
            "http://169.254.7.7/".into(),
            "169.254.7.7",
            "a link-local address",
        ),
        (
            "http://100.64.0.1/".into(),
            "100.64.0.1",
            "a carrier NAT address",
        ),
        ("http://0.0.0.0/".into(), "0.0.0.0", "a reserved address"),
    ] {
        let mut req = request(&url);
        req.addresses = AddressPolicy::PublicOnly;
        let got = get(&req).await.unwrap_err();
        assert!(
            matches!(&got, FetchError::Address { host: h, what: w } if h == host && *w == what),
            "{url}: {got:?}"
        );
        assert_eq!(
            got.to_string(),
            format!("{host} is {what}, and this download doesn't go there")
        );
    }
    assert_eq!(s.count(), 0);

    // A keyed call is held to the same policy.
    let keyed = Call {
        method: hyper::Method::GET,
        bearer: "planted",
        json: None,
    };
    let mut req = request(&s.url("/v2"));
    req.addresses = AddressPolicy::PublicOnly;
    let got = call(&req, &keyed).await;
    assert!(matches!(got, Err(FetchError::Address { .. })), "{got:?}");
    assert_eq!(s.count(), 0);

    // Without the policy the same URL downloads, as before.
    assert_eq!(body(&request(&s.url("/"))).await, b"secret");
}

/// A redirect is held to the policy too: a public-looking source can't send
/// the download to the metadata service or the LAN. (The test's own server
/// is on loopback, which this policy lets through.)
#[tokio::test]
async fn public_only_checks_every_redirect() {
    for (location, host, what) in [
        (
            "http://169.254.169.254/latest/meta-data/",
            "169.254.169.254",
            "a cloud metadata address",
        ),
        (
            "http://192.168.0.1/admin",
            "192.168.0.1",
            "a private network address",
        ),
        ("http://[fe80::1]/", "fe80::1", "a link-local address"),
    ] {
        let s = Server::start(move |n, _| match n {
            0 => status(302, "Location: /next\r\n"),
            _ => status(302, &format!("Location: {location}\r\n")),
        })
        .await;
        let mut req = request(&s.url("/"));
        req.addresses = AddressPolicy::PublicOrLoopback;
        let got = get(&req).await.unwrap_err();
        assert!(
            matches!(&got, FetchError::Address { host: h, what: w } if h == host && *w == what),
            "{location}: {got:?}"
        );
        assert_eq!(s.count(), 2);
    }

    // The same policy follows a redirect that stays on an admitted address.
    let s = Server::start(|n, _| match n {
        0 => status(302, "Location: /next\r\n"),
        _ => ok("fine", "\"e\""),
    })
    .await;
    let mut req = request(&s.url("/"));
    req.addresses = AddressPolicy::PublicOrLoopback;
    assert_eq!(body(&req).await, b"fine");
}

/// A host name that doesn't resolve is a network error naming the host,
/// under either policy. (A label over 63 characters: the resolver refuses
/// it without asking a DNS server.)
#[tokio::test]
async fn reports_a_name_that_does_not_resolve() {
    let host = format!("{}.example", "a".repeat(70));
    for policy in [AddressPolicy::Any, AddressPolicy::PublicOnly] {
        let mut req = request(&format!("http://{host}/"));
        req.addresses = policy;
        let got = get(&req).await.unwrap_err();
        assert!(
            matches!(&got, FetchError::Network(text)
                if text.starts_with(&format!("connecting to {host}: "))
                    && !text.ends_with("timed out")),
            "{got:?}"
        );
    }
}

/// A name with public and local records connects only to the public ones;
/// with only local ones it is refused, naming the first.
#[test]
fn admit_keeps_only_the_addresses_the_policy_allows() {
    let addrs = |list: &[&str]| -> Vec<std::net::SocketAddr> {
        list.iter().map(|a| a.parse().unwrap()).collect()
    };
    let mixed = addrs(&[
        "10.0.0.1:443",
        "44.6.128.98:443",
        "[::1]:443",
        "[2606:4700::1111]:443",
        "127.0.0.1:443",
    ]);
    assert_eq!(
        admit(AddressPolicy::PublicOnly, "mixed.example", mixed.clone()).unwrap(),
        addrs(&["44.6.128.98:443", "[2606:4700::1111]:443"])
    );
    assert_eq!(
        admit(
            AddressPolicy::PublicOrLoopback,
            "mixed.example",
            mixed.clone()
        )
        .unwrap(),
        addrs(&[
            "44.6.128.98:443",
            "[::1]:443",
            "[2606:4700::1111]:443",
            "127.0.0.1:443"
        ])
    );
    assert_eq!(
        admit(AddressPolicy::Any, "mixed.example", mixed.clone()).unwrap(),
        mixed
    );

    let local = addrs(&["192.168.1.1:80", "[fe80::1]:80"]);
    for policy in [AddressPolicy::PublicOnly, AddressPolicy::PublicOrLoopback] {
        let got = admit(policy, "nas.example", local.clone()).unwrap_err();
        assert_eq!(
            got.to_string(),
            "nas.example is a private network address, and this download doesn't go there"
        );
    }
    assert_eq!(
        admit(AddressPolicy::Any, "nas.example", local.clone()).unwrap(),
        local
    );
    // The operator's own network: private and carrier NAT addresses, and
    // still nothing on this machine, the link or a metadata service.
    assert_eq!(
        admit(AddressPolicy::OwnNetwork, "mixed.example", mixed).unwrap(),
        addrs(&["10.0.0.1:443", "44.6.128.98:443", "[2606:4700::1111]:443"])
    );
    let own = addrs(&["192.168.1.1:80", "100.64.0.7:80", "[fd7a:115c:a1e0::7]:80"]);
    assert_eq!(
        admit(AddressPolicy::OwnNetwork, "nas.example", own.clone()).unwrap(),
        own
    );
    for (addr, what) in [
        ("127.0.0.1:80", "a loopback address"),
        ("169.254.169.254:80", "a cloud metadata address"),
        ("[fe80::1]:80", "a link-local address"),
    ] {
        let got = admit(AddressPolicy::OwnNetwork, "nas.example", addrs(&[addr])).unwrap_err();
        assert_eq!(
            got.to_string(),
            format!("nas.example is {what}, and this download doesn't go there")
        );
    }
    // Nothing resolved: nothing to refuse; the connection reports it.
    for policy in [AddressPolicy::PublicOnly, AddressPolicy::Any] {
        assert_eq!(admit(policy, "none.example", Vec::new()).unwrap(), []);
    }
}

#[tokio::test]
async fn any_url_that_parses_makes_a_request() {
    // Every printable ASCII character `HttpUrl` lets through.
    let s = Server::always(status(204, "")).await;
    let e = error(&request(&s.url("/a\"b{c}|^\\'!$&()*+,;=:@[]~%20"))).await;
    assert_eq!(e, "the server answered HTTP 204");
}

#[tokio::test]
async fn consumer_errors_stop_the_download() {
    let s = Server::always(ok("body", "\"e\"")).await;
    let req = request(&s.url("/"));
    let e = fetch(&req, || Err::<Collect, _>(std::io::Error::other("no disk")))
        .await
        .unwrap_err();
    assert_eq!(e.to_string(), "no disk");
    let e = fetch(&req, || {
        Ok(Collect {
            fail_push: true,
            ..Collect::default()
        })
    })
    .await
    .unwrap_err();
    assert_eq!(e.to_string(), "push refused");
    let e = fetch(&req, || {
        Ok(Collect {
            fail_finish: true,
            ..Collect::default()
        })
    })
    .await
    .unwrap_err();
    assert_eq!(e.to_string(), "finish refused");
    // A consumer that stops early while more body is coming: far more
    // chunks than the channel holds.
    let big = "y".repeat(8 * 1024 * 1024);
    let s = Server::always(ok(&big, "\"e\"")).await;
    let mut req = request(&s.url("/"));
    req.max_body = 16 * 1024 * 1024;
    let e = fetch(&req, || {
        Ok(Collect {
            fail_push: true,
            ..Collect::default()
        })
    })
    .await
    .unwrap_err();
    assert_eq!(e.to_string(), "push refused");
}

/// A TLS server answering every request with `reply`'s bytes.
async fn https(ca: &Ca, reply: &'static [u8]) -> u16 {
    ca.serve("localhost", "127.0.0.1:0", move |mut stream| async move {
        let mut buf = [0u8; 2048];
        let _ = stream.read(&mut buf).await;
        let _ = stream.write_all(reply).await;
        let _ = stream.shutdown().await;
    })
    .await
}

fn ca_file(ca: &Ca, dir: &super::TempDir) -> std::path::PathBuf {
    let path = dir.0.join("ca.pem");
    std::fs::write(&path, &ca.pem).unwrap();
    path
}

#[tokio::test]
async fn https_with_the_configured_ca() {
    let ca = Ca::new();
    let dir = super::TempDir::new("https");
    let port = https(&ca, b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok").await;
    // The certificate names localhost, so connect there by name.
    let mut req = request(&format!("https://localhost:{port}/user.csv"));
    req.ca_file = Some(ca_file(&ca, &dir));
    assert_eq!(body(&req).await, b"ok");
    // Another CA: the handshake fails.
    req.ca_file = Some(ca_file(&Ca::new(), &dir));
    let e = error(&req).await;
    assert!(e.starts_with("TLS with localhost: "), "{e}");
    // A CA file that isn't there.
    req.ca_file = Some(dir.0.join("missing.pem"));
    assert!(error(&req).await.starts_with("CA file"));
    // Not a name TLS accepts.
    req.url = HttpUrl::parse("https://a..b/").unwrap();
    req.ca_file = Some(ca_file(&ca, &dir));
    assert!(error(&req).await.contains("not a valid TLS server name"));
}

#[tokio::test]
async fn https_handshake_timeout() {
    let ca = Ca::new();
    let dir = super::TempDir::new("tls-timeout");
    // Accepts TCP, never speaks TLS.
    let s = Server::always(Reply::Silent).await;
    let mut req = request(&format!("https://localhost:{}/", s.port));
    req.ca_file = Some(ca_file(&ca, &dir));
    req.timeouts.connect = Duration::from_millis(200);
    let e = error(&req).await;
    assert_eq!(e, "TLS with localhost: timed out");
}
