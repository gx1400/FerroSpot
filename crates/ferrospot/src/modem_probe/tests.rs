//! The probe's parser and speed loop with a fake port, and its routes
//! through the router with a real session.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use tower::ServiceExt as _;

use super::*;
use crate::apply::tests::{Recorder, TempLayout};
use crate::apply::{S6, Services};

// ---- frames and replies ----

/// A version reply as the modem sends it.
fn wire(payload: &[u8]) -> Vec<u8> {
    let mut out = vec![START, u8::try_from(payload.len() + 3).unwrap(), GET_VERSION];
    out.extend_from_slice(payload);
    out
}

/// A protocol 2 payload: version, capabilities, CPU, chip ID, description.
fn v2(cpu: u8, description: &[u8]) -> Vec<u8> {
    let mut p = vec![2, 0x5F, 0x01, cpu];
    p.extend([0xAB; 16]);
    p.extend_from_slice(description);
    p
}

// `Option`, as `parse_version` returns it.
#[allow(clippy::unnecessary_wraps)]
fn version(protocol: u8, description: &str, cpu: Option<Cpu>) -> Option<Reply> {
    Some(Reply::Version {
        protocol,
        description: description.to_owned(),
        cpu,
    })
}

#[test]
fn parses_protocol_1_and_2_replies() {
    assert_eq!(
        parse_version(b"\x01MMDVM_HS_Hat-v1.6.1"),
        version(1, "MMDVM_HS_Hat-v1.6.1", None)
    );
    // Protocol 1 firmware may send its chip ID after a NUL.
    assert_eq!(
        parse_version(b"\x01ZUMspot-v1.5.2 \x00ABCDEF0123"),
        version(1, "ZUMspot-v1.5.2", None)
    );
    assert_eq!(
        parse_version(&v2(2, b"MMDVM_HS_Dual_Hat-v1.6.1")),
        version(2, "MMDVM_HS_Dual_Hat-v1.6.1", Some(Cpu::StMicro))
    );
    assert_eq!(
        parse_version(&v2(0, b"MMDVM 20240101")),
        version(2, "MMDVM 20240101", Some(Cpu::Atmel))
    );
    assert_eq!(parse_version(&v2(1, b"x")), version(2, "x", Some(Cpu::Nxp)));
    assert_eq!(parse_version(&v2(9, b"x")), version(2, "x", None));
    // No description at all is still a reply.
    assert_eq!(
        parse_version(&v2(2, b"")),
        version(2, "", Some(Cpu::StMicro))
    );
    assert_eq!(parse_version(b"\x01"), version(1, "", None));
}

#[test]
fn rejects_short_and_strange_replies() {
    // Our own request read back: no payload.
    assert_eq!(parse_version(b""), None);
    // Protocol 2 without the whole header.
    assert_eq!(parse_version(&v2(2, b"")[..19]), None);
    assert_eq!(
        parse_version(b"\x03anything"),
        Some(Reply::UnknownProtocol(3))
    );
    assert_eq!(parse_version(b"\x00"), Some(Reply::UnknownProtocol(0)));
}

#[test]
fn descriptions_are_cleaned_and_bounded() {
    assert_eq!(description(b"  a\x07b\r\n "), "ab");
    assert_eq!(description(b"\xFFok"), "\u{FFFD}ok");
    assert_eq!(description(&[b'x'; 300]).len(), MAX_DESCRIPTION);
}

fn frames(bytes: &[u8]) -> Vec<Frame> {
    let mut buf = bytes.to_vec();
    std::iter::from_fn(|| take_frame(&mut buf)).collect()
}

fn frame(kind: u8, payload: &[u8]) -> Frame {
    Frame {
        kind,
        payload: payload.to_vec(),
    }
}

#[test]
fn finds_frames_in_noise() {
    let mut bytes = vec![0x55, 0xAA];
    // Start bytes with lengths no frame can have.
    bytes.extend([START, 1, START, 2]);
    bytes.extend(wire(b"\x01ok"));
    bytes.extend([START, 4, 0x7F, 0x00]);
    assert_eq!(
        frames(&bytes),
        [frame(GET_VERSION, b"\x01ok"), frame(0x7F, b"\x00")]
    );
    // Noise alone is dropped, not kept.
    let mut noise = vec![0x55; 600];
    assert_eq!(take_frame(&mut noise), None);
    assert_eq!(noise, [0u8; 0]);
}

#[test]
fn waits_for_the_rest_of_a_frame() {
    for partial in [&[START][..], &[START, 0], &[START, 5, 0], &[START, 0, 1, 0]] {
        let mut buf = partial.to_vec();
        assert_eq!(take_frame(&mut buf), None, "{partial:?}");
        assert_eq!(buf, partial, "kept");
    }
}

#[test]
fn reads_a_long_frame() {
    let payload = vec![b'x'; 300];
    let mut bytes = vec![START, 0, u8::try_from(300 + 4 - 255).unwrap(), 0x42];
    bytes.extend(&payload);
    assert_eq!(frames(&bytes), [frame(0x42, &payload)]);
}

// ---- the speed loop ----

/// What a fake port does.
#[derive(Debug, Clone, Default)]
struct Script {
    /// Answer `reply` to a version request at this speed.
    answers_at: Option<u32>,
    reply: Vec<u8>,
    /// Refuse to be set to this speed.
    no_speed: Option<u32>,
    /// Send line noise without end.
    babble: bool,
    /// Fail when sending.
    send_fails: bool,
    /// Wait for this signal when opened, after saying so on `opened`.
    #[allow(clippy::type_complexity)]
    gate: Option<Arc<(Mutex<mpsc::Receiver<()>>, Mutex<mpsc::Sender<()>>)>>,
}

#[derive(Debug)]
struct FakePort {
    script: Script,
    speed: u32,
    inbox: VecDeque<u8>,
    speeds: Arc<Mutex<Vec<u32>>>,
}

impl Port for FakePort {
    fn set_speed(&mut self, speed: u32) -> io::Result<()> {
        if self.script.no_speed == Some(speed) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        self.speed = speed;
        self.inbox.clear();
        self.speeds.lock().unwrap().push(speed);
        Ok(())
    }

    fn send(&mut self, bytes: &[u8]) -> io::Result<()> {
        if self.script.send_fails {
            return Err(io::ErrorKind::BrokenPipe.into());
        }
        assert_eq!(bytes, VERSION_REQUEST);
        // Echo, as a port with a loopback does, then the answer.
        self.inbox.extend(bytes);
        if self.script.answers_at == Some(self.speed) {
            self.inbox.extend(&self.script.reply);
        }
        Ok(())
    }

    fn receive(&mut self, buf: &mut [u8], _wait: Duration) -> io::Result<usize> {
        if self.script.babble {
            buf.fill(0xE0);
            return Ok(buf.len());
        }
        // A few bytes at a time, as a UART delivers them.
        let n = self.inbox.len().min(buf.len()).min(4);
        for (slot, byte) in buf.iter_mut().zip(self.inbox.drain(..n)) {
            *slot = byte;
        }
        Ok(n)
    }
}

#[derive(Debug, Default)]
struct FakeOpener {
    script: Script,
    fails: Option<Unavailable>,
    speeds: Arc<Mutex<Vec<u32>>>,
    opened: Mutex<Vec<PathBuf>>,
}

impl FakeOpener {
    fn new(script: Script) -> Self {
        Self {
            script,
            ..Self::default()
        }
    }
}

impl Opener for FakeOpener {
    fn open(&self, path: &Path) -> Result<Box<dyn Port>, Unavailable> {
        self.opened.lock().unwrap().push(path.to_owned());
        if let Some(gate) = &self.script.gate {
            gate.1.lock().unwrap().send(()).unwrap();
            gate.0.lock().unwrap().recv().unwrap();
        }
        if let Some(why) = self.fails {
            return Err(why);
        }
        Ok(Box::new(FakePort {
            script: self.script.clone(),
            speed: 0,
            inbox: VecDeque::new(),
            speeds: Arc::clone(&self.speeds),
        }))
    }
}

const FAST: Timing = Timing {
    settle: Duration::ZERO,
    reply_wait: Duration::from_millis(30),
    limit: Duration::from_secs(5),
};

fn run(opener: &FakeOpener) -> Outcome {
    probe(opener, Path::new("/dev/ttyACM0"), &FAST)
}

#[test]
fn answers_at_the_third_speed() {
    let opener = FakeOpener::new(Script {
        answers_at: Some(SPEEDS[2]),
        reply: wire(b"\x01MMDVM_HS_Hat-v1.6.1"),
        ..Script::default()
    });
    assert_eq!(
        run(&opener),
        Outcome::Found {
            speed: 230_400,
            protocol: 1,
            description: "MMDVM_HS_Hat-v1.6.1".into(),
            cpu: None,
        }
    );
    assert_eq!(*opener.speeds.lock().unwrap(), SPEEDS[..3]);
}

#[test]
fn never_answers() {
    let opener = FakeOpener::new(Script::default());
    assert_eq!(
        run(&opener),
        Outcome::NoAnswer {
            tried: SPEEDS.to_vec(),
            message: NO_ANSWER,
        }
    );
}

#[test]
fn skips_a_speed_the_port_cannot_do() {
    let opener = FakeOpener::new(Script {
        no_speed: Some(460_800),
        ..Script::default()
    });
    assert_eq!(
        run(&opener),
        Outcome::NoAnswer {
            tried: vec![115_200, 230_400, 57_600, 38_400],
            message: NO_ANSWER,
        }
    );
}

#[test]
fn an_unknown_protocol_is_reported() {
    let opener = FakeOpener::new(Script {
        answers_at: Some(SPEEDS[0]),
        reply: wire(b"\x07new"),
        ..Script::default()
    });
    assert_eq!(
        run(&opener),
        Outcome::UnknownProtocol {
            speed: 115_200,
            protocol: 7,
            message: UNKNOWN_PROTOCOL,
        }
    );
}

#[test]
fn endless_noise_ends_with_the_wait() {
    let opener = FakeOpener::new(Script {
        babble: true,
        ..Script::default()
    });
    let started = Instant::now();
    assert!(matches!(run(&opener), Outcome::NoAnswer { .. }));
    assert!(started.elapsed() < Duration::from_secs(5));
}

#[test]
fn the_whole_probe_is_time_bound() {
    let opener = FakeOpener::new(Script::default());
    let timing = Timing {
        limit: Duration::ZERO,
        ..FAST
    };
    assert_eq!(
        probe(&opener, Path::new("/dev/ttyACM0"), &timing),
        Outcome::NoAnswer {
            tried: Vec::new(),
            message: NO_ANSWER,
        }
    );
}

#[test]
fn open_and_port_failures_are_reported() {
    let opener = FakeOpener {
        fails: Some(Unavailable::Permission),
        ..FakeOpener::default()
    };
    assert_eq!(run(&opener), Outcome::unavailable(Unavailable::Permission));
    let opener = FakeOpener::new(Script {
        send_fails: true,
        ..Script::default()
    });
    assert_eq!(run(&opener), Outcome::unavailable(Unavailable::Io));
}

#[test]
fn every_reason_has_words() {
    for reason in [
        Unavailable::Permission,
        Unavailable::Missing,
        Unavailable::NotSerial,
        Unavailable::InUse,
        Unavailable::Io,
    ] {
        let message = reason.message();
        assert_eq!(
            Outcome::unavailable(reason),
            Outcome::Unavailable { reason, message }
        );
        assert!(
            message.ends_with('.') && !message.contains("/dev"),
            "{message}"
        );
    }
}

#[test]
fn the_default_prober_opens_real_ports_in_dev() {
    let p = Prober::default();
    assert_eq!(p.timing.reply_wait, Duration::from_millis(300));
    assert!(p.timing.settle + p.timing.reply_wait * 5 <= p.timing.limit);
    assert!(p.devices.get("/etc/passwd").is_none());
}

// ---- the routes ----

const PW: &str = "correct horse battery";

struct Bed {
    app: axum::Router,
    t: TempLayout,
    dev: PathBuf,
    opener: Arc<FakeOpener>,
    cookie: String,
    csrf: String,
}

impl Bed {
    async fn new(tag: &str, script: Script, supervised: bool) -> Self {
        let t = TempLayout::new(tag);
        let dev = t.root.join("dev");
        std::fs::create_dir_all(&dev).unwrap();
        std::fs::create_dir_all(&t.paths.rendered_dir).unwrap();
        let services: Arc<dyn Services> = if supervised {
            Arc::new(S6::new(t.root.join("scan")))
        } else {
            Arc::new(Recorder::default())
        };
        let auth = Arc::new(crate::auth::Auth::new(Box::new(
            crate::auth::LocalAccounts::in_memory(crate::auth::PasswordParams::TEST),
        )));
        auth.identities.create_admin("admin", PW).unwrap();
        let (_tx, rx) = tokio::sync::watch::channel(false);
        let mut state = crate::app::State::with_shutdown(t.paths.clone(), services, rx, auth);
        let opener = Arc::new(FakeOpener::new(script));
        state.modem = Prober {
            devices: ports::Devices::new(&dev),
            opener: Arc::clone(&opener) as Arc<dyn Opener>,
            timing: FAST,
            running: Arc::default(),
        };
        let app = crate::app::router(state);
        let (cookie, csrf) = login(&app).await;
        Self {
            app,
            t,
            dev,
            opener,
            cookie,
            csrf,
        }
    }

    fn port(&self, name: &str) -> String {
        self.dev.join(name).display().to_string()
    }

    fn device(&self, name: &str) {
        std::fs::write(self.dev.join(name), "").unwrap();
    }

    /// MMDVM-Host rendered with `port` (and the display with `display`).
    fn rendered(&self, port: &str, display: Option<&str>) {
        let dir = &self.t.paths.rendered_dir;
        std::fs::write(
            dir.join("MMDVM-Host.ini"),
            format!("[Modem]\nProtocol=uart\nUARTPort={port}\nUARTSpeed=115200\n"),
        )
        .unwrap();
        if let Some(display) = display {
            std::fs::write(
                dir.join("MMDVM-Display.ini"),
                format!("[Nextion]\nPort={display}\n"),
            )
            .unwrap();
        }
    }

    /// A supervised service, up with a pid.
    fn up(&self, service: &str) {
        let dir = self.t.root.join("scan").join(service).join("supervise");
        std::fs::create_dir_all(&dir).unwrap();
        let mut status = [0u8; 35];
        status[0] = 0x40;
        status[12] = 0x40;
        status[31] = 85;
        status[34] = 0x04;
        std::fs::write(dir.join("status"), status).unwrap();
    }

    async fn send(&self, req: Request<Body>) -> (StatusCode, Value) {
        send(&self.app, req).await
    }

    async fn ports(&self) -> (StatusCode, Value) {
        let req = Request::get(http::PORTS_PATH)
            .header(header::COOKIE, &self.cookie)
            .body(Body::empty())
            .unwrap();
        self.send(req).await
    }

    fn probe_request(&self, body: &str) -> Request<Body> {
        Request::post(http::PROBE_PATH)
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::COOKIE, &self.cookie)
            .header("x-csrf-token", &self.csrf)
            .body(Body::from(body.to_owned()))
            .unwrap()
    }

    async fn probe(&self, port: &str) -> (StatusCode, Value) {
        self.send(self.probe_request(&json!({ "port": port }).to_string()))
            .await
    }
}

async fn send(app: &axum::Router, req: Request<Body>) -> (StatusCode, Value) {
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or_default())
}

/// The admin's cookie and CSRF token.
async fn login(app: &axum::Router) -> (String, String) {
    let req = Request::post("/api/v1/auth/login")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({ "username": "admin", "password": PW }).to_string(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let cookie = res.headers()[header::SET_COOKIE]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_owned();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    (cookie, body["csrf_token"].as_str().unwrap().to_owned())
}

fn answering() -> Script {
    Script {
        answers_at: Some(SPEEDS[0]),
        reply: wire(&v2(2, b"MMDVM_HS_Hat-v1.6.1")),
        ..Script::default()
    }
}

#[tokio::test]
async fn signed_in_only() {
    let bed = Bed::new("modem-auth", answering(), false).await;
    bed.device("ttyACM0");
    let get = Request::get(http::PORTS_PATH).body(Body::empty()).unwrap();
    assert_eq!(bed.send(get).await.0, StatusCode::UNAUTHORIZED);
    let body = json!({ "port": bed.port("ttyACM0") }).to_string();
    let post = Request::post(http::PROBE_PATH)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.clone()))
        .unwrap();
    assert_eq!(bed.send(post).await.0, StatusCode::UNAUTHORIZED);
    // Signed in, without the CSRF token.
    let post = Request::post(http::PROBE_PATH)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::COOKIE, &bed.cookie)
        .body(Body::from(body))
        .unwrap();
    assert_eq!(bed.send(post).await.0, StatusCode::FORBIDDEN);
    assert!(bed.opener.opened.lock().unwrap().is_empty());
}

#[tokio::test]
async fn lists_the_ports_with_what_is_known() {
    let bed = Bed::new("modem-ports", answering(), false).await;
    assert_eq!(bed.ports().await, (StatusCode::OK, json!({ "ports": [] })));
    for name in ["ttyAMA0", "ttyACM0", "ttyUSB0", "console", "ttyS01"] {
        bed.device(name);
    }
    std::os::unix::fs::symlink("ttyAMA0", bed.dev.join("serial0")).unwrap();
    // Configured by its other name.
    bed.rendered(&bed.port("serial0"), None);
    let (status, body) = bed.ports().await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body,
        json!({ "ports": [
            { "path": bed.port("serial0"), "kind": "uart", "alias_of": bed.port("ttyAMA0"),
              "configured": true, "in_use": false },
            { "path": bed.port("ttyAMA0"), "kind": "uart", "configured": true, "in_use": false },
            { "path": bed.port("ttyACM0"), "kind": "usb", "configured": false, "in_use": false },
            { "path": bed.port("ttyUSB0"), "kind": "usb", "configured": false, "in_use": false },
        ]})
    );
    // Listing opens nothing.
    assert!(bed.opener.opened.lock().unwrap().is_empty());
}

#[tokio::test]
async fn probes_a_port_and_says_what_answered() {
    let bed = Bed::new("modem-probe", answering(), false).await;
    bed.device("ttyACM0");
    let (status, body) = bed.probe(&bed.port("ttyACM0")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body,
        json!({
            "port": bed.port("ttyACM0"),
            "outcome": "found",
            "speed": 115_200,
            "protocol": 2,
            "description": "MMDVM_HS_Hat-v1.6.1",
            "cpu": "st_micro",
        })
    );
    let opened = bed.opener.opened.lock().unwrap().clone();
    assert_eq!(
        opened,
        [std::fs::canonicalize(bed.dev.join("ttyACM0")).unwrap()]
    );
}

#[tokio::test]
async fn says_in_words_when_nothing_answers() {
    let bed = Bed::new("modem-silent", Script::default(), false).await;
    bed.device("ttyUSB0");
    let (status, body) = bed.probe(&bed.port("ttyUSB0")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body,
        json!({
            "port": bed.port("ttyUSB0"),
            "outcome": "no_answer",
            "tried": [115_200, 460_800, 230_400, 57_600, 38_400],
            "message": NO_ANSWER,
        })
    );
}

#[tokio::test]
async fn refuses_a_port_that_is_not_listed() {
    let bed = Bed::new("modem-refuse", answering(), false).await;
    bed.device("ttyACM0");
    std::os::unix::fs::symlink("/etc/passwd", bed.dev.join("ttyUSB0")).unwrap();
    for bad in [
        "/etc/passwd".to_owned(),
        format!("{}/../etc/passwd", bed.dev.display()),
        bed.port("ttyUSB0"),
        bed.port("ttyACM1"),
    ] {
        let (status, body) = bed.probe(&bad).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}");
        assert_eq!(body["code"], "unknown_port");
        assert!(!body["error"].as_str().unwrap().contains('/'), "{body}");
    }
    for body in [
        "{}",
        "not json",
        r#"{"port": 1}"#,
        r#"{"port": "x", "speed": 1}"#,
    ] {
        let (status, reply) = bed.send(bed.probe_request(body)).await;
        assert_eq!(
            (status, reply["code"].as_str()),
            (StatusCode::BAD_REQUEST, Some("bad_request")),
            "{body}"
        );
    }
    assert!(bed.opener.opened.lock().unwrap().is_empty());
}

#[tokio::test]
async fn never_opens_a_port_the_station_holds() {
    let bed = Bed::new("modem-busy", answering(), true).await;
    for name in ["ttyAMA0", "ttyUSB0", "ttyACM0"] {
        bed.device(name);
    }
    std::os::unix::fs::symlink("ttyAMA0", bed.dev.join("serial0")).unwrap();
    bed.rendered(&bed.port("serial0"), Some(&bed.port("ttyUSB0")));

    // Supervised, but no state to read yet: unknown, which counts as held.
    let (_, body) = bed.ports().await;
    let in_use: Vec<_> = body["ports"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["in_use"].as_bool().unwrap())
        .collect();
    assert_eq!(in_use, [true, true, false, true]);

    bed.up("mmdvm-host");
    bed.up("mmdvm-display");
    for held in ["ttyAMA0", "serial0", "ttyUSB0"] {
        let (status, body) = bed.probe(&bed.port(held)).await;
        assert_eq!(status, StatusCode::CONFLICT, "{held}");
        assert_eq!(body["code"], "in_use");
    }
    assert!(bed.opener.opened.lock().unwrap().is_empty());
    let (status, body) = bed.probe(&bed.port("ttyACM0")).await;
    assert_eq!(
        (status, body["outcome"].as_str()),
        (StatusCode::OK, Some("found"))
    );
}

#[tokio::test]
async fn a_display_on_the_modem_header_holds_no_port() {
    let bed = Bed::new("modem-display", answering(), true).await;
    bed.device("ttyACM0");
    bed.rendered("/dev/ttyAMA0", Some("modem"));
    bed.up("mmdvm-host");
    bed.up("mmdvm-display");
    let (status, _) = bed.probe(&bed.port("ttyACM0")).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn one_probe_at_a_time() {
    let (release, wait) = mpsc::channel();
    let (opened_tx, opened) = mpsc::channel();
    let script = Script {
        gate: Some(Arc::new((Mutex::new(wait), Mutex::new(opened_tx)))),
        ..answering()
    };
    let bed = Arc::new(Bed::new("modem-one", script, false).await);
    bed.device("ttyACM0");
    let first = {
        let bed = Arc::clone(&bed);
        tokio::spawn(async move { bed.probe(&bed.port("ttyACM0")).await })
    };
    tokio::task::spawn_blocking(move || opened.recv().unwrap())
        .await
        .unwrap();
    let (status, body) = bed.probe(&bed.port("ttyACM0")).await;
    assert_eq!(
        (status, body["code"].as_str()),
        (StatusCode::CONFLICT, Some("probe_running"))
    );
    release.send(()).unwrap();
    let (status, body) = first.await.unwrap();
    assert_eq!(
        (status, body["outcome"].as_str()),
        (StatusCode::OK, Some("found"))
    );
}

/// The web app's copies of the server's words: the demo answers with them,
/// and the plain-language test checks them.
#[test]
fn the_web_app_has_the_servers_words() {
    let demo = include_str!("../../../../web/src/demo/modem.ts");
    for words in [http::IN_USE, http::CHOOSE_PORT, NO_ANSWER] {
        assert!(demo.contains(words), "{words}");
    }
    let checked = include_str!("../../../../web/src/modem/api.test.ts");
    let unavailable = [
        Unavailable::Permission,
        Unavailable::Missing,
        Unavailable::NotSerial,
        Unavailable::InUse,
        Unavailable::Io,
    ]
    .map(Unavailable::message);
    for words in [UNKNOWN_PROTOCOL, http::PROBE_RUNNING]
        .into_iter()
        .chain(unavailable)
    {
        assert!(checked.contains(words), "{words}");
    }
}
