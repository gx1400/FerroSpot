//! The HTTP-01 challenge listener (#100). The ACME server checks a domain
//! by fetching `http://<domain>/.well-known/acme-challenge/<token>` on port
//! 80, so the operator forwards port 80 on their router to this listener.
//! It is therefore reachable from the internet, and serves nothing else:
//! not the dashboard, not the API, only the answers for tokens of an order
//! in progress (404 for everything else). It has its own port
//! (`acme.http01_port`, default 8081) and runs only while an ACME order with
//! the `http-01` challenge is in progress: it opens just before FerroSpot
//! tells the ACME server the answers are ready, and closes once the
//! authorisations are valid or have failed (decision 24). It is never open
//! between renewals.

use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::extract::{Request, State};
use axum::http::{Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use tokio::net::TcpListener;
use tokio::sync::oneshot;

use super::Problem;
use super::acme::Challenges;

pub const PREFIX: &str = "/.well-known/acme-challenge/";

/// How long open connections get to finish when the listener stops.
const STOP_GRACE: Duration = Duration::from_secs(2);

/// Every request goes to one handler, so no other route can exist here.
pub fn router(challenges: Arc<Challenges>) -> Router {
    Router::new().fallback(answer).with_state(challenges)
}

async fn answer(State(challenges): State<Arc<Challenges>>, req: Request) -> Response {
    let token = (req.method() == Method::GET)
        .then(|| req.uri().path().strip_prefix(PREFIX))
        .flatten()
        .filter(|t| is_token(t));
    match token.and_then(|t| challenges.get(t)) {
        Some(key_authorization) => (
            [(header::CONTENT_TYPE, "application/octet-stream")],
            key_authorization,
        )
            .into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

/// ACME tokens are base64url (RFC 8555, section 8.3).
fn is_token(t: &str) -> bool {
    !t.is_empty()
        && t.len() <= 256
        && t.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Run `work` (the part of an order where the ACME server checks the
/// answers) with the challenge listener open on `port`, then close it,
/// whatever the outcome. `listen_port` is the dashboard's own port, which
/// must never be the challenge port. If the order is abandoned (timeout,
/// shutdown), dropping the future closes the listener too.
pub async fn during<T>(
    port: u16,
    listen_port: u16,
    challenges: &Arc<Challenges>,
    work: impl Future<Output = Result<T, Problem>>,
) -> Result<T, Problem> {
    let open = Open::start(port, listen_port, challenges).await?;
    let result = work.await;
    open.close().await;
    result
}

/// The listener while an order runs; marks the port as open in
/// [`Challenges`] (for the status) and closes when dropped.
struct Open {
    listener: Option<Listener>,
    challenges: Arc<Challenges>,
}

impl Open {
    async fn start(
        port: u16,
        listen_port: u16,
        challenges: &Arc<Challenges>,
    ) -> Result<Self, Problem> {
        if port == listen_port {
            return Err(Problem::new(
                format!("Port {port} is the dashboard's own port, so it can't answer ACME checks."),
                "Choose another challenge port (8081 by default) and forward port 80 on your \
                 router to it, never to the dashboard.",
            ));
        }
        let listener = Listener::start(port, router(Arc::clone(challenges)))
            .await
            .map_err(|e| bind_problem(port, &e))?;
        tracing::info!(listen = %listener.addr, "ACME challenge listener open");
        challenges.set_open(Some(listener.addr.port()));
        Ok(Self {
            listener: Some(listener),
            challenges: Arc::clone(challenges),
        })
    }

    async fn close(mut self) {
        self.challenges.set_open(None);
        if let Some(l) = self.listener.take() {
            tracing::info!(listen = %l.addr, "ACME challenge listener closed");
            l.stop().await;
        } // coverage: ignore always Some here: only `close` (by value) and Drop take it
    }
}

impl Drop for Open {
    fn drop(&mut self) {
        self.challenges.set_open(None);
        if let Some(l) = self.listener.take() {
            tracing::info!(listen = %l.addr, "ACME challenge listener closed (order abandoned)");
            drop(l);
        }
    }
}

/// Why the challenge port can't be opened, in plain words.
pub fn bind_problem(port: u16, e: &std::io::Error) -> Problem {
    match e.kind() {
        std::io::ErrorKind::AddrInUse => Problem::new(
            format!("Port {port} for ACME checks is already used by another program."),
            "Choose another challenge port, or stop the program using it.",
        ),
        std::io::ErrorKind::PermissionDenied => Problem::new(
            format!("FerroSpot isn't allowed to use port {port}."),
            "Ports below 1024 need a change on the host. Use 8081 instead, and forward port \
             80 on your router to it.",
        ),
        _ => Problem::new(
            format!(
                "The ACME challenge port {port} can't be opened ({}).",
                e.kind()
            ),
            "Choose another challenge port, or use the dns-01 challenge.",
        ),
    }
}

/// The running listener. Dropping it closes the port at once; [`stop`]
/// gives open connections a moment to finish first.
///
/// [`stop`]: Listener::stop
#[derive(Debug)]
pub struct Listener {
    pub addr: SocketAddr,
    stop: Option<oneshot::Sender<()>>,
    task: tokio::task::JoinHandle<()>,
}

impl Listener {
    /// Listen on every address (IPv6 and IPv4 where the host has IPv6, else
    /// IPv4 only): the router's port forward decides who reaches it.
    pub async fn start(port: u16, router: Router) -> std::io::Result<Self> {
        let listener = match TcpListener::bind((Ipv6Addr::UNSPECIFIED, port)).await {
            Ok(l) => l,
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::AddrInUse | std::io::ErrorKind::PermissionDenied
                ) =>
            {
                return Err(e);
            }
            Err(_) => TcpListener::bind((Ipv4Addr::UNSPECIFIED, port)).await?, // coverage: ignore hosts without IPv6
        };
        let addr = listener.local_addr()?;
        let (stop, stopped) = oneshot::channel::<()>();
        let task = tokio::spawn(async move {
            let shutdown = async {
                let _ = stopped.await;
            };
            if let Err(e) = axum::serve(listener, router)
                .with_graceful_shutdown(shutdown)
                .await
            {
                tracing::warn!(error = %e, "ACME challenge listener error"); // coverage: ignore axum::serve on a TcpListener doesn't return errors
            }
        });
        Ok(Self {
            addr,
            stop: Some(stop),
            task,
        })
    }

    pub async fn stop(mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        } // coverage: ignore always Some: only `stop` (by value) takes it
        // `Drop` aborts the task if it is still running after the grace.
        let _ = tokio::time::timeout(STOP_GRACE, &mut self.task).await;
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.task.abort();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
    use tower::ServiceExt as _;

    async fn get(router: &Router, method: Method, path: &str) -> (StatusCode, String) {
        let res = router
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(path)
                    .header(header::HOST, "hotspot.example.org")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = res.status();
        let body = http_body_util::BodyExt::collect(res.into_body())
            .await
            .unwrap()
            .to_bytes();
        (status, String::from_utf8_lossy(&body).into_owned())
    }

    #[tokio::test]
    async fn answers_pending_tokens_only() {
        let challenges = Arc::new(Challenges::default());
        challenges.set("tok-EN_1", "tok-EN_1.thumbprint");
        let r = router(Arc::clone(&challenges));
        assert_eq!(
            get(&r, Method::GET, "/.well-known/acme-challenge/tok-EN_1").await,
            (StatusCode::OK, "tok-EN_1.thumbprint".into())
        );
        for (method, path) in [
            (Method::GET, "/.well-known/acme-challenge/unknown"),
            (Method::GET, "/.well-known/acme-challenge/"),
            (Method::GET, "/.well-known/acme-challenge/tok-EN_1/x"),
            (Method::GET, "/.well-known/acme-challenge/tok%2EEN"),
            (Method::POST, "/.well-known/acme-challenge/tok-EN_1"),
            (Method::GET, "/"),
            (Method::GET, "/index.html"),
            (Method::GET, "/api/v1/health"),
            (Method::GET, "/api/v1/config"),
            (Method::PUT, "/api/v1/config"),
            (Method::GET, "/api/v1/https"),
            (Method::GET, "/api/v1/status/stream"),
        ] {
            assert_eq!(
                get(&r, method.clone(), path).await,
                (StatusCode::NOT_FOUND, String::new()),
                "{method} {path}"
            );
        }
        let long = format!("{PREFIX}{}", "a".repeat(257));
        assert_eq!(get(&r, Method::GET, &long).await.0, StatusCode::NOT_FOUND);
        // Answers disappear with the order.
        challenges.clear();
        assert_eq!(
            get(&r, Method::GET, "/.well-known/acme-challenge/tok-EN_1")
                .await
                .0,
            StatusCode::NOT_FOUND
        );
    }

    /// A request over plain TCP; returns the status line and body.
    async fn raw(port: u16, method: &str, path: &str) -> std::io::Result<(String, String)> {
        let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port)).await?;
        s.write_all(
            format!(
                "{method} {path} HTTP/1.1\r\nHost: hotspot.example.org\r\nConnection: close\r\n\r\n"
            )
            .as_bytes(),
        )
        .await?;
        let mut out = String::new();
        s.read_to_string(&mut out).await?;
        let status = out.lines().next().unwrap_or_default().to_owned();
        let body = out
            .split_once("\r\n\r\n")
            .map_or_else(String::new, |(_, b)| b.to_owned());
        Ok((status, body))
    }

    /// Whether the port refuses connections (allowing a moment to close).
    async fn closed(port: u16) -> bool {
        for _ in 0..50 {
            if tokio::net::TcpStream::connect(("127.0.0.1", port))
                .await
                .is_err()
            {
                return true;
                // coverage: ignore-start only when the port closes slowly
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        false
        // coverage: ignore-end
    }

    fn free_port() -> u16 {
        std::net::TcpListener::bind("[::]:0")
            .or_else(|_| std::net::TcpListener::bind("0.0.0.0:0")) // coverage: ignore hosts without IPv6
            .unwrap()
            .local_addr()
            .unwrap()
            .port()
    }

    #[tokio::test]
    async fn open_only_during_the_order_and_closed_after_success() {
        let challenges = Arc::new(Challenges::default());
        challenges.set("tok_1", "tok_1.thumb");
        let port = free_port();
        assert!(closed(port).await, "closed before the order");
        assert_eq!(challenges.open_port(), None);
        let seen = during(port, 1, &challenges, async {
            assert_eq!(challenges.open_port(), Some(port));
            let (status, body) = raw(port, "GET", "/.well-known/acme-challenge/tok_1")
                .await
                .unwrap();
            assert!(status.starts_with("HTTP/1.1 200"), "{status}");
            assert_eq!(body, "tok_1.thumb");
            // Only answers, never the dashboard or its API.
            for (method, path) in [
                ("GET", "/.well-known/acme-challenge/other"),
                ("GET", "/"),
                ("GET", "/api/v1/health"),
                ("GET", "/api/v1/https"),
                ("POST", "/api/v1/https/retry"),
                ("PUT", "/api/v1/config"),
            ] {
                let (status, body) = raw(port, method, path).await.unwrap();
                assert!(
                    status.starts_with("HTTP/1.1 404"),
                    "{method} {path}: {status}"
                );
                assert_eq!(body, "", "{method} {path}");
            }
            Ok(7)
        })
        .await;
        assert_eq!(seen, Ok(7));
        assert_eq!(challenges.open_port(), None);
        assert!(closed(port).await, "closed after success");
    }

    #[tokio::test]
    async fn closed_after_a_failed_or_abandoned_order() {
        let challenges = Arc::new(Challenges::default());
        let port = free_port();
        let failed: Result<(), Problem> = during(port, 1, &challenges, async {
            assert!(!closed_now(port).await, "open while the ACME server checks");
            Err(Problem::new("invalid", ""))
        })
        .await;
        assert_eq!(failed.unwrap_err().message, "invalid");
        assert_eq!(challenges.open_port(), None);
        assert!(closed(port).await, "closed after failure");

        // Timed out (or shut down) mid-order: dropping the future closes it.
        let abandoned = tokio::time::timeout(
            Duration::from_millis(100),
            during(
                port,
                1,
                &challenges,
                std::future::pending::<Result<(), Problem>>(),
            ),
        )
        .await;
        assert!(abandoned.is_err());
        assert_eq!(challenges.open_port(), None);
        assert!(closed(port).await, "closed after an abandoned order");
    }

    async fn closed_now(port: u16) -> bool {
        tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .is_err()
    }

    #[tokio::test]
    async fn port_problems_fail_the_order_with_a_next_step() {
        use std::io::{Error, ErrorKind};
        let challenges = Arc::new(Challenges::default());
        let ran = std::sync::atomic::AtomicBool::new(false);
        // The dashboard's own port.
        let e = during(8080, 8080, &challenges, async {
            // coverage: ignore-start must not run (asserted below)
            ran.store(true, std::sync::atomic::Ordering::Relaxed);
            Ok(())
        })
        // coverage: ignore-end
        .await
        .unwrap_err();
        assert!(e.message.contains("dashboard's own port"), "{e:?}");
        assert!(e.next_step.contains("never to the dashboard"), "{e:?}");
        // A port another program holds, on the wildcard address it wants.
        let busy = std::net::TcpListener::bind("[::]:0")
            .or_else(|_| std::net::TcpListener::bind("0.0.0.0:0")) // coverage: ignore hosts without IPv6
            .unwrap();
        let port = busy.local_addr().unwrap().port();
        let e = during(port, 1, &challenges, async {
            // coverage: ignore-start must not run (asserted below)
            ran.store(true, std::sync::atomic::Ordering::Relaxed);
            Ok(())
        })
        // coverage: ignore-end
        .await
        .unwrap_err();
        assert!(e.message.contains("for ACME checks"), "{e:?}");
        assert!(
            !ran.load(std::sync::atomic::Ordering::Relaxed),
            "no order without a listener"
        );
        assert_eq!(challenges.open_port(), None);
        drop(busy);
        assert!(
            bind_problem(80, &Error::from(ErrorKind::PermissionDenied))
                .next_step
                .contains("forward port 80")
        );
        assert!(
            bind_problem(1, &Error::from(ErrorKind::AddrNotAvailable))
                .message
                .contains("can't be opened")
        );
    }

    #[tokio::test]
    async fn listens_on_every_address_and_stops() {
        let challenges = Arc::new(Challenges::default());
        challenges.set("t", "t.k");
        let l = Listener::start(0, router(challenges)).await.unwrap();
        assert!(l.addr.ip().is_unspecified());
        let port = l.addr.port();
        let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap();
        s.write_all(
            b"GET /.well-known/acme-challenge/t HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n",
        )
        .await
        .unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).await.unwrap();
        assert!(out.starts_with("HTTP/1.1 200"), "{out}");
        assert!(out.ends_with("t.k"), "{out}");
        // A second listener on the same port is refused, not silently moved.
        let e = Listener::start(port, Router::new()).await.unwrap_err();
        assert_eq!(e.kind(), std::io::ErrorKind::AddrInUse);
        l.stop().await;
        assert!(
            tokio::net::TcpStream::connect(("127.0.0.1", port))
                .await
                .is_err()
        );
    }
}
