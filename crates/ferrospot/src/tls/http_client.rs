//! The HTTPS client `instant-acme` talks to the ACME server through: one
//! HTTP/1.1 request per connection over the same `tokio-rustls`/`ring` stack
//! as the rest of FerroSpot (no second TLS stack, no platform verifier).

use std::future::Future;
use std::net::SocketAddr;
use std::path::Path;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use http_body_util::{BodyExt as _, Limited};
use hyper::body::Bytes;
use hyper::header::{HOST, HeaderValue};
use hyper_util::rt::TokioIo;
use instant_acme::{BodyWrapper, BytesResponse, HttpClient};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use tokio_rustls::rustls::pki_types::pem::PemObject as _;
use tokio_rustls::rustls::pki_types::{CertificateDer, ServerName};
use tokio_rustls::rustls::{ClientConfig, RootCertStore};

use super::Problem;
use super::cert::read_pem;

/// Limit for one request: lookup, connect, handshake, send, and read the
/// whole response, body included.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// Largest response body accepted. ACME replies are a few KB (a certificate
/// chain is the biggest); 1 MiB is plenty, and a broken or hostile server
/// can't fill the memory of a 512 MB Pi Zero 2 W.
const MAX_RESPONSE_BYTES: usize = 1024 * 1024;

#[derive(Clone)]
pub struct Client {
    tls: TlsConnector,
    /// The operator's `FSP_ACME_ALLOW_PRIVATE_DIRECTORY` opt-in.
    allow_private: bool,
    timeout: Duration,
}

impl std::fmt::Debug for Client {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Client").finish_non_exhaustive()
    }
}

impl Client {
    /// Trust the CA certificates in `ca_file` (PEM bundle), a file
    /// FerroSpot chose (the system bundle).
    pub fn new(ca_file: &Path) -> Result<Self, Problem> {
        let pem = read_pem(ca_file, "CA")?;
        Self::from_pem(&pem, || {
            Problem::new(
                format!(
                    "The CA file {} contains no usable certificate.",
                    ca_file.display()
                ),
                "Choose a PEM file with the CA certificate(s) that sign the ACME server.",
            )
        })
    }

    /// Trust the CA certificates in `pem`; `none_usable` explains a bundle
    /// without any.
    pub fn from_pem(pem: &[u8], none_usable: impl FnOnce() -> Problem) -> Result<Self, Problem> {
        let mut roots = RootCertStore::empty();
        let certs = CertificateDer::pem_slice_iter(pem).filter_map(Result::ok);
        let (added, _) = roots.add_parsable_certificates(certs);
        if added == 0 {
            return Err(none_usable());
        }
        let config = ClientConfig::builder_with_provider(Arc::new(super::crypto()))
            .with_safe_default_protocol_versions()
            .map_err(|e| Problem::new(format!("TLS can't start: {e}."), "Report this as a bug."))? // coverage: ignore rustls' safe defaults with ring always build
            .with_root_certificates(roots)
            .with_no_client_auth();
        Ok(Self {
            tls: TlsConnector::from(Arc::new(config)),
            allow_private: ferrospot_config::private_directory_allowed(),
            timeout: REQUEST_TIMEOUT,
        })
    }

    /// Allow (or refuse) loopback, private and link-local servers,
    /// whatever the environment says.
    #[cfg(test)]
    #[must_use]
    pub fn allowing_private(mut self, allow: bool) -> Self {
        self.allow_private = allow;
        self
    }

    /// A shorter request time limit, for tests.
    #[cfg(test)]
    #[must_use]
    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    async fn send(
        tls: TlsConnector,
        allow_private: bool,
        mut req: hyper::Request<BodyWrapper<Bytes>>,
    ) -> Result<BytesResponse, std::io::Error> {
        let uri = req.uri().clone();
        if uri.scheme_str() != Some("https") {
            return Err(std::io::Error::other("the ACME server URL must use https"));
        }
        let host = uri
            .host()
            .ok_or_else(|| std::io::Error::other("URL without a host"))? // coverage: ignore an https URI always has a host
            .trim_start_matches('[')
            .trim_end_matches(']')
            .to_owned();
        let port = uri.port_u16().unwrap_or(443);
        let addrs = vetted_addrs(&host, port, allow_private, |h, p| async move {
            tokio::net::lookup_host((h.as_str(), p))
                .await
                .map(Iterator::collect)
        })
        .await?;
        let tcp = connect_any(&addrs).await?;
        let name = ServerName::try_from(host.clone()).map_err(std::io::Error::other)?;
        let stream = tls.connect(name, tcp).await?;
        let (mut sender, conn) = hyper::client::conn::http1::handshake(TokioIo::new(stream))
            .await
            .map_err(std::io::Error::other)?;
        tokio::spawn(async move {
            let _ = conn.await;
        });
        let authority = uri
            .authority()
            .map_or(host.as_str(), hyper::http::uri::Authority::as_str);
        let host_header = HeaderValue::from_str(authority).map_err(std::io::Error::other)?;
        req.headers_mut().insert(HOST, host_header);
        let path = uri
            .path_and_query()
            .map_or("/", hyper::http::uri::PathAndQuery::as_str);
        *req.uri_mut() = path.parse().map_err(std::io::Error::other)?;
        let rsp = sender
            .send_request(req)
            .await
            .map_err(std::io::Error::other)?;
        // Read the whole body here, inside the request's time limit, and no
        // more than MAX_RESPONSE_BYTES of it.
        let (parts, body) = rsp.into_parts();
        let body = Limited::new(body, MAX_RESPONSE_BYTES)
            .collect()
            .await
            .map_err(std::io::Error::other)?
            .to_bytes();
        Ok(BytesResponse {
            parts,
            body: Box::new(body),
        })
    }
}

impl HttpClient for Client {
    fn request(
        &self,
        req: hyper::Request<BodyWrapper<Bytes>>,
    ) -> Pin<Box<dyn Future<Output = Result<BytesResponse, instant_acme::Error>> + Send>> {
        let tls = self.tls.clone();
        let allow_private = self.allow_private;
        let timeout = self.timeout;
        Box::pin(async move {
            match tokio::time::timeout(timeout, Self::send(tls, allow_private, req)).await {
                Ok(Ok(rsp)) => Ok(rsp),
                Ok(Err(e)) => Err(instant_acme::Error::Other(Box::new(e))),
                Err(_) => Err(instant_acme::Error::Other(Box::new(std::io::Error::from(
                    std::io::ErrorKind::TimedOut,
                )))),
            }
        })
    }
}

/// Resolve `host` once and return its addresses, refusing them all if any
/// is not public ([`ferrospot_config::is_public`]) without the
/// operator's opt-in. The caller connects only to these addresses (no
/// second lookup), so a DNS answer that changes between the check and the
/// connection (DNS rebinding) can't reach a private address. The TLS name
/// and `Host` header stay the original host name.
async fn vetted_addrs<F, Fut>(
    host: &str,
    port: u16,
    allow_private: bool,
    lookup: F,
) -> std::io::Result<Vec<SocketAddr>>
where
    F: FnOnce(String, u16) -> Fut,
    Fut: Future<Output = std::io::Result<Vec<SocketAddr>>>,
{
    let addrs = lookup(host.to_owned(), port).await?;
    if addrs.is_empty() {
        return Err(std::io::Error::other(format!("{host} has no address")));
    }
    if !allow_private && let Some(bad) = addrs.iter().find(|a| !ferrospot_config::is_public(a.ip()))
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            format!(
                "{host} resolves to {}, a loopback, private or link-local address; set {}=1 to allow a private ACME server",
                bad.ip(),
                ferrospot_config::ALLOW_PRIVATE_DIRECTORY_ENV
            ),
        ));
    }
    Ok(addrs)
}

/// Connect to the first of `addrs` that answers.
pub(super) async fn connect_any(addrs: &[SocketAddr]) -> std::io::Result<TcpStream> {
    let mut last = None;
    for addr in addrs {
        match TcpStream::connect(addr).await {
            Ok(tcp) => return Ok(tcp),
            Err(e) => last = Some(e),
        }
    }
    Err(last.unwrap_or_else(|| std::io::Error::other("no address"))) // coverage: ignore vetted_addrs never returns an empty list
}

#[cfg(test)]
mod vet_tests {
    use super::*;

    async fn vet(addrs: &[&str], allow: bool) -> std::io::Result<Vec<SocketAddr>> {
        let addrs: Vec<SocketAddr> = addrs.iter().map(|a| a.parse().unwrap()).collect();
        vetted_addrs("acme.example", 443, allow, |_, _| async move { Ok(addrs) }).await
    }

    #[tokio::test]
    async fn any_forbidden_address_refuses_the_host() {
        assert_eq!(vet(&["8.8.8.8:443"], false).await.unwrap().len(), 1);
        for bad in [
            &["127.0.0.1:443"][..],
            &["8.8.8.8:443", "10.0.0.1:443"],
            &["[::ffff:192.168.1.1]:443"],
            &["[64:ff9b::7f00:1]:443"],
            &["[2002:a00:1::]:443"],
        ] {
            let e = vet(bad, false).await.unwrap_err();
            assert_eq!(e.kind(), std::io::ErrorKind::PermissionDenied, "{bad:?}");
            assert!(e.to_string().contains("FSP_ACME_ALLOW_PRIVATE_DIRECTORY"));
            // The operator's opt-in allows them.
            assert_eq!(vet(bad, true).await.unwrap().len(), bad.len());
        }
        assert!(vet(&[], true).await.is_err());
    }

    #[tokio::test]
    async fn a_name_resolving_to_loopback_is_refused_at_connect_time() {
        // Through the real resolver: `localhost` is 127.0.0.1 and/or ::1.
        let lookup = |h: String, p: u16| async move {
            tokio::net::lookup_host((h.as_str(), p))
                .await
                .map(Iterator::collect)
        };
        let e = vetted_addrs("localhost", 443, false, lookup)
            .await
            .unwrap_err();
        assert_eq!(e.kind(), std::io::ErrorKind::PermissionDenied);
        let a = vetted_addrs("localhost", 443, true, lookup).await.unwrap();
        assert!(a.iter().all(|a| a.ip().is_loopback() && a.port() == 443));
    }

    #[tokio::test]
    async fn the_first_answering_address_is_used() {
        let open = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let closed_addr = closed.local_addr().unwrap();
        drop(closed);
        let tcp = connect_any(&[closed_addr, open.local_addr().unwrap()])
            .await
            .unwrap();
        assert_eq!(tcp.peer_addr().unwrap(), open.local_addr().unwrap());
        assert!(connect_any(&[closed_addr]).await.is_err());
    }
}

#[cfg(test)]
mod body_tests {
    use super::*;
    use crate::tls::cert;
    use crate::tls::listener::{Resolver, server_config};
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

    /// A one-connection HTTPS server for `localhost` that reads the request
    /// head, then writes `head` and calls `body` with the stream.
    async fn serve<F, Fut>(head: &'static str, body: F) -> (u16, Client)
    where
        F: FnOnce(tokio_rustls::server::TlsStream<TcpStream>) -> Fut + Send + 'static,
        Fut: Future<Output = ()> + Send,
    {
        let (pem, key) = cert::tests::self_signed_pem(&["localhost"]);
        let resolver = Arc::new(Resolver::default());
        resolver.set(Some(
            cert::from_pem(pem.as_bytes(), key.as_bytes()).unwrap().key,
        ));
        let acceptor = tokio_rustls::TlsAcceptor::from(server_config(resolver).unwrap());
        let tcp = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = tcp.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (sock, _) = tcp.accept().await.unwrap();
            let mut tls = acceptor.accept(sock).await.unwrap();
            let mut buf = [0u8; 4096];
            let _ = tls.read(&mut buf).await;
            tls.write_all(head.as_bytes()).await.unwrap();
            body(tls).await;
        });
        let client = Client::from_pem(pem.as_bytes(), || Problem::new("x", "y"))
            .unwrap()
            .allowing_private(true)
            .with_timeout(Duration::from_millis(500));
        (port, client)
    }

    async fn get(client: &Client, port: u16) -> Result<Bytes, String> {
        let req = hyper::Request::get(format!("https://localhost:{port}/dir"))
            .body(BodyWrapper::default())
            .unwrap();
        match HttpClient::request(client, req).await {
            Ok(mut rsp) => Ok(rsp.body.into_bytes().await.unwrap()),
            Err(e) => Err(format!("{e:?}")),
        }
    }

    #[tokio::test]
    async fn a_small_body_is_read_whole() {
        let (port, client) = serve(
            "HTTP/1.1 200 OK\r\ncontent-length: 5\r\n\r\nhello",
            |_| async {},
        )
        .await;
        assert_eq!(get(&client, port).await.unwrap(), "hello");
    }

    #[tokio::test]
    async fn an_oversized_body_is_refused() {
        let (port, client) = serve(
            "HTTP/1.1 200 OK\r\ncontent-length: 2097152\r\n\r\n",
            // The client hangs up after 1 MiB, so this write may fail.
            |mut tls| async move { drop(tls.write_all(&vec![b'a'; 2 * 1024 * 1024]).await) },
        )
        .await;
        let e = get(&client, port).await.unwrap_err();
        assert!(e.contains("LengthLimitError"), "{e}");
    }

    #[tokio::test]
    async fn a_body_that_outlasts_the_time_limit_fails() {
        let (port, client) = serve(
            "HTTP/1.1 200 OK\r\ncontent-length: 10\r\n\r\nslow",
            // Never sends the rest: waits until the client gives up.
            |mut tls| async move { drop(tls.read(&mut [0u8; 1]).await) },
        )
        .await;
        let e = get(&client, port).await.unwrap_err();
        assert!(e.contains("TimedOut"), "{e}");
    }
}
