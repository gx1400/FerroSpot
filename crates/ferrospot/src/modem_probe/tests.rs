//! The probe's parser and speed loop, with a fake port.

use std::collections::VecDeque;
use std::sync::Mutex;

use axum::body::{Body, Bytes};
use axum::http::{Request, StatusCode, header};
use ferrospot_sim::modem::link::Pty;
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use tower::ServiceExt as _;

use super::*;
use crate::app::State;

/// A version reply as the modem sends it.
pub(super) fn wire(payload: &[u8]) -> Vec<u8> {
    let mut out = vec![START, u8::try_from(payload.len() + 3).unwrap(), GET_VERSION];
    out.extend_from_slice(payload);
    out
}

/// A protocol 2 payload: version, capabilities, CPU, chip ID, description.
pub(super) fn v2(description: &[u8]) -> Vec<u8> {
    [&[2, 0x5F, 0x01, 2][..], &[0xAB; 16], description].concat()
}

fn found(speed: u32, protocol: u8, description: &str) -> Outcome {
    let description = description.into();
    Outcome::Found {
        speed,
        protocol,
        description,
    }
}

#[test]
fn reads_version_replies() {
    let unknown = Outcome::UnknownProtocol {
        speed: 1,
        protocol: 3,
        message: UNKNOWN_PROTOCOL,
    };
    let cases: [(&[u8], _); 8] = [
        (b"\x01MMDVM_HS_Hat", Some(found(1, 1, "MMDVM_HS_Hat"))),
        // Protocol 1 firmware may send its chip ID after a NUL.
        (b"\x01ZUMspot \x00ABC", Some(found(1, 1, "ZUMspot"))),
        (&v2(b"HS_Dual"), Some(found(1, 2, "HS_Dual"))),
        (&v2(b""), Some(found(1, 2, ""))),
        (b"\x01", Some(found(1, 1, ""))),
        // Our own request read back, and protocol 2 without its header.
        (b"", None),
        (&v2(b"")[..19], None),
        (b"\x03anything", Some(unknown)),
    ];
    for (payload, want) in cases {
        assert_eq!(reply(1, payload), want, "{payload:02X?}");
    }
    assert_eq!(description(b"  a\x07b\r\n "), "ab");
    assert_eq!(description(b"\xFFok"), "\u{FFFD}ok");
    assert_eq!(description(&[b'x'; 300]).len(), MAX_DESCRIPTION);
}

fn frames(bytes: &[u8]) -> Vec<(u8, Vec<u8>)> {
    let mut buf = bytes.to_vec();
    std::iter::from_fn(|| take_frame(&mut buf))
        .map(|f| (f.kind, f.payload))
        .collect()
}

#[test]
fn finds_frames_in_noise_and_waits_for_the_rest() {
    // Noise, then start bytes with lengths no frame can have.
    let bytes = [
        &[0x55, 0xAA, START, 1, START, 2][..],
        &wire(b"\x01ok"),
        &[START, 4, 0x7F, 0],
    ];
    let want = [(GET_VERSION, b"\x01ok".to_vec()), (0x7F, vec![0])];
    assert_eq!(frames(&bytes.concat()), want);
    // A long frame: length byte 0, then the length minus 255.
    let long = [&[START, 0, 49, 0x42][..], &[b'x'; 300]].concat();
    assert_eq!(frames(&long), [(0x42, vec![b'x'; 300])]);
    // Noise alone is dropped, not kept.
    let mut noise = vec![0x55; 600];
    assert_eq!(take_frame(&mut noise), None);
    assert_eq!(noise, [0u8; 0]);
    // Part of a frame is kept until the rest comes.
    for partial in [&[START][..], &[START, 0], &[START, 5, 0], &[START, 0, 1, 0]] {
        let mut buf = partial.to_vec();
        assert_eq!(take_frame(&mut buf), None, "{partial:?}");
        assert_eq!(buf, partial);
    }
}

/// What a fake port does besides answering.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) enum Mode {
    #[default]
    Plain,
    /// Refuses to be set to this speed.
    NoSpeed(u32),
    /// Sends line noise as fast as it is read, or slowly.
    Flood,
    Trickle,
    SendFails,
    /// Can't be opened.
    Fails(Unavailable),
}

/// A fake port, and how it opens: it answers `reply` to a version request
/// at `answers_at`, and notes what it saw in `log`.
#[derive(Debug, Clone, Default)]
pub(super) struct Script {
    pub answers_at: Option<u32>,
    pub reply: Vec<u8>,
    pub mode: Mode,
    pub log: Arc<Mutex<Log>>,
}

pub(super) fn answers(speed: u32, payload: &[u8]) -> Script {
    let reply = wire(payload);
    let answers_at = Some(speed);
    Script {
        answers_at,
        reply,
        ..Script::default()
    }
}

fn acts(mode: Mode) -> Script {
    Script {
        mode,
        ..Script::default()
    }
}

#[derive(Debug)]
struct FakePort {
    script: Script,
    speed: u32,
    inbox: VecDeque<u8>,
}

/// What the fake ports saw: the speeds set, and the bytes delivered at the
/// last one.
#[derive(Debug, Default)]
pub(super) struct Log {
    pub speeds: Vec<u32>,
    delivered: usize,
    /// The next open panics (#517).
    panic_next: bool,
}

impl Port for FakePort {
    fn set_speed(&mut self, speed: u32) -> io::Result<()> {
        if self.script.mode == Mode::NoSpeed(speed) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        self.speed = speed;
        self.inbox.clear();
        let mut log = self.script.log.lock().unwrap();
        log.speeds.push(speed);
        log.delivered = 0;
        Ok(())
    }

    fn send(&mut self, bytes: &[u8]) -> io::Result<()> {
        if self.script.mode == Mode::SendFails {
            return Err(io::ErrorKind::BrokenPipe.into());
        }
        assert_eq!(bytes, VERSION_REQUEST, "only the version request");
        if self.script.answers_at == Some(self.speed) {
            self.inbox.extend(&self.script.reply);
        }
        Ok(())
    }

    fn receive(&mut self, buf: &mut [u8], _wait: Duration) -> io::Result<usize> {
        // A few bytes at a time, as a UART delivers them.
        let n = match self.script.mode {
            Mode::Flood => buf.len(),
            Mode::Trickle => {
                std::thread::sleep(Duration::from_millis(2));
                1
            }
            _ => self.inbox.len().min(buf.len()).min(4),
        };
        let noise = std::iter::repeat(0x55);
        let bytes = self.inbox.drain(..n.min(self.inbox.len())).chain(noise);
        buf.iter_mut().take(n).zip(bytes).for_each(|(b, v)| *b = v);
        self.script.log.lock().unwrap().delivered += n;
        Ok(n)
    }
}

impl Opener for Script {
    fn open(&self, _path: &Path) -> Result<Box<dyn Port>, Unavailable> {
        if let Mode::Fails(why) = self.mode {
            return Err(why);
        }
        // Taken before the panic, so the log's lock isn't poisoned.
        let panics = std::mem::take(&mut self.log.lock().unwrap().panic_next);
        assert!(!panics, "the fake port panicked (expected by this test)");
        let (script, inbox) = (self.clone(), VecDeque::new());
        Ok(Box::new(FakePort {
            script,
            speed: 0,
            inbox,
        }))
    }
}

pub(super) const FAST: Timing = Timing {
    settle: Duration::ZERO,
    reply_wait: Duration::from_millis(30),
    limit: Duration::from_secs(5),
};

fn run(script: &Script, timing: &Timing) -> (Outcome, Vec<u32>, usize) {
    let outcome = probe(script, Path::new("/dev/ttyACM0"), timing);
    let log = script.log.lock().unwrap();
    (outcome, log.speeds.clone(), log.delivered)
}

fn no_answer(tried: &[u32]) -> Outcome {
    let tried = tried.to_vec();
    let message = NO_ANSWER;
    Outcome::NoAnswer { tried, message }
}

#[test]
fn tries_the_speeds_in_order_until_one_answers() {
    let unknown = Outcome::UnknownProtocol {
        speed: 115_200,
        protocol: 7,
        message: UNKNOWN_PROTOCOL,
    };
    let without_460k = [115_200, 230_400, 57_600, 38_400];
    // The first frame decides: another type is no answer at that speed.
    let other_frame = Script {
        reply: [&[START, 4, 0x7F, 0][..], &wire(b"\x01late")].concat(),
        ..answers(115_200, b"")
    };
    // A port that echoes: our own request comes back before the reply.
    let echo = Script {
        reply: [&VERSION_REQUEST[..], &wire(b"\x01Hat")].concat(),
        ..answers(115_200, b"")
    };
    let cases = [
        (
            answers(230_400, b"\x01Hat"),
            found(230_400, 1, "Hat"),
            &SPEEDS[..3],
        ),
        (Script::default(), no_answer(&SPEEDS), &SPEEDS[..]),
        (
            acts(Mode::NoSpeed(460_800)),
            no_answer(&without_460k),
            &without_460k[..],
        ),
        (answers(115_200, b"\x07new"), unknown, &SPEEDS[..1]),
        (other_frame, no_answer(&SPEEDS), &SPEEDS[..]),
        (echo, found(115_200, 1, "Hat"), &SPEEDS[..1]),
    ];
    for (script, outcome, speeds) in cases {
        let (got, tried, _) = run(&script, &FAST);
        assert_eq!((got, tried), (outcome, speeds.to_vec()), "{script:?}");
    }
}

#[test]
fn reads_noise_for_a_bounded_time_and_length() {
    let flooded = run(&acts(Mode::Flood), &FAST);
    assert_eq!(flooded, (no_answer(&SPEEDS), SPEEDS.to_vec(), READ_CAP));
    let started = Instant::now();
    assert_eq!(run(&acts(Mode::Trickle), &FAST).0, no_answer(&SPEEDS));
    assert!(
        started.elapsed() < FAST.reply_wait * 10,
        "{:?}",
        started.elapsed()
    );
}

#[test]
fn the_whole_probe_is_time_bound() {
    let none = Timing {
        limit: Duration::ZERO,
        ..FAST
    };
    assert_eq!(run(&Script::default(), &none).0, no_answer(&[]));
    // The default: settling and a reply wait at every speed fit the limit,
    // and the limit leaves room under the cap for the close.
    let t = Timing::default();
    assert_eq!(t.reply_wait, Duration::from_secs(1));
    assert!(t.settle + t.reply_wait * 5 <= t.limit, "{t:?}");
    assert!(t.limit + Duration::from_secs(1) <= PROBE_CAP, "{t:?}");
    assert_eq!(PROBE_CAP, Duration::from_secs(10));
}

#[test]
fn never_1200_baud() {
    // The "1200 bps touch": opening and closing an Arduino Due's
    // programming port at 1200 baud erases its flash.
    assert!(!SPEEDS.contains(&1200));
    assert_eq!(SPEEDS, [115_200, 460_800, 230_400, 57_600, 38_400]);
}

#[test]
fn failures_are_reported_in_words() {
    use Unavailable::{InUse, Io, Missing, NotSerial, Permission};
    for reason in [Permission, Missing, NotSerial, InUse, Io] {
        let outcome = run(&acts(Mode::Fails(reason)), &FAST).0;
        let message = reason.message();
        assert_eq!(outcome, Outcome::Unavailable { reason, message });
        assert!(
            message.ends_with('.') && !message.contains("/dev"),
            "{message}"
        );
    }
    assert_eq!(
        run(&acts(Mode::SendFails), &FAST).0,
        Outcome::unavailable(Io)
    );
}

#[test]
fn one_log_line_without_the_modems_words() {
    let unknown = Outcome::UnknownProtocol {
        speed: 57_600,
        protocol: 9,
        message: UNKNOWN_PROTOCOL,
    };
    let cases = [
        (found(115_200, 2, "secret"), "protocol 2 at 115200 baud"),
        (unknown, "unknown protocol 9 at 57600 baud"),
        (no_answer(&[115_200]), "no answer at [115200] baud"),
        (Outcome::unavailable(Unavailable::Io), "unavailable (Io)"),
    ];
    for (outcome, result) in cases {
        let line = log_line(Path::new("/dev/ttyACM0"), &outcome);
        assert_eq!(line, format!("modem probe on /dev/ttyACM0: {result}"));
    }
}

// ---- the checks and the serial lock ----

/// A probe runs only on a listed port the station doesn't use.
#[tokio::test]
async fn runs_only_on_a_free_listed_port() {
    let t = crate::apply::tests::TempLayout::new("probe-run");
    let dev = t.root.join("dev");
    std::fs::create_dir_all(&dev).unwrap();
    std::fs::create_dir_all(t.paths.config.parent().unwrap()).unwrap();
    let (free, gps) = (Pty::open().unwrap(), Pty::open().unwrap());
    std::os::unix::fs::symlink(free.path(), dev.join("ttyACM0")).unwrap();
    std::os::unix::fs::symlink(gps.path(), dev.join("ttyUSB0")).unwrap();
    let example = include_str!("../../../../examples/ferrospot.toml");
    let config = format!(
        "{example}\n[gps]\nenabled = true\nhost = \"127.0.0.1\"\ndevice = \"{}\"\n",
        gps.path().display()
    );
    std::fs::write(&t.paths.config, config).unwrap();
    let state = State::new(
        t.paths.clone(),
        Arc::new(crate::apply::tests::Recorder::default()),
    );
    let script = answers(115_200, b"\x01Hat");
    let prober = Prober {
        devices: ports::Devices::new(&dev),
        opener: Arc::new(script.clone()),
        timing: FAST,
    };
    let station = busy::Station::of(&state);
    let port = |name: &str| dev.join(name).display().to_string();
    let lock = || Arc::clone(&state.serial_lock).try_lock_owned().unwrap();
    let cases = [
        ("/etc/passwd".to_owned(), Err(Refusal::UnknownPort)),
        (port("ttyUSB0"), Err(Refusal::Assigned)),
        (port("ttyACM0"), Ok(found(115_200, 1, "Hat"))),
    ];
    for (path, want) in cases {
        assert_eq!(super::run(&prober, &station, &path, lock()), want, "{path}");
    }
    // Only the free port was opened, and the lock is free again.
    assert_eq!(script.log.lock().unwrap().speeds, [115_200]);
    drop(lock());
}

/// On a hotspot: the ports in `/dev`, opened as serial ports.
#[test]
fn the_default_prober_opens_real_ports_in_dev() {
    let prober = Prober::default();
    assert!(prober.devices.get("/etc/passwd").is_none());
    assert_eq!(prober.timing.limit, Timing::default().limit);
    assert_eq!(format!("{:?}", prober.opener), "Serial");
}

/// The serial lock: an apply waits for a running probe before it renders
/// and restarts anything.
#[tokio::test]
async fn an_apply_waits_for_a_running_probe() {
    let t = crate::apply::tests::TempLayout::new("serial-lock");
    let services = Arc::new(crate::apply::tests::Recorder::default());
    let state = Arc::new(State::new(t.paths.clone(), Arc::clone(&services) as _));
    let probing = Arc::clone(&state.serial_lock).try_lock_owned().unwrap();
    let st = Arc::clone(&state);
    let body = Bytes::from_static(include_bytes!("../../../../examples/ferrospot.toml"));
    let apply = tokio::spawn(async move { crate::app::apply_body(&st, body, false).await });
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(!apply.is_finished());
    assert!(!t.paths.config.exists() && services.restarted.lock().unwrap().is_empty());
    drop(probing);
    assert_eq!(apply.await.unwrap().status(), StatusCode::OK);
    assert!(!services.restarted.lock().unwrap().is_empty());
}

// ---- the routes ----

const PW: &str = "correct horse battery";

/// A signed-in admin's router, with ports in a temporary `dev`:
/// `serial0` → `ttyAMA0`, `ttyACM0` and `ttyUSB0`, each a pseudo-terminal.
struct Bed {
    app: axum::Router,
    t: crate::apply::tests::TempLayout,
    dev: std::path::PathBuf,
    script: Script,
    serial_lock: Arc<tokio::sync::Mutex<()>>,
    cookie: String,
    csrf: String,
    ptys: Vec<Pty>,
}

impl Bed {
    /// `supervised`: under s6, where a state that can't be read counts as
    /// running. `gps`: the config gives `ttyUSB0` to GPS.
    async fn new(tag: &str, supervised: bool, gps: bool) -> Self {
        let t = crate::apply::tests::TempLayout::new(tag);
        let dev = t.root.join("dev");
        for dir in [
            &dev,
            &t.paths.rendered_dir,
            t.paths.config.parent().unwrap(),
        ] {
            std::fs::create_dir_all(dir).unwrap();
        }
        let ptys: Vec<_> = (0..3).map(|_| Pty::open().unwrap()).collect();
        for (pty, name) in ptys.iter().zip(["ttyAMA0", "ttyACM0", "ttyUSB0"]) {
            std::os::unix::fs::symlink(pty.path(), dev.join(name)).unwrap();
        }
        std::os::unix::fs::symlink("ttyAMA0", dev.join("serial0")).unwrap();
        let ini = format!("[Modem]\nUARTPort={}\n", dev.join("serial0").display());
        std::fs::write(t.paths.rendered_dir.join("MMDVM-Host.ini"), ini).unwrap();
        if gps {
            let example = include_str!("../../../../examples/ferrospot.toml");
            let gps = format!(
                "[gps]\nenabled = true\nhost = \"127.0.0.1\"\ndevice = \"{}\"\n",
                ptys[2].path().display()
            );
            std::fs::write(&t.paths.config, format!("{example}\n{gps}")).unwrap();
        }
        let services: Arc<dyn crate::apply::Services> = if supervised {
            Arc::new(crate::apply::S6::new(t.root.join("scan")))
        } else {
            Arc::new(crate::apply::tests::Recorder::default())
        };
        let auth = Arc::new(crate::auth::Auth::new(Box::new(
            crate::auth::LocalAccounts::in_memory(crate::auth::PasswordParams::TEST),
        )));
        auth.identities.create_admin("admin", PW).unwrap();
        let (_tx, rx) = tokio::sync::watch::channel(false);
        let mut state = State::with_shutdown(t.paths.clone(), services, rx, auth);
        let script = answers(115_200, &v2(b"MMDVM_HS_Hat-v1.6.1"));
        state.modem = Prober {
            devices: ports::Devices::new(&dev),
            opener: Arc::new(script.clone()),
            timing: FAST,
        };
        let serial_lock = Arc::clone(&state.serial_lock);
        let app = crate::app::router(state);
        let (cookie, csrf) = login(&app).await;
        Self {
            app,
            t,
            dev,
            script,
            serial_lock,
            cookie,
            csrf,
            ptys,
        }
    }

    fn port(&self, name: &str) -> String {
        self.dev.join(name).display().to_string()
    }

    async fn send(&self, req: Request<Body>) -> (StatusCode, Value) {
        let res = self.app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap_or_default())
    }

    async fn ports(&self) -> Value {
        let req = Request::get(http::PORTS_PATH).header(header::COOKIE, &self.cookie);
        let (status, body) = self.send(req.body(Body::empty()).unwrap()).await;
        assert_eq!(status, StatusCode::OK);
        body
    }

    async fn probe_body(&self, body: &str) -> (StatusCode, Value) {
        let req = Request::post(http::PROBE_PATH)
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::COOKIE, &self.cookie)
            .header("x-csrf-token", &self.csrf);
        self.send(req.body(Body::from(body.to_owned())).unwrap())
            .await
    }

    async fn probe(&self, port: &str) -> (StatusCode, Value) {
        self.probe_body(&json!({ "port": port }).to_string()).await
    }

    fn probed(&self) -> Vec<u32> {
        self.script.log.lock().unwrap().speeds.clone()
    }
}

/// The admin's cookie and CSRF token.
async fn login(app: &axum::Router) -> (String, String) {
    let body = json!({ "username": "admin", "password": PW }).to_string();
    let req = Request::post("/api/v1/auth/login").header(header::CONTENT_TYPE, "application/json");
    let res = app
        .clone()
        .oneshot(req.body(Body::from(body)).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let cookie = res.headers()[header::SET_COOKIE].to_str().unwrap();
    let cookie = cookie.split(';').next().unwrap().to_owned();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    (cookie, body["csrf_token"].as_str().unwrap().to_owned())
}

#[tokio::test]
async fn signed_in_only() {
    let bed = Bed::new("modem-auth", false, false).await;
    let get = Request::get(http::PORTS_PATH).body(Body::empty()).unwrap();
    assert_eq!(bed.send(get).await.0, StatusCode::UNAUTHORIZED);
    let body = json!({ "port": bed.port("ttyACM0") }).to_string();
    let post = || Request::post(http::PROBE_PATH).header(header::CONTENT_TYPE, "application/json");
    let anonymous = post().body(Body::from(body.clone())).unwrap();
    assert_eq!(bed.send(anonymous).await.0, StatusCode::UNAUTHORIZED);
    // Signed in, without the CSRF token.
    let no_csrf = post()
        .header(header::COOKIE, &bed.cookie)
        .body(Body::from(body))
        .unwrap();
    assert_eq!(bed.send(no_csrf).await.0, StatusCode::FORBIDDEN);
    assert_eq!(bed.probed(), [0u32; 0]);
}

#[tokio::test]
async fn lists_the_ports_and_probes_one() {
    let bed = Bed::new("modem-probe", false, false).await;
    // Each port is a symlink to a pseudo-terminal: another name for it.
    let real = |pty: usize| std::fs::canonicalize(bed.ptys[pty].path()).unwrap();
    let port = |name, pty, kind, configured| {
        let (path, alias_of) = (bed.port(name), real(pty).display().to_string());
        json!({ "path": path, "kind": kind, "alias_of": alias_of, "configured": configured, "in_use": false })
    };
    let want = [
        port("serial0", 0, "uart", true),
        port("ttyAMA0", 0, "uart", true),
        port("ttyACM0", 1, "usb", false),
        port("ttyUSB0", 2, "usb", false),
    ];
    // Listing opens nothing.
    assert_eq!(bed.ports().await, json!({ "ports": want }));
    assert_eq!(bed.probed(), [0u32; 0]);

    let found = json!({
        "port": bed.port("ttyACM0"), "outcome": "found", "speed": 115_200,
        "protocol": 2, "description": "MMDVM_HS_Hat-v1.6.1",
    });
    assert_eq!(
        bed.probe(&bed.port("ttyACM0")).await,
        (StatusCode::OK, found)
    );
    assert_eq!(bed.probed(), [115_200]);
    // A dev run has no supervisor: the configured modem is free.
    assert_eq!(bed.probe(&bed.port("serial0")).await.0, StatusCode::OK);
}

#[tokio::test]
async fn refuses_what_it_must_not_open() {
    let bed = Bed::new("modem-refuse", true, true).await;
    // Under s6 with no state to read, MMDVM-Host counts as running.
    let ports = bed.ports().await;
    let in_use: Vec<_> = (ports["ports"].as_array().unwrap().iter())
        .map(|p| (p["in_use"].as_bool().unwrap(), p["reason"].as_str()))
        .collect();
    let (held, gps) = ((true, Some("in_use")), (true, Some("assigned")));
    assert_eq!(in_use, [held, held, (false, None), gps]);
    let refusals = [
        (bed.port("ttyAMA0"), StatusCode::CONFLICT, "in_use"),
        (bed.port("serial0"), StatusCode::CONFLICT, "in_use"),
        (bed.port("ttyUSB0"), StatusCode::CONFLICT, "assigned"),
        (
            "/etc/passwd".to_owned(),
            StatusCode::BAD_REQUEST,
            "unknown_port",
        ),
        (
            format!("{}/../ttyACM0", bed.dev.display()),
            StatusCode::BAD_REQUEST,
            "unknown_port",
        ),
    ];
    for (port, status, code) in refusals {
        let (got, body) = bed.probe(&port).await;
        assert_eq!((got, body["code"].as_str()), (status, Some(code)), "{port}");
        assert!(!body["error"].as_str().unwrap().contains('/'), "{body}");
    }
    for body in [
        "{}",
        "not json",
        r#"{"port": 1}"#,
        r#"{"port": "x", "speed": 1}"#,
    ] {
        let (status, reply) = bed.probe_body(body).await;
        assert_eq!(
            (status, reply["code"].as_str()),
            (StatusCode::BAD_REQUEST, Some("bad_request"))
        );
    }
    // One at a time: the serial lock is held by another probe or an apply.
    let held = Arc::clone(&bed.serial_lock).try_lock_owned().unwrap();
    let (status, body) = bed.probe(&bed.port("ttyACM0")).await;
    assert_eq!(
        (status, body["code"].as_str()),
        (StatusCode::CONFLICT, Some("busy"))
    );
    drop(held);
    assert_eq!(bed.probed(), [0u32; 0]);
    assert_eq!(bed.probe(&bed.port("ttyACM0")).await.0, StatusCode::OK);
    drop(bed.t);
}

/// Each port's reason in the list, and each probe's refusal code and words.
async fn refused_everywhere(bed: &Bed, code: &str, words: &str) {
    let ports = bed.ports().await;
    for port in ports["ports"].as_array().unwrap() {
        assert_eq!(
            (&port["in_use"], &port["reason"]),
            (&json!(true), &json!(code))
        );
    }
    for port in ["ttyACM0", "ttyUSB0", "serial0"] {
        let (status, body) = bed.probe(&bed.port(port)).await;
        let want = json!({ "code": code, "error": words });
        assert_eq!((status, body), (StatusCode::CONFLICT, want), "{port}");
    }
}

/// While MMDVM-Host may be up, a modem port that can't be read from the
/// render refuses every port and opens none (#516).
#[tokio::test]
async fn an_unknown_modem_port_refuses_every_port() {
    let bed = Bed::new("modem-unknown", true, false).await;
    let ini = bed.t.paths.rendered_dir.join("MMDVM-Host.ini");
    std::fs::remove_file(&ini).unwrap();
    let words = http::MODEM_PORT_UNKNOWN;
    refused_everywhere(&bed, "modem_port_unknown", words).await;
    // Unreadable, to root too: a directory in its place.
    std::fs::create_dir(&ini).unwrap();
    refused_everywhere(&bed, "modem_port_unknown", words).await;
    assert_eq!(bed.probed(), [0u32; 0]);
}

/// A config file that isn't TOML refuses every port, in its own words, not
/// the screen and GPS ones (#516).
#[tokio::test]
async fn an_unreadable_config_refuses_every_port_in_its_own_words() {
    let bed = Bed::new("modem-config", false, false).await;
    std::fs::write(&bed.t.paths.config, "not toml").unwrap();
    refused_everywhere(&bed, "config_unreadable", http::CONFIG_UNREADABLE).await;
    assert_eq!(bed.probed(), [0u32; 0]);
}

fn assert_failed(status: StatusCode, body: &Value, words: &str) {
    let want = json!({ "code": "failed", "error": words });
    assert_eq!((status, body), (StatusCode::INTERNAL_SERVER_ERROR, &want));
}

/// A probe whose task panics is a `500` and a log line, not a `200`; the
/// serial lock is free again afterwards (#517).
#[tokio::test]
async fn a_panicking_probe_is_500() {
    crate::app::security_tests::capture_logs();
    let bed = Bed::new("modem-panic", false, false).await;
    bed.script.log.lock().unwrap().panic_next = true;
    let (status, body) = bed.probe(&bed.port("ttyACM0")).await;
    assert_failed(status, &body, http::PROBE_FAILED);
    let logs = crate::app::security_tests::take_logs();
    let line = "the modem probe's task panicked route=\"/api/v1/modem/probe\"";
    assert!(logs.contains("ERROR") && logs.contains(line), "{logs}");
    assert!(
        !logs.contains("ttyACM0") && !logs.contains("expected"),
        "{logs}"
    );
    // Not refused as busy: the lock went with the panic.
    assert_eq!(bed.probe(&bed.port("ttyACM0")).await.0, StatusCode::OK);
}

/// A port list whose task panics is a `500`, not an empty list (#517).
#[tokio::test]
async fn a_panicking_port_list_is_500() {
    crate::app::security_tests::capture_logs();
    let t = crate::apply::tests::TempLayout::new("modem-list-panic");
    let state = State::new(
        t.paths.clone(),
        Arc::new(crate::apply::tests::Recorder::default()),
    );
    let res = http::list_with(&state, |_, _| {
        panic!("listing panicked (expected by this test)")
    })
    .await;
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    assert_failed(status, &body, http::LIST_FAILED);
    let logs = crate::app::security_tests::take_logs();
    assert!(
        logs.contains("the modem probe's task panicked route=\"/api/v1/modem/ports\""),
        "{logs}"
    );
}

/// A task cancelled as the server shuts down is a `500` too.
#[tokio::test]
async fn a_cancelled_task_is_500() {
    crate::app::security_tests::capture_logs();
    let task = tokio::spawn(std::future::pending::<()>());
    task.abort();
    let cancelled = task.await.unwrap_err();
    let res = http::failed(http::PROBE_PATH, &cancelled, http::PROBE_FAILED);
    assert_eq!(res.status(), StatusCode::INTERNAL_SERVER_ERROR);
    let logs = crate::app::security_tests::take_logs();
    assert!(
        logs.contains("the modem probe's task was cancelled"),
        "{logs}"
    );
}

/// The web app's copies of the server's words: the demo answers with them,
/// and the plain-language test checks them.
#[test]
fn the_web_app_has_the_servers_words() {
    let demo = include_str!("../../../../web/src/demo/modem.ts");
    let refusals = [http::IN_USE, http::ASSIGNED, http::CHOOSE_PORT];
    let unknown = [http::MODEM_PORT_UNKNOWN, http::CONFIG_UNREADABLE];
    for words in refusals.into_iter().chain(unknown).chain([NO_ANSWER]) {
        assert!(demo.contains(words), "{words}");
    }
    let checked = include_str!("../../../../web/src/modem/api.test.ts");
    let reasons = [
        Unavailable::Permission,
        Unavailable::Missing,
        Unavailable::NotSerial,
    ];
    let reasons = reasons
        .into_iter()
        .chain([Unavailable::InUse, Unavailable::Io]);
    let words = [UNKNOWN_PROTOCOL, http::BUSY, http::LIST_FAILED]
        .into_iter()
        .chain([http::PROBE_FAILED])
        .chain(reasons.map(Unavailable::message));
    for words in words {
        assert!(checked.contains(words), "{words}");
    }
}
