//! Link control (#241, decision 77): link and unlink a reflector, set or
//! clear a talkgroup, from the web UI or a script, on the running hotspot.
//!
//! One **link provider** per mode ([`Provider`], listed in [`PROVIDERS`]).
//! The routes are the same for every mode:
//!
//! - `GET /api/v1/links`: every provider's mode, what it can do on this
//!   hotspot ([`Capabilities`]) and its link state. `?watch=dmr` from a
//!   signed-in client that has the DMR card open asks for `BrandMeister`'s
//!   profile at most 30 s old (`profile.rs`, #509). A signed-in client also
//!   gets the `BrandMeister` API key check (`bm_api.rs`, decision 116).
//! - `POST /api/v1/links/{mode}` with a [`LinkRequest`]
//!   (`{"action": "link", "target": "US-KCWide"}`, `{"action": "unlink"}`,
//!   DMR with a `slot`): `202 Accepted` once the command is sent; the result
//!   arrives as the stream's `link` event (decision 44), so every open page
//!   sees it. A provider that changes the config instead answers like
//!   `PUT /api/v1/config?when=idle`. `{"action": "keep", "target"}` (#610)
//!   makes the target the mode's startup link that way, and `"preview":
//!   true` answers what the change would restart without making it. The
//!   list's `returns` says where each link goes back to by itself.
//!
//! A provider turns a request into a [`Plan`]: a remote command published on
//! the embedded broker ([`Plan::Command`], YSF and DMR), or a new config
//! applied once no call is on air ([`Plan::Config`], a mode whose gateway has
//! no live command, e.g. M17). docs/architecture.md → *Link control* is the
//! contract a new provider follows.
//!
//! `GET` is open to anonymous viewers while the anonymous view is on (#509,
//! decision 98): the answer holds the link state and what the hotspot could
//! change, no addresses or secrets, so a viewer gets it whole. A change is
//! signed in only (`auth::policy::ROUTES`; the `links:control` scope with API
//! keys, #183), never the anonymous view. While a call is on air on the mode a
//! live command is refused with `409` and `"confirm_required": true` unless
//! the request says `"confirm": true`: linking or unlinking then ends what
//! people are listening to.

use std::sync::Arc;

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, Query, State as AxState};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use ferrospot_config::model::{Config, Mqtt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::app::State;
use crate::apply::Paths;
use crate::auth::policy::RouterExt as _;
use crate::feed::{CommandError, Feed, Snapshot};

mod dmr;
mod dstar;
mod m17;
pub mod profile;
mod ysf;

pub use dmr::{PARROT_ID, parrot_routes};
pub use dstar::dstar_repeater;

#[cfg(test)]
mod tests;

pub const PATH: &str = "/api/v1/links";
pub const MODE_PATH: &str = "/api/v1/links/{mode}";

/// Largest request body: an action, a target and a slot.
const BODY_LIMIT: usize = 1024;

/// Every link provider. A new mode adds its module and one entry here.
pub static PROVIDERS: &[&dyn Provider] = &[&ysf::Ysf, &dmr::Dmr, &dstar::Dstar, &m17::M17];

/// How a provider changes the link.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum How {
    /// A remote command to the running gateway: takes effect at once, no
    /// restart.
    Live,
    /// A config change, applied once no call is on air: the gateway restarts
    /// (#179).
    Restart,
    /// Not on this hotspot (mode off, external broker, no rule to change):
    /// [`Capabilities::reason`] says why.
    Unavailable,
}

/// What a provider can do on this hotspot.
#[derive(Debug, Clone, Serialize)]
pub struct Capabilities {
    pub how: How,
    /// Why it is [`How::Unavailable`], in plain words.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// The `action`s a `POST` takes (`link`, `unlink`).
    pub actions: Vec<Action>,
    /// What a `target` may be; mode-specific, for the UI's picker.
    pub targets: Value,
    /// How to run a parrot (echo) test, `None` without one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parrot: Option<Value>,
}

impl Capabilities {
    /// A provider that can do nothing here, because of `reason`.
    pub fn unavailable(reason: impl Into<String>) -> Self {
        Self {
            how: How::Unavailable,
            reason: Some(reason.into()),
            actions: Vec::new(),
            targets: Value::Null,
            parrot: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Link,
    Unlink,
    /// Make `target` the mode's startup link (#610): only that one setting
    /// changes, through the config apply ([`Plan::Config`]).
    Keep,
}

/// The body of `POST /api/v1/links/{mode}`.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LinkRequest {
    pub action: Action,
    /// What to link to (a reflector, room or talkgroup), for `link`.
    #[serde(default)]
    pub target: Option<String>,
    /// The DMR slot (1 or 2).
    #[serde(default)]
    pub slot: Option<u8>,
    /// Go ahead although a call is on air on this mode.
    #[serde(default)]
    pub confirm: bool,
    /// Change nothing: answer what `POST /api/v1/config/preview` would for
    /// the config this request applies (which services restart).
    #[serde(default)]
    pub preview: bool,
}

/// What a provider reads to decide.
pub struct Context<'a> {
    /// The applied config.
    pub config: &'a Config,
    /// Its text, for a provider that edits it ([`Plan::Config`]).
    pub config_text: &'a str,
    pub paths: &'a Paths,
    /// `BrandMeister`'s device profile, when read (`GET` only).
    pub profile: Option<&'a profile::Profile>,
    /// The `BrandMeister` API key check (decision 116), signed in only.
    pub api_key: Option<&'a crate::bm_api::Report>,
}

impl Context<'_> {
    /// Whether remote commands can be sent: only on the embedded broker,
    /// where only FerroSpot's own account may publish (decision 11).
    pub fn commands(&self) -> bool {
        matches!(self.config.mqtt, Mqtt::Embedded)
    }
}

/// Why commands can't be sent with an external broker, for
/// [`Capabilities::unavailable`].
pub const EXTERNAL_BROKER: &str = "Live link changes need the hotspot's built-in message server, and this hotspot uses an outside one. Choose the built-in one in Settings to change links from here.";

/// What runs after a command is sent, e.g. to remember what was set.
pub type Then = Box<dyn FnOnce(&Feed) + Send>;

/// What a request comes to.
pub enum Plan {
    /// Publish each payload on `topic` (`<service>/<topic>`, e.g.
    /// `ysf-gateway/command`), then run `then` (to remember what was set).
    Command {
        topic: &'static str,
        payloads: Vec<String>,
        then: Option<Then>,
    },
    /// Apply this config text once no call it would interrupt is on air.
    Config { toml: String },
    /// Run `call` on a blocking thread, for a gateway with its own control
    /// protocol (D-Star's remote control over UDP). `what` names the change
    /// for the audit line and the answer; `call` returns what to run on the
    /// feed afterwards (the new link state), or a sentence for the user.
    Call {
        what: String,
        call: Box<dyn FnOnce() -> Result<Then, String> + Send>,
    },
}

/// A refused request: the status and a plain-language sentence with a next
/// step.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    pub status: StatusCode,
    pub message: String,
}

impl Refusal {
    pub fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }

    /// A target the provider doesn't know (`422`).
    pub fn target(message: impl Into<String>) -> Self {
        Self::new(StatusCode::UNPROCESSABLE_ENTITY, message)
    }

    /// [`Action::Keep`] on a mode without a startup link to set from here.
    pub fn no_keep(call_mode: &str) -> Self {
        Self::target(format!(
            "{call_mode} has no startup link to change from here. Change what it starts with in Settings."
        ))
    }

    /// The config text can't be edited ([`Plan::Config`]).
    pub fn settings_file() -> Self {
        Self::new(
            StatusCode::CONFLICT,
            "The hotspot's settings file can't be changed from here. Fix it in Settings first.",
        )
    }
}

/// One mode's link control. See docs/architecture.md → *Link control*.
pub trait Provider: Sync {
    /// The `{mode}` of the route, lower case (`ysf`, `dmr`, `m17`, `dstar`).
    fn mode(&self) -> &'static str;
    /// The mode's name in the feed's calls (`YSF`), for the on-air check.
    fn call_mode(&self) -> &'static str;
    /// Whether the mode is on in `config`.
    fn enabled(&self, config: &Config) -> bool;
    /// What it can do with this config (only asked while it is enabled).
    fn capabilities(&self, ctx: &Context<'_>) -> Capabilities;
    /// Its link state, from the live snapshot.
    fn state(&self, snapshot: &Snapshot) -> Value;
    /// Where the link goes back to by itself (#610), from the config:
    /// `{"startup", "found", "quiet": {"minutes", "to"}, "fixed"}`. `None`
    /// for a mode with nothing of the kind (only asked while it is enabled).
    fn returns(&self, _ctx: &Context<'_>) -> Option<Value> {
        None
    }
    /// What `request` comes to, or why not.
    fn plan(&self, ctx: &Context<'_>, request: &LinkRequest) -> Result<Plan, Refusal>;
}

pub fn routes() -> Router<Arc<State>> {
    Router::new()
        .api_route(PATH, get(list))
        .api_route(MODE_PATH, post(change))
        .layer(axum::extract::DefaultBodyLimit::max(BODY_LIMIT))
}

fn refuse(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({ "error": message }))).into_response()
}

const NO_CONFIG: &str = "This hotspot has no working settings yet. Set it up in Settings first.";

/// The applied config and its text, when there is a valid one.
fn load(paths: &Paths) -> Option<(Config, String)> {
    let text = std::fs::read_to_string(&paths.config).ok()?;
    let config = ferrospot_config::load_toml(&text).ok()?;
    Some((config, text))
}

/// One provider's entry in `GET /api/v1/links`.
fn entry(
    p: &dyn Provider,
    loaded: Option<&(Config, String)>,
    paths: &Paths,
    s: &Snapshot,
    profile: Option<&profile::Profile>,
    api_key: Option<&crate::bm_api::Report>,
) -> Value {
    let (caps, returns) = match loaded {
        None => (Capabilities::unavailable(NO_CONFIG), None),
        Some((config, _)) if !p.enabled(config) => (
            Capabilities::unavailable(format!(
                "{} is off on this hotspot. Turn it on in Settings → Modes to change its links.",
                p.call_mode()
            )),
            None,
        ),
        Some((config, text)) => {
            let ctx = Context {
                config,
                config_text: text,
                paths,
                profile,
                api_key,
            };
            (p.capabilities(&ctx), p.returns(&ctx))
        }
    };
    let mut entry = json!({
        "mode": p.mode(),
        "call_mode": p.call_mode(),
        "capabilities": caps,
        "state": p.state(s),
    });
    if let Some(returns) = returns {
        entry["returns"] = returns;
    }
    entry
}

/// What a quiet spell does, for [`Provider::returns`]: after `minutes`
/// without traffic the gateway goes back to the startup link (when there is
/// one and `relinks`) or unlinks. `null` when it never acts (`minutes` 0).
pub fn quiet(minutes: u32, relinks: bool) -> Value {
    if minutes == 0 {
        return Value::Null;
    }
    json!({ "minutes": minutes, "to": if relinks { "startup" } else { "unlink" } })
}

/// The query of `GET /api/v1/links`.
#[derive(Debug, Default, Deserialize)]
pub struct ListQuery {
    /// `dmr` while a signed-in client has the DMR card open: `BrandMeister`'s
    /// profile is then at most [`profile::WATCHED`] old (#509).
    #[serde(default)]
    watch: Option<String>,
}

/// How old `BrandMeister`'s profile may be for this request (#509, decisions
/// 98 and 105): [`profile::WATCHED`] when a signed-in client asks with
/// `?watch=dmr`, else [`profile::FRESH`]. An anonymous viewer gets the
/// 5-minute cache whatever it asks for, so visitors can't speed up the
/// fetches. While the auth store is open (no account yet) no `Principal` is
/// inserted, so `watch` counts for everyone: everyone is the owner then.
fn max_age(
    watch: Option<&str>,
    principal: Option<&axum::Extension<crate::auth::Principal>>,
) -> std::time::Duration {
    if watch == Some("dmr") && !crate::auth::viewer::is_viewer(principal) {
        profile::WATCHED
    } else {
        profile::FRESH
    }
}

async fn list(
    AxState(state): AxState<Arc<State>>,
    Query(query): Query<ListQuery>,
    principal: Option<axum::Extension<crate::auth::Principal>>,
) -> Response {
    let loaded = load(&state.paths);
    let age = max_age(query.watch.as_deref(), principal.as_ref());
    let profile = match &loaded {
        Some((config, _)) if config.dmr.enabled => {
            profile::read(config, &state.paths.hostfiles_dir, age).await
        }
        _ => None,
    };
    let viewer = crate::auth::viewer::is_viewer(principal.as_ref());
    let api_key = state.bm_key.report.borrow().clone().filter(|_| !viewer);
    let snapshot = state.feed.snapshot();
    let providers: Vec<Value> = PROVIDERS
        .iter()
        .map(|p| {
            entry(
                *p,
                loaded.as_ref(),
                &state.paths,
                &snapshot,
                profile.as_ref(),
                api_key.as_ref(),
            )
        })
        .collect();
    Json(json!({ "providers": providers })).into_response()
}

async fn change(
    AxState(state): AxState<Arc<State>>,
    Path(mode): Path<String>,
    body: Bytes,
) -> Response {
    let Some(provider) = PROVIDERS.iter().find(|p| p.mode() == mode) else {
        return refuse(
            StatusCode::NOT_FOUND,
            "This hotspot can't change links for that mode. Choose YSF, DMR, D-Star or M17.",
        );
    };
    let Ok(request) = serde_json::from_slice::<LinkRequest>(&body) else {
        return refuse(
            StatusCode::BAD_REQUEST,
            "The request didn't say what to change. Reload the page and try again.",
        );
    };
    run(&state, *provider, &request).await
}

/// Check, plan and carry out `request` on `provider`.
pub(crate) async fn run(
    state: &Arc<State>,
    provider: &dyn Provider,
    request: &LinkRequest,
) -> Response {
    let Some((config, text)) = load(&state.paths) else {
        return refuse(StatusCode::CONFLICT, NO_CONFIG);
    };
    let ctx = Context {
        config: &config,
        config_text: &text,
        paths: &state.paths,
        profile: None,
        api_key: None,
    };
    if !provider.enabled(&config) {
        return refuse(
            StatusCode::CONFLICT,
            &format!(
                "{} is off on this hotspot. Turn it on in Settings → Modes first.",
                provider.call_mode()
            ),
        );
    }
    let caps = provider.capabilities(&ctx);
    if caps.how == How::Unavailable {
        let reason = caps.reason.as_deref().unwrap_or(NO_CONFIG);
        return refuse(StatusCode::CONFLICT, reason);
    }
    // Keeping changes the config, which waits for the call to end instead.
    if caps.how == How::Live && !request.confirm && request.action != Action::Keep {
        let busy = state.feed.busy_modes(crate::apply::idle::HANG_TIME);
        if busy.contains(provider.call_mode()) {
            let answer = json!({
                "error": format!(
                    "A {} call is on air. Changing the link now cuts it off for everyone listening. Try again when it ends, or confirm to go ahead.",
                    provider.call_mode()
                ),
                "busy": [provider.call_mode()],
                "confirm_required": true,
            });
            return (StatusCode::CONFLICT, Json(answer)).into_response();
        }
    }
    let plan = match provider.plan(&ctx, request) {
        Ok(plan) => plan,
        Err(r) => return refuse(r.status, &r.message),
    };
    if request.preview {
        // Before anything is sent: a preview never changes the hotspot.
        return match plan {
            Plan::Config { toml } => crate::app::preview_body(state, Bytes::from(toml)).await,
            Plan::Command { .. } | Plan::Call { .. } => refuse(
                StatusCode::UNPROCESSABLE_ENTITY,
                "This change takes effect at once, with no restart, so there is nothing to preview. Send it without the preview to make it.",
            ),
        };
    }
    match plan {
        Plan::Command {
            topic,
            payloads,
            then,
        } => {
            for payload in &payloads {
                if let Err(e) = state.feed.command(topic, payload) {
                    return refuse(StatusCode::SERVICE_UNAVAILABLE, not_sent(e));
                }
            }
            if let Some(then) = then {
                then(&state.feed);
            }
            let audit = format!(
                "link control: {} {:?} target={:?} slot={:?} on {topic}: {}",
                provider.mode(),
                request.action,
                request.target.as_deref().unwrap_or(""),
                request.slot,
                payloads.join(" | ")
            );
            tracing::info!(target: "ferrospot::audit", "{audit}");
            (
                StatusCode::ACCEPTED,
                Json(json!({
                    "mode": provider.mode(),
                    "action": request.action,
                    "how": How::Live,
                    "sent": payloads,
                })),
            )
                .into_response()
        }
        Plan::Call { what, call } => run_call(state, provider, request, what, call).await,
        Plan::Config { toml } => {
            let audit = format!(
                "link control: {} {:?} target={:?}: config change when idle",
                provider.mode(),
                request.action,
                request.target.as_deref().unwrap_or("")
            );
            tracing::info!(target: "ferrospot::audit", "{audit}");
            crate::app::apply_body(state, Bytes::from(toml), true).await
        }
    }
}

/// Carry out a [`Plan::Call`].
pub(super) async fn run_call(
    state: &Arc<State>,
    provider: &dyn Provider,
    request: &LinkRequest,
    what: String,
    call: Box<dyn FnOnce() -> Result<Then, String> + Send>,
) -> Response {
    let done = tokio::task::spawn_blocking(call)
        .await
        .unwrap_or_else(|_| Err(CALL_FAILED.to_owned()));
    let then = match done {
        Ok(then) => then,
        Err(message) => return refuse(StatusCode::SERVICE_UNAVAILABLE, &message),
    };
    then(&state.feed);
    let audit = format!(
        "link control: {} {:?} target={:?}: {what}",
        provider.mode(),
        request.action,
        request.target.as_deref().unwrap_or("")
    );
    tracing::info!(target: "ferrospot::audit", "{audit}");
    (
        StatusCode::ACCEPTED,
        Json(json!({
            "mode": provider.mode(),
            "action": request.action,
            "how": How::Live,
            "sent": [what],
        })),
    )
        .into_response()
}

/// A [`Plan::Call`] that panicked.
const CALL_FAILED: &str = "The change didn't go through. Try again in a moment.";

fn not_sent(e: CommandError) -> &'static str {
    match e {
        CommandError::NotConnected => {
            "The hotspot's services aren't connected right now, so nothing was changed. Wait a minute and try again."
        }
        CommandError::Failed => {
            "The hotspot is too busy to take the change right now, so nothing was changed. Try again in a moment."
        }
    }
}
