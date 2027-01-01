//! The HTTPS listener: TCP accept, TLS handshakes off the accept path, and a
//! certificate that can be swapped without dropping connections.

use std::future::Future;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::{Arc, RwLock};
use std::task::{Context, Poll};
use std::time::Duration;

use axum::Router;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Semaphore, mpsc, oneshot, watch};
use tokio_rustls::TlsAcceptor;
use tokio_rustls::rustls::ServerConfig;
use tokio_rustls::rustls::server::{ClientHello, ResolvesServerCert};
use tokio_rustls::rustls::sign::CertifiedKey;
use tokio_rustls::server::TlsStream;

/// A slow or silent client can't hold a handshake slot longer than this.
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
/// Handshakes in progress at once; more wait for a slot.
const MAX_HANDSHAKES: usize = 32;
/// How long open connections get to finish when HTTPS stops or moves port.
const STOP_GRACE: Duration = Duration::from_secs(5);

/// The certificate every handshake uses; swapped on renewal or reload.
#[derive(Debug, Default)]
pub struct Resolver(RwLock<Option<Arc<CertifiedKey>>>);

impl Resolver {
    pub fn set(&self, key: Option<Arc<CertifiedKey>>) {
        *self
            .0
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = key;
    }

    #[must_use]
    pub fn get(&self) -> Option<Arc<CertifiedKey>> {
        self.0.read().ok().and_then(|k| k.clone())
    }
}

impl ResolvesServerCert for Resolver {
    fn resolve(&self, _hello: ClientHello<'_>) -> Option<Arc<CertifiedKey>> {
        self.get()
    }
}

/// TLS 1.2 and 1.3 with rustls' safe defaults, `ring` provider. The only
/// place the server's TLS configuration is built: the hub link (decision
/// 33) adds its optional client-certificate verifier here instead of
/// opening a second listener.
pub fn server_config(resolver: Arc<Resolver>) -> Result<Arc<ServerConfig>, String> {
    let mut config = ServerConfig::builder_with_provider(Arc::new(crate::tls::crypto()))
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())? // coverage: ignore rustls' safe defaults with ring always build
        .with_no_client_auth()
        .with_cert_resolver(resolver);
    config.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok(Arc::new(config))
}

/// Accepted TLS connections, for `axum::serve`. Handshakes run in their own
/// tasks so one slow client doesn't hold up the others.
#[derive(Debug)]
pub struct TlsListener {
    rx: mpsc::Receiver<(TlsStream<TcpStream>, SocketAddr)>,
    local: SocketAddr,
    task: tokio::task::JoinHandle<()>,
    /// Closes every connection this listener accepted.
    kill: watch::Receiver<bool>,
}

impl TlsListener {
    pub async fn bind(
        addr: SocketAddr,
        config: Arc<ServerConfig>,
        kill: watch::Receiver<bool>,
    ) -> std::io::Result<Self> {
        let tcp = TcpListener::bind(addr).await?;
        let local = tcp.local_addr()?;
        let (tx, rx) = mpsc::channel(16);
        let task = tokio::spawn(accept_loop(tcp, TlsAcceptor::from(config), tx));
        Ok(Self {
            rx,
            local,
            task,
            kill,
        })
    }
}

/// A TLS connection that ends with an error once its listener's kill switch
/// is set. `axum::serve` runs each connection in its own task, which
/// aborting the server task doesn't stop.
pub struct Conn {
    inner: TlsStream<TcpStream>,
    killed: Pin<Box<dyn Future<Output = ()> + Send>>,
}

impl std::fmt::Debug for Conn {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Conn").finish_non_exhaustive()
    }
}

impl Conn {
    fn new(inner: TlsStream<TcpStream>, mut kill: watch::Receiver<bool>) -> Self {
        let killed = Box::pin(async move {
            // A dropped sender means the server is gone: close too.
            let _ = kill.wait_for(|k| *k).await;
        });
        Self { inner, killed }
    }

    fn check(&mut self, cx: &mut Context<'_>) -> std::io::Result<()> {
        match self.killed.as_mut().poll(cx) {
            Poll::Ready(()) => Err(std::io::ErrorKind::ConnectionAborted.into()),
            Poll::Pending => Ok(()),
        }
    }
}

impl AsyncRead for Conn {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        self.check(cx)?;
        Pin::new(&mut self.inner).poll_read(cx, buf)
    }
}

impl AsyncWrite for Conn {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        self.check(cx)?;
        Pin::new(&mut self.inner).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        self.check(cx)?;
        Pin::new(&mut self.inner).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}

impl Drop for TlsListener {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn accept_loop(
    tcp: TcpListener,
    acceptor: TlsAcceptor,
    tx: mpsc::Sender<(TlsStream<TcpStream>, SocketAddr)>,
) {
    let slots = Arc::new(Semaphore::new(MAX_HANDSHAKES));
    loop {
        let Ok(permit) = Arc::clone(&slots).acquire_owned().await else {
            return; // coverage: ignore the semaphore is never closed
        };
        let (stream, peer) = match tcp.accept().await {
            Ok(c) => c,
            Err(e) => {
                // coverage: ignore-start needs the OS to fail accept() (e.g. out of file descriptors)
                tracing::debug!(error = %e, "HTTPS accept failed");
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
                // coverage: ignore-end
            }
        };
        let acceptor = acceptor.clone();
        let tx = tx.clone();
        tokio::spawn(async move {
            let _permit = permit;
            match tokio::time::timeout(HANDSHAKE_TIMEOUT, acceptor.accept(stream)).await {
                Ok(Ok(tls)) => {
                    let _ = tx.send((tls, peer)).await;
                }
                Ok(Err(e)) => tracing::debug!(%peer, error = %e, "TLS handshake failed"),
                Err(_) => tracing::debug!(%peer, "TLS handshake timed out"), // coverage: ignore takes HANDSHAKE_TIMEOUT (10 s) of a silent client
            }
        });
    }
} // coverage: ignore the accept loop only ends by `return`

impl axum::serve::Listener for TlsListener {
    type Io = Conn;
    type Addr = SocketAddr;

    async fn accept(&mut self) -> (Self::Io, Self::Addr) {
        match self.rx.recv().await {
            Some((tls, peer)) => (Conn::new(tls, self.kill.clone()), peer),
            // The accept task only ends when this listener is dropped.
            None => std::future::pending().await, // coverage: ignore only after the listener is dropped
        }
    }

    fn local_addr(&self) -> std::io::Result<Self::Addr> {
        Ok(self.local)
    }
}

/// The peer of a TLS connection, as axum's connect info for [`TlsListener`]
/// (axum only provides one for its own TCP listener).
#[derive(Debug, Clone, Copy)]
pub struct TlsPeer(SocketAddr);

impl axum::extract::connect_info::Connected<axum::serve::IncomingStream<'_, TlsListener>>
    for TlsPeer
{
    fn connect_info(stream: axum::serve::IncomingStream<'_, TlsListener>) -> Self {
        Self(*stream.remote_addr())
    }
}

/// Offer the peer the way plain HTTP does (`ConnectInfo<SocketAddr>`), so
/// handlers don't need to know which listener a request came from.
async fn peer_as_connect_info(mut req: axum::extract::Request) -> axum::extract::Request {
    if let Some(axum::extract::ConnectInfo(TlsPeer(addr))) = req
        .extensions()
        .get::<axum::extract::ConnectInfo<TlsPeer>>()
        .copied()
    {
        req.extensions_mut()
            .insert(axum::extract::ConnectInfo(addr));
    }
    req
}

/// A running HTTPS server.
#[derive(Debug)]
pub struct Server {
    pub addr: SocketAddr,
    stop: oneshot::Sender<()>,
    kill: watch::Sender<bool>,
    task: tokio::task::JoinHandle<()>,
}

impl Server {
    /// Bind `addr` and serve `router` on it.
    pub async fn start(
        addr: SocketAddr,
        config: Arc<ServerConfig>,
        router: Router,
    ) -> std::io::Result<Self> {
        let (kill, kill_rx) = watch::channel(false);
        let listener = TlsListener::bind(addr, config, kill_rx).await?;
        let addr = listener.local;
        let (stop, stopped) = oneshot::channel::<()>();
        // Marks requests as TLS for the Host check (certificate names count
        // only here).
        let router = router.layer(axum::Extension(crate::host::ViaTls));
        let task = tokio::spawn(async move {
            let shutdown = async {
                let _ = stopped.await;
            };
            // The peer address feeds the login rate limits, as on HTTP.
            let app = router
                .layer(axum::middleware::map_request(peer_as_connect_info))
                .into_make_service_with_connect_info::<TlsPeer>();
            if let Err(e) = axum::serve(listener, app)
                .with_graceful_shutdown(shutdown)
                .await
            {
                tracing::warn!(error = %e, "HTTPS server error"); // coverage: ignore TlsListener never returns an error to axum::serve
            }
        });
        Ok(Self {
            addr,
            stop,
            kill,
            task,
        })
    }

    /// Stop accepting, give open connections [`STOP_GRACE`] to finish, then
    /// close the rest (the live feed never finishes on its own).
    pub async fn stop(mut self) {
        let _ = self.stop.send(());
        if tokio::time::timeout(STOP_GRACE, &mut self.task)
            .await
            .is_err()
        {
            self.kill.send_replace(true);
            if tokio::time::timeout(STOP_GRACE, &mut self.task)
                .await
                .is_err()
            {
                self.task.abort(); // coverage: ignore a connection that outlives the kill switch
            }
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::tls::cert;
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
    use tokio_rustls::TlsConnector;
    use tokio_rustls::rustls::pki_types::pem::PemObject as _;
    use tokio_rustls::rustls::pki_types::{CertificateDer, ServerName};
    use tokio_rustls::rustls::{ClientConfig, RootCertStore};

    /// GET `path` over TLS, trusting `ca_pem`; returns the raw response.
    pub(crate) async fn https_get(
        addr: SocketAddr,
        ca_pem: &str,
        server_name: &str,
        path: &str,
    ) -> std::io::Result<String> {
        let req = format!(
            "GET {path} HTTP/1.1\r\nHost: {server_name}:{}\r\nConnection: close\r\n\r\n",
            addr.port()
        );
        https_send(addr, ca_pem, server_name, &req).await
    }

    /// Send the raw HTTP/1.1 request `req` over TLS (SNI `server_name`),
    /// trusting `ca_pem`; returns the raw response.
    pub(crate) async fn https_send(
        addr: SocketAddr,
        ca_pem: &str,
        server_name: &str,
        req: &str,
    ) -> std::io::Result<String> {
        let mut roots = RootCertStore::empty();
        for c in CertificateDer::pem_slice_iter(ca_pem.as_bytes()) {
            roots.add(c.unwrap()).unwrap();
        }
        let config = ClientConfig::builder_with_provider(Arc::new(crate::tls::crypto()))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_root_certificates(roots)
            .with_no_client_auth();
        let connector = TlsConnector::from(Arc::new(config));
        let tcp = TcpStream::connect(addr).await?;
        let name = ServerName::try_from(server_name.to_owned()).unwrap();
        let mut tls = connector.connect(name, tcp).await?;
        tls.write_all(req.as_bytes()).await?;
        let mut out = String::new();
        let _ = tls.read_to_string(&mut out).await;
        Ok(out)
    }

    fn router() -> Router {
        Router::new().route("/hello", axum::routing::get(|| async { "hello over tls" }))
    }

    #[tokio::test]
    async fn requests_over_tls_are_marked_and_carry_the_peer_address() {
        let (cert, key) = cert::tests::self_signed_pem(&["localhost"]);
        let resolver = Arc::new(Resolver::default());
        resolver.set(Some(
            cert::from_pem(cert.as_bytes(), key.as_bytes()).unwrap().key,
        ));
        let app = Router::new().route(
            "/tls",
            axum::routing::get(|req: axum::extract::Request| async move {
                let tls = req.extensions().get::<crate::host::ViaTls>();
                let peer = req
                    .extensions()
                    .get::<axum::extract::ConnectInfo<SocketAddr>>()
                    .map(|c| c.0.ip().is_loopback());
                format!("tls={} loopback-peer={peer:?}", tls.is_some())
            }),
        );
        let server = Server::start(
            "127.0.0.1:0".parse().unwrap(),
            server_config(resolver).unwrap(),
            app,
        )
        .await
        .unwrap();
        let res = https_get(server.addr, &cert, "localhost", "/tls")
            .await
            .unwrap();
        assert!(res.ends_with("tls=true loopback-peer=Some(true)"), "{res}");
        server.stop().await;
    }

    #[tokio::test]
    async fn without_a_tls_peer_no_address_is_made_up() {
        let req = axum::extract::Request::new(axum::body::Body::empty());
        let req = peer_as_connect_info(req).await;
        assert!(
            req.extensions()
                .get::<axum::extract::ConnectInfo<SocketAddr>>()
                .is_none()
        );
    }

    #[tokio::test]
    async fn the_listener_hands_out_connections_and_knows_its_address() {
        use axum::serve::Listener as _;
        let (cert, key) = cert::tests::self_signed_pem(&["localhost"]);
        let resolver = Arc::new(Resolver::default());
        resolver.set(Some(
            cert::from_pem(cert.as_bytes(), key.as_bytes()).unwrap().key,
        ));
        let (_kill, kill_rx) = watch::channel(false);
        let mut listener = TlsListener::bind(
            "127.0.0.1:0".parse().unwrap(),
            server_config(resolver).unwrap(),
            kill_rx,
        )
        .await
        .unwrap();
        let addr = listener.local_addr().unwrap();
        assert_eq!(addr.ip(), std::net::Ipv4Addr::LOCALHOST);
        assert_ne!(addr.port(), 0);
        let client = tokio::spawn(async move { https_get(addr, &cert, "localhost", "/").await });
        let (conn, peer) = listener.accept().await;
        assert!(peer.ip().is_loopback());
        assert!(format!("{conn:?}").starts_with("Conn"));
        drop(conn);
        let _ = client.await.unwrap();
    }

    #[tokio::test]
    async fn serves_and_swaps_the_certificate_without_restarting() {
        let (cert_a, key_a) = cert::tests::self_signed_pem(&["localhost"]);
        let (cert_b, key_b) = cert::tests::self_signed_pem(&["localhost"]);
        let resolver = Arc::new(Resolver::default());
        let server = Server::start(
            // Not port 0: the end of this test looks whether it is closed.
            SocketAddr::from(([127, 0, 0, 1], crate::test_ports::free_port())),
            server_config(Arc::clone(&resolver)).unwrap(),
            router(),
        )
        .await
        .unwrap();

        // No certificate yet: the handshake is refused.
        assert!(
            https_get(server.addr, &cert_a, "localhost", "/hello")
                .await
                .is_err()
        );

        resolver.set(Some(
            cert::from_pem(cert_a.as_bytes(), key_a.as_bytes())
                .unwrap()
                .key,
        ));
        let res = https_get(server.addr, &cert_a, "localhost", "/hello")
            .await
            .unwrap();
        assert!(res.starts_with("HTTP/1.1 200"), "{res}");
        assert!(res.ends_with("hello over tls"));

        resolver.set(Some(
            cert::from_pem(cert_b.as_bytes(), key_b.as_bytes())
                .unwrap()
                .key,
        ));
        assert!(
            https_get(server.addr, &cert_a, "localhost", "/hello")
                .await
                .is_err()
        );
        let res = https_get(server.addr, &cert_b, "localhost", "/hello")
            .await
            .unwrap();
        assert!(res.starts_with("HTTP/1.1 200"), "{res}");

        let addr = server.addr;
        server.stop().await;
        assert!(TcpStream::connect(addr).await.is_err());
    }

    #[tokio::test]
    async fn plain_http_and_silent_clients_dont_block_others() {
        let (cert_pem, key) = cert::tests::self_signed_pem(&["localhost"]);
        let resolver = Arc::new(Resolver::default());
        resolver.set(Some(
            cert::from_pem(cert_pem.as_bytes(), key.as_bytes())
                .unwrap()
                .key,
        ));
        let server = Server::start(
            "127.0.0.1:0".parse().unwrap(),
            server_config(resolver).unwrap(),
            router(),
        )
        .await
        .unwrap();
        // A client that connects and says nothing, and one speaking plain HTTP.
        let _silent = TcpStream::connect(server.addr).await.unwrap();
        let mut plain = TcpStream::connect(server.addr).await.unwrap();
        plain.write_all(b"GET / HTTP/1.1\r\n\r\n").await.unwrap();
        let res = https_get(server.addr, &cert_pem, "localhost", "/hello")
            .await
            .unwrap();
        assert!(res.starts_with("HTTP/1.1 200"), "{res}");
        server.stop().await;
    }

    #[tokio::test]
    async fn stop_closes_connections_that_never_finish() {
        let (cert_pem, key) = cert::tests::self_signed_pem(&["localhost"]);
        let resolver = Arc::new(Resolver::default());
        resolver.set(Some(
            cert::from_pem(cert_pem.as_bytes(), key.as_bytes())
                .unwrap()
                .key,
        ));
        let router = Router::new().route(
            "/forever",
            axum::routing::get(std::future::pending::<&'static str>),
        );
        let server = Server::start(
            "127.0.0.1:0".parse().unwrap(),
            server_config(resolver).unwrap(),
            router,
        )
        .await
        .unwrap();
        let addr = server.addr;
        let pending =
            tokio::spawn(async move { https_get(addr, &cert_pem, "localhost", "/forever").await });
        tokio::time::sleep(Duration::from_millis(200)).await;
        let started = std::time::Instant::now();
        server.stop().await;
        assert!(started.elapsed() >= STOP_GRACE);
        // The never-ending request was cut off.
        let res = pending.await.unwrap().unwrap();
        assert!(!res.contains("200"), "{res}");
    }

    #[tokio::test]
    async fn binding_a_used_port_fails() {
        let used = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = used.local_addr().unwrap();
        let err = Server::start(
            addr,
            server_config(Arc::new(Resolver::default())).unwrap(),
            router(),
        )
        .await
        .unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::AddrInUse);
    }
}
