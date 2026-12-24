//! `POST /api/v1/services/{name}/restart` (#112 part A): restart one
//! supervised service, so a stuck gateway on a headless Pi can be restarted
//! from a browser (NFR-1, NFR-11).
//!
//! Only the services the apply manages (`apply::MANAGED`) can be named; any
//! other name is `404` and restarts nothing. A service that is off (its mode
//! disabled) may be named too: s6 leaves a down service down. The restart
//! takes the apply lock, so it never runs during a config apply, and is
//! refused (`503`) while the server shuts down. Signed in only, with the CSRF
//! token, like every change (`auth::policy::ROUTES`). A failed restart is
//! `502` with a fixed message; the supervisor's error goes to the log only.
//!
//! **When idle (#126):** with `?when=idle` the restart goes through the
//! restart-when-idle gate (#179, `apply::idle`). When no call it would cut
//! off is on air it restarts at once, as without the parameter. Otherwise it
//! answers `202` and waits in the background, listed in the feed's waits
//! (job `restart`), so the wait outlives the request: a reload or a second
//! tab still sees it. It restarts once the call ends, or gives up after the
//! gate's bound. `DELETE` stops the wait (*Stop waiting*), and a restart
//! without `when=idle` while one waits replaces it (*Restart now*). How the
//! last restart of each service ended is kept for `GET /api/v1/system`
//! ([`Jobs::last`]), so the page that asked can report it.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use axum::Json;
use axum::extract::rejection::PathRejection;
use axum::extract::{Path, RawQuery, State as AxState};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::Serialize;
use serde_json::json;
use tokio::sync::{OwnedSemaphorePermit, oneshot};

use super::State;
use crate::apply::idle::{self, Outcome};

pub(super) const PATH: &str = "/api/v1/services/{name}/restart";

/// The `job` of a restart waiting for idle in the feed's waits.
pub const JOB: &str = "restart";

const UNKNOWN: &str = "This hotspot has no service by that name.";
const SHUTTING_DOWN: &str = "The hotspot is shutting down, so nothing was restarted.";
const FAILED: &str = "The service didn't restart; see the server log.";
const BAD_WHEN: &str = "The when parameter must be now or idle.";
const TOO_MANY: &str = "Too many changes are already waiting for a call to end. Try again later.";

/// How the last restart of a service through this route ended.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Last {
    /// `restarted`; `failed` (the supervisor refused); `busy` (a call was
    /// still on air when the wait gave up); `cancelled` (*Stop waiting*).
    pub result: &'static str,
    /// Unix seconds.
    pub at: u64,
    /// For `busy`: the modes still on air.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub modes: Vec<String>,
}

/// The restarts waiting for idle, one per service at most, and how the
/// last restart of each service ended. One per [`State`].
#[derive(Debug, Default)]
pub struct Jobs {
    inner: Mutex<Inner>,
}

#[derive(Debug, Default)]
struct Inner {
    next: u64,
    /// The waiting job's id, and the sender whose drop stops it.
    waiting: BTreeMap<&'static str, (u64, oneshot::Sender<()>)>,
    last: BTreeMap<&'static str, Last>,
}

impl Jobs {
    /// Entries are whole values, so a panic elsewhere can't leave one half
    /// written.
    fn locked(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Register a wait for `service`: its id and the receiver that ends
    /// when it is stopped. `None` while one already waits.
    fn start(&self, service: &'static str) -> Option<(u64, oneshot::Receiver<()>)> {
        let mut inner = self.locked();
        if inner.waiting.contains_key(service) {
            return None;
        }
        let id = inner.next;
        inner.next += 1;
        let (tx, rx) = oneshot::channel();
        inner.waiting.insert(service, (id, tx));
        Some((id, rx))
    }

    /// The wait `id` is over; whether it was still registered (not stopped).
    fn finish(&self, service: &'static str, id: u64) -> bool {
        let mut inner = self.locked();
        if inner.waiting.get(service).is_some_and(|(i, _)| *i == id) {
            inner.waiting.remove(service);
            return true;
        }
        false
    }

    /// Stop the wait for `service`; whether there was one.
    fn stop(&self, service: &'static str) -> bool {
        // Dropping the sender wakes the waiting task, which then ends.
        self.locked().waiting.remove(service).is_some()
    }

    /// Whether a restart of `service` waits for idle.
    #[must_use]
    pub fn waiting(&self, service: &str) -> bool {
        self.locked().waiting.contains_key(service)
    }

    fn record(&self, service: &'static str, result: &'static str, modes: Vec<String>) {
        let at = unix_now();
        self.locked()
            .last
            .insert(service, Last { result, at, modes });
    }

    /// How the last restart of `service` ended, since the server started.
    #[must_use]
    pub fn last(&self, service: &str) -> Option<Last> {
        self.locked().last.get(service).cloned()
    }
}

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn refuse(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({ "error": message }))).into_response()
}

/// The managed service called `name`, if there is one.
fn managed(name: &str) -> Option<&'static str> {
    crate::apply::MANAGED
        .iter()
        .map(|(_, service)| *service)
        .find(|service| *service == name)
}

/// Restart `service` under the apply lock and record how it went. Never
/// during an apply, and not once the server shuts down.
async fn restart_now(state: &Arc<State>, service: &'static str) -> Response {
    // Never while an apply writes files and restarts services.
    let _guard = state.apply_lock.lock().await;
    if *state.shutdown.borrow() {
        return refuse(StatusCode::SERVICE_UNAVAILABLE, SHUTTING_DOWN);
    }
    let st = Arc::clone(state);
    let result = tokio::task::spawn_blocking(move || st.services.restart(service))
        .await
        .unwrap_or_else(|e| Err(e.to_string()));
    match result {
        Ok(()) => {
            state.restarts.record(service, "restarted", Vec::new());
            Json(json!({ "restarted": service })).into_response()
        }
        Err(error) => {
            tracing::warn!(service, %error, "service restart failed");
            state.restarts.record(service, "failed", Vec::new());
            refuse(StatusCode::BAD_GATEWAY, FAILED)
        }
    }
}

/// The background half of a restart when idle: wait for the gate (or a
/// stop), then restart.
async fn after_idle(
    state: Arc<State>,
    service: &'static str,
    id: u64,
    stopped: oneshot::Receiver<()>,
    _permit: OwnedSemaphorePermit,
) {
    let mut shutdown = state.shutdown.clone();
    let services = [service];
    let outcome = tokio::select! {
        out = idle::restart_when_idle(&state.feed, JOB, &services, state.idle, &mut shutdown) => out,
        // Stopped (the sender was dropped): the wait leaves the list with
        // the dropped future; `stop`'s caller records the result.
        _ = stopped => return,
    };
    if !state.restarts.finish(service, id) {
        // Stopped in the moment the gate opened: don't restart.
        return;
    }
    match outcome {
        Outcome::Idle { .. } => {
            restart_now(&state, service).await;
        }
        Outcome::Busy(modes) => state.restarts.record(service, "busy", modes),
        Outcome::ShuttingDown => {}
    }
}

pub(super) async fn handler(
    AxState(state): AxState<Arc<State>>,
    name: Result<Path<String>, PathRejection>,
    RawQuery(query): RawQuery,
    headers: HeaderMap,
) -> Response {
    let Some(service) = name.ok().and_then(|Path(name)| managed(&name)) else {
        return refuse(StatusCode::NOT_FOUND, UNKNOWN);
    };
    let Some(when_idle) = super::when_idle(query.as_deref()) else {
        return refuse(StatusCode::BAD_REQUEST, BAD_WHEN);
    };
    let user = crate::auth::http::current_session(&state.auth, &headers)
        .map_or_else(|| "unknown".to_owned(), |s| s.identity.username);
    tracing::info!(service, user, when_idle, "service restart requested");
    if *state.shutdown.borrow() {
        return refuse(StatusCode::SERVICE_UNAVAILABLE, SHUTTING_DOWN);
    }
    if !when_idle {
        // *Restart now* replaces a wait for this service.
        state.restarts.stop(service);
        return restart_now(&state, service).await;
    }
    let busy = idle::affected(state.feed.busy_modes(state.idle.hang), &[service]);
    if busy.is_empty() && !state.restarts.waiting(service) {
        return restart_now(&state, service).await;
    }
    let accepted = |modes: Vec<String>| {
        (
            StatusCode::ACCEPTED,
            Json(json!({ "waiting": service, "modes": modes })),
        )
            .into_response()
    };
    let Ok(permit) = Arc::clone(&state.idle_waits).try_acquire_owned() else {
        if state.restarts.waiting(service) {
            return accepted(busy);
        }
        return refuse(StatusCode::TOO_MANY_REQUESTS, TOO_MANY);
    };
    // One wait per service: a second request joins the first.
    let Some((id, stopped)) = state.restarts.start(service) else {
        return accepted(busy);
    };
    tokio::spawn(after_idle(Arc::clone(&state), service, id, stopped, permit));
    accepted(busy)
}

/// `DELETE /api/v1/services/{name}/restart`: stop a restart waiting for
/// idle (*Stop waiting*). `{"stopped": true}`, or `false` when none waited
/// (already restarted, given up, or stopped from another tab).
pub(super) async fn stop(
    AxState(state): AxState<Arc<State>>,
    name: Result<Path<String>, PathRejection>,
    headers: HeaderMap,
) -> Response {
    let Some(service) = name.ok().and_then(|Path(name)| managed(&name)) else {
        return refuse(StatusCode::NOT_FOUND, UNKNOWN);
    };
    let stopped = state.restarts.stop(service);
    if stopped {
        let user = crate::auth::http::current_session(&state.auth, &headers)
            .map_or_else(|| "unknown".to_owned(), |s| s.identity.username);
        tracing::info!(service, user, "restart when idle stopped");
        state.restarts.record(service, "cancelled", Vec::new());
    }
    Json(json!({ "stopped": stopped })).into_response()
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt as _;
    use tower::ServiceExt as _;

    use super::*;
    use crate::apply::tests::{Recorder, TempLayout};

    fn post(path: &str) -> Request<Body> {
        Request::post(path).body(Body::empty()).unwrap()
    }

    async fn call(app: axum::Router, req: Request<Body>) -> (StatusCode, serde_json::Value) {
        let res = app.oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap_or_default())
    }

    fn app(t: &TempLayout, services: &Arc<Recorder>) -> axum::Router {
        super::super::router(State::new(t.paths.clone(), services.clone()))
    }

    #[tokio::test]
    async fn each_managed_service_restarts_once_by_name() {
        let t = TempLayout::new("restart-ok");
        for (_, name) in crate::apply::MANAGED {
            let rec = Arc::new(Recorder::default());
            let path = format!("/api/v1/services/{name}/restart");
            let (status, body) = call(app(&t, &rec), post(&path)).await;
            assert_eq!(status, StatusCode::OK, "{name}");
            assert_eq!(body, json!({ "restarted": name }));
            assert_eq!(*rec.restarted.lock().unwrap(), [*name]);
        }
    }

    #[tokio::test]
    async fn other_names_are_404_and_restart_nothing() {
        let t = TempLayout::new("restart-unknown");
        let rec = Arc::new(Recorder::default());
        for path in [
            "/api/v1/services/ferrospot/restart",
            "/api/v1/services/MMDVM-Host.ini/restart",
            "/api/v1/services/mqtt-mode/restart",
            "/api/v1/services/MMDVM-HOST/restart",
            "/api/v1/services/../restart",
            "/api/v1/services/%2e%2e/restart",
            "/api/v1/services/mmdvm-host%2F..%2Fx/restart",
            "/api/v1/services/mmdvm-host/../x/restart",
            "/api/v1/services/mmdvm-host%00/restart",
            "/api/v1/services/%ff/restart",
            "/api/v1/services//restart",
            "/api/v1/services/restart",
        ] {
            let (status, _) = call(app(&t, &rec), post(path)).await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{path}");
            let del = Request::delete(path).body(Body::empty()).unwrap();
            let (status, _) = call(app(&t, &rec), del).await;
            assert_eq!(status, StatusCode::NOT_FOUND, "DELETE {path}");
        }
        assert!(rec.restarted.lock().unwrap().is_empty());
        // The handlers themselves, for a path the router can't produce.
        let state = Arc::new(State::new(t.paths.clone(), rec.clone()));
        let res = handler(
            AxState(Arc::clone(&state)),
            Ok(Path(String::new())),
            RawQuery(None),
            HeaderMap::new(),
        )
        .await;
        assert_eq!(res.status(), StatusCode::NOT_FOUND);
        let res = stop(AxState(state), Ok(Path(String::new())), HeaderMap::new()).await;
        assert_eq!(res.status(), StatusCode::NOT_FOUND);
        assert!(rec.restarted.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_failed_restart_is_502_without_the_supervisors_words() {
        let t = TempLayout::new("restart-fail");
        let rec = Arc::new(Recorder {
            fail: Some("dmrgateway"),
            ..Recorder::default()
        });
        let (status, body) = call(app(&t, &rec), post("/api/v1/services/dmrgateway/restart")).await;
        assert_eq!(status, StatusCode::BAD_GATEWAY);
        assert_eq!(body, json!({ "error": FAILED }));
        assert!(!body.to_string().contains("down"), "{body}");
    }

    /// A supervisor whose restart panics, so the blocking task fails.
    #[derive(Debug)]
    struct Panics;

    impl crate::apply::Services for Panics {
        fn restart(&self, _service: &str) -> Result<(), String> {
            panic!("the supervisor panicked");
        }
    }

    #[tokio::test]
    async fn a_restart_that_panics_is_502_too() {
        let t = TempLayout::new("restart-panic");
        let app = super::super::router(State::new(t.paths.clone(), Arc::new(Panics)));
        let (status, body) = call(app, post("/api/v1/services/mmdvm-host/restart")).await;
        assert_eq!(status, StatusCode::BAD_GATEWAY);
        assert_eq!(body, json!({ "error": FAILED }));
    }

    #[tokio::test]
    async fn shutting_down_is_503_and_restarts_nothing() {
        let t = TempLayout::new("restart-shutdown");
        let rec = Arc::new(Recorder::default());
        let (tx, rx) = tokio::sync::watch::channel(false);
        let state = State::with_shutdown(
            t.paths.clone(),
            rec.clone(),
            rx,
            crate::auth::Auth::for_tests(),
        );
        tx.send(true).unwrap();
        let app = super::super::router(state);
        for query in ["", "?when=idle"] {
            let path = format!("/api/v1/services/mmdvm-host/restart{query}");
            let (status, body) = call(app.clone(), post(&path)).await;
            assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{query}");
            assert_eq!(body, json!({ "error": SHUTTING_DOWN }));
        }
        assert!(rec.restarted.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_restart_waits_for_a_running_apply() {
        let t = TempLayout::new("restart-lock");
        let rec = Arc::new(Recorder::default());
        let state = Arc::new(State::new(t.paths.clone(), rec.clone()));
        let guard = state.apply_lock.lock().await;
        let task = tokio::spawn(handler(
            AxState(Arc::clone(&state)),
            Ok(Path("ysfgateway".to_owned())),
            RawQuery(None),
            HeaderMap::new(),
        ));
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!task.is_finished(), "it waits for the apply lock");
        assert!(rec.restarted.lock().unwrap().is_empty());
        drop(guard);
        let res = tokio::time::timeout(Duration::from_secs(2), task)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(*rec.restarted.lock().unwrap(), ["ysfgateway"]);
    }
}

#[cfg(test)]
#[path = "restart/idle_tests.rs"]
mod idle_tests;
