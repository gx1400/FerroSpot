//! Run state of the managed services, from the supervisor (#115).
//!
//! `s6-supervise` keeps each service's state in a 35-byte file,
//! `<scan dir>/<service>/supervise/status`, rewritten atomically on every
//! change. Reading it is a `stat` and a 35-byte read per service; no process
//! is spawned per request, which matters on a Pi Zero 2 W. Only the services
//! in [`MANAGED`] are read, never a name from the request.
//!
//! Layout (s6 2.10 and later; checked against s6 2.15.1.0 in the image):
//!
//! | bytes | field                                                  |
//! |-------|--------------------------------------------------------|
//! | 0-11  | TAI64N stamp of the last up/down change                |
//! | 12-23 | TAI64N stamp of the last readiness change              |
//! | 24-31 | pid, big-endian (0 = down)                             |
//! | 32-33 | wait status of the last exit, big-endian               |
//! | 34    | flags: 1 paused, 2 finishing, 4 want up, 8 ready       |
//!
//! Anything else (not running under s6, a missing or odd-sized file, a
//! stamp that isn't TAI64) reads as "unknown", never as an error.

use std::io::Read as _;
use std::path::Path;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::Json;
use axum::extract::State as AxState;
use serde::Serialize;

use crate::apply::MANAGED;

/// `S6_SVSTATUS_SIZE`.
const STATUS_SIZE: usize = 35;
/// TAI64 label of the Unix epoch as skalibs writes it: 2^62 plus TAI-UTC,
/// 37 s since 2017 (no leap second has been added since, and none will be
/// after 2035). Only used for "up for N minutes", so a future leap second
/// would at worst make that one second off.
const TAI64_UNIX_EPOCH: u64 = (1 << 62) + 37;

const FLAG_FINISHING: u8 = 1 << 1;
const FLAG_WANT_UP: u8 = 1 << 2;
const FLAG_READY: u8 = 1 << 3;

/// The rendered radio files: every valid config produces one of them
/// (`MMDVM-Host.ini` for an MMDVM modem, `m17-gateway.ini` on the SX1255).
/// When one exists but a service's own file doesn't, that service is
/// switched off in the config.
const ALWAYS_RENDERED: &[&str] = &["MMDVM-Host.ini", ferrospot_config::m17::M17_GATEWAY_INI];

/// Written in a service's directory by `wait-for-dns` while its run script
/// waits for the host names the program must resolve at start (#143).
const DNS_WAIT: &str = "dns-wait";

/// Written in a service's directory by `backoff-finish` after the program
/// exited on its own (#742): `<exits in a row> <delay s> <next try, Unix
/// s>`. Until the next try, the run script waits (`backoff-wait`).
const BACKOFF: &str = "backoff";

/// Written in m17-gateway's directory by its run script while the
/// reflector it links to isn't in the host files (#742): the name.
const REFLECTOR_WAIT: &str = "reflector-wait";

/// Both files are one short line; a larger file isn't one of them.
const MARKER_MAX: u64 = 64;

/// One decoded status file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Status {
    /// TAI64 seconds of the last up/down change.
    pub stamp: u64,
    /// Process id; 0 when down.
    pub pid: u64,
    /// Wait status of the last exit (`/metrics`, #299).
    pub wstat: u16,
    pub finishing: bool,
    pub want_up: bool,
    pub ready: bool,
}

fn be64(b: &[u8]) -> u64 {
    let mut a = [0u8; 8];
    a.copy_from_slice(&b[..8]);
    u64::from_be_bytes(a)
}

/// Decode a status file. `None` unless it is exactly the s6 layout.
#[must_use]
pub fn parse(bytes: &[u8]) -> Option<Status> {
    if bytes.len() != STATUS_SIZE {
        return None;
    }
    let stamp = be64(&bytes[0..8]);
    let nanos = u32::from_be_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
    // TAI64 labels of real dates have only bit 62 of the top two set.
    if stamp >> 62 != 1 || nanos >= 1_000_000_000 {
        return None;
    }
    let pid = be64(&bytes[24..32]);
    if pid > i32::MAX as u64 {
        return None;
    }
    let flags = bytes[34];
    Some(Status {
        stamp,
        pid,
        wstat: u16::from_be_bytes([bytes[32], bytes[33]]),
        finishing: flags & FLAG_FINISHING != 0,
        want_up: flags & FLAG_WANT_UP != 0,
        ready: flags & FLAG_READY != 0,
    })
}

/// What a service is doing, as the dashboard shows it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RunState {
    /// Up (and ready, if it reports readiness).
    Running,
    /// Up, but hasn't reported ready yet.
    Starting,
    /// Up, idling until a config renders its file.
    WaitingForConfig,
    /// Up, idling because the config switches it off.
    Off,
    /// Up, waiting for DNS before it starts the program (#143).
    WaitingForNetwork,
    /// Up, holding the next start: the program kept exiting (#742).
    BackingOff,
    /// Up, m17-gateway waiting for its reflector to be listed (#742).
    WaitingForReflector,
    /// Down or stopping, and the supervisor is bringing it back.
    Restarting,
    /// Stopping, and not wanted up.
    Stopping,
    /// Down, and not wanted up.
    Stopped,
    /// No supervisor state to read.
    Unknown,
}

/// What the rendered files say about a service.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Configured {
    Yes,
    Waiting,
    Off,
}

/// Map a status to a state. `notifies`: the service reports readiness
/// (has a `notification-fd` file), so "up but not ready" means starting.
#[must_use]
pub fn classify(st: &Status, notifies: bool, configured: Configured) -> RunState {
    match (st.pid != 0, st.finishing, st.want_up) {
        (true, false, _) if notifies && !st.ready => RunState::Starting,
        (true, false, _) => match configured {
            Configured::Yes => RunState::Running,
            Configured::Waiting => RunState::WaitingForConfig,
            Configured::Off => RunState::Off,
        },
        (true, true, false) => RunState::Stopping,
        (false, _, false) => RunState::Stopped,
        (_, _, true) => RunState::Restarting,
    }
}

/// One service in `GET /api/v1/services`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Service {
    /// s6 service name (`mosquitto`, `mmdvm-host`, `dmrgateway`, `ysfgateway`).
    pub name: &'static str,
    pub state: RunState,
    /// Seconds since the last up/down change; absent when unknown.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub for_secs: Option<u64>,
    #[serde(flatten)]
    pub pause: Pause,
}

/// Why a service that s6 sees as up isn't running its program (#742).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Pause {
    /// `BackingOff`: when the next start comes, Unix seconds.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_try: Option<u64>,
    /// `BackingOff`: the current delay between starts, seconds.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delay_secs: Option<u64>,
    /// `WaitingForReflector`: the reflector that isn't listed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reflector: Option<String>,
}

/// Body of `GET /api/v1/services`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Report {
    pub services: Vec<Service>,
    /// Restarts waiting for a call to end (#179, `apply/idle.rs`).
    pub waiting: Vec<crate::apply::idle::Wait>,
}

/// The status file of the service in `service_dir`.
pub(crate) fn read_status(service_dir: &Path) -> Option<Status> {
    let path = service_dir.join("supervise").join("status");
    // Only a regular file of the right size: never block on a FIFO or read
    // a large file.
    let meta = std::fs::metadata(&path).ok()?;
    if !meta.is_file() || meta.len() != STATUS_SIZE as u64 {
        return None;
    }
    parse(&read_capped(std::fs::File::open(&path).ok()?)?)
}

/// At most one byte more than a status file, so a file that grew after the
/// size check is rejected by `parse` instead of read whole. `None` on a read
/// error.
fn read_capped(file: impl std::io::Read) -> Option<Vec<u8>> {
    let mut buf = Vec::with_capacity(STATUS_SIZE + 1);
    file.take(STATUS_SIZE as u64 + 1)
        .read_to_end(&mut buf)
        .ok()?;
    Some(buf)
}

fn configured(rendered_dir: &Path, file: &str) -> Configured {
    if file == "mqtt-mode" {
        // The broker runs unless the config picks an external one.
        let mode = std::fs::read_to_string(rendered_dir.join(file)).unwrap_or_default();
        return if mode.trim() == "external" {
            Configured::Off
        } else {
            Configured::Yes
        };
    }
    if rendered_dir.join(file).is_file() {
        Configured::Yes
    } else if ALWAYS_RENDERED
        .iter()
        .any(|f| rendered_dir.join(f).is_file())
    {
        Configured::Off
    } else {
        Configured::Waiting
    }
}

/// State of every managed service. `scan_dir` `None` (not under s6) reads
/// all as unknown.
#[must_use]
pub fn read_all(scan_dir: Option<&Path>, rendered_dir: &Path, now_unix: u64) -> Vec<Service> {
    let now = now_unix.saturating_add(TAI64_UNIX_EPOCH);
    MANAGED
        .iter()
        .map(|&(file, name)| {
            let dir = scan_dir.map(|d| d.join(name));
            match dir.as_deref().and_then(read_status) {
                Some(st) => {
                    let has = |f: &str| dir.as_deref().is_some_and(|d| d.join(f).is_file());
                    let state =
                        match classify(&st, has("notification-fd"), configured(rendered_dir, file))
                        {
                            // The run script is up, but the program not yet.
                            RunState::Running if has(DNS_WAIT) => RunState::WaitingForNetwork,
                            state => state,
                        };
                    let (state, pause) = match (state, dir.as_deref()) {
                        (
                            RunState::Running | RunState::Starting | RunState::WaitingForNetwork,
                            Some(d),
                        ) => paused(d, name, now_unix).unwrap_or((state, Pause::default())),
                        _ => (state, Pause::default()),
                    };
                    Service {
                        name,
                        state,
                        for_secs: Some(now.saturating_sub(st.stamp)),
                        pause,
                    }
                }
                None => unknown(name),
            }
        })
        .collect()
}

/// A run script that is up but holding its program back (#742): a
/// back-off whose next try is still to come, or m17-gateway's reflector
/// wait.
fn paused(dir: &Path, name: &str, now_unix: u64) -> Option<(RunState, Pause)> {
    if let Some((delay, next)) = marker(&dir.join(BACKOFF))
        .as_deref()
        .and_then(parse_backoff)
        .filter(|&(_, next)| next > now_unix)
    {
        let pause = Pause {
            next_try: Some(next),
            delay_secs: Some(delay),
            reflector: None,
        };
        return Some((RunState::BackingOff, pause));
    }
    if name != "m17-gateway" {
        return None;
    }
    let text = marker(&dir.join(REFLECTOR_WAIT))?;
    let reflector = text.trim();
    // The name goes into the page: only a plain one, else none.
    let plain = !reflector.is_empty()
        && reflector.len() <= 32
        && reflector.bytes().all(|b| b.is_ascii_graphic() || b == b' ');
    let pause = Pause {
        reflector: plain.then(|| reflector.to_owned()),
        ..Pause::default()
    };
    Some((RunState::WaitingForReflector, pause))
}

/// A small regular file's text; `None` when absent, larger than a marker
/// line or not UTF-8.
fn marker(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MARKER_MAX {
        return None;
    }
    let mut text = String::new();
    std::fs::File::open(path)
        .ok()?
        .take(MARKER_MAX)
        .read_to_string(&mut text)
        .ok()?;
    Some(text)
}

/// `backoff-finish`'s line as (delay, next try).
fn parse_backoff(text: &str) -> Option<(u64, u64)> {
    let mut it = text.split_whitespace().map(str::parse::<u64>);
    let (Some(Ok(_exits)), Some(Ok(delay)), Some(Ok(next)), None) =
        (it.next(), it.next(), it.next(), it.next())
    else {
        return None;
    };
    Some((delay, next))
}

fn unknown(name: &'static str) -> Service {
    Service {
        name,
        state: RunState::Unknown,
        for_secs: None,
        pause: Pause::default(),
    }
}

/// One read at a time: requests queue instead of filling the blocking pool.
static READS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

/// `GET /api/v1/services`: each managed service's state from the supervisor.
pub async fn get(AxState(state): AxState<Arc<crate::app::State>>) -> Json<Report> {
    let scan_dir = state.services.scan_dir().map(Path::to_path_buf);
    let rendered_dir = state.paths.rendered_dir.clone();
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    // The semaphore is never closed, so this always gets a permit.
    let _permit = READS.acquire().await.ok();
    let services =
        tokio::task::spawn_blocking(move || read_all(scan_dir.as_deref(), &rendered_dir, now))
            .await
            .ok();
    let mut report = report(services);
    report.waiting = state.feed.waits().list();
    Json(report)
}

/// The answer for a read that finished, or all unknown if it panicked.
fn report(services: Option<Vec<Service>>) -> Report {
    Report {
        waiting: Vec::new(),
        services: services
            .unwrap_or_else(|| MANAGED.iter().map(|&(_, name)| unknown(name)).collect()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::apply::tests::{Recorder, TempLayout};
    use crate::apply::{S6, Services};
    use std::path::PathBuf;

    /// `/run/service/mosquitto/supervise/status` from the image, 8 s after
    /// start; `s6-svstat` said `up (pid 85 pgid 85) 8 seconds`.
    const UP: [u8; 35] = [
        0x40, 0, 0, 0, 0x6b, 0x24, 0xa4, 0x2a, 0x15, 0xe0, 0x2f, 0x28, 0x40, 0, 0, 0, 0x6b, 0x24,
        0xa4, 0x2a, 0x15, 0x53, 0x22, 0xc2, 0, 0, 0, 0, 0, 0, 0, 0x55, 0, 0, 0x04,
    ];
    /// Unix time when `UP` was read.
    const UP_NOW: u64 = 1_797_563_405;
    /// `ysfgateway` after `s6-svc -d`: `down (signal SIGTERM) 2 seconds,
    /// normally up, ready 2 seconds`.
    const DOWN: [u8; 35] = [
        0x40, 0, 0, 0, 0x6b, 0x24, 0xa4, 0x32, 0x18, 0xe5, 0x16, 0x9d, 0x40, 0, 0, 0, 0x6b, 0x24,
        0xa4, 0x32, 0x18, 0xe7, 0xf9, 0x39, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x0f, 0x08,
    ];

    fn with_flags(mut b: [u8; 35], flags: u8) -> [u8; 35] {
        b[34] = flags;
        b
    }

    #[test]
    fn parses_real_up_and_down_files() {
        let up = parse(&UP).unwrap();
        assert_eq!(up.pid, 85);
        assert!(up.want_up && !up.ready && !up.finishing);
        assert_eq!(UP_NOW + TAI64_UNIX_EPOCH - up.stamp, 8, "matches s6-svstat");

        let down = parse(&DOWN).unwrap();
        assert_eq!(down.pid, 0);
        assert_eq!(down.wstat, 0x0f, "killed by SIGTERM");
        assert!(!down.want_up && down.ready);
        assert_eq!(classify(&down, false, Configured::Yes), RunState::Stopped);
    }

    #[test]
    fn classifies_every_state() {
        let up = parse(&UP).unwrap();
        assert_eq!(classify(&up, false, Configured::Yes), RunState::Running);
        assert_eq!(
            classify(&up, false, Configured::Waiting),
            RunState::WaitingForConfig
        );
        assert_eq!(classify(&up, false, Configured::Off), RunState::Off);
        // Readiness only counts for services that report it.
        assert_eq!(classify(&up, true, Configured::Yes), RunState::Starting);
        let ready = parse(&with_flags(UP, 0x04 | 0x08)).unwrap();
        assert_eq!(classify(&ready, true, Configured::Yes), RunState::Running);
        // Down but wanted up: between a crash and the next start.
        let crashed = parse(&with_flags(DOWN, 0x04)).unwrap();
        assert_eq!(
            classify(&crashed, false, Configured::Yes),
            RunState::Restarting
        );
        // Finish script running.
        let restarting = parse(&with_flags(UP, 0x02 | 0x04)).unwrap();
        assert_eq!(
            classify(&restarting, false, Configured::Yes),
            RunState::Restarting
        );
        let stopping = parse(&with_flags(UP, 0x02)).unwrap();
        assert_eq!(
            classify(&stopping, false, Configured::Yes),
            RunState::Stopping
        );
    }

    #[test]
    fn rejects_truncated_padded_and_garbage_files() {
        assert_eq!(parse(&UP[..34]), None);
        assert_eq!(parse(&[UP.as_slice(), &[0]].concat()), None);
        assert_eq!(parse(&[]), None);
        assert_eq!(parse(&[0xff; 35]), None, "not a TAI64 label");
        assert_eq!(parse(&[0; 35]), None);
        let mut bad_nanos = UP;
        bad_nanos[8..12].copy_from_slice(&1_000_000_000u32.to_be_bytes());
        assert_eq!(parse(&bad_nanos), None);
        let mut bad_pid = UP;
        bad_pid[24..32].copy_from_slice(&u64::MAX.to_be_bytes());
        assert_eq!(parse(&bad_pid), None);
    }

    /// A scan directory with the given status file per service.
    struct Scan {
        t: TempLayout,
        scan: PathBuf,
    }

    impl Scan {
        fn new(tag: &str) -> Self {
            let t = TempLayout::new(tag);
            let scan = t.root.join("service");
            std::fs::create_dir_all(&t.paths.rendered_dir).unwrap();
            Self { t, scan }
        }
        fn status(&self, svc: &str, bytes: &[u8]) {
            let dir = self.scan.join(svc).join("supervise");
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("status"), bytes).unwrap();
        }
        fn rendered(&self, file: &str, contents: &str) {
            std::fs::write(self.t.paths.rendered_dir.join(file), contents).unwrap();
        }
        fn read(&self) -> Vec<(&'static str, RunState, Option<u64>)> {
            read_all(Some(&self.scan), &self.t.paths.rendered_dir, UP_NOW)
                .into_iter()
                .map(|s| (s.name, s.state, s.for_secs))
                .collect()
        }
    }

    #[test]
    fn reads_each_managed_service_from_its_status_file() {
        let s = Scan::new("sv-read");
        for svc in [
            "mosquitto",
            "mmdvm-host",
            "dmrgateway",
            "ysfgateway",
            "mmdvm-display",
            "dstargateway",
            "m17-gateway",
        ] {
            s.status(svc, &UP);
        }
        s.rendered("MMDVM-Host.ini", "");
        s.rendered("DMRGateway.ini", "");
        assert_eq!(
            s.read(),
            [
                ("mosquitto", RunState::Running, Some(8)),
                ("mmdvm-host", RunState::Running, Some(8)),
                ("dmrgateway", RunState::Running, Some(8)),
                // Config valid, YSF switched off: its file is absent.
                ("ysfgateway", RunState::Off, Some(8)),
                // `[display] type = "none"`.
                ("mmdvm-display", RunState::Off, Some(8)),
                // D-Star off (decision 79).
                ("dstargateway", RunState::Off, Some(8)),
                // Not an SX1255 radio.
                ("m17-gateway", RunState::Off, Some(8)),
            ]
        );
        s.rendered("MMDVM-Display.ini", "");
        assert_eq!(s.read()[4].1, RunState::Running);

        // The SX1255 radio: only m17-gateway's file, so MMDVM-Host is off,
        // not waiting for a config.
        std::fs::remove_file(s.t.paths.rendered_dir.join("MMDVM-Host.ini")).unwrap();
        s.rendered("m17-gateway.ini", "");
        let states: Vec<_> = s.read().into_iter().map(|(_, st, _)| st).collect();
        assert_eq!(states[1], RunState::Off);
        assert_eq!(states[6], RunState::Running);
        std::fs::remove_file(s.t.paths.rendered_dir.join("m17-gateway.ini")).unwrap();
        s.rendered("MMDVM-Host.ini", "");

        // External broker: mosquitto idles on purpose.
        s.rendered("mqtt-mode", "external\n");
        assert_eq!(s.read()[0].1, RunState::Off);
        s.rendered("mqtt-mode", "embedded\n");
        assert_eq!(s.read()[0].1, RunState::Running);

        // Readiness reporting service, not yet ready.
        std::fs::write(s.scan.join("dmrgateway/notification-fd"), "3\n").unwrap();
        assert_eq!(s.read()[2].1, RunState::Starting);
    }

    /// `wait-for-dns` keeps `ysfgateway` up while DNS isn't answering
    /// (#143): the dashboard says so instead of "Running".
    #[test]
    fn a_dns_wait_reads_waiting_for_network() {
        let s = Scan::new("sv-dns");
        for svc in ["mmdvm-host", "ysfgateway"] {
            s.status(svc, &UP);
        }
        s.rendered("MMDVM-Host.ini", "");
        s.rendered("YSFGateway.ini", "");
        std::fs::write(
            s.scan.join("ysfgateway").join(DNS_WAIT),
            "fcs999.xreflector.net\n",
        )
        .unwrap();
        let states: Vec<_> = s.read().into_iter().map(|(n, st, _)| (n, st)).collect();
        assert_eq!(
            states[1],
            ("mmdvm-host", RunState::Running),
            "local RF not held back"
        );
        assert_eq!(states[3], ("ysfgateway", RunState::WaitingForNetwork));
        assert_eq!(
            serde_json::to_value(RunState::WaitingForNetwork).unwrap(),
            "waiting_for_network"
        );

        // A leftover file never hides the config state: YSF switched off.
        std::fs::remove_file(s.t.paths.rendered_dir.join("YSFGateway.ini")).unwrap();
        assert_eq!(s.read()[3].1, RunState::Off);
        // A restart in progress still reads as restarting.
        s.status("ysfgateway", &with_flags(DOWN, 0x04));
        assert_eq!(s.read()[3].1, RunState::Restarting);

        // Wait over: the file is gone and the program runs.
        s.status("ysfgateway", &UP);
        s.rendered("YSFGateway.ini", "");
        std::fs::remove_file(s.scan.join("ysfgateway").join(DNS_WAIT)).unwrap();
        assert_eq!(s.read()[3].1, RunState::Running);
    }

    /// `backoff-finish` holds a program that keeps exiting (#742): the
    /// state says so until the next try, with its time and delay.
    #[test]
    fn a_backoff_reads_backing_off_until_the_next_try() {
        let s = Scan::new("sv-backoff");
        s.status("m17-gateway", &UP);
        s.rendered("m17-gateway.ini", "");
        let dir = s.scan.join("m17-gateway");
        let m17 = || read_all(Some(&s.scan), &s.t.paths.rendered_dir, UP_NOW)[6].clone();
        std::fs::write(dir.join(BACKOFF), format!("5 32 {}\n", UP_NOW + 20)).unwrap();
        let svc = m17();
        assert_eq!(svc.state, RunState::BackingOff);
        assert_eq!(
            serde_json::to_value(&svc).unwrap(),
            serde_json::json!({
                "name": "m17-gateway",
                "state": "backing_off",
                "for_secs": 8,
                "next_try": UP_NOW + 20,
                "delay_secs": 32,
            })
        );
        // The next try has come: the program runs (or is starting).
        std::fs::write(dir.join(BACKOFF), format!("5 32 {UP_NOW}\n")).unwrap();
        assert_eq!(m17().state, RunState::Running);
        assert_eq!(m17().pause, Pause::default());
        // A damaged or oversized file is no back-off.
        for bad in ["5 32\n", "5 x 9999999999\n", "1 2 3 4\n", &"9".repeat(80)] {
            std::fs::write(dir.join(BACKOFF), bad).unwrap();
            assert_eq!(m17().state, RunState::Running, "{bad:?}");
        }
        std::fs::write(dir.join(BACKOFF), b"5 32 \xff\n").unwrap();
        assert_eq!(m17().state, RunState::Running, "not UTF-8");
        // Down between two runs: s6's own state, not the file's.
        std::fs::write(dir.join(BACKOFF), format!("5 32 {}\n", UP_NOW + 20)).unwrap();
        s.status("m17-gateway", &with_flags(DOWN, 0x04));
        assert_eq!(m17().state, RunState::Restarting);
        // Switched off in the config: a leftover file doesn't matter.
        s.status("m17-gateway", &UP);
        std::fs::remove_file(s.t.paths.rendered_dir.join("m17-gateway.ini")).unwrap();
        s.rendered("MMDVM-Host.ini", "");
        assert_eq!(m17().state, RunState::Off);
    }

    /// m17-gateway's run script waits for a reflector its host files don't
    /// list (#742 part A); the state names it.
    #[test]
    fn a_reflector_wait_reads_waiting_for_reflector() {
        let s = Scan::new("sv-reflector");
        for svc in ["m17-gateway", "ysfgateway"] {
            s.status(svc, &UP);
            std::fs::write(s.scan.join(svc).join(REFLECTOR_WAIT), "M17-SEC\n").unwrap();
        }
        s.rendered("m17-gateway.ini", "");
        s.rendered("YSFGateway.ini", "");
        let read = || read_all(Some(&s.scan), &s.t.paths.rendered_dir, UP_NOW);
        let m17 = read()[6].clone();
        assert_eq!(m17.state, RunState::WaitingForReflector);
        assert_eq!(m17.pause.reflector.as_deref(), Some("M17-SEC"));
        assert_eq!(
            serde_json::to_value(&m17).unwrap()["state"],
            "waiting_for_reflector"
        );
        // Only m17-gateway has that wait.
        assert_eq!(read()[3].state, RunState::Running);
        // A name that isn't plain text isn't passed on; the state still is.
        let file = s.scan.join("m17-gateway").join(REFLECTOR_WAIT);
        for odd in ["\n", "M17\u{7}SEC\n", "Ä\n", &"M".repeat(40)] {
            std::fs::write(&file, odd).unwrap();
            let m17 = read()[6].clone();
            assert_eq!(m17.state, RunState::WaitingForReflector, "{odd:?}");
            assert_eq!(m17.pause.reflector, None, "{odd:?}");
        }
        std::fs::write(&file, "M".repeat(70)).unwrap();
        assert_eq!(read()[6].state, RunState::Running, "not a marker line");
        std::fs::remove_file(&file).unwrap();
        assert_eq!(read()[6].state, RunState::Running);
    }

    #[test]
    fn no_config_yet_reads_waiting() {
        let s = Scan::new("sv-wait");
        for svc in [
            "mmdvm-host",
            "dmrgateway",
            "ysfgateway",
            "mmdvm-display",
            "dstargateway",
            "m17-gateway",
        ] {
            s.status(svc, &UP);
        }
        let states: Vec<_> = s.read().into_iter().map(|(_, st, _)| st).collect();
        assert_eq!(
            states,
            [
                RunState::Unknown, // no mosquitto status file
                RunState::WaitingForConfig,
                RunState::WaitingForConfig,
                RunState::WaitingForConfig,
                RunState::WaitingForConfig,
                RunState::WaitingForConfig,
                RunState::WaitingForConfig,
            ]
        );
    }

    #[test]
    fn unreadable_or_odd_status_files_read_unknown() {
        let s = Scan::new("sv-odd");
        s.status("mosquitto", &UP[..20]); // truncated
        s.status("mmdvm-host", &[0x41; 35]); // garbage
        // A directory where the file should be.
        std::fs::create_dir_all(s.scan.join("dmrgateway/supervise/status")).unwrap();
        // ysfgateway: no service directory at all.
        for (_, state, for_secs) in s.read() {
            assert_eq!((state, for_secs), (RunState::Unknown, None));
        }
    }

    #[test]
    fn a_read_error_reads_unknown() {
        struct Failing;
        impl std::io::Read for Failing {
            fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
                Err(std::io::Error::other("EIO"))
            }
        }
        assert_eq!(read_capped(Failing), None);
        // A file that grew past the size check is cut one byte over, so
        // `parse` rejects it instead of reading it whole.
        let big = vec![0u8; 4096];
        assert_eq!(
            read_capped(&big[..]).map(|b| b.len()),
            Some(STATUS_SIZE + 1)
        );
    }

    #[test]
    fn a_panicked_read_answers_all_unknown() {
        let all = report(None).services;
        assert_eq!(all.len(), MANAGED.len());
        assert!(
            all.iter()
                .all(|s| s.state == RunState::Unknown && s.for_secs.is_none())
        );
        let one = vec![unknown("mosquitto")];
        assert_eq!(report(Some(one.clone())).services, one);
    }

    #[test]
    fn not_under_s6_reads_unknown() {
        let t = TempLayout::new("sv-none");
        let all = read_all(None, &t.paths.rendered_dir, UP_NOW);
        assert_eq!(all.len(), MANAGED.len());
        assert!(all.iter().all(|s| s.state == RunState::Unknown));
    }

    #[test]
    fn only_fixed_plain_service_names_are_read() {
        // The names come from this constant only; none can leave the scan
        // directory.
        for &(file, name) in MANAGED {
            assert!(
                !name.is_empty()
                    && name
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'),
                "{name}"
            );
            assert!(!file.contains('/') && !file.starts_with('.'), "{file}");
        }
        for always in ALWAYS_RENDERED {
            assert!(MANAGED.iter().any(|&(f, _)| f == *always), "{always}");
        }
        // The S6 implementation exposes its scan directory; the test double
        // (and anything not under s6) has none.
        let s6 = S6::new(PathBuf::from("/run/service"));
        assert_eq!(s6.scan_dir(), Some(Path::new("/run/service")));
        assert_eq!(Recorder::default().scan_dir(), None);
    }
}
