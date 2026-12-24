//! TLS for the feed's connection to an external broker (#65).
//!
//! `rumqttc` has its own TLS support, but it depends on `rustls-pemfile`
//! (unmaintained) and on a `rustls-webpki` release with known
//! vulnerabilities. So `rumqttc` speaks plain MQTT over a private Unix socket,
//! and a [`Tunnel`] forwards that socket to the broker over TLS.
//!
//! TODO(#88): drop the tunnel and use `rumqttc`'s own TLS once it depends on
//! a current rustls and passes `deny.toml`.

use std::os::unix::fs::DirBuilderExt as _;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::{TcpStream, UnixListener, UnixStream};
use tokio_rustls::TlsConnector;
use tokio_rustls::client::TlsStream;
use tokio_rustls::rustls::crypto::{CryptoProvider, ring};
use tokio_rustls::rustls::pki_types::pem::PemObject as _;
use tokio_rustls::rustls::pki_types::{CertificateDer, ServerName};
use tokio_rustls::rustls::{ClientConfig, RootCertStore};

/// Debian's CA bundle (package `ca-certificates`), used without a `ca_file`.
const SYSTEM_CA_BUNDLE: &str = "/etc/ssl/certs/ca-certificates.crt";

/// Far above any real bundle (Debian's is about 0.2 MB).
const MAX_CA_FILE_BYTES: u64 = 4 * 1024 * 1024;

/// Limit for DNS, TCP and the TLS handshake together.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// `rumqttc`'s own limit, which starts before the tunnel connects. Longer than
/// [`CONNECT_TIMEOUT`], so the tunnel reports the real cause first.
pub const MQTT_CONNECT_TIMEOUT_SECS: u64 = 20;

/// Where to connect, and which CA to trust.
#[derive(Debug, Clone)]
pub struct Endpoint {
    pub host: String,
    pub port: u16,
    /// PEM file, or `None` for the system's CA bundle.
    pub ca_file: Option<PathBuf>,
}

/// A private Unix socket whose connections are forwarded to the broker over
/// TLS. Dropping it ends the connection and removes the socket.
#[derive(Debug)]
pub struct Tunnel {
    dir: PathBuf,
    socket: PathBuf,
    last_error: Arc<Mutex<Option<String>>>,
    task: tokio::task::JoinHandle<()>,
}

impl Tunnel {
    pub fn start(endpoint: Endpoint) -> std::io::Result<Self> {
        let dir = private_dir()?;
        let socket = dir.join("mqtt");
        let listener = match UnixListener::bind(&socket) {
            Ok(l) => l,
            // coverage: ignore-start binding in a fresh private directory fails only on resource exhaustion or an over-long TMPDIR, which a test can't set in-process
            Err(e) => {
                let _ = std::fs::remove_dir(&dir);
                return Err(e);
            } // coverage: ignore-end
        };
        let last_error = Arc::default();
        let task = tokio::spawn(serve(listener, endpoint, Arc::clone(&last_error)));
        Ok(Self {
            dir,
            socket,
            last_error,
            task,
        })
    }

    pub fn socket(&self) -> &Path {
        &self.socket
    }

    /// Why the last connection failed. `rumqttc` sees only a closed socket.
    pub fn take_error(&self) -> Option<String> {
        self.last_error.lock().ok()?.take()
    }

    /// Whether a connection has failed, without taking the error: a test
    /// waits for it before checking what takes precedence (#590).
    #[cfg(test)]
    pub fn has_error(&self) -> bool {
        self.last_error.lock().is_ok_and(|e| e.is_some())
    }
}

impl Drop for Tunnel {
    fn drop(&mut self) {
        self.task.abort();
        let _ = std::fs::remove_file(&self.socket);
        let _ = std::fs::remove_dir(&self.dir);
    }
}

/// A new directory only this user can enter. Creating it fails if the path
/// exists, so nobody can plant a directory or symlink there first.
fn private_dir() -> std::io::Result<PathBuf> {
    use std::hash::{BuildHasher as _, Hasher as _, RandomState};
    // Random, because process IDs repeat after a container restart.
    let id = RandomState::new().build_hasher().finish();
    let dir = std::env::temp_dir().join(format!("fsp-mqtt-{id:016x}"));
    std::fs::DirBuilder::new().mode(0o700).create(&dir)?;
    Ok(dir)
}

/// Forward one connection at a time: `rumqttc` never holds more than one.
async fn serve(listener: UnixListener, endpoint: Endpoint, last_error: Arc<Mutex<Option<String>>>) {
    let store = |error: Option<String>| {
        // Part of the text can come from the broker's certificate.
        let error = error.map(|e| e.chars().filter(|c| !c.is_control()).take(300).collect());
        if let Ok(mut slot) = last_error.lock() {
            *slot = error;
        } // coverage: ignore the else side needs a poisoned lock, and nothing panics while holding it
    };
    loop {
        let mut local = match listener.accept().await {
            Ok((stream, _)) => stream,
            // coverage: ignore-start accept() on a private Unix socket fails only on resource exhaustion (EMFILE, ENOMEM)
            Err(e) => {
                store(Some(format!("local socket: {e}")));
                tokio::time::sleep(Duration::from_secs(1)).await;
                continue;
            } // coverage: ignore-end
        };
        store(None);
        if let Err(e) = forward(&mut local, &endpoint).await {
            store(Some(e));
        }
        // `local` closes here, after the error is stored, so the feed finds
        // the reason when it sees the closed socket.
    }
}

async fn forward(local: &mut UnixStream, endpoint: &Endpoint) -> Result<(), String> {
    let remote = tokio::time::timeout(CONNECT_TIMEOUT, dial(endpoint))
        .await
        .map_err(|_| format!("no TLS connection after {} s", CONNECT_TIMEOUT.as_secs()))??;
    let (mut local_read, mut local_write) = local.split();
    let (mut remote_read, mut remote_write) = tokio::io::split(remote);
    // Stop when either side closes. Waiting for both could hang on a broker
    // that keeps its side open, and block the next connection.
    let result = tokio::select! {
        r = pump(&mut local_read, &mut remote_write) => r,
        r = pump(&mut remote_read, &mut local_write) => r,
    };
    let _ = tokio::time::timeout(Duration::from_secs(1), remote_write.shutdown()).await;
    result.map_err(|e| format!("TLS connection: {e}"))
}

/// Copy until end of file, passing on each chunk before reading the next.
/// `tokio::io::copy` reads ahead and drops what it holds when a read fails, so
/// a broker's last packet (such as a refused login) followed by a connection
/// closed without TLS `close_notify` would never reach `rumqttc`.
async fn pump<R, W>(reader: &mut R, writer: &mut W) -> std::io::Result<()>
where
    R: tokio::io::AsyncRead + Unpin + ?Sized,
    W: tokio::io::AsyncWrite + Unpin + ?Sized,
{
    let mut buf = vec![0; 8 * 1024];
    loop {
        let n = reader.read(&mut buf).await?;
        if n == 0 {
            return Ok(());
        }
        writer.write_all(&buf[..n]).await?;
        writer.flush().await?;
    }
}

async fn dial(endpoint: &Endpoint) -> Result<TlsStream<TcpStream>, String> {
    let config = client_config(endpoint.ca_file.as_deref()).await?;
    let host = endpoint
        .host
        .strip_prefix('[')
        .and_then(|h| h.strip_suffix(']'))
        .unwrap_or(&endpoint.host);
    let name = ServerName::try_from(host.to_owned())
        .map_err(|_| "the host is not a name or address a certificate can match".to_owned())?;
    let tcp = TcpStream::connect((host, endpoint.port))
        .await
        .map_err(|e| format!("connecting: {e}"))?;
    TlsConnector::from(Arc::new(config))
        .connect(name, tcp)
        .await
        .map_err(|e| format!("TLS handshake: {e}"))
}

/// Read again for every connection, so a corrected file takes effect without a
/// restart.
pub(crate) async fn client_config(ca_file: Option<&Path>) -> Result<ClientConfig, String> {
    let path = ca_file.unwrap_or(Path::new(SYSTEM_CA_BUNDLE));
    let err = |what: &str| format!("CA file {}: {what}", path.display());
    let meta = tokio::fs::metadata(path)
        .await
        .map_err(|e| err(&e.to_string()))?;
    // Opening a FIFO would block, and a device may never end.
    if !meta.is_file() {
        return Err(err("not a regular file"));
    }
    if meta.len() > MAX_CA_FILE_BYTES {
        return Err(err("too large"));
    }
    let mut pem = Vec::new();
    tokio::fs::File::open(path)
        .await
        .map_err(|e| err(&e.to_string()))?
        .take(MAX_CA_FILE_BYTES)
        .read_to_end(&mut pem)
        .await
        .map_err(|e| err(&e.to_string()))?; // coverage: ignore a read error after a successful open needs I/O fault injection
    let certs = CertificateDer::pem_slice_iter(&pem)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| err("not valid PEM"))?;
    let mut roots = RootCertStore::empty();
    // A bundle may hold a certificate rustls can't parse: use the others.
    let (added, _) = roots.add_parsable_certificates(certs);
    if added == 0 {
        return Err(err("contains no usable CA certificate"));
    }
    // An explicit provider: the process-wide default panics if it is ambiguous.
    Ok(ClientConfig::builder_with_provider(Arc::new(crypto()))
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())? // coverage: ignore the ring provider supports the default protocol versions
        .with_root_certificates(roots)
        .with_no_client_auth())
}

#[expect(
    deprecated,
    reason = "deprecated only for lacking post-quantum key exchange; aws-lc-rs has no prebuilt armv7 bindings"
)]
pub(super) fn crypto() -> CryptoProvider {
    ring::default_provider()
}
