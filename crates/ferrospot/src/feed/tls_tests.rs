//! Real handshakes against a local TLS listener that speaks just enough MQTT.
//! The CAs and keys are generated for each test.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use rcgen::{BasicConstraints, CertificateParams, IsCa, Issuer, KeyPair};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio_rustls::TlsAcceptor;
use tokio_rustls::rustls::ServerConfig;
use tokio_rustls::rustls::pki_types::{PrivateKeyDer, PrivatePkcs8KeyDer};

use super::{
    BrokerTarget, ErrorLog, Feed, MAX_PACKET_SIZE, Tls, Tunnel, WARN_INTERVAL, open, run, tls,
};

const PASSWORD: &str = "hunter2-secret";
const TOPIC: &[u8] = b"P/mmdvm-host/json";
const MESSAGE: &[u8] = br#"{"MMDVM":{"timestamp":"t","mode":"DMR"}}"#;

/// Written out here because the `pem` crate's build output contains example
/// private keys, which `gitleaks dir .` then reports.
fn to_pem(der: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut pem = String::from("-----BEGIN CERTIFICATE-----");
    for (i, chunk) in der.chunks(3).enumerate() {
        if i % 16 == 0 {
            pem.push('\n');
        }
        let bits =
            chunk.iter().fold(0, |n, b| (n << 8) | usize::from(*b)) << (8 * (3 - chunk.len()));
        for digit in 0..4 {
            pem.push(if digit <= chunk.len() {
                char::from(ALPHABET[(bits >> (18 - 6 * digit)) & 63])
            } else {
                '='
            });
        }
    }
    pem + "\n-----END CERTIFICATE-----\n"
}

pub(crate) struct Ca {
    issuer: Issuer<'static, KeyPair>,
    pub(crate) pem: String,
}

impl Ca {
    pub(crate) fn new() -> Self {
        let key = KeyPair::generate().unwrap();
        let mut params = CertificateParams::default();
        params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        let pem = to_pem(params.self_signed(&key).unwrap().der());
        let issuer = Issuer::new(params, key);
        Self { issuer, pem }
    }

    /// A broker whose certificate is valid for `name` only. Returns its port.
    async fn broker(&self, name: &str) -> u16 {
        self.serve(name, "127.0.0.1:0", mqtt_session).await
    }

    /// A TLS listener on `bind` with a certificate for `name`, running
    /// `session` for each connection. Returns its port.
    pub(crate) async fn serve<F, Fut>(&self, name: &str, bind: &str, session: F) -> u16
    where
        F: Fn(tokio_rustls::server::TlsStream<tokio::net::TcpStream>) -> Fut + Send + 'static,
        Fut: std::future::Future<Output = ()> + Send + 'static,
    {
        let key = KeyPair::generate().unwrap();
        let cert = CertificateParams::new(vec![name.to_owned()])
            .unwrap()
            .signed_by(&key, &self.issuer)
            .unwrap();
        let config = ServerConfig::builder_with_provider(Arc::new(tls::crypto()))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(
                vec![cert.der().clone()],
                PrivateKeyDer::from(PrivatePkcs8KeyDer::from(key.serialize_der())),
            )
            .unwrap();
        let acceptor = TlsAcceptor::from(Arc::new(config));
        let listener = TcpListener::bind(bind).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((tcp, _)) = listener.accept().await {
                if let Ok(stream) = acceptor.accept(tcp).await {
                    tokio::spawn(session(stream));
                }
            }
        });
        port
    }
}

/// Accept the login, acknowledge the subscription and publish one message.
async fn mqtt_session<S>(mut stream: S)
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let mut buf = [0; 1024];
    let n = stream.read(&mut buf).await.unwrap_or(0);
    assert!(buf[..n].ends_with(PASSWORD.as_bytes()), "login expected");
    stream.write_all(&[0x20, 2, 0, 0]).await.unwrap();
    let n = stream.read(&mut buf).await.unwrap_or(0);
    assert!(n > 4 && buf[0] == 0x82, "subscription expected");
    let mut reply = vec![0x90, 3, buf[2], buf[3], 0];
    let len = u8::try_from(2 + TOPIC.len() + MESSAGE.len()).unwrap();
    reply.extend([0x30, len, 0, u8::try_from(TOPIC.len()).unwrap()]);
    reply.extend(TOPIC);
    reply.extend(MESSAGE);
    stream.write_all(&reply).await.unwrap();
    while stream.read(&mut buf).await.is_ok_and(|n| n > 0) {}
}

/// A CA file that is removed after the test.
pub(crate) struct CaFile(pub(crate) PathBuf);

impl CaFile {
    pub(crate) fn new(content: &str) -> Self {
        use std::hash::{BuildHasher as _, Hasher as _, RandomState};
        let id = RandomState::new().build_hasher().finish();
        let path = std::env::temp_dir().join(format!("fsp-test-ca-{id:016x}.pem"));
        std::fs::write(&path, content).unwrap();
        Self(path)
    }
}

impl Drop for CaFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn target(host: &str, port: u16, ca_file: PathBuf) -> BrokerTarget {
    BrokerTarget {
        host: host.into(),
        port,
        credentials: Some(("hotspot".into(), PASSWORD.into())),
        prefix: "P/".into(),
        remote_commands: false,
        tls: Some(Tls {
            ca_file: Some(ca_file),
        }),
    }
}

/// The error shown for one connection attempt that must fail.
async fn failure(target: &BrokerTarget) -> String {
    let (tunnel, _client, mut events) = open(target).unwrap();
    let error = events.poll().await.expect_err("must not connect");
    let error = super::connection_error(&error, tunnel.as_ref());
    assert!(!error.contains(PASSWORD));
    error
}

async fn until(what: &str, limit: Duration, done: impl Fn() -> bool) {
    let deadline = tokio::time::Instant::now() + limit;
    while !done() {
        assert!(tokio::time::Instant::now() < deadline, "timed out: {what}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

#[tokio::test]
async fn receives_messages_over_tls() {
    let ca = Ca::new();
    let file = CaFile::new(&ca.pem);
    for host in ["localhost", "127.0.0.1"] {
        let port = ca.broker(host).await;
        let feed = Arc::new(Feed::default());
        let (_tx, rx) = watch::channel(Some(target(host, port, file.0.clone())));
        let task = tokio::spawn(run(Arc::clone(&feed), rx));
        until("a message over TLS", Duration::from_secs(10), || {
            let s = feed.snapshot();
            s.connected && s.mode.as_deref() == Some("DMR")
        })
        .await;
        task.abort();
    }
}

#[tokio::test]
async fn rejects_an_untrusted_ca() {
    let port = Ca::new().broker("localhost").await;
    let other = CaFile::new(&Ca::new().pem);
    let error = failure(&target("localhost", port, other.0.clone())).await;
    assert!(error.starts_with("TLS handshake: "), "{error}");
    assert!(error.contains("invalid peer certificate"), "{error}");
}

#[tokio::test]
async fn rejects_a_certificate_for_another_host() {
    let ca = Ca::new();
    let port = ca.broker("other.example").await;
    let file = CaFile::new(&ca.pem);
    let error = failure(&target("localhost", port, file.0.clone())).await;
    assert!(error.contains("not valid for name"), "{error}");
}

#[tokio::test]
async fn reports_a_broker_without_tls() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut tcp, _)) = listener.accept().await {
            let _ = tcp.write_all(&[0x20, 2, 0, 0]).await;
        }
    });
    let file = CaFile::new(&Ca::new().pem);
    let error = failure(&target("127.0.0.1", port, file.0.clone())).await;
    assert!(error.starts_with("TLS handshake: "), "{error}");
}

#[tokio::test]
async fn unusable_ca_files_are_reported() {
    let garbage_cert = "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n";
    let bad_base64 = "-----BEGIN CERTIFICATE-----\n!!!\n-----END CERTIFICATE-----\n";
    for (content, expected) in [
        ("", "no usable CA certificate"),
        ("not a certificate", "no usable CA certificate"),
        (garbage_cert, "no usable CA certificate"),
        (bad_base64, "not valid PEM"),
    ] {
        let file = CaFile::new(content);
        let error = failure(&target("localhost", 1, file.0.clone())).await;
        assert!(error.contains(expected), "{content:?}: {error}");
        assert!(error.contains(file.0.to_str().unwrap()), "{error}");
    }
    let missing = failure(&target("localhost", 1, "/nonexistent/ca.pem".into())).await;
    assert!(missing.contains("/nonexistent/ca.pem"), "{missing}");
    let directory = failure(&target("localhost", 1, std::env::temp_dir())).await;
    assert!(directory.contains("not a regular file"), "{directory}");
}

#[tokio::test]
async fn a_corrected_ca_file_is_picked_up_without_a_restart() {
    let ca = Ca::new();
    let port = ca.broker("localhost").await;
    let file = CaFile::new("");
    let feed = Arc::new(Feed::default());
    let (_tx, rx) = watch::channel(Some(target("localhost", port, file.0.clone())));
    let task = tokio::spawn(run(Arc::clone(&feed), rx));
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!feed.snapshot().connected);
    std::fs::write(&file.0, &ca.pem).unwrap();
    until("a reconnect", Duration::from_secs(10), || {
        feed.snapshot().connected
    })
    .await;
    task.abort();
}

#[tokio::test]
async fn a_config_change_interrupts_the_backoff() {
    let ca = Ca::new();
    let port = ca.broker("localhost").await;
    let file = CaFile::new(&ca.pem);
    let feed = Arc::new(Feed::default());
    let bad = target("localhost", port, "/nonexistent/ca.pem".into());
    let (tx, rx) = watch::channel(Some(bad));
    let task = tokio::spawn(run(Arc::clone(&feed), rx));
    // Attempts at 0, 1 and 3 s; the next one would be at 7 s.
    tokio::time::sleep(Duration::from_millis(3300)).await;
    tx.send_replace(Some(target("localhost", port, file.0.clone())));
    until("the new broker", Duration::from_secs(2), || {
        feed.snapshot().connected
    })
    .await;
    // Closing the channel ends the feed.
    drop(tx);
    tokio::time::timeout(Duration::from_secs(2), task)
        .await
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn the_socket_is_private_and_removed() {
    use std::os::unix::fs::PermissionsExt as _;
    let tunnel = Tunnel::start(tls::Endpoint {
        host: "localhost".into(),
        port: 1,
        ca_file: None,
    })
    .unwrap();
    let dir = tunnel.socket().parent().unwrap().to_owned();
    let mode = std::fs::metadata(&dir).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o700);
    drop(tunnel);
    assert!(!dir.exists());
}

#[tokio::test]
async fn the_tunnel_path_keeps_the_packet_limit_and_a_random_client_id() {
    let file = CaFile::new(&Ca::new().pem);
    let target = target("localhost", 1, file.0.clone());
    let (tunnel, _client, events) = open(&target).unwrap();
    let (_, _client2, events2) = open(&target).unwrap();
    let opts = &events.mqtt_options;
    assert!(tunnel.is_some());
    assert_eq!(opts.max_packet_size(), MAX_PACKET_SIZE);
    assert!(opts.client_id().starts_with("ferrospot-feed-"));
    assert_ne!(opts.client_id(), events2.mqtt_options.client_id());
}

#[test]
fn repeated_errors_are_not_logged_again() {
    let mut log = ErrorLog::default();
    assert!(log.is_due("a"));
    assert!(!log.is_due("a"));
    assert!(log.is_due("b"), "a new reason is logged at once");
    let long_ago = tokio::time::Instant::now().checked_sub(WARN_INTERVAL);
    if let (Some(entry), Some(at)) = (&mut log.0, long_ago) {
        entry.0 = at;
        assert!(log.is_due("b"));
    }
}

#[tokio::test]
async fn a_plain_broker_needs_no_tunnel() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((tcp, _)) = listener.accept().await {
            tokio::spawn(mqtt_session(tcp));
        }
    });
    let plain = BrokerTarget {
        tls: None,
        ..target("127.0.0.1", port, PathBuf::new())
    };
    assert!(open(&plain).unwrap().0.is_none());
    let feed = Arc::new(Feed::default());
    let (_tx, rx) = watch::channel(Some(plain));
    let task = tokio::spawn(run(Arc::clone(&feed), rx));
    until("a message without TLS", Duration::from_secs(10), || {
        let s = feed.snapshot();
        s.connected && s.mode.as_deref() == Some("DMR")
    })
    .await;
    task.abort();
}

/// An IPv6 address works, written plain or in brackets.
#[tokio::test]
async fn connects_to_an_ipv6_address() {
    if std::net::TcpListener::bind("[::1]:0").is_err() {
        eprintln!("skipped: no IPv6 loopback here");
        return;
    }
    let ca = Ca::new();
    let file = CaFile::new(&ca.pem);
    let port = ca.serve("::1", "[::1]:0", mqtt_session).await;
    for host in ["::1", "[::1]"] {
        let feed = Arc::new(Feed::default());
        let (_tx, rx) = watch::channel(Some(target(host, port, file.0.clone())));
        let task = tokio::spawn(run(Arc::clone(&feed), rx));
        until(host, Duration::from_secs(10), || feed.snapshot().connected).await;
        task.abort();
    }
}

#[tokio::test]
async fn reports_a_host_no_certificate_can_match() {
    let file = CaFile::new(&Ca::new().pem);
    let error = failure(&target("not a host", 1, file.0.clone())).await;
    assert!(error.contains("not a name or address"), "{error}");
}

#[tokio::test]
async fn reports_a_closed_port() {
    let port = TcpListener::bind("127.0.0.1:0")
        .await
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let file = CaFile::new(&Ca::new().pem);
    let error = failure(&target("127.0.0.1", port, file.0.clone())).await;
    assert!(error.starts_with("connecting: "), "{error}");
}

#[tokio::test]
async fn refuses_an_oversized_or_unreadable_ca_file() {
    use std::os::unix::fs::PermissionsExt as _;
    let file = CaFile::new("");
    std::fs::File::options()
        .write(true)
        .open(&file.0)
        .unwrap()
        .set_len(4 * 1024 * 1024 + 1)
        .unwrap();
    let error = failure(&target("localhost", 1, file.0.clone())).await;
    assert!(error.contains("too large"), "{error}");

    let file = CaFile::new(&Ca::new().pem);
    std::fs::set_permissions(&file.0, std::fs::Permissions::from_mode(0o000)).unwrap();
    // Root reads it anyway, so there is nothing to test there.
    if std::fs::read(&file.0).is_err() {
        let error = failure(&target("localhost", 1, file.0.clone())).await;
        assert!(error.contains(file.0.to_str().unwrap()), "{error}");
        assert!(!error.contains("no usable"), "{error}");
    }
}

/// A broker that refuses the login and drops the connection without a TLS
/// `close_notify`, so the tunnel has an error of its own: the operator still
/// sees the broker's refusal.
#[tokio::test]
async fn reports_the_broker_refusing_the_login() {
    async fn refuse(mut stream: tokio_rustls::server::TlsStream<tokio::net::TcpStream>) {
        let mut buf = [0; 1024];
        let _ = stream.read(&mut buf).await;
        // CONNACK, return code 5: not authorised.
        let _ = stream.write_all(&[0x20, 2, 0, 5]).await;
        let _ = stream.flush().await;
    }
    let ca = Ca::new();
    let port = ca.serve("localhost", "127.0.0.1:0", refuse).await;
    let file = CaFile::new(&ca.pem);
    let (tunnel, _client, mut events) = open(&target("localhost", port, file.0.clone())).unwrap();
    let tunnel = tunnel.unwrap();
    let error = events.poll().await.expect_err("must not connect");
    // Wait for the tunnel to see the dropped connection: a fixed sleep raced
    // a busy host (#590). Peek, so the error is still there for the checks.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while !tunnel.has_error() && tokio::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let shown = super::connection_error(&error, Some(&tunnel));
    assert!(shown.to_lowercase().contains("refused"), "{shown}");
    assert!(
        tunnel.take_error().is_some(),
        "the tunnel had an error that the refusal took precedence over"
    );
}

/// A connection ends when the broker closes its side, and the tunnel then
/// serves the next one.
#[tokio::test]
async fn the_tunnel_serves_one_connection_after_another() {
    async fn hello(mut stream: tokio_rustls::server::TlsStream<tokio::net::TcpStream>) {
        let _ = stream.write_all(b"hello").await;
        let _ = stream.shutdown().await;
    }
    let ca = Ca::new();
    let port = ca.serve("localhost", "127.0.0.1:0", hello).await;
    let file = CaFile::new(&ca.pem);
    let tunnel = Tunnel::start(tls::Endpoint {
        host: "localhost".into(),
        port,
        ca_file: Some(file.0.clone()),
    })
    .unwrap();
    for _ in 0..2 {
        let mut local = tokio::net::UnixStream::connect(tunnel.socket())
            .await
            .unwrap();
        let mut got = Vec::new();
        tokio::time::timeout(Duration::from_secs(5), local.read_to_end(&mut got))
            .await
            .expect("the tunnel closes when the broker does")
            .unwrap();
        assert_eq!(got, b"hello");
    }
    assert_eq!(tunnel.take_error(), None);
}

#[tokio::test]
async fn closing_the_config_channel_during_the_backoff_ends_the_feed() {
    let feed = Arc::new(Feed::default());
    let bad = target("localhost", 1, "/nonexistent/ca.pem".into());
    let (tx, rx) = watch::channel(Some(bad));
    let task = tokio::spawn(run(Arc::clone(&feed), rx));
    tokio::time::sleep(Duration::from_millis(300)).await;
    drop(tx);
    tokio::time::timeout(Duration::from_secs(2), task)
        .await
        .expect("the feed ends")
        .unwrap();
}
