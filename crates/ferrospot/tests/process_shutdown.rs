#![allow(clippy::unwrap_used)] // test helpers outside #[test]

//! End to end, running the `ferrospot` binary (issue #104): SIGTERM ends open
//! status streams so the server exits cleanly instead of hanging, and the
//! warnings `main` logs about the listen address. SIGINT and SIGTERM shut it
//! down cleanly from the "ferrospot starting" line on (#153).
//!
//! Each server listens on port 0 and reports the port the OS chose in its
//! "ferrospot starting" log line, so tests never race for a free port.
#![cfg(unix)]

use std::io::{BufRead as _, BufReader, Read as _, Write as _};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

use rustix::process::{Pid, Signal, kill_process};

/// Upper bound for each step; a passing run takes milliseconds.
const TIMEOUT: Duration = Duration::from_secs(20);

struct Server {
    child: Child,
    lines: Receiver<String>,
    log: Vec<String>,
    dir: PathBuf,
}

/// A fresh, empty temporary directory for one server's files.
fn temp_dir(tag: &str) -> PathBuf {
    temp_dir_in(&std::env::temp_dir(), tag)
}

/// [`temp_dir`] in memory where Linux has `/dev/shm`, so the server's check
/// that rendered files (which hold passwords) stay off disk passes there.
/// Other systems have no `/proc/self/mounts` and skip that check.
fn memory_dir(tag: &str) -> PathBuf {
    let shm = Path::new("/dev/shm");
    if cfg!(target_os = "linux") && shm.is_dir() {
        temp_dir_in(shm, tag)
    } else {
        temp_dir(tag)
    }
}

fn temp_dir_in(base: &Path, tag: &str) -> PathBuf {
    let dir = base.join(format!("fsp-e2e-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// The server's command line, with every path inside `dir`.
fn command(dir: &Path, listen: &str, allowed_hosts: &str) -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_ferrospot"));
    cmd.arg("--listen")
        .arg(listen)
        .arg("--allowed-hosts")
        .arg(allowed_hosts)
        // No config file unless the test writes one: without one, startup
        // renders nothing and restarts nothing.
        .arg("--config")
        .arg(dir.join("ferrospot.toml"))
        .arg("--rendered-dir")
        .arg(dir.join("rendered"))
        .arg("--mqtt-internal-pass")
        .arg(dir.join("mqtt-internal.pass"))
        .arg("--service-dir")
        .arg(dir.join("service"))
        .arg("--accounts")
        .arg(dir.join("accounts.json"))
        .env("RUST_LOG", "info")
        .env("NO_COLOR", "1")
        .env_remove("FSP_ALLOW_UNAUTHENTICATED_NETWORK")
        .stdin(Stdio::null());
    // Without the override the server refuses a non-loopback address (#81);
    // the refusal itself is tested in `listen_policy.rs`.
    if listen
        .parse::<SocketAddr>()
        .is_ok_and(|addr| !addr.ip().is_loopback())
    {
        cmd.arg("--allow-unauthenticated-network");
    }
    cmd
}

impl Server {
    fn start(tag: &str, listen: &str, allowed_hosts: &str) -> Self {
        Self::spawn(temp_dir(tag), listen, allowed_hosts)
    }

    /// A server on loopback that starts with `config` on disk, and the
    /// broker password it renders with.
    fn start_with_config(tag: &str, config: &str) -> Self {
        let dir = memory_dir(tag);
        std::fs::write(dir.join("ferrospot.toml"), config).unwrap();
        std::fs::write(dir.join("mqtt-internal.pass"), "internal-pw\n").unwrap();
        Self::spawn(dir, "127.0.0.1:0", "")
    }

    fn spawn(dir: PathBuf, listen: &str, allowed_hosts: &str) -> Self {
        let mut child = command(&dir, listen, allowed_hosts)
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();
        let stdout = child.stdout.take().unwrap();
        let (tx, lines) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        Self {
            child,
            lines,
            log: Vec::new(),
            dir,
        }
    }

    /// Wait for the next log line containing `needle` and return it.
    fn wait_for_line(&mut self, needle: &str) -> String {
        let deadline = Instant::now() + TIMEOUT;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            match self.lines.recv_timeout(left) {
                Ok(line) => {
                    self.log.push(line.clone());
                    if line.contains(needle) {
                        return line;
                    }
                }
                Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => {
                    panic!("no log line with {needle:?}; log so far: {:#?}", self.log)
                }
            }
        }
    }

    /// The address the server bound, from its startup log line.
    fn bound_addr(&mut self) -> SocketAddr {
        let line = self.wait_for_line("ferrospot starting");
        let addr = line
            .split_whitespace()
            .find_map(|field| field.strip_prefix("listen="))
            .unwrap_or_else(|| panic!("no listen= in {line:?}"));
        addr.parse().unwrap()
    }

    fn sigterm(&self) {
        self.signal(Signal::TERM);
    }

    /// Signal the server from this process: no `kill` binary needed (a bare
    /// toolchain image has no procps).
    fn signal(&self, signal: Signal) {
        kill_process(Pid::from_child(&self.child), signal)
            .unwrap_or_else(|e| panic!("sending {signal:?}: {e}"));
    }

    fn wait_for_exit(&mut self) -> ExitStatus {
        let deadline = Instant::now() + TIMEOUT;
        loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                return status;
            }
            assert!(
                Instant::now() < deadline,
                "server still running {TIMEOUT:?} after SIGTERM; log: {:#?}",
                self.log
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Connect to `port` on loopback with an HTTP/1.1 request naming it as Host.
fn request(port: u16, path: &str, cookie: &str) -> TcpStream {
    let mut conn = TcpStream::connect(("127.0.0.1", port)).unwrap();
    conn.set_read_timeout(Some(TIMEOUT)).unwrap();
    write!(
        conn,
        "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept: text/event-stream\r\nCookie: {cookie}\r\n\r\n"
    )
    .unwrap();
    conn
}

/// First-run setup as the web UI does it (#10): the setup code from the log,
/// then `POST /api/v1/auth/setup`. Returns the session cookie.
fn create_admin(server: &mut Server, port: u16) -> String {
    let line = server.wait_for_line("Setup code: ");
    let code = line
        .split("Setup code: ")
        .nth(1)
        .and_then(|rest| rest.split_whitespace().next())
        .unwrap_or_else(|| panic!("no code in {line:?}"))
        .to_owned();
    let body = format!(
        r#"{{"setup_code":"{code}","username":"admin","password":"a long test password"}}"#
    );
    let mut conn = TcpStream::connect(("127.0.0.1", port)).unwrap();
    conn.set_read_timeout(Some(TIMEOUT)).unwrap();
    write!(
        conn,
        "POST /api/v1/auth/setup HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
    .unwrap();
    let mut reply = String::new();
    conn.read_to_string(&mut reply).unwrap();
    assert!(reply.starts_with("HTTP/1.1 201 "), "{reply}");
    reply
        .lines()
        .find_map(|l| l.strip_prefix("set-cookie: "))
        .and_then(|c| c.split(';').next())
        .unwrap_or_else(|| panic!("no cookie in {reply}"))
        .to_owned()
}

/// Read from `conn` until the bytes so far contain `needle`.
fn read_until(conn: &mut TcpStream, received: &mut Vec<u8>, needle: &str) {
    let mut buf = [0_u8; 4096];
    while !String::from_utf8_lossy(received).contains(needle) {
        let n = conn
            .read(&mut buf)
            .unwrap_or_else(|e| panic!("waiting for {needle:?}: {e}"));
        assert_ne!(
            n,
            0,
            "connection closed before {needle:?}: {}",
            String::from_utf8_lossy(received)
        );
        received.extend_from_slice(&buf[..n]);
    }
}

#[test]
fn sigterm_ends_open_status_streams_and_the_server_exits_cleanly() {
    let mut server = Server::start("sigterm", "127.0.0.1:0", "");
    let addr = server.bound_addr();
    assert_ne!(addr.port(), 0);

    // Signed out, the stream needs a login.
    let mut denied = request(addr.port(), "/api/v1/status/stream", "x=1");
    let mut received = Vec::new();
    read_until(&mut denied, &mut received, "Sign in first.");
    assert!(
        String::from_utf8_lossy(&received).starts_with("HTTP/1.1 401 "),
        "{}",
        String::from_utf8_lossy(&received)
    );
    let cookie = create_admin(&mut server, addr.port());

    // Two open streams, as from two browser tabs.
    let mut streams: Vec<(TcpStream, Vec<u8>)> = (0..2)
        .map(|_| {
            (
                request(addr.port(), "/api/v1/status/stream", &cookie),
                Vec::new(),
            )
        })
        .collect();
    for (conn, received) in &mut streams {
        read_until(conn, received, "event: status\ndata: ");
        let head = String::from_utf8_lossy(received).to_ascii_lowercase();
        // The loopback Host on the bound port passed the Host check.
        assert!(head.starts_with("http/1.1 200 "), "{head}");
        assert!(head.contains("content-type: text/event-stream"), "{head}");
        assert!(head.contains("transfer-encoding: chunked"), "{head}");
    }

    server.sigterm();

    for (conn, received) in &mut streams {
        // The server ends each stream with the last chunk and then closes
        // the connection: read_to_end returns instead of timing out.
        conn.read_to_end(received)
            .expect("the stream must end after SIGTERM");
        let text = String::from_utf8_lossy(received);
        assert!(text.ends_with("\r\n0\r\n\r\n"), "not a clean end: {text:?}");
    }
    let status = server.wait_for_exit();
    assert!(
        status.success(),
        "exit status {status}; log: {:#?}",
        server.log
    );
    server.wait_for_line("shutting down");
}

/// Also stops on Ctrl-C (SIGINT), as when run in a terminal.
#[test]
fn star_in_allowed_hosts_is_logged_as_disabling_the_host_check() {
    let mut server = Server::start("star", "127.0.0.1:0", "*");
    let addr = server.bound_addr();
    server.wait_for_line("FSP_ALLOWED_HOSTS=*: Host header check disabled");
    // The server answers with the check off...
    let mut conn = request(addr.port(), "/api/v1/health", "x=1");
    read_until(&mut conn, &mut Vec::new(), "\"status\":\"ok\"");
    drop(conn);
    // ...and a SIGINT right after that answer shuts it down cleanly (#153:
    // once the answer raced the late handlers and the signal killed it).
    server.signal(Signal::INT);
    let status = server.wait_for_exit();
    assert!(
        status.success(),
        "exit status {status}; log: {:#?}",
        server.log
    );
    server.wait_for_line("shutting down");
}

/// The handlers are installed before the "ferrospot starting" line (#153):
/// a signal sent the moment that line appears, before any request, still
/// shuts the server down cleanly instead of killing it.
fn signal_right_after_startup_exits_cleanly(tag: &str, signal: Signal) {
    let mut server = Server::start(tag, "127.0.0.1:0", "");
    server.bound_addr();
    server.signal(signal);
    let status = server.wait_for_exit();
    assert!(
        status.success(),
        "exit status {status} after {signal:?}; log: {:#?}",
        server.log
    );
    server.wait_for_line("shutting down");
}

#[test]
fn sigterm_right_after_the_starting_line_shuts_down_cleanly() {
    signal_right_after_startup_exits_cleanly("early-term", Signal::TERM);
}

#[test]
fn sigint_right_after_the_starting_line_shuts_down_cleanly() {
    signal_right_after_startup_exits_cleanly("early-int", Signal::INT);
}

#[test]
fn a_listen_address_in_use_is_a_startup_error() {
    // Held for the whole test, so the port cannot be taken by anyone else.
    let taken = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = taken.local_addr().unwrap().to_string();
    let dir = temp_dir("in-use");
    let out = command(&dir, &addr, "").output().unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    assert!(!out.status.success(), "started on a port in use");
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(stderr.contains(&format!("binding {addr}")), "{stderr}");
}

/// Linux only: on macOS, listening on all interfaces makes the application
/// firewall ask the developer whether to allow the test binary.
#[cfg(target_os = "linux")]
#[test]
fn listening_on_all_interfaces_warns_and_still_accepts_loopback_on_the_bound_port() {
    let mut server = Server::start("wildcard", "0.0.0.0:0", "");
    // The override's warning comes before the bind, so read it first.
    server.wait_for_line("FSP_ALLOW_UNAUTHENTICATED_NETWORK is set");
    let addr = server.bound_addr();
    assert!(addr.ip().is_unspecified(), "{addr}");
    server.wait_for_line("listening on all interfaces but FSP_ALLOWED_HOSTS is empty");

    let mut conn = request(addr.port(), "/api/v1/health", "x=1");
    let mut received = Vec::new();
    read_until(&mut conn, &mut received, "\"status\":\"ok\"");
    let head = String::from_utf8_lossy(&received).to_ascii_lowercase();
    assert!(head.starts_with("http/1.1 200 "), "{head}");
    drop(conn);

    server.sigterm();
    let status = server.wait_for_exit();
    assert!(
        status.success(),
        "exit status {status}; log: {:#?}",
        server.log
    );
}

/// An existing config whose enabled DMR network has no password, which a
/// newer image refuses (#457, decision 91): startup renders it with that
/// network switched off, so `DMRGateway` doesn't abort and the other modes
/// keep working (NFR-12), and logs that at ERROR without the password. The
/// server comes up, and the config status (the dashboard's config card and
/// Settings) names the password and where it comes from.
#[test]
fn a_dmr_network_without_a_password_keeps_the_server_up_and_reports_it() {
    let config = include_str!("../../../examples/ferrospot.toml").replacen(
        "\n[ysf]\n",
        "\n[[dmr.networks]]\nname = \"BM\"\naddress = \"3102.master.brandmeister.network\"\n\n[ysf]\n",
        1,
    );
    let mut server = Server::start_with_config("dmr-no-password", &config);
    let line = server.wait_for_line("has no password");
    assert!(line.contains("ERROR"), "{line}");
    assert!(
        line.contains("DMR network \"BM\" has no password; rendered switched off until one is set"),
        "{line}"
    );
    server.wait_for_line("reconciled rendered files");
    let addr = server.bound_addr();
    let ini = std::fs::read_to_string(server.dir.join("rendered/DMRGateway.ini"))
        .expect("DMRGateway.ini is rendered");
    assert!(
        ini.contains("[DMR Network 1]\nEnabled=0\nName=BM\n"),
        "{ini}"
    );
    assert!(
        server.dir.join("rendered/YSFGateway.ini").exists(),
        "YSF still renders"
    );
    let cookie = create_admin(&mut server, addr.port());

    let mut conn = TcpStream::connect(("127.0.0.1", addr.port())).expect("connect");
    conn.set_read_timeout(Some(TIMEOUT)).expect("a timeout");
    write!(
        conn,
        "GET /api/v1/config/status HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nCookie: {cookie}\r\nConnection: close\r\n\r\n",
        addr.port()
    )
    .expect("a request");
    let mut reply = String::new();
    conn.read_to_string(&mut reply).expect("a reply");
    assert!(reply.starts_with("HTTP/1.1 200 "), "{reply}");
    for part in [
        "\"valid\":false",
        "\"path\":\"dmr.networks[0].password\"",
        "BM: enter your Hotspot Security password from BrandMeister SelfCare.",
    ] {
        assert!(reply.contains(part), "{part} not in {reply}");
    }

    server.sigterm();
    let status = server.wait_for_exit();
    assert!(
        status.success(),
        "exit status {status}; log: {:#?}",
        server.log
    );
}
