//! `ferrospot --health-check` (#190): the container's health check, run by
//! Podman inside the container (`HealthCmd=` in `deploy/ferrospot.container`).
//! It asks the running server's `/api/v1/health` on loopback and is healthy
//! when the server answers `ok` and, with a serial modem and the embedded
//! broker configured, MMDVM-Host has the modem open. The quadlet's
//! `Notify=healthy` holds the unit's start until then, so `podman
//! auto-update` rolls back an image whose container starts but doesn't work.
//!
//! It asks again every second for at most [`WAIT`], so the check Podman
//! runs as the container starts passes as soon as the server and the modem
//! are up instead of one health interval later.
//!
//! Exit codes: 0 healthy, 1 not (what is wrong goes to stdout, which Podman
//! keeps in the container's health log).

use std::io::Write;
use std::net::SocketAddr;
use std::time::{Duration, Instant};

use crate::waitidle;

/// How long one check keeps asking. Below Podman's 30 s `HealthTimeout`
/// default, which would kill the check.
pub const WAIT: Duration = Duration::from_secs(20);
/// How often it asks within one check.
const POLL: Duration = Duration::from_secs(1);

/// What `/api/v1/health` says, or why it isn't healthy.
fn verdict(answer: &[u8]) -> Result<&'static str, String> {
    let json = waitidle::json_answer(answer)?;
    if json.get("status").and_then(serde_json::Value::as_str) != Some("ok") {
        return Err("the health answer isn't \"ok\"".to_owned());
    }
    match json.get("modem_open") {
        // No serial modem, an external broker, or this caller isn't told.
        None => Ok("healthy"),
        Some(serde_json::Value::Bool(true)) => Ok("healthy, the modem is open"),
        Some(serde_json::Value::Bool(false)) => {
            Err("MMDVM-Host reports the modem closed".to_owned())
        }
        Some(_) => Err("MMDVM-Host hasn't opened the modem (yet)".to_owned()),
    }
}

/// Check the server on `listen`, telling `out` the result; the exit code.
pub fn run(listen: SocketAddr, out: &mut impl Write) -> i32 {
    run_with(listen, WAIT, POLL, out)
}

fn run_with(listen: SocketAddr, max: Duration, poll: Duration, out: &mut impl Write) -> i32 {
    let addr = waitidle::target(listen);
    let deadline = Instant::now() + max;
    loop {
        let result = waitidle::get_health(addr)
            .map_err(|e| format!("FerroSpot on {addr} doesn't answer ({e})"))
            .and_then(|answer| verdict(&answer));
        let now = Instant::now();
        match result {
            Ok(good) => {
                let _ = writeln!(out, "{good}");
                return 0;
            }
            Err(bad) if now >= deadline => {
                let _ = writeln!(out, "unhealthy: {bad}");
                return 1;
            }
            Err(_) => std::thread::sleep(poll.min(deadline - now)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read as _;
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    fn ok(body: &str) -> String {
        format!("HTTP/1.1 200 OK\r\ncontent-length: 1\r\n\r\n{body}")
    }

    #[test]
    fn verdicts() {
        let v = |body: &str| verdict(ok(body).as_bytes());
        assert_eq!(v(r#"{"status":"ok"}"#), Ok("healthy"));
        assert_eq!(
            v(r#"{"status":"ok","modem_open":true}"#),
            Ok("healthy, the modem is open")
        );
        assert_eq!(
            v(r#"{"status":"ok","modem_open":false}"#),
            Err("MMDVM-Host reports the modem closed".to_owned())
        );
        assert_eq!(
            v(r#"{"status":"ok","modem_open":null}"#),
            Err("MMDVM-Host hasn't opened the modem (yet)".to_owned())
        );
        assert!(v(r#"{"status":"starting"}"#).is_err());
        assert!(v("nope").is_err());
        assert!(verdict(b"HTTP/1.1 503 Service Unavailable\r\n\r\n{}").is_err());
    }

    /// A server that answers each request with the next body of `bodies`
    /// (the last one again when they run out), counting the requests.
    fn serve(bodies: Vec<&'static str>) -> (SocketAddr, Arc<Mutex<usize>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let count = Arc::new(Mutex::new(0));
        let seen = Arc::clone(&count);
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf).unwrap();
                let mut c = seen.lock().unwrap();
                let body = bodies[(*c).min(bodies.len() - 1)];
                *c += 1;
                let answer = format!(
                    "HTTP/1.1 200 OK\r\ncontent-length: {}\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(answer.as_bytes()).unwrap();
            }
        });
        (addr, count)
    }

    fn run_on(addr: SocketAddr, max: Duration) -> (i32, String) {
        let mut out = Vec::new();
        let rc = run_with(addr, max, Duration::from_millis(5), &mut out);
        (rc, String::from_utf8(out).unwrap())
    }

    #[test]
    fn a_modem_that_opens_within_the_wait_is_healthy() {
        let waiting = r#"{"status":"ok","modem_open":null}"#;
        let open = r#"{"status":"ok","modem_open":true}"#;
        let (addr, count) = serve(vec![waiting, waiting, open]);
        assert_eq!(
            run_on(addr, Duration::from_secs(10)),
            (0, "healthy, the modem is open\n".to_owned())
        );
        assert_eq!(*count.lock().unwrap(), 3);
    }

    #[test]
    fn a_modem_that_stays_closed_is_unhealthy() {
        let (addr, _) = serve(vec![r#"{"status":"ok","modem_open":false}"#]);
        let start = Instant::now();
        let (rc, out) = run_on(addr, Duration::from_millis(50));
        assert_eq!(rc, 1);
        assert!(start.elapsed() >= Duration::from_millis(50));
        assert_eq!(out, "unhealthy: MMDVM-Host reports the modem closed\n");
    }

    #[test]
    fn a_server_that_doesnt_answer_is_unhealthy() {
        let free = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap();
        let (rc, out) = run_on(free, Duration::from_millis(20));
        assert_eq!(rc, 1);
        assert!(
            out.starts_with("unhealthy: FerroSpot on 127.0.0.1:"),
            "{out}"
        );
        assert!(out.contains("doesn't answer"), "{out}");
    }
}
