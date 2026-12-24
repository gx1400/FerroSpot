//! The probe's routes: `GET /api/v1/modem/ports` and
//! `POST /api/v1/modem/probe`. Both are signed in only
//! ([`crate::auth::policy::ROUTES`]).

use std::sync::Arc;

use axum::Json;
use axum::Router;
use axum::extract::State as AxState;
use axum::extract::rejection::JsonRejection;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::busy::Station;
use super::ports::Kind;
use super::{Outcome, Prober, Refusal};
use crate::app::State;
use crate::auth::policy::RouterExt as _;

pub const PORTS_PATH: &str = "/api/v1/modem/ports";
pub const PROBE_PATH: &str = "/api/v1/modem/probe";

/// Largest request body: one port path.
const BODY_LIMIT: usize = 1024;

pub(super) const CHOOSE_PORT: &str =
    "That isn't a serial port this hotspot has. Choose a port from the list, then try again.";
pub(super) const IN_USE: &str = "The station is using this modem right now, so it can't be tested. See its details on the dashboard, or change the modem in Settings.";
pub(super) const ASSIGNED: &str = "The settings give this port to the screen or the GPS receiver, so it can't be tested. Choose another port, or change the settings first.";
pub(super) const MODEM_PORT_UNKNOWN: &str = "The station is running, but FerroSpot can't tell which port its modem uses, so it won't test any port. Open System → Logs to see why, then try again.";
pub(super) const CONFIG_UNREADABLE: &str = "FerroSpot can't read its settings file, so it can't tell which ports are free and won't test any. Fix the settings under Settings → Advanced, then try again.";
pub(super) const BUSY: &str =
    "Another modem test or a settings change is running. Wait a few seconds, then try again.";
pub(super) const LIST_FAILED: &str =
    "Could not list the serial ports. Open System → Logs to see why, then try again.";
pub(super) const PROBE_FAILED: &str =
    "Could not test the modem. Open System → Logs to see why, then try again.";

pub fn routes() -> Router<Arc<State>> {
    Router::new()
        .api_route(PORTS_PATH, get(list))
        .api_route(PROBE_PATH, post(probe))
        .layer(axum::extract::DefaultBodyLimit::max(BODY_LIMIT))
}

/// One port in `GET /api/v1/modem/ports`.
#[derive(Debug, Serialize)]
pub(super) struct PortInfo {
    path: String,
    kind: Kind,
    /// The port this one is another name for (`serial0` → `ttyAMA0`).
    #[serde(skip_serializing_if = "Option::is_none")]
    alias_of: Option<String>,
    /// The applied settings' modem port.
    configured: bool,
    /// The station uses it, or may ([`super::busy`]): it can't be probed.
    in_use: bool,
    /// Why not, while `in_use`: the probe's refusal code.
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<&'static str>,
}

/// The ports now, as the list gives them. Blocks.
pub(super) type PortsNow = fn(&Prober, &Station) -> Vec<PortInfo>;

fn ports_now(prober: &Prober, station: &Station) -> Vec<PortInfo> {
    let (configured, taken) = (station.modem_port(), station.taken());
    let info = |d: super::ports::Device| {
        let reason = taken.check(&d.target).err().map(Refusal::code);
        PortInfo {
            path: d.path.display().to_string(),
            kind: d.kind,
            alias_of: d.alias_of.map(|p| p.display().to_string()),
            configured: configured.as_ref() == Some(&d.target),
            in_use: reason.is_some(),
            reason,
        }
    };
    prober.devices.list().into_iter().map(info).collect()
}

/// `GET /api/v1/modem/ports`. Opens nothing.
async fn list(AxState(state): AxState<Arc<State>>) -> Response {
    list_with(&state, ports_now).await
}

/// The list as `ports` makes it, off the async runtime. A task that
/// panics answers `500`, never an empty list (#517).
pub(super) async fn list_with(state: &State, ports: PortsNow) -> Response {
    let (prober, station) = (state.modem.clone(), Station::of(state));
    match tokio::task::spawn_blocking(move || ports(&prober, &station)).await {
        Ok(ports) => Json(json!({ "ports": ports })).into_response(),
        Err(e) => failed(PORTS_PATH, &e, LIST_FAILED),
    }
}

/// A route's blocking task that panicked or was cancelled: logged once
/// with the route and nothing of the request, and answered `500`.
pub(super) fn failed(route: &str, e: &tokio::task::JoinError, message: &str) -> Response {
    let how = if e.is_panic() {
        "panicked"
    } else {
        "was cancelled"
    };
    tracing::error!(route, "the modem probe's task {how}");
    refuse(StatusCode::INTERNAL_SERVER_ERROR, "failed", message)
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ProbeRequest {
    port: String,
}

fn refuse(status: StatusCode, code: &str, message: &str) -> Response {
    (status, Json(json!({ "code": code, "error": message }))).into_response()
}

impl IntoResponse for Refusal {
    fn into_response(self) -> Response {
        let (status, message) = match self {
            Self::UnknownPort => (StatusCode::BAD_REQUEST, CHOOSE_PORT),
            Self::InUse => (StatusCode::CONFLICT, IN_USE),
            Self::Assigned => (StatusCode::CONFLICT, ASSIGNED),
            Self::ModemPortUnknown => (StatusCode::CONFLICT, MODEM_PORT_UNKNOWN),
            Self::ConfigUnreadable => (StatusCode::CONFLICT, CONFIG_UNREADABLE),
        };
        refuse(status, self.code(), message)
    }
}

/// The body of a probe's `200`.
#[derive(Debug, Serialize)]
struct Probed {
    port: String,
    #[serde(flatten)]
    outcome: Outcome,
}

/// `POST /api/v1/modem/probe`.
async fn probe(
    AxState(state): AxState<Arc<State>>,
    body: Result<Json<ProbeRequest>, JsonRejection>,
) -> Response {
    let Ok(Json(ProbeRequest { port })) = body else {
        return refuse(StatusCode::BAD_REQUEST, "bad_request", CHOOSE_PORT);
    };
    // One probe at a time, and none while an apply renders and restarts.
    // The guard moves into the blocking task, so a request that goes away
    // doesn't free the lock while its probe still runs.
    let Ok(serial) = Arc::clone(&state.serial_lock).try_lock_owned() else {
        return refuse(StatusCode::CONFLICT, "busy", BUSY);
    };
    let (prober, station) = (state.modem.clone(), Station::of(&state));
    let requested = port.clone();
    // A panic drops the guard as it unwinds, so the lock is free again.
    let result =
        tokio::task::spawn_blocking(move || super::run(&prober, &station, &requested, serial))
            .await;
    match result {
        Ok(Ok(outcome)) => Json(Probed { port, outcome }).into_response(),
        Ok(Err(refusal)) => refusal.into_response(),
        Err(e) => failed(PROBE_PATH, &e, PROBE_FAILED),
    }
}
