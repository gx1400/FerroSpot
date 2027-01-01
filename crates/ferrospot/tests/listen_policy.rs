//! Runs the real binary, so the environment variables go through the same
//! parsing as in the container, and no test changes this process's environment.
#![allow(clippy::unwrap_used)] // clippy.toml exempts only #[test] functions, not their helpers

use std::io::{BufRead as _, BufReader, Read as _};
use std::path::PathBuf;
use std::process::{Command, Stdio};

#[path = "../src/test_ports.rs"]
mod test_ports;
use test_ports::free_port;

const ALLOW: &str = "FSP_ALLOW_UNAUTHENTICATED_NETWORK";
/// Counts as a network address for the check, but only this machine can reach
/// it, so the tests never open a port to the network.
const NETWORK: &str = "[::ffff:127.0.0.1]:0";

fn server(tag: &str, listen: &str) -> (Command, PathBuf) {
    let root = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(format!("listen-{tag}"));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(
        root.join("ferrospot.toml"),
        include_str!("../../../examples/ferrospot.toml"),
    )
    .unwrap();
    std::fs::write(root.join("pass"), "pw\n").unwrap();
    let rendered = root.join("rendered");
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_ferrospot"));
    cmd.env_clear()
        .env("FSP_LISTEN", listen)
        .env("FSP_CONFIG", root.join("ferrospot.toml"))
        .env("FSP_RENDERED_DIR", &rendered)
        .env("FSP_MQTT_INTERNAL_PASS", root.join("pass"))
        .env("FSP_SERVICE_DIR", root.join("service"))
        .env("FSP_ACCOUNTS", root.join("accounts.json"))
        .env("FSP_RADIO_ID_FILE", root.join("radio-id"))
        // Nothing listens here, so the status feed finds no broker.
        .env("FSP_MQTT_PORT", "1")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // `env_clear` would also drop the coverage run's profile path, and the
    // server's lines would then count as untested (`cargo llvm-cov`).
    if let Some(profile) = std::env::var_os("LLVM_PROFILE_FILE") {
        cmd.env("LLVM_PROFILE_FILE", profile);
    }
    (cmd, rendered)
}

/// `EX_CONFIG`: the s6 `finish` script keeps the service down on this code.
const REFUSED: i32 = 78;

/// Run until the server exits by itself or logs that it is listening. Returns
/// whether it started, its exit code if it exited by itself, and everything
/// it printed.
fn run(cmd: Command) -> (bool, Option<i32>, String) {
    run_until(cmd, "ferrospot starting")
}

/// [`run`], waiting for a line containing `needle` instead.
fn run_until(mut cmd: Command, needle: &str) -> (bool, Option<i32>, String) {
    let mut child = cmd.spawn().unwrap();
    let mut output = String::new();
    let mut started = false;
    for line in BufReader::new(child.stdout.take().unwrap()).lines() {
        let line = line.unwrap();
        output.push_str(&line);
        output.push('\n');
        if line.contains(needle) {
            started = true;
            break;
        }
    }
    if started {
        // SIGTERM, not SIGKILL: the server shuts down cleanly, so a coverage
        // run still writes its profile for the lines that ran.
        let pid = rustix::process::Pid::from_child(&child);
        rustix::process::kill_process(pid, rustix::process::Signal::TERM).unwrap();
    }
    let status = child.wait().unwrap();
    // A started server exits 0 on SIGTERM; one that stopped by itself didn't.
    assert_eq!(status.success(), started, "{status}");
    let mut stderr = child.stderr.take().unwrap();
    stderr.read_to_string(&mut output).unwrap();
    let code = if started { None } else { status.code() };
    (started, code, output)
}

#[test]
fn refuses_a_network_address_before_rendering_anything() {
    for (tag, value) in [
        ("unset", None),
        ("zero", Some("0")),
        ("false", Some("false")),
    ] {
        let (mut cmd, rendered) = server(tag, NETWORK);
        if let Some(value) = value {
            cmd.env(ALLOW, value);
        }
        let (started, code, output) = run(cmd);
        assert!(!started, "{tag}: {output}");
        assert_eq!(code, Some(REFUSED), "{tag}: {output}");
        assert_eq!(
            output.matches("refusing to listen").count(),
            1,
            "{tag}: logged more than once: {output}"
        );
        for part in [
            "refusing to listen",
            "FSP_ALLOW_UNAUTHENTICATED_NETWORK=1",
            "--allow-unauthenticated-network",
            "no admin account exists yet",
            "setup code",
        ] {
            assert!(output.contains(part), "{tag}: no {part:?} in {output}");
        }
        assert!(!rendered.exists(), "{tag}: rendered before refusing");
    }
}

#[test]
fn the_override_allows_it_with_a_warning() {
    for (tag, value) in [("one", "1"), ("true", "true")] {
        let (mut cmd, _) = server(tag, NETWORK);
        cmd.env(ALLOW, value);
        let (started, _, output) = run(cmd);
        assert!(started, "{tag}: {output}");
        assert!(output.contains("WARN"), "{tag}: {output}");
        assert!(output.contains(ALLOW), "{tag}: {output}");
    }
    let (mut cmd, _) = server("flag", NETWORK);
    cmd.arg("--allow-unauthenticated-network");
    let (started, _, output) = run(cmd);
    assert!(started, "{output}");
}

#[test]
fn an_unclear_override_stops_the_server_with_an_error() {
    for (tag, value) in [("garbage", "maybe"), ("empty", "")] {
        let (mut cmd, _) = server(tag, NETWORK);
        cmd.env(ALLOW, value);
        let (started, code, output) = run(cmd);
        assert!(!started, "{tag}: {output}");
        // A usage error from clap, not the refusal.
        assert_ne!(code, Some(REFUSED), "{tag}: {output}");
        assert!(
            output.contains("--allow-unauthenticated-network"),
            "{tag}: {output}"
        );
    }
}

#[test]
fn loopback_needs_no_override() {
    let (cmd, _) = server("loopback", "127.0.0.1:0");
    let (started, _, output) = run(cmd);
    assert!(started, "{output}");
    assert!(!output.contains(ALLOW), "{output}");
}

/// An account file with an admin, as first-run setup leaves it (#10).
fn with_admin(cmd: &Command) {
    let accounts = cmd
        .get_envs()
        .find(|(k, _)| *k == "FSP_ACCOUNTS")
        .and_then(|(_, v)| v)
        .map(PathBuf::from)
        .unwrap();
    std::fs::write(
        accounts,
        r#"{"version":1,"accounts":[{"username":"admin","role":"admin","password_hash":"$argon2id$v=19$m=64,t=1,p=1$c2FsdHNhbHQ$aGFzaGhhc2g","created_at":0}]}"#,
    )
    .unwrap();
}

#[test]
fn once_an_admin_exists_no_override_is_needed() {
    // #81 after #10: login protects every address (decision 41).
    let (cmd, _) = server("admin", NETWORK);
    with_admin(&cmd);
    let (started, _, output) = run(cmd);
    assert!(started, "{output}");
    assert!(!output.contains(ALLOW), "{output}");
    assert!(!output.contains("Setup code"), "{output}");

    // The override still works, and says it can go.
    let (mut cmd, _) = server("admin-override", NETWORK);
    with_admin(&cmd);
    cmd.env(ALLOW, "1");
    let (started, _, output) = run(cmd);
    assert!(started, "{output}");
    assert!(output.contains("is no longer needed"), "{output}");
}

#[test]
fn without_an_admin_the_server_prints_a_setup_code() {
    let (cmd, _) = server("setup-code", "127.0.0.1:0");
    let (started, _, output) = run_until(cmd, "Setup code: ");
    assert!(started, "{output}");
    assert!(output.contains("valid 30 minutes"), "{output}");
}

fn listens(port: u16) -> bool {
    std::net::TcpStream::connect(("127.0.0.1", port)).is_ok()
}

/// HTTPS switched on through the environment (decision 24 point 1), with
/// files that don't exist.
fn with_https(cmd: &mut Command, port: u16) {
    cmd.env("FSP_TLS_PORT", port.to_string())
        .env("FSP_TLS_CERT_FILE", "/nonexistent/fullchain.pem")
        .env("FSP_TLS_KEY_FILE", "/nonexistent/key.pem");
}

/// HTTPS listens on `FSP_LISTEN`'s address, so the same check refuses it:
/// same exit code, same message, and the HTTPS port never opens.
#[test]
fn https_gets_the_same_refusal_as_http() {
    let port = free_port();
    let (mut cmd, rendered) = server("https-refused", NETWORK);
    with_https(&mut cmd, port);
    let (started, code, output) = run(cmd);
    assert!(!started, "{output}");
    assert_eq!(code, Some(REFUSED), "{output}");
    assert_eq!(output.matches("refusing to listen").count(), 1, "{output}");
    assert!(!output.contains("HTTPS listening"), "{output}");
    assert!(!listens(port), "HTTPS port opened");
    assert!(!rendered.exists());
}

/// Without a usable certificate FerroSpot doesn't make one up: it says
/// why in the log and leaves the HTTPS port closed, while HTTP serves.
#[test]
fn https_without_a_certificate_stays_closed_and_says_why() {
    let port = free_port();
    let (mut cmd, _) = server("https-nocert", "127.0.0.1:0");
    with_https(&mut cmd, port);
    let (started, _, output) = run_until(cmd, "HTTPS certificate problem");
    assert!(started, "{output}");
    assert!(
        output.contains("can't use this certificate file"),
        "{output}"
    );
    assert!(!output.contains("HTTPS listening"), "{output}");
    assert!(!listens(port), "HTTPS port opened without a certificate");
}
