//! Download a source file over HTTP(S), streaming the body to a blocking
//! consumer (the index builder), so the file never sits in memory.
//!
//! `hyper`'s HTTP/1.1 client over `tokio-rustls` with the system's CA
//! bundle, the same TLS stack as the feed's broker tunnel (`feed/tls.rs`).
//! Conditional on the last `ETag` / `Last-Modified` (`RadioID.net` asks for
//! that, and answers 304 when nothing changed). At most three redirects,
//! each checked like a configured URL.

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use ferrospot_config::outbound::{NonPublic, non_public};
use ferrospot_config::source_policy::Reach;
use ferrospot_config::source_url::HttpUrl;
use http_body_util::{BodyExt as _, Full};
use hyper::body::Bytes;
use hyper::header::{self, HeaderMap, HeaderValue};
use hyper_util::rt::TokioIo;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use tokio_rustls::rustls::pki_types::ServerName;

/// How long each step may take.
#[derive(Debug, Clone, Copy)]
pub struct Timeouts {
    /// DNS and TCP, and then the TLS handshake.
    pub connect: Duration,
    /// From the request to the response headers.
    pub response: Duration,
    /// Longest wait for the next part of the body.
    pub idle: Duration,
    /// The whole body (17 MB today: about 20 s at 1 MB/s on a Zero's Wi-Fi).
    pub body: Duration,
}

impl Default for Timeouts {
    fn default() -> Self {
        Self {
            connect: Duration::from_secs(20),
            response: Duration::from_secs(60),
            idle: Duration::from_secs(60),
            body: Duration::from_mins(15),
        }
    }
}
/// `Accept` for a CSV download such as `user.csv`.
pub const ACCEPT_CSV: &str = "text/csv, */*;q=0.5";
/// Far above `user.csv` (17 MB in 2026).
pub const MAX_BODY_BYTES: u64 = 256 * 1024 * 1024;
const MAX_REDIRECTS: usize = 3;
/// Longest `Retry-After` honoured.
const MAX_RETRY_AFTER: Duration = Duration::from_hours(24);

/// What to ask for.
#[derive(Debug, Clone)]
pub struct Request {
    pub url: HttpUrl,
    pub user_agent: String,
    /// The `Accept` header.
    pub accept: &'static str,
    /// Validators of the copy on disk, if it came from this URL.
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    /// CA bundle; `None` for the system's.
    pub ca_file: Option<std::path::PathBuf>,
    pub timeouts: Timeouts,
    /// Largest body accepted.
    pub max_body: u64,
    /// Which addresses the request, and every redirect of it, may go to.
    pub addresses: AddressPolicy,
}

/// Which IP addresses a request may connect to (#741). It is applied to
/// what the host name resolves to, for the first URL and for each redirect,
/// and the connection goes to an address that passed, so a name can't
/// resolve to one address for the check and another for the connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AddressPolicy {
    /// Any address: the sources and APIs whose URL may be on the operator's
    /// own network.
    Any,
    /// Public addresses only: no loopback, private, link-local, cloud
    /// metadata, carrier NAT or reserved address
    /// (`ferrospot_config::outbound`).
    PublicOnly,
    /// [`Self::PublicOnly`] plus the operator's own network (private and
    /// carrier NAT addresses): a source with `allow_local = true`.
    OwnNetwork,
    /// [`Self::PublicOnly`] plus loopback, where the test servers listen.
    #[cfg(test)]
    PublicOrLoopback,
}

impl AddressPolicy {
    /// Whether a request may go to an address that is `class`.
    pub(crate) fn admits(self, class: NonPublic) -> bool {
        match self {
            Self::Any => true,
            Self::PublicOnly => false,
            Self::OwnNetwork => class.own_network(),
            #[cfg(test)]
            Self::PublicOrLoopback => class == NonPublic::Loopback,
        }
    }
}

impl From<Reach> for AddressPolicy {
    fn from(reach: Reach) -> Self {
        match reach {
            Reach::Any => Self::Any,
            Reach::PublicOnly => Self::PublicOnly,
            Reach::OwnNetwork => Self::OwnNetwork,
        }
    }
}

/// A response with a body, after the consumer has taken all of it.
#[derive(Debug)]
pub struct Fetched<T> {
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    /// `x-ratelimit-remaining`, when the server sends it.
    pub rate_remaining: Option<u64>,
    pub value: T,
}

/// The download's outcome.
#[derive(Debug)]
pub enum Outcome<T> {
    /// 304: the copy on disk is current.
    NotModified,
    Fetched(Fetched<T>),
}

/// Why a download failed. Display texts are for the log and never contain
/// the response body.
#[derive(Debug, thiserror::Error)]
pub enum FetchError {
    #[error("{0}")]
    Network(String),
    #[error("the server answered HTTP {0}")]
    Status(u16),
    #[error("the server asks to wait (HTTP {status}{})", retry_after.map_or_else(String::new, |d| format!(", retry after {} s", d.as_secs())))]
    RateLimited {
        status: u16,
        retry_after: Option<Duration>,
    },
    #[error("too many redirects")]
    Redirects,
    #[error("redirected to an address that can't be used: {0}")]
    BadRedirect(&'static str),
    #[error("the file is larger than {} MiB", .0 / 1024 / 1024)]
    TooLarge(u64),
    #[error("timed out")]
    Timeout,
    /// The [`AddressPolicy`] admits none of the host's addresses: refused
    /// before connecting.
    #[error("{host} is {what}, and this download doesn't go there")]
    Address { host: String, what: &'static str },
    /// A keyed [`call`] to plain HTTP beyond this machine: refused before
    /// connecting.
    #[error("the API key is only sent over HTTPS")]
    NotHttps,
    /// The consumer refused the body.
    #[error("{0}")]
    Consumer(String),
}

/// Something that takes the body chunk by chunk on a blocking thread.
pub trait Consumer: Send + 'static {
    type Output: Send + 'static;
    type Error: std::fmt::Display + Send + 'static;
    fn push(&mut self, chunk: &[u8]) -> Result<(), Self::Error>;
    fn finish(self) -> Result<Self::Output, Self::Error>;
}

enum Msg {
    Chunk(Bytes),
    Done,
}

/// GET `req.url` and stream a 200 body into the consumer `make` returns.
pub async fn fetch<C: Consumer>(
    req: &Request,
    make: impl FnOnce() -> std::io::Result<C>,
) -> Result<Outcome<C::Output>, FetchError> {
    let mut url = req.url.clone();
    let mut redirects = 0;
    loop {
        let (response, conn) = send(req, &url, None).await?;
        let status = response.status().as_u16();
        let headers = response.headers().clone();
        match status {
            200 => {
                let out = consume(response, make, req).await;
                conn.abort();
                let value = out?;
                return Ok(Outcome::Fetched(Fetched {
                    etag: header_text(&headers, header::ETAG),
                    last_modified: header_text(&headers, header::LAST_MODIFIED),
                    rate_remaining: headers
                        .get("x-ratelimit-remaining")
                        .and_then(|v| v.to_str().ok()?.trim().parse().ok()),
                    value,
                }));
            }
            304 => {
                conn.abort();
                return Ok(Outcome::NotModified);
            }
            301 | 302 | 303 | 307 | 308 => {
                conn.abort();
                redirects += 1;
                if redirects > MAX_REDIRECTS {
                    return Err(FetchError::Redirects);
                }
                let location = header_text(&headers, header::LOCATION)
                    .ok_or(FetchError::BadRedirect("no Location header"))?;
                url = url.join(&location).map_err(FetchError::BadRedirect)?;
            }
            429 | 503 => {
                conn.abort();
                return Err(FetchError::RateLimited {
                    status,
                    retry_after: retry_after(&headers),
                });
            }
            _ => {
                conn.abort();
                return Err(FetchError::Status(status));
            }
        }
    }
}

/// A keyed call (decision 116): its method, the secret sent as
/// `Authorization: Bearer`, and a JSON body.
pub struct Call<'a> {
    pub method: hyper::Method,
    pub bearer: &'a str,
    pub json: Option<String>,
}

/// Send `call` to `req.url` and return the status, the body unread. The
/// key goes only over HTTPS or to this machine
/// ([`HttpUrl::may_carry_secrets`]), checked here before connecting so no
/// caller can skip it. A redirect is never followed (`fetch`'s loop isn't
/// used), so the key goes nowhere else.
pub async fn call(req: &Request, call: &Call<'_>) -> Result<u16, FetchError> {
    if !req.url.may_carry_secrets() {
        return Err(FetchError::NotHttps);
    }
    let (response, conn) = send(req, &req.url, Some(call)).await?;
    conn.abort();
    Ok(response.status().as_u16())
}

fn header_text(headers: &HeaderMap, name: header::HeaderName) -> Option<String> {
    headers
        .get(name)?
        .to_str()
        .ok()
        .map(str::trim)
        .filter(|v| !v.is_empty() && v.len() <= 256)
        .map(str::to_owned)
}

/// `Retry-After` in seconds (the HTTP-date form counts as unknown), capped
/// at a day.
fn retry_after(headers: &HeaderMap) -> Option<Duration> {
    let secs: u64 = header_text(headers, header::RETRY_AFTER)?.parse().ok()?;
    Some(Duration::from_secs(secs).min(MAX_RETRY_AFTER))
}

type Response = hyper::Response<hyper::body::Incoming>;

/// The addresses of `found` (what `host` resolved to) that `policy` lets a
/// request go to, in the resolver's order. With none left, the error names
/// what the first refused address is.
pub(super) fn admit(
    policy: AddressPolicy,
    host: &str,
    found: Vec<SocketAddr>,
) -> Result<Vec<SocketAddr>, FetchError> {
    let mut refused = None;
    let admitted: Vec<SocketAddr> = found
        .into_iter()
        .filter(|addr| match non_public(addr.ip()) {
            Some(class) if !policy.admits(class) => {
                refused.get_or_insert(class);
                false
            }
            _ => true,
        })
        .collect();
    match refused {
        Some(class) if admitted.is_empty() => Err(FetchError::Address {
            host: host.to_owned(),
            what: class.describe(),
        }),
        _ => Ok(admitted),
    }
}

/// Connect, send the request and wait for the response headers. The
/// returned task drives the connection; abort it when done.
async fn send(
    req: &Request,
    url: &HttpUrl,
    call: Option<&Call<'_>>,
) -> Result<(Response, tokio::task::JoinHandle<()>), FetchError> {
    let tls = if url.tls {
        let config = crate::feed::tls::client_config(req.ca_file.as_deref())
            .await
            .map_err(FetchError::Network)?;
        let name = ServerName::try_from(url.host.clone()).map_err(|_| {
            FetchError::Network(format!("{}: not a valid TLS server name", url.host))
        })?;
        Some((config, name))
    } else {
        None
    };
    // Resolve here and connect to the addresses the policy admitted, never
    // to the name again: a second lookup could answer differently.
    let connect = async {
        let found = tokio::net::lookup_host((url.host.as_str(), url.port))
            .await
            .map_err(|e| FetchError::Network(format!("connecting to {}: {e}", url.host)))?
            .collect();
        let addrs = admit(req.addresses, &url.host, found)?;
        TcpStream::connect(&addrs[..])
            .await
            .map_err(|e| FetchError::Network(format!("connecting to {}: {e}", url.host)))
    };
    let tcp = tokio::time::timeout(req.timeouts.connect, connect)
        .await
        .map_err(|_| FetchError::Network(format!("connecting to {}: timed out", url.host)))??; // coverage: ignore needs an address that drops SYNs, which a test machine can't promise
    if let Some((config, name)) = tls {
        let tls = tokio::time::timeout(
            req.timeouts.connect,
            TlsConnector::from(Arc::new(config)).connect(name, tcp),
        )
        .await
        .map_err(|_| FetchError::Network(format!("TLS with {}: timed out", url.host)))?
        .map_err(|e| FetchError::Network(format!("TLS with {}: {e}", url.host)))?;
        request(tls, req, url, call).await
    } else {
        request(tcp, req, url, call).await
    }
}

async fn request<S>(
    stream: S,
    req: &Request,
    url: &HttpUrl,
    call: Option<&Call<'_>>,
) -> Result<(Response, tokio::task::JoinHandle<()>), FetchError>
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let net = |e: hyper::Error| FetchError::Network(format!("HTTP with {}: {e}", url.host));
    let (mut sender, conn) = hyper::client::conn::http1::handshake(TokioIo::new(stream))
        .await
        .map_err(net)?;
    let task = tokio::spawn(async move {
        let _ = conn.await;
    });
    let method = call.map_or(hyper::Method::GET, |c| c.method.clone());
    let mut builder = hyper::Request::builder()
        .method(method)
        .uri(url.path.as_str())
        .header(header::HOST, url.host_header())
        .header(header::USER_AGENT, req.user_agent.as_str())
        .header(header::ACCEPT, req.accept)
        .header(header::ACCEPT_ENCODING, "identity");
    if req.url == *url {
        for (name, value) in [
            (header::IF_NONE_MATCH, &req.etag),
            (header::IF_MODIFIED_SINCE, &req.last_modified),
        ] {
            if let Some(v) = value.as_deref().and_then(|v| HeaderValue::from_str(v).ok()) {
                builder = builder.header(name, v);
            }
        }
    }
    let mut body = Bytes::new();
    if let Some(call) = call {
        let Ok(mut key) = HeaderValue::from_str(&format!("Bearer {}", call.bearer)) else {
            task.abort();
            return Err(FetchError::Network("the API key can't be sent".into()));
        };
        key.set_sensitive(true);
        builder = builder.header(header::AUTHORIZATION, key);
        if let Some(json) = &call.json {
            builder = builder.header(header::CONTENT_TYPE, "application/json");
            body = Bytes::from(json.clone());
        }
    }
    // coverage: ignore-start HttpUrl refuses the characters http refuses in a request target, and every header value here is ASCII (test: any_url_that_parses_makes_a_request)
    let request = builder.body(Full::new(body)).map_err(|e| {
        task.abort();
        FetchError::Network(format!("building the request: {e}"))
    })?;
    // coverage: ignore-end
    match tokio::time::timeout(req.timeouts.response, sender.send_request(request)).await {
        Ok(Ok(response)) => Ok((response, task)),
        Ok(Err(e)) => {
            task.abort();
            Err(net(e))
        }
        Err(_) => {
            task.abort();
            Err(FetchError::Timeout)
        }
    }
}

/// Stream the body to a consumer on a blocking thread, through a small
/// bounded channel (at most a few chunks in memory).
async fn consume<C: Consumer>(
    response: Response,
    make: impl FnOnce() -> std::io::Result<C>,
    req: &Request,
) -> Result<C::Output, FetchError> {
    let timeouts = req.timeouts;
    if let Some(len) = response
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok()?.parse::<u64>().ok())
        && len > req.max_body
    {
        return Err(FetchError::TooLarge(req.max_body));
    }
    let consumer = make().map_err(|e| FetchError::Consumer(e.to_string()))?;
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Msg>(8);
    let worker = tokio::task::spawn_blocking(move || {
        let mut consumer = consumer;
        while let Some(msg) = rx.blocking_recv() {
            match msg {
                Msg::Chunk(bytes) => consumer.push(&bytes).map_err(|e| e.to_string())?,
                Msg::Done => return consumer.finish().map_err(|e| e.to_string()),
            }
        }
        Err("download interrupted".to_owned())
    });
    let streamed = tokio::time::timeout(
        timeouts.body,
        stream(response.into_body(), &tx, timeouts.idle, req.max_body),
    )
    .await;
    let failed = match streamed {
        // A send error means the worker stopped: its result says why.
        Ok(Ok(())) => {
            let _ = tx.send(Msg::Done).await;
            None
        }
        Ok(Err(e)) => Some(e),
        Err(_) => Some(FetchError::Timeout),
    };
    // Without `Done`, the worker drops its temporary files.
    drop(tx);
    if let Some(e) = failed {
        let _ = worker.await;
        return Err(e);
    }
    match worker.await {
        Ok(result) => result.map_err(FetchError::Consumer),
        Err(e) => Err(FetchError::Consumer(e.to_string())), // coverage: ignore the consumer runs no code that panics
    }
}

/// Send the body's data frames to the worker. Returns early (Ok) when the
/// worker stopped taking them: its error is the one to report.
async fn stream(
    mut body: hyper::body::Incoming,
    tx: &tokio::sync::mpsc::Sender<Msg>,
    idle: Duration,
    max_body: u64,
) -> Result<(), FetchError> {
    let mut total = 0u64;
    loop {
        let frame = match tokio::time::timeout(idle, body.frame()).await {
            Err(_) => return Err(FetchError::Timeout),
            Ok(None) => return Ok(()),
            Ok(Some(Err(e))) => {
                return Err(FetchError::Network(format!("reading the body: {e}")));
            }
            Ok(Some(Ok(frame))) => frame,
        };
        let Ok(data) = frame.into_data() else {
            continue; // trailers
        };
        total += data.len() as u64;
        if total > max_body {
            return Err(FetchError::TooLarge(max_body));
        }
        if tx.send(Msg::Chunk(data)).await.is_err() {
            return Ok(());
        }
    }
}
