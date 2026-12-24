//! `ferrospot --wait-idle <SECONDS>` (#179): wait until no call is on air,
//! for a check on the host before it restarts the container, such as the
//! podman auto-update drop-in in `deploy/`. Run inside the container
//! (`podman exec ferrospot ferrospot --wait-idle 600`), it asks the running
//! server's `/api/v1/health` for `busy` every 0.5 s.
//!
//! Exit codes: 0 when nothing is busy, or when it can't tell (the server
//! doesn't answer, or doesn't report calls to this caller), so a broken
//! container still gets its update; [`EX_TEMPFAIL`] when a call is still
//! on air at the end of the wait.

use std::io::{Read as _, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream};
use std::time::{Duration, Instant};

/// A call is still on air (`EX_TEMPFAIL` from sysexits.h): try later.
pub const EX_TEMPFAIL: i32 = 75;
/// How often it asks.
const POLL: Duration = Duration::from_millis(500);
/// Per request: connect, send, read.
const TIMEOUT: Duration = Duration::from_secs(5);
/// A health answer is a few dozen bytes.
const MAX_ANSWER: u64 = 16 * 1024;

/// Where to ask: the listen address, with an unspecified IP (all
/// interfaces) replaced by loopback, which `/api/v1/health` answers with
/// `busy` whatever the anonymous view.
pub fn target(listen: SocketAddr) -> SocketAddr {
    let ip = match listen.ip() {
        IpAddr::V4(ip) if ip.is_unspecified() => IpAddr::V4(Ipv4Addr::LOCALHOST),
        IpAddr::V6(ip) if ip.is_unspecified() => IpAddr::V6(Ipv6Addr::LOCALHOST),
        ip => ip,
    };
    SocketAddr::new(ip, listen.port())
}

/// What one look found.
#[derive(Debug, PartialEq, Eq)]
enum Look {
    Busy(Vec<String>),
    /// The answer has no `busy`: this caller isn't told.
    NotReported,
}

fn look(addr: SocketAddr) -> Result<Look, String> {
    parse(&get_health(addr).map_err(|e| e.to_string())?)
}

/// The raw answer to `GET /api/v1/health` (also `crate::healthcheck`).
pub fn get_health(addr: SocketAddr) -> std::io::Result<Vec<u8>> {
    let mut stream = TcpStream::connect_timeout(&addr, TIMEOUT)?;
    stream.set_read_timeout(Some(TIMEOUT))?;
    stream.set_write_timeout(Some(TIMEOUT))?;
    let request = format!(
        "GET /api/v1/health HTTP/1.1\r\nHost: {addr}\r\nAccept: application/json\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(request.as_bytes())?;
    let mut answer = Vec::new();
    stream.take(MAX_ANSWER).read_to_end(&mut answer)?;
    Ok(answer)
}

/// The JSON body of a raw HTTP answer, which must be a 200 (also
/// `crate::healthcheck`).
pub fn json_answer(answer: &[u8]) -> Result<serde_json::Value, String> {
    let text = String::from_utf8_lossy(answer);
    let (head, body) = text
        .split_once("\r\n\r\n")
        .ok_or_else(|| "an incomplete answer".to_owned())?;
    let status = head.lines().next().unwrap_or_default();
    if status.split_whitespace().nth(1) != Some("200") {
        return Err(format!("the answer {status:?}"));
    }
    serde_json::from_str(body).map_err(|_| "an answer that isn't JSON".to_owned())
}

/// The `busy` modes in a raw HTTP answer to `GET /api/v1/health`.
fn parse(answer: &[u8]) -> Result<Look, String> {
    let json = json_answer(answer)?;
    match json.get("busy").and_then(serde_json::Value::as_array) {
        None => Ok(Look::NotReported),
        Some(modes) => Ok(Look::Busy(
            modes
                .iter()
                .filter_map(|m| m.as_str().map(str::to_owned))
                .collect(),
        )),
    }
}

/// Wait at most `max` for no call on air at the server on `listen`,
/// telling `out` what it does; the exit code.
pub fn run(listen: SocketAddr, max: Duration, out: &mut impl Write) -> i32 {
    run_with(listen, max, POLL, out)
}

fn run_with(listen: SocketAddr, max: Duration, poll: Duration, out: &mut impl Write) -> i32 {
    let addr = target(listen);
    let deadline = Instant::now() + max;
    let mut said = false;
    loop {
        let busy = match look(addr) {
            Ok(Look::Busy(busy)) => busy,
            Ok(Look::NotReported) => {
                let _ = writeln!(
                    out,
                    "FerroSpot on {addr} doesn't report calls to this caller (anonymous view is off and the address isn't loopback); not waiting"
                );
                return 0;
            }
            Err(e) => {
                let _ = writeln!(out, "FerroSpot on {addr} doesn't answer ({e}); not waiting");
                return 0;
            }
        };
        if busy.is_empty() {
            if said {
                let _ = writeln!(out, "the call ended");
            }
            return 0;
        }
        let now = Instant::now();
        if now >= deadline {
            let _ = writeln!(
                out,
                "still a call in progress on {} after {} s; try again later",
                busy.join(" and "),
                max.as_secs()
            );
            return EX_TEMPFAIL;
        }
        if !said {
            let _ = writeln!(
                out,
                "a call is in progress on {}; waiting for it to end (at most {} s)",
                busy.join(" and "),
                max.as_secs()
            );
            said = true;
        }
        std::thread::sleep(poll.min(deadline - now));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    #[test]
    fn all_interfaces_are_asked_on_loopback() {
        let t = |s: &str| target(s.parse().unwrap()).to_string();
        assert_eq!(t("0.0.0.0:8080"), "127.0.0.1:8080");
        assert_eq!(t("[::]:8080"), "[::1]:8080");
        assert_eq!(t("127.0.0.1:9000"), "127.0.0.1:9000");
        assert_eq!(t("192.168.1.50:8080"), "192.168.1.50:8080");
    }

    #[test]
    fn answers_are_read_strictly() {
        let ok = |body: &str| format!("HTTP/1.1 200 OK\r\ncontent-length: 1\r\n\r\n{body}");
        assert_eq!(
            parse(ok(r#"{"status":"ok","busy":["DMR",1]}"#).as_bytes()),
            Ok(Look::Busy(vec!["DMR".into()]))
        );
        assert_eq!(
            parse(ok(r#"{"status":"ok"}"#).as_bytes()),
            Ok(Look::NotReported)
        );
        assert!(parse(ok("nope").as_bytes()).is_err());
        assert!(parse(b"HTTP/1.1 403 Forbidden\r\n\r\n{}").is_err());
        assert!(parse(b"HTTP/1.1 200 OK\r\n").is_err());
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
                let n = stream.read(&mut buf).unwrap();
                let head = String::from_utf8_lossy(&buf[..n]);
                assert!(
                    head.starts_with("GET /api/v1/health HTTP/1.1\r\n"),
                    "{head}"
                );
                let mut c = seen.lock().unwrap();
                let body = bodies[(*c).min(bodies.len() - 1)];
                *c += 1;
                let answer = format!(
                    "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n{body}",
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
    fn idle_returns_at_once() {
        let (addr, count) = serve(vec![r#"{"status":"ok","busy":[]}"#]);
        assert_eq!(run_on(addr, Duration::from_secs(60)), (0, String::new()));
        assert_eq!(*count.lock().unwrap(), 1);
    }

    #[test]
    fn a_call_in_progress_delays_until_it_ends() {
        let busy = r#"{"status":"ok","busy":["DMR"]}"#;
        let (addr, count) = serve(vec![busy, busy, busy, r#"{"status":"ok","busy":[]}"#]);
        let (rc, out) = run_on(addr, Duration::from_secs(60));
        assert_eq!(rc, 0);
        assert_eq!(
            out,
            "a call is in progress on DMR; waiting for it to end (at most 60 s)\nthe call ended\n"
        );
        assert_eq!(*count.lock().unwrap(), 4);
    }

    #[test]
    fn the_maximum_wait_applies() {
        let (addr, _) = serve(vec![r#"{"status":"ok","busy":["DMR","YSF"]}"#]);
        let start = Instant::now();
        let (rc, out) = run_on(addr, Duration::from_millis(60));
        assert_eq!(rc, EX_TEMPFAIL);
        assert!(start.elapsed() >= Duration::from_millis(60));
        assert!(
            out.ends_with("still a call in progress on DMR and YSF after 0 s; try again later\n"),
            "{out}"
        );
    }

    #[test]
    fn a_server_that_cant_tell_doesnt_hold_the_update() {
        let (addr, _) = serve(vec![r#"{"status":"ok"}"#]);
        let (rc, out) = run_on(addr, Duration::from_secs(60));
        assert_eq!(rc, 0);
        assert!(out.contains("doesn't report calls"), "{out}");
        // Nothing listening.
        let free = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap();
        let (rc, out) = run_on(free, Duration::from_secs(60));
        assert_eq!(rc, 0);
        assert!(out.contains("doesn't answer"), "{out}");
    }
}
