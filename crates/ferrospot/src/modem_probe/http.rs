//! The probe's routes: `GET /api/v1/modem/ports` and
//! `POST /api/v1/modem/probe`.
//!
//! **Busy rule.** A port is in use while a service that opens it may have
//! it open: MMDVM-Host with the `[Modem] UARTPort` of its rendered
//! `MMDVM-Host.ini`, and MMDVM-Display with the `[Nextion] Port` of its
//! rendered `MMDVM-Display.ini` (a screen on its own serial device). "May
//! have it open" is every run state but `stopped`, `off` and
//! `waiting_for_config`; `unknown` counts as in use under a supervisor
//! (its state couldn't be read), and as free without one (a development
//! run, where FerroSpot starts no services). Ports are compared after
//! symlinks, so `serial0` and `ttyAMA0` are the same port.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::Json;
use axum::Router;
use axum::extract::State as AxState;
use axum::extract::rejection::JsonRejection;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::ports::{Device, Kind};
use super::{Outcome, Prober, Unavailable};
use crate::app::State;
use crate::auth::policy::RouterExt as _;
use crate::supervise::RunState;

pub const PORTS_PATH: &str = "/api/v1/modem/ports";
pub const PROBE_PATH: &str = "/api/v1/modem/probe";

/// Largest request body: one port path.
const BODY_LIMIT: usize = 1024;

/// Longest rendered INI file read for the port it names.
const MAX_INI: u64 = 64 * 1024;

pub(super) const CHOOSE_PORT: &str =
    "That isn't a serial port this hotspot has. Choose a port from the list, then try again.";
pub(super) const IN_USE: &str = "The station is using this modem right now, so it can't be tested. See its details on the dashboard, or change the modem in Settings.";
pub(super) const PROBE_RUNNING: &str =
    "Another modem test is still running. Wait a few seconds, then try again.";

pub fn routes() -> Router<Arc<State>> {
    Router::new()
        .api_route(PORTS_PATH, get(list))
        .api_route(PROBE_PATH, post(probe))
        .layer(axum::extract::DefaultBodyLimit::max(BODY_LIMIT))
}

/// The services that open a serial port, and their rendered files.
#[derive(Debug, Clone)]
struct Station {
    scan_dir: Option<PathBuf>,
    rendered_dir: PathBuf,
}

impl Station {
    fn of(state: &State) -> Self {
        Self {
            scan_dir: state.services.scan_dir().map(Path::to_path_buf),
            rendered_dir: state.paths.rendered_dir.clone(),
        }
    }

    /// The modem port the applied settings use, after symlinks.
    fn modem_port(&self) -> Option<PathBuf> {
        self.ini_port("MMDVM-Host.ini", "Modem", "UARTPort")
    }

    /// The display's own serial port, after symlinks.
    fn display_port(&self) -> Option<PathBuf> {
        self.ini_port("MMDVM-Display.ini", "Nextion", "Port")
            .filter(|p| p.is_absolute())
    }

    fn ini_port(&self, file: &str, section: &str, key: &str) -> Option<PathBuf> {
        let text = read_capped(&self.rendered_dir.join(file))?;
        let port = Path::new(ini_value(&text, section, key)?);
        Some(std::fs::canonicalize(port).unwrap_or_else(|_| port.to_path_buf()))
    }

    /// The ports a running service may hold now.
    fn held(&self) -> Vec<PathBuf> {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        let services =
            crate::supervise::read_all(self.scan_dir.as_deref(), &self.rendered_dir, now);
        let supervised = self.scan_dir.is_some();
        let may_hold = |name: &str| {
            services
                .iter()
                .any(|s| s.name == name && holds(s.state, supervised))
        };
        let mut out = Vec::new();
        if may_hold("mmdvm-host") {
            out.extend(self.modem_port());
        }
        if may_hold("mmdvm-display") {
            out.extend(self.display_port());
        }
        out
    }
}

/// Whether a service in `state` may have its port open.
fn holds(state: RunState, supervised: bool) -> bool {
    match state {
        RunState::Stopped | RunState::Off | RunState::WaitingForConfig => false,
        RunState::Unknown => supervised,
        RunState::Running
        | RunState::Starting
        | RunState::WaitingForNetwork
        | RunState::Restarting
        | RunState::Stopping => true,
    }
}

/// A small text file, or `None` when it is missing, too big or not text.
fn read_capped(path: &Path) -> Option<String> {
    use std::io::Read as _;
    let mut text = String::new();
    std::fs::File::open(path)
        .ok()?
        .take(MAX_INI)
        .read_to_string(&mut text)
        .ok()?;
    Some(text)
}

/// `key`'s value in `[section]` of an INI text.
fn ini_value<'a>(text: &'a str, section: &str, key: &str) -> Option<&'a str> {
    let mut inside = false;
    for line in text.lines().map(str::trim) {
        if let Some(name) = line.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
            inside = name == section;
        } else if inside
            && let Some((k, v)) = line.split_once('=')
            && k.trim() == key
        {
            return Some(v.trim()).filter(|v| !v.is_empty());
        }
    }
    None
}

/// One port in `GET /api/v1/modem/ports`.
#[derive(Debug, Serialize)]
struct PortInfo {
    path: String,
    kind: Kind,
    /// The port this one is another name for (`serial0` → `ttyAMA0`).
    #[serde(skip_serializing_if = "Option::is_none")]
    alias_of: Option<String>,
    /// The applied settings' modem port.
    configured: bool,
    /// A running service may hold it ([busy rule](self)): it can't be
    /// probed.
    in_use: bool,
}

fn port_info(device: Device, configured: Option<&Path>, held: &[PathBuf]) -> PortInfo {
    PortInfo {
        path: device.path.display().to_string(),
        kind: device.kind,
        alias_of: device.alias_of.map(|p| p.display().to_string()),
        configured: configured == Some(device.target.as_path()),
        in_use: held.contains(&device.target),
    }
}

fn ports_now(prober: &Prober, station: &Station) -> Vec<PortInfo> {
    let configured = station.modem_port();
    let held = station.held();
    prober
        .devices
        .list()
        .into_iter()
        .map(|d| port_info(d, configured.as_deref(), &held))
        .collect()
}

/// `GET /api/v1/modem/ports`.
async fn list(AxState(state): AxState<Arc<State>>) -> Json<serde_json::Value> {
    let prober = state.modem.clone();
    let station = Station::of(&state);
    let ports = tokio::task::spawn_blocking(move || ports_now(&prober, &station))
        .await
        .unwrap_or_default();
    Json(json!({ "ports": ports }))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ProbeRequest {
    port: String,
}

/// Why a probe wasn't started.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Refusal {
    UnknownPort,
    InUse,
}

fn refuse(status: StatusCode, code: &str, message: &str) -> Response {
    (status, Json(json!({ "code": code, "error": message }))).into_response()
}

impl IntoResponse for Refusal {
    fn into_response(self) -> Response {
        match self {
            Self::UnknownPort => refuse(StatusCode::BAD_REQUEST, "unknown_port", CHOOSE_PORT),
            Self::InUse => refuse(StatusCode::CONFLICT, "in_use", IN_USE),
        }
    }
}

/// The body of a probe's `200`.
#[derive(Debug, Serialize)]
struct Probed {
    port: String,
    #[serde(flatten)]
    outcome: Outcome,
}

/// Check the port, then probe it. Blocks.
fn check_and_probe(prober: &Prober, station: &Station, port: &str) -> Result<Outcome, Refusal> {
    let device = prober.devices.get(port).ok_or(Refusal::UnknownPort)?;
    if station.held().contains(&device.target) {
        return Err(Refusal::InUse);
    }
    Ok(super::probe(
        prober.opener.as_ref(),
        &device.target,
        &prober.timing,
    ))
}

/// `POST /api/v1/modem/probe`.
async fn probe(
    AxState(state): AxState<Arc<State>>,
    body: Result<Json<ProbeRequest>, JsonRejection>,
) -> Response {
    let Ok(Json(ProbeRequest { port })) = body else {
        return refuse(StatusCode::BAD_REQUEST, "bad_request", CHOOSE_PORT);
    };
    // Held by the blocking task, so a request that goes away doesn't free
    // the lock while its probe still runs.
    let Ok(running) = Arc::clone(&state.modem.running).try_lock_owned() else {
        return refuse(StatusCode::CONFLICT, "probe_running", PROBE_RUNNING);
    };
    let prober = state.modem.clone();
    let station = Station::of(&state);
    let requested = port.clone();
    let result = tokio::task::spawn_blocking(move || {
        let _running = running;
        check_and_probe(&prober, &station, &requested)
    })
    .await
    .unwrap_or(Ok(Outcome::unavailable(Unavailable::Io)));
    match result {
        Ok(outcome) => {
            tracing::info!(port, ?outcome, "modem probe");
            Json(Probed { port, outcome }).into_response()
        }
        Err(refusal) => refusal.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_one_key_of_one_section() {
        let ini = "[General]\nUARTPort=/dev/wrong\n\n[Modem]\nProtocol=uart\n UARTPort = /dev/ttyAMA0 \n[Other]\nUARTPort=/dev/x\n";
        assert_eq!(ini_value(ini, "Modem", "UARTPort"), Some("/dev/ttyAMA0"));
        assert_eq!(ini_value(ini, "Modem", "Missing"), None);
        assert_eq!(ini_value("[Modem]\nUARTPort=\n", "Modem", "UARTPort"), None);
        assert_eq!(
            ini_value("[Modem]\nnot a pair\n", "Modem", "UARTPort"),
            None
        );
    }

    #[test]
    fn which_states_hold_the_port() {
        for state in [
            RunState::Running,
            RunState::Starting,
            RunState::WaitingForNetwork,
            RunState::Restarting,
            RunState::Stopping,
        ] {
            assert!(holds(state, false), "{state:?}");
        }
        for state in [RunState::Stopped, RunState::Off, RunState::WaitingForConfig] {
            assert!(!holds(state, true), "{state:?}");
        }
        assert!(holds(RunState::Unknown, true));
        assert!(!holds(RunState::Unknown, false));
    }

    #[test]
    fn a_missing_or_unreadable_file_names_no_port() {
        let station = Station {
            scan_dir: None,
            rendered_dir: PathBuf::from("/nonexistent/fsp-rendered"),
        };
        assert_eq!(station.modem_port(), None);
        assert!(read_capped(Path::new("/")).is_none(), "a directory");
    }
}
