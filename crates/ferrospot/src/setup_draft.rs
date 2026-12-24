//! The first-run setup's draft (#127 part B): the guided setup's progress,
//! kept on the hotspot so a reload or a restart doesn't lose it (Cygnet's
//! idea 2).
//!
//! - `GET /api/v1/setup/draft`: the draft, or `null` when there is none.
//! - `PUT /api/v1/setup/draft`: replace it (`204`).
//! - `DELETE /api/v1/setup/draft`: drop it (`204`, also when there was none).
//!   The setup does this once its apply succeeds, and when it is started
//!   again from System (*Run setup again*).
//!
//! **Any successful apply drops it too** ([`forget_after_apply`]), whoever
//! made it: Settings, the setup, a link, another client. An apply makes the
//! draft out of date, and setup opens by itself on a hotspot without a valid
//! config, where an old draft would come back as changes to apply. Every
//! change to the file (a save, a removal, the removal after an apply) is
//! made under one lock, so a save already under way when an apply ends is
//! dropped with it, never left behind.
//!
//! A draft ([`Draft`]) is the step the user is on and the settings so far,
//! as the web app's settings editor holds them (the config's tables as
//! JSON). It is checked as JSON only: the settings in it may still have
//! mistakes, which the setup's last step finds through
//! `POST /api/v1/config/validate` before anything is applied.
//!
//! **No secrets** (decision 96): before a draft is stored, every setting the
//! config's schema marks `writeOnly` is taken out, unless it is the
//! placeholder that keeps the stored value
//! ([`ferrospot_config::secrets::drop_secrets`]). A draft where a table or
//! list on the way to such a setting, or an `options`, has another shape is
//! refused ([`ferrospot_config::secrets::check_shapes`]), so none can slip
//! past. The web app keeps a typed password in the page only, and says so.
//!
//! The draft is one file per station, `setup-draft.json` beside the config
//! file, mode 0600, written atomically like the config. Setup configures the
//! station, not an account, and every account is an admin (decision 37). It
//! is read on each request and never cached (NFR-1).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use axum::extract::rejection::JsonRejection;
use axum::extract::{DefaultBodyLimit, State as AxState};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::app::State;
use crate::auth::policy::RouterExt as _;

pub const PATH: &str = "/api/v1/setup/draft";

/// The draft's file name, beside the config file.
pub const FILE_NAME: &str = "setup-draft.json";

/// The only draft format so far.
pub const VERSION: u64 = 1;

/// Largest accepted body. A full config is about 4 KiB as JSON.
pub const BODY_LIMIT: usize = 64 * 1024;

/// Longest step id.
pub const MAX_STEP_LEN: usize = 32;

/// Held for every change to the draft file: [`write`], [`remove`] and
/// [`forget_after_apply`]. One per process, as the server has one draft
/// file. Held only while a file is written or removed, in blocking code.
static CHANGING: Mutex<()> = Mutex::new(());

fn changing() -> MutexGuard<'static, ()> {
    CHANGING.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A draft, as stored and sent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Draft {
    pub version: u64,
    /// The step the user is on (`station`, `modem`, …): 1 to
    /// [`MAX_STEP_LEN`] of `a-z`, `0-9` and `-`. Which steps exist is the
    /// web app's business, so a later part can add one.
    pub step: String,
    /// The settings so far: the config's tables, checked only for being an
    /// object.
    pub config: Map<String, Value>,
}

/// Whether `step` looks like a step id.
fn valid_step(step: &str) -> bool {
    !step.is_empty()
        && step.len() <= MAX_STEP_LEN
        && step
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// A request body, checked, with its secrets taken out.
pub fn parse(mut body: Value) -> Result<Draft, String> {
    match body.get("version") {
        Some(Value::Number(n)) if n.as_u64() == Some(VERSION) => {}
        Some(v) => {
            return Err(format!(
                "Setup draft version {v} is not supported; this hotspot reads version {VERSION}."
            ));
        }
        None => return Err(format!("A setup draft needs \"version\": {VERSION}.")),
    }
    // A `config` that isn't an object is refused below, as not a draft.
    if let Some(config) = body.get_mut("config").filter(|c| c.is_object()) {
        // Refused rather than stored as it is: a secret under a table of
        // the wrong kind would be out of `drop_secrets`' reach.
        ferrospot_config::secrets::check_shapes(config, "config")?;
        ferrospot_config::secrets::drop_secrets(config);
    }
    let draft: Draft =
        serde_json::from_value(body).map_err(|e| format!("Not a setup draft: {e}."))?;
    if !valid_step(&draft.step) {
        return Err(format!(
            "step: \"{}\" is not a step id (1 to {MAX_STEP_LEN} of a-z, 0-9 and -).",
            draft.step.escape_default()
        ));
    }
    Ok(draft)
}

/// The draft's file for the config at `config`.
pub fn file(config: &Path) -> PathBuf {
    config.with_file_name(FILE_NAME)
}

/// The draft in `path`; `None` when there is none. A file that can't be read
/// as a draft counts as none (the next save replaces it), so a damaged file
/// can't block setup (NFR-12).
pub async fn read(path: &Path) -> Option<Draft> {
    let bytes = match tokio::fs::read(path).await {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
        Err(e) => {
            tracing::warn!(file = %path.display(), error = %e, "cannot read the setup draft");
            return None;
        }
    };
    let parsed = serde_json::from_slice(&bytes)
        .map_err(|e| e.to_string())
        .and_then(parse);
    match parsed {
        Ok(draft) => Some(draft),
        Err(e) => {
            tracing::warn!(file = %path.display(), error = %e, "ignoring a damaged setup draft");
            None
        }
    }
}

/// Store `draft` in `path`, atomically and readable by this user only.
pub async fn write(path: PathBuf, draft: &Draft) -> Result<(), String> {
    let mut text = serde_json::to_vec(draft).map_err(|e| e.to_string())?; // coverage: ignore serialising JSON values can't fail
    text.push(b'\n');
    tokio::task::spawn_blocking(move || {
        let _changing = changing();
        crate::apply::write_private(&path, &text).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())? // coverage: ignore only if the blocking task panics
}

/// Remove the draft in `path`; a draft that isn't there is already gone.
pub async fn remove(path: &Path) -> std::io::Result<()> {
    let path = path.to_owned();
    tokio::task::spawn_blocking(move || remove_now(&path))
        .await
        .map_err(std::io::Error::other)? // coverage: ignore only if the blocking task panics
}

/// [`remove`], in blocking code. Looked for first: on a read-only `/config`,
/// Linux refuses to remove even a file that doesn't exist (`EROFS`, not
/// `ENOENT`).
fn remove_now(path: &Path) -> std::io::Result<()> {
    let _changing = changing();
    if !path.try_exists()? {
        return Ok(());
    }
    match std::fs::remove_file(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

/// Drop the draft beside `config` once a config has been applied there
/// (`crate::apply::apply`, every client's way to apply). Called after the
/// config is written, under the lock every save takes: a save under way
/// ends first and is dropped with the rest. A save that comes after it is a
/// new draft, kept; the setup sends none after its apply (its saves go one
/// at a time, and its `forget` cancels the waiting ones). No draft is fine.
/// A draft that can't be removed is logged at warn and the apply still
/// succeeds: the config is already applied, and the draft is only the
/// setup's progress.
pub fn forget_after_apply(config: &Path) {
    let path = file(config);
    if let Err(e) = remove_now(&path) {
        tracing::warn!(file = %path.display(), error = %e, "cannot remove the draft after an apply");
    }
}

pub fn routes() -> Router<Arc<State>> {
    Router::new()
        .api_route(PATH, get(get_draft).put(put_draft).delete(delete_draft))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
}

fn error(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({ "error": message }))).into_response()
}

const LOGS: &str = "Open System → Logs to see why, then try again.";

async fn get_draft(AxState(state): AxState<Arc<State>>) -> Json<Option<Draft>> {
    Json(read(&file(&state.paths.config)).await)
}

async fn put_draft(
    AxState(state): AxState<Arc<State>>,
    body: Result<Json<Value>, JsonRejection>,
) -> Response {
    let draft = match body {
        Ok(Json(value)) => match parse(value) {
            Ok(d) => d,
            Err(m) => return error(StatusCode::UNPROCESSABLE_ENTITY, &m),
        },
        Err(e) => return error(e.status(), &e.body_text()),
    };
    match write(file(&state.paths.config), &draft).await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => {
            tracing::error!(error = %e, "cannot save the setup draft");
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("Could not save the setup's progress. {LOGS}"),
            )
        }
    }
}

async fn delete_draft(AxState(state): AxState<Arc<State>>) -> Response {
    match remove(&file(&state.paths.config)).await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => {
            tracing::error!(error = %e, "cannot remove the setup draft");
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("Could not clear the setup's progress. {LOGS}"),
            )
        }
    }
}

#[cfg(test)]
mod tests;
