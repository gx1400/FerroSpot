//! `POST /api/v1/services/restart` (#126): restart one managed service from
//! the System page, through the restart-when-idle gate (#179, decision 70).
//!
//! Body `{"service": "<s6 name>"}`; only a name in [`MANAGED`] is accepted.
//! When nothing the restart would cut off is on the air it restarts at once
//! (`200 {"restarted": name}`). Otherwise it answers `202 {"waiting":
//! [modes]}` and waits in the background, listed in the feed's waits (job
//! `restart`), so the page shows *Waiting for the call to end*; it restarts
//! when the call ends, or gives up after the gate's bound and logs why.

use std::sync::Arc;

use axum::Json;
use axum::extract::State as AxState;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

use crate::app::State;
use crate::apply::MANAGED;
use crate::apply::idle::{self, Outcome};

pub const PATH: &str = "/api/v1/services/restart";

#[derive(Debug, Deserialize)]
pub struct Body {
    service: String,
}

fn refuse(status: StatusCode, error: &str) -> Response {
    (status, Json(json!({ "error": error }))).into_response()
}

/// Restart `name` under the apply lock, so it can't interleave with an
/// apply's own restarts. The error stays in the log (it may hold paths).
async fn restart_now(state: &Arc<State>, name: &'static str) -> Result<(), ()> {
    let _guard = state.apply_lock.lock().await;
    let services = Arc::clone(&state.services);
    let result = tokio::task::spawn_blocking(move || services.restart(name))
        .await
        .unwrap_or_else(|_| Err("the restart panicked".into()));
    result.map_err(|e| {
        let msg = format!("restart of {name} failed: {e}");
        tracing::warn!("{msg}");
    })
}

/// Wait for the gate, then restart; logs how it ended.
pub(super) async fn after_idle(state: Arc<State>, name: &'static str) {
    let Ok(_permit) = state.idle_waits.try_acquire() else {
        let msg = format!("restart of {name}: too many restarts already waiting");
        tracing::warn!("{msg}");
        return;
    };
    let mut shutdown = state.shutdown.clone();
    let outcome =
        idle::restart_when_idle(&state.feed, "restart", &[name], state.idle, &mut shutdown).await;
    if matches!(outcome, Outcome::Idle { .. }) {
        let _ = restart_now(&state, name).await;
    }
}

/// `POST /api/v1/services/restart`.
pub async fn handler(AxState(state): AxState<Arc<State>>, Json(body): Json<Body>) -> Response {
    let Some(&(_, name)) = MANAGED.iter().find(|(_, n)| *n == body.service) else {
        return refuse(
            StatusCode::UNPROCESSABLE_ENTITY,
            "There is no service by that name. Reload the page, then try again.",
        );
    };
    if state.idle_waits.available_permits() == 0 {
        return refuse(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many changes are already waiting for a call to end. Try again later.",
        );
    }
    let busy = idle::affected(state.feed.busy_modes(state.idle.hang), &[name]);
    if busy.is_empty() {
        return match restart_now(&state, name).await {
            Ok(()) => (StatusCode::OK, Json(json!({ "restarted": name }))).into_response(),
            Err(()) => refuse(
                StatusCode::INTERNAL_SERVER_ERROR,
                "The service didn't restart. Open System → Logs to see why.",
            ),
        };
    }
    tokio::spawn(after_idle(Arc::clone(&state), name));
    (StatusCode::ACCEPTED, Json(json!({ "waiting": busy }))).into_response()
}
