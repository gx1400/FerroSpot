//! HTTP routes: JSON API under `/api/v1`, embedded web UI everywhere else.

use std::borrow::Cow;
use std::path::PathBuf;
use std::sync::Arc;

use axum::Router;
use axum::extract::{DefaultBodyLimit, RawQuery, Request, State as AxState};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, Uri, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, body::Bytes};
use rust_embed::RustEmbed;
use serde_json::json;
use tokio::sync::{Semaphore, watch};

use crate::apply::{self, ApplyError, Paths, Services};
use crate::auth::policy::RouterExt as _;
use crate::auth::viewer::Local;
use crate::auth::{Auth, Principal};
use crate::feed::{BrokerTarget, Feed};
use crate::host::Authority;

mod preview;
pub(crate) use preview::preview_body;
mod reflectors;
pub(crate) mod restart;
mod talkgroups;
mod targets;

/// Maximum concurrent SSE status subscribers.
pub const MAX_SSE_SUBSCRIBERS: usize = 32;

/// Applies that may wait for idle at once (#179). Each holds its request
/// body (at most [`CONFIG_BODY_LIMIT`]) while it waits.
pub const MAX_IDLE_WAITS: usize = 4;

/// Maximum request body size for config endpoints (128 KiB).
const CONFIG_BODY_LIMIT: usize = 128 * 1024;

/// Maximum queued broadcast notifications drained per SSE burst coalesce step.
const SSE_COALESCE_MAX: usize = 64;

/// How often the status stream sends a `heartbeat` event (#187), so a page
/// can tell a quiet hotspot from one that has stopped sending.
pub const HEARTBEAT_INTERVAL: std::time::Duration = std::time::Duration::from_secs(5);

pub(crate) const CSP_HEADER_VALUE: &str = "default-src 'self'; script-src 'self'; style-src 'self'; \
    img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; \
    form-action 'self'; frame-ancestors 'none'";

const SEC_FETCH_SITE: HeaderName = HeaderName::from_static("sec-fetch-site");
const X_ACCEL_BUFFERING: HeaderName = HeaderName::from_static("x-accel-buffering");

/// Built frontend (`web/dist`), compiled into the binary in release builds.
#[derive(RustEmbed)]
#[folder = "../../web/dist/"]
#[allow_missing = true]
struct WebAssets;

/// Shared application state.
#[derive(Debug)]
pub struct State {
    pub config_path: PathBuf,
    pub paths: Paths,
    pub services: Arc<dyn Services>,
    /// Serialises applies so two requests can't interleave writes.
    pub apply_lock: tokio::sync::Mutex<()>,
    /// The serial lock (decision 93): an apply holds it while it renders
    /// and restarts services, and a modem probe for its whole run (at most
    /// `modem_probe::PROBE_CAP`), so MMDVM-Host can't start on a port
    /// halfway through a probe. Taken after `apply_lock`, never before it.
    pub serial_lock: Arc<tokio::sync::Mutex<()>>,
    /// The first-run setup's modem probe (#127): where the serial ports
    /// are, how they are opened, and the timing.
    pub modem: crate::modem_probe::Prober,
    /// Live dashboard status.
    pub feed: Arc<Feed>,
    /// Where the feed connects; updated after each apply.
    pub broker: watch::Sender<Option<BrokerTarget>>,
    /// Where the DMR ID database comes from; updated after each apply.
    pub dmr_ids: watch::Sender<Option<crate::dmrid::Source>>,
    /// Where the talkgroup names come from (#219); updated after each apply.
    pub talkgroups: watch::Sender<Option<crate::talkgroups::Source>>,
    /// Where the reflector lists come from (#741); updated after each apply.
    pub reflectors: watch::Sender<Option<crate::reflectors::Source>>,
    /// Signals long-lived SSE streams to terminate on graceful shutdown.
    pub shutdown: watch::Receiver<bool>,
    /// Keeps the default shutdown channel open when constructed via [`State::new`].
    #[cfg(test)]
    shutdown_guard: Option<watch::Sender<bool>>,
    /// Bounds concurrent SSE subscribers.
    pub sse_permits: Arc<Semaphore>,
    /// The part of them that viewers without a session hold
    /// ([`crate::stream::slots`]).
    pub sse_viewers: Arc<crate::stream::slots::Viewers>,
    /// Accounts, sessions and the setup code (#10).
    pub auth: Arc<Auth>,
    /// Interval of the status stream's `heartbeat` events
    /// ([`HEARTBEAT_INTERVAL`]; shorter in tests).
    pub heartbeat: std::time::Duration,
    /// How often the typed stream checks the services and the config file
    /// ([`crate::stream::CHECK_INTERVAL`]; shorter in tests).
    pub stream_check: std::time::Duration,
    /// `[web.tls]` of the applied config, for the HTTPS manager (#100).
    pub https: watch::Sender<Option<ferrospot_config::model::Https>>,
    /// Build facts and the update check for the About page (#259).
    pub about: Arc<crate::about::Checker>,
    /// How an apply "when idle" waits for calls to end (#179; shorter in
    /// tests).
    pub idle: apply::idle::Policy,
    /// Bounds the applies and service restarts waiting for idle at once
    /// ([`MAX_IDLE_WAITS`]).
    pub idle_waits: Arc<Semaphore>,
    /// Service restarts waiting for idle, and how each service's last
    /// restart ended (#126, `app/restart.rs`).
    pub restarts: restart::Jobs,
    /// `[gps]` of the applied config (#284); updated after each apply.
    pub gps_source: watch::Sender<Option<crate::gps::Source>>,
    /// The CW ID timer's settings (decision 92); `None` while it is off.
    pub cw_id: watch::Sender<Option<crate::cw_id::Settings>>,
    /// The APRS-IS client's settings (#236); `None` while `[aprs]` is off.
    pub aprs: watch::Sender<Option<crate::aprs_is::Settings>>,
    /// The `BrandMeister` API key check (#508); its settings are updated
    /// after each apply.
    pub bm_key: crate::bm_api::KeyCheck,
    /// The latest from gpsd.
    pub gps: Arc<crate::gps::Tracker>,
    /// How long Settings → GPS's connection test waits
    /// ([`crate::gps::http::TEST_WAIT`]; shorter in tests).
    pub gps_test_wait: std::time::Duration,
    /// The M17 link test's wait and rate limit (#786).
    pub m17_tests: crate::links::m17_probe::Tests,
    /// M17 link changes waiting to be saved as the startup link (#930).
    pub m17_saves: crate::links::settle::Saves,
    /// `[metrics]` of the applied config (#299).
    pub metrics: crate::metrics::Settings,
    /// The dashboard layouts on disk (#296).
    pub layouts: crate::layout::Store,
    /// How often `/metrics` looks at the services for restarts
    /// ([`crate::metrics::SAMPLE_INTERVAL`]; shorter in tests).
    pub metrics_sample: std::time::Duration,
    /// Trusted reverse proxies and the public URL (#205), from `[web]` of
    /// the applied config and `FSP_TRUSTED_PROXIES` / `FSP_PUBLIC_URL`.
    pub proxy: Arc<crate::proxy::Settings>,
}

impl State {
    #[cfg(test)]
    pub fn new(paths: Paths, services: Arc<dyn Services>) -> Self {
        let (tx, rx) = watch::channel(false);
        let mut state = Self::with_shutdown(paths, services, rx, Auth::for_tests());
        state.shutdown_guard = Some(tx);
        state
    }

    pub fn with_shutdown(
        paths: Paths,
        services: Arc<dyn Services>,
        shutdown: watch::Receiver<bool>,
        auth: Arc<Auth>,
    ) -> Self {
        let broker = watch::Sender::new(apply::broker_target(&paths));
        let dmr_ids = watch::Sender::new(apply::dmr_id_source(&paths));
        let talkgroups = watch::Sender::new(apply::talkgroup_source(&paths));
        let reflectors = watch::Sender::new(apply::reflector_source(&paths));
        let https = watch::Sender::new(crate::tls::settings_on_disk(&paths.config));
        let gps_source = watch::Sender::new(apply::gps_source(&paths));
        let cw_id = watch::Sender::new(apply::cw_id_settings(&paths));
        let aprs = watch::Sender::new(apply::aprs_settings(&paths));
        let bm_key = crate::bm_api::KeyCheck::new(apply::bm_key_settings(&paths));
        let feed = Arc::new(Feed::default());
        let gps = Arc::new(crate::gps::Tracker::new(Arc::clone(&feed)));
        feed.set_config(apply::station_config(&paths).as_ref());
        feed.set_host(crate::feed::host_name());
        feed.set_radio_id(&crate::radio::load(&paths.radio_id));
        let paths_config = paths.config.clone();
        let layouts = crate::layout::Store::new(paths.layouts_dir.clone());
        layouts.configure(&apply::dashboard_settings(&paths));
        feed.hub().set_default_layout(layouts.file().health());
        auth.set_anonymous_view(apply::anonymous_view(&paths));
        crate::metrics::mark_start();
        let metrics = crate::metrics::Settings::default();
        metrics.set(&apply::metrics_settings(&paths));
        let proxy = Arc::new(crate::proxy::Settings::new(
            crate::proxy::Env::from_process(),
        ));
        proxy.set(&apply::web_settings(&paths));
        Self {
            config_path: paths.config.clone(),
            paths,
            services,
            apply_lock: tokio::sync::Mutex::new(()),
            serial_lock: Arc::default(),
            modem: crate::modem_probe::Prober::default(),
            feed,
            broker,
            dmr_ids,
            talkgroups,
            reflectors,
            shutdown,
            #[cfg(test)]
            shutdown_guard: None,
            sse_permits: Arc::new(Semaphore::new(MAX_SSE_SUBSCRIBERS)),
            sse_viewers: Arc::default(),
            auth,
            heartbeat: HEARTBEAT_INTERVAL,
            stream_check: crate::stream::CHECK_INTERVAL,
            https,
            about: Arc::new(crate::about::Checker::new(
                crate::about::current().clone(),
                paths_config,
            )),
            idle: apply::idle::Policy::default(),
            idle_waits: Arc::new(Semaphore::new(MAX_IDLE_WAITS)),
            restarts: restart::Jobs::default(),
            gps_source,
            cw_id,
            aprs,
            bm_key,
            gps,
            gps_test_wait: crate::gps::http::TEST_WAIT,
            m17_tests: crate::links::m17_probe::Tests::default(),
            m17_saves: crate::links::settle::Saves::default(),
            metrics,
            layouts,
            metrics_sample: crate::metrics::SAMPLE_INTERVAL,
            proxy,
        }
    }
}

/// Store `new` in `slot`; whether it differed.
fn replace_if_changed<T: PartialEq>(slot: &mut T, new: T) -> bool {
    let changed = *slot != new;
    *slot = new;
    changed
}

/// [`router_with`] without extra routes (tests; `main` adds the HTTPS API).
#[cfg(test)]
pub fn router(state: State) -> Router {
    router_with(state, Router::new())
}

/// The app router plus `extra` routes (the HTTPS status, #100), all behind
/// the same sign-in, origin guard and security headers.
pub fn router_with(state: State, extra: Router) -> Router {
    let state = Arc::new(state);
    // Who may call each route: `auth::policy::ROUTES` (decision 53).
    let config_write_routes = Router::new()
        .api_route("/api/v1/config", get(config_get).put(config_put))
        .api_route("/api/v1/config/validate", post(config_validate))
        .api_route(preview::PATH, post(preview::config_preview))
        .layer(DefaultBodyLimit::max(CONFIG_BODY_LIMIT))
        .layer(middleware::from_fn(require_toml_content_type));

    Router::new()
        .api_route("/api/v1/health", get(health))
        .merge(config_write_routes)
        .merge(crate::auth::http::routes())
        .api_route("/api/v1/config/schema", get(config_schema))
        .api_route("/api/v1/config/band-plan", get(config_band_plan))
        .api_route("/api/v1/status", get(status))
        .api_route("/api/v1/status/stream", get(status_stream))
        .api_route(crate::stream::PATH, get(crate::stream::handler))
        .api_route("/api/v1/config/status", get(config_status))
        .api_route(reflectors::PATH, get(reflectors::handler))
        .api_route(talkgroups::PATH, get(talkgroups::handler))
        .api_route(targets::DSTAR_PATH, get(targets::dstar_handler))
        .api_route(targets::M17_PATH, get(targets::m17_handler))
        .api_route("/api/v1/services", get(crate::supervise::get))
        .api_route(restart::PATH, post(restart::handler).delete(restart::stop))
        .api_route(crate::gps::http::PATH, get(crate::gps::http::get))
        .api_route(
            crate::gps::http::SETTINGS_PATH,
            get(crate::gps::http::settings_get).put(crate::gps::http::settings_put),
        )
        .api_route(crate::gps::http::TEST_PATH, post(crate::gps::http::test))
        .api_route(crate::metrics::PATH, get(crate::metrics::handler))
        .api_route(crate::system::PATH, get(crate::system::get))
        .merge(crate::about::routes(Arc::clone(&state.about)))
        .merge(crate::layout::routes())
        .merge(crate::links::routes())
        .merge(crate::modem_probe::http::routes())
        .merge(crate::setup_draft::routes())
        .fallback(static_asset)
        .with_state(Arc::clone(&state))
        .merge(extra)
        .layer(middleware::from_fn_with_state(
            state,
            crate::auth::http::require_login,
        ))
        .layer(middleware::from_fn(api_origin_guard))
        .layer(middleware::from_fn(security_headers))
        .layer(middleware::from_fn(crate::metrics::count_requests))
}

#[derive(Clone, Copy)]
enum CachePolicy {
    Default,
    NoStore,
    /// Kept by the browser but checked each time (`ETag`): the reflector list.
    Revalidate,
    Stream,
}

/// The headers every response of the app carries: no framing, no sniffing,
/// no referrer, and the CSP. Also used by responses made before the app's
/// own layers run (the `Host` check's 403, [`crate::host::check`]).
pub(crate) fn set_security_headers(headers: &mut HeaderMap) {
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(CSP_HEADER_VALUE),
    );
}

async fn security_headers(req: Request, next: Next) -> Response {
    let path = req.uri().path();
    let cache = if path == "/api/v1/status/stream" || path == crate::stream::PATH {
        CachePolicy::Stream
    } else if [
        reflectors::PATH,
        talkgroups::PATH,
        targets::DSTAR_PATH,
        targets::M17_PATH,
    ]
    .contains(&path)
    {
        CachePolicy::Revalidate
    } else if path == "/api/v1" || path.starts_with("/api/v1/") {
        CachePolicy::NoStore
    } else {
        CachePolicy::Default
    };

    let mut res = next.run(req).await;
    // Any event stream, also one a future route adds, gets the stream
    // policy: proxies must neither buffer nor cache it (#205).
    let cache = match res.headers().get(header::CONTENT_TYPE) {
        Some(t) if t.as_bytes().starts_with(b"text/event-stream") => CachePolicy::Stream,
        _ => cache,
    };
    let headers = res.headers_mut();
    set_security_headers(headers);
    match cache {
        CachePolicy::Stream => {
            headers.insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("no-cache, no-transform"),
            );
            // nginx buffers responses by default, which would hold events
            // back until its buffer fills; this turns that off per response.
            headers.insert(X_ACCEL_BUFFERING, HeaderValue::from_static("no"));
        }
        CachePolicy::NoStore => {
            headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            headers.insert(header::PRAGMA, HeaderValue::from_static("no-cache"));
        }
        CachePolicy::Revalidate => {
            headers.insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, no-cache"),
            );
        }
        CachePolicy::Default => {}
    }
    res
}

fn forbidden_origin() -> Response {
    (
        StatusCode::FORBIDDEN,
        Json(json!({ "error": "cross-origin API request rejected" })),
    )
        .into_response()
}

fn parse_origin(origin: &str) -> Option<(&str, &str)> {
    let origin = origin.trim();
    if origin.is_empty() || origin.eq_ignore_ascii_case("null") {
        return None;
    }
    let (scheme, authority) = origin.split_once("://")?;
    if !(scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https")) {
        return None;
    }
    if authority.is_empty()
        || authority.contains(['/', '?', '#', '@'])
        || authority
            .chars()
            .any(|c| c.is_whitespace() || c.is_control())
    {
        return None;
    }
    Some((scheme, authority))
}

/// Whether `origin` is the request's own: same host and port, and, when a
/// trusted proxy said which scheme the browser used (`https`), that scheme.
/// Without a proxy the scheme isn't compared, as before #205.
fn origin_matches(origin: &str, request: &Authority, https: Option<bool>) -> bool {
    let Some((scheme, authority)) = parse_origin(origin) else {
        return false;
    };
    let Some((o_host, o_port)) = crate::host::split_host(authority) else {
        return false;
    };
    let o_https = scheme.eq_ignore_ascii_case("https");
    if o_host != request.host || https.is_some_and(|h| h != o_https) {
        return false;
    }
    let default_port = if o_https { 443 } else { 80 };
    o_port.unwrap_or(default_port) == request.port.unwrap_or(default_port)
}

/// Whether `origin` is the configured public URL's (`[web] public_url`).
fn origin_is_public(origin: &str, public: &ferrospot_config::proxy::PublicUrl) -> bool {
    let Some((scheme, authority)) = parse_origin(origin) else {
        return false;
    };
    let o_https = scheme.eq_ignore_ascii_case("https");
    let default_port = if o_https { 443 } else { 80 };
    crate::host::split_host(authority).is_some_and(|(host, port)| {
        o_https == public.https
            && host == public.host
            && port.unwrap_or(default_port) == public.port
    })
}

/// CSRF / browser-origin defence on `/api/*`.
///
/// Enforces `Sec-Fetch-Site` and `Origin` when present (browsers send them;
/// non-browser CLI tools like `curl` typically omit them). Runs inside
/// [`crate::host::check`], which supplies the request's [`Authority`] (behind
/// a trusted proxy, the host the browser asked for); without one, any
/// `Origin` is refused unless it is `[web] public_url`'s origin.
async fn api_origin_guard(req: Request, next: Next) -> Response {
    let path = req.uri().path();
    if path == "/api" || path.starts_with("/api/") {
        for val in req.headers().get_all(&SEC_FETCH_SITE) {
            let ok = val
                .to_str()
                .is_ok_and(|s| matches!(s.trim(), "same-origin" | "none"));
            if !ok {
                tracing::warn!(
                    sec_fetch_site = ?val,
                    path,
                    "rejected API request with disallowed Sec-Fetch-Site"
                );
                return forbidden_origin();
            }
        }

        let mut origins = req.headers().get_all(header::ORIGIN).iter();
        if let Some(origin_val) = origins.next() {
            if origins.next().is_some() {
                tracing::warn!(path, "rejected API request with duplicate Origin headers");
                return forbidden_origin();
            }
            let resolved = crate::proxy::Resolved::of(req.extensions());
            let ok = origin_val.to_str().is_ok_and(|origin| {
                req.extensions().get::<Authority>().is_some_and(|request| {
                    origin_matches(origin, request, resolved.forwarded_https)
                }) || resolved
                    .public_url()
                    .is_some_and(|public| origin_is_public(origin, public))
            });
            if !ok {
                tracing::warn!(
                    origin = ?origin_val,
                    path,
                    "rejected API request with disallowed Origin header"
                );
                return forbidden_origin();
            }
        }
    }
    next.run(req).await
}

fn is_toml_content_type(headers: &HeaderMap) -> bool {
    let mut values = headers.get_all(header::CONTENT_TYPE).iter();
    let Some(value) = values.next() else {
        return false;
    };
    if values.next().is_some() {
        return false;
    }
    let Ok(s) = value.to_str() else {
        return false;
    };
    let media_type = s.split(';').next().unwrap_or("").trim();
    media_type.eq_ignore_ascii_case("application/toml")
}

async fn require_toml_content_type(req: Request, next: Next) -> Response {
    let needs_toml = (*req.method() == Method::PUT && req.uri().path() == "/api/v1/config")
        || (*req.method() == Method::POST
            && matches!(req.uri().path(), "/api/v1/config/validate" | preview::PATH));
    if needs_toml && !is_toml_content_type(req.headers()) {
        return (
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            Json(json!({ "error": "Content-Type must be application/toml" })),
        )
            .into_response();
    }
    next.run(req).await
}

/// `busy` (#179): the modes with a call on air or within the hang time, for
/// a check on the host before it restarts the container (`ferrospot
/// --wait-idle`, the podman auto-update drop-in). Only to a caller on the
/// hotspot itself (loopback), or to anyone while the dashboard is open to
/// anonymous viewers, who see the calls anyway (decision 53).
///
/// The build's full version and its commit (#420, decision 86) go to the
/// same callers and to a signed-in one; anyone else on the network gets the
/// bare `Cargo.toml` version, as before, so this open route tells a scanner
/// no more than it did.
///
/// `under_voltage` (#443, as in the stream's `health`): to the same callers
/// and to a signed-in user, whose System health card falls back to this
/// answer while the live stream is down. `clock_synced` (#442) goes to the
/// same callers.
async fn health(
    AxState(state): AxState<Arc<State>>,
    client: crate::auth::http::Client,
    headers: axum::http::HeaderMap,
) -> Json<serde_json::Value> {
    let trusted = client.addr.is_some_and(|a| a.is_loopback()) || state.auth.anonymous_reads();
    let mut answer = json!({ "status": "ok", "version": env!("CARGO_PKG_VERSION") });
    let signed_in = crate::auth::http::current_session(&state.auth, &headers).is_some();
    let shown = trusted || signed_in;
    if shown {
        let build = crate::about::current();
        answer["version"] = json!(build.version);
        answer["revision"] = json!(build.commit);
    }
    if trusted {
        answer["busy"] = json!(state.feed.busy_modes(state.idle.hang));
        // For the container's health check (#190): `null` until MMDVM-Host
        // reports the modem, and only with a serial modem configured and the
        // embedded broker. MMDVM-Host sends `Modem` once, without retain, and
        // the feed can ask for it again only on the embedded broker (remote
        // commands, decision 11): with an external one a missed message would
        // keep it `null` for good, so the check reads the answer alone.
        let snapshot = state.feed.snapshot();
        let can_ask = state
            .broker
            .borrow()
            .as_ref()
            .is_some_and(|t| t.remote_commands);
        if can_ask
            && snapshot
                .station
                .as_ref()
                .is_some_and(|s| s.modem == "serial")
        {
            answer["modem_open"] = json!(snapshot.modem_open);
        }
    }
    let power = state.feed.hub().power().wire();
    let clock = state.feed.hub().clock().wire();
    if (power.is_some() || clock.is_some()) && shown {
        if let Some(p) = power {
            answer["under_voltage"] = json!(p);
        }
        if let Some(synced) = clock {
            answer["clock_synced"] = json!(synced);
        }
    }
    // A configured default layout that isn't used (#426 part B6b): System
    // health's warning row; the path for a signed-in session only.
    if let Some(mut bad) = state.layouts.file().health()
        && shown
    {
        if !signed_in {
            crate::auth::viewer::redact_default_layout(&mut bad);
        }
        answer["default_layout"] = bad;
    }
    Json(answer)
}

async fn config_schema() -> Json<serde_json::Value> {
    Json(ferrospot_config::json_schema())
}

/// The band plan the Radio page pairs frequencies from (#172).
async fn config_band_plan() -> Json<serde_json::Value> {
    Json(ferrospot_config::band_plan::plan_json())
}

/// The config in use, if there is a valid one (blocking: reads the file).
fn applied_config(state: &State) -> Option<ferrospot_config::Config> {
    crate::stored::config(&state.config_path)
}

/// Check the modes `config` turns on against the modem (#419): against the
/// config in use and MMDVM-Host's report on its modem (blocking: reads the
/// config file).
fn mode_check(
    state: &State,
    config: &ferrospot_config::Config,
    allow_unknown: bool,
) -> crate::capabilities::Verdict {
    let report = state.feed.snapshot().modem;
    crate::capabilities::check(
        config,
        applied_config(state).as_ref(),
        report.as_ref(),
        allow_unknown,
    )
}

/// Validate a TOML config document without applying it. Each error has the
/// line, column and a masked excerpt of the line (the caller sent the text),
/// plus how to fix it. Secret placeholders keep the stored values first, as
/// in the apply and the preview (decision 36), so what is checked is what an
/// apply would write, never the placeholder. A mode the modem can't run is an
/// error, and one that can't be checked yet too, unless the query has
/// `unknown_modes=allow` (#419, [`crate::capabilities::check`]).
async fn config_validate(
    AxState(state): AxState<Arc<State>>,
    RawQuery(query): RawQuery,
    body: Bytes,
) -> Response {
    if std::str::from_utf8(&body).is_err() {
        return (StatusCode::BAD_REQUEST, "body must be UTF-8 TOML").into_response();
    }
    let allow_unknown = crate::capabilities::allows_unknown(query.as_deref());
    let body = confirmed_fix(query.as_deref(), body);
    let sent = body.clone();
    let result = tokio::task::spawn_blocking(move || {
        let text = std::str::from_utf8(&body).unwrap_or_default();
        let stored = std::fs::read(&state.config_path).ok();
        let text = &*apply::keep_stored_secrets(text, stored.as_deref())
            .map_err(|e| e.diagnostics(text))?;
        let config = ferrospot_config::load_toml(text).map_err(|e| e.diagnostics(text))?;
        // A startup that matches no reflector is an error here, as for an
        // apply (#192), and so is an M17 reflector that isn't listed (#742).
        let mut startup = apply::check_startup_links(&config, &state.paths);
        if let Some(e) = startup.error.take() {
            return Err(ferrospot_config::LoadError::Invalid(vec![e]).diagnostics(text));
        }
        let refused = apply::refused_dmr_ids(&config, stored.as_deref());
        if !refused.is_empty() {
            return Err(ferrospot_config::LoadError::Invalid(refused).diagnostics(text));
        }
        let modes = mode_check(&state, &config, allow_unknown);
        if !modes.errors.is_empty() {
            return Err(ferrospot_config::LoadError::Invalid(modes.errors).diagnostics(text));
        }
        let mut warnings = apply::warnings(&config, startup);
        warnings.extend(modes.warnings);
        Ok(warnings)
    })
    .await;
    match result {
        Ok(Ok(warnings)) => Json(json!({
            "valid": true,
            "errors": [],
            "warnings": warnings,
        }))
        .into_response(),
        Ok(Err(d)) => {
            let refused = (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({ "valid": false, "errors": d.errors, "more": d.more })),
            );
            with_fix_proposal(refused.into_response(), &sent).await
        }
        Err(e) => {
            tracing::error!(error = %e, "validate task failed");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "valid": false, "error": "internal server error" })),
            )
                .into_response()
        }
    }
}

/// The current config (TOML) without its secrets (decision 36): every
/// `writeOnly` setting reads `"********"` and every passphrase in an
/// `options` string `[hidden]`; sent back unchanged, they keep the stored
/// values. The file is parsed and written out again, so comments and layout
/// are not returned. A file that doesn't parse is `409` without its text.
/// Keys renamed since an earlier release are shown under their new names
/// (#841), as every reader takes the file.
async fn config_get(AxState(state): AxState<Arc<State>>) -> Response {
    match crate::stored::read_async(&state.config_path).await {
        Ok(text) => match ferrospot_config::secrets::redacted_toml(&text) {
            Ok(shown) => (
                [(header::CONTENT_TYPE, "application/toml; charset=utf-8")],
                shown,
            )
                .into_response(),
            Err(_) => (
                StatusCode::CONFLICT,
                Json(json!({
                    "error": "the config file has mistakes; see /api/v1/config/status"
                })),
            )
                .into_response(),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "no config file yet" })),
        )
            .into_response(),
        Err(e) => {
            tracing::error!(error = %e, "reading config");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "cannot read config" })),
            )
                .into_response()
        }
    }
}

/// Apply a TOML config: validate, write, render, restart changed services.
/// With `?when=idle`, first wait for the calls the restarts would cut off to
/// end (#179, see [`wait_for_idle`]); the default, `now`, applies at once.
/// Turning on a mode the modem can't run is refused, and one that can't be
/// checked yet too, unless the query has `unknown_modes=allow` (#419).
async fn config_put(
    AxState(state): AxState<Arc<State>>,
    RawQuery(query): RawQuery,
    body: Bytes,
) -> Response {
    if std::str::from_utf8(&body).is_err() {
        return (StatusCode::BAD_REQUEST, "body must be UTF-8 TOML").into_response();
    }
    let Some(when_idle) = when_idle(query.as_deref()) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "applied": false, "error": "The when parameter must be now or idle." })),
        )
            .into_response();
    };
    let allow_unknown = crate::capabilities::allows_unknown(query.as_deref());
    let body = confirmed_fix(query.as_deref(), body);
    let st = Arc::clone(&state);
    let checked = body.clone();
    let modes = tokio::task::spawn_blocking(move || {
        let text = std::str::from_utf8(&checked).unwrap_or_default();
        // A body that doesn't load is refused by the apply, with its errors.
        ferrospot_config::load_toml(text).map_or_else(
            |_| crate::capabilities::Verdict::default(),
            |config| mode_check(&st, &config, allow_unknown),
        )
    })
    .await
    .unwrap_or_default();
    let refused = modes.errors;
    if !refused.is_empty() {
        crate::stream::apply_failed(&state, StatusCode::UNPROCESSABLE_ENTITY);
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({ "applied": false, "errors": refused })),
        )
            .into_response();
    }
    let response = apply_body(&state, body.clone(), when_idle).await;
    if modes.warnings.is_empty() || !response.status().is_success() {
        return with_fix_proposal(response, &body).await;
    }
    with_field(response, "warnings", json!(modes.warnings)).await
}

/// `body` with the DMR ID fix made when the query has `fix=dmr_id`: the
/// user confirmed the fix a refused answer offered (#490, decision 97).
/// Unchanged when there is none to make. Keys renamed since an earlier
/// release are renamed first (#841), so a page opened before an update can
/// still check and save its changes.
pub(crate) fn confirmed_fix(query: Option<&str>, body: Bytes) -> Bytes {
    let body = std::str::from_utf8(&body)
        .ok()
        .and_then(crate::stored::renamed)
        .map_or(body, Bytes::from);
    if !query
        .unwrap_or_default()
        .split('&')
        .any(|p| p == "fix=dmr_id")
    {
        return body;
    }
    std::str::from_utf8(&body)
        .ok()
        .and_then(ferrospot_config::dmr_id::with_fix)
        .map_or(body, Bytes::from)
}

/// A refused answer (422) for `body` with the DMR ID fix proposed for it as
/// `fix`, when there is one (#490): sent again with `?fix=dmr_id`, it is
/// applied with the fix. Any other answer is returned as it is.
pub(crate) async fn with_fix_proposal(response: Response, body: &[u8]) -> Response {
    if response.status() != StatusCode::UNPROCESSABLE_ENTITY {
        return response;
    }
    let fix = std::str::from_utf8(body)
        .ok()
        .and_then(ferrospot_config::dmr_id::proposal);
    match fix {
        Some(fix) => with_field(response, "fix", json!(fix)).await,
        None => response,
    }
}

/// A JSON answer with `key` set to `value`: the mode check's `warnings`
/// (#419), a proposed `fix` (#490).
async fn with_field(response: Response, key: &str, value: serde_json::Value) -> Response {
    let (mut parts, body) = response.into_parts();
    let bytes = axum::body::to_bytes(body, usize::MAX)
        .await
        .unwrap_or_default();
    let mut answer: serde_json::Value = serde_json::from_slice(&bytes).unwrap_or_default();
    answer[key] = value;
    parts.headers.remove(header::CONTENT_LENGTH);
    Response::from_parts(parts, axum::body::Body::from(answer.to_string()))
}

/// Apply the config `body` (UTF-8 TOML), now or once no call it would
/// interrupt is on air: `PUT /api/v1/config`, and the link providers that
/// change a mode's config (#241, `crate::links::Plan::Config`).
pub(crate) async fn apply_body(state: &Arc<State>, body: Bytes, when_idle: bool) -> Response {
    let waited = if when_idle {
        match wait_for_idle(state, &body).await {
            Ok(waited) => Some(waited),
            Err(response) => return response,
        }
    } else {
        None
    };
    let _guard = state.apply_lock.lock().await;
    // Waits for a running modem probe, at most `modem_probe::PROBE_CAP`.
    let _serial = state.serial_lock.lock().await;
    let st = Arc::clone(state);
    let result = tokio::task::spawn_blocking(move || {
        let text = std::str::from_utf8(&body).unwrap_or_default();
        apply::apply(text, &st.paths, st.services.as_ref())
            .map(|report| (report, apply::station_config(&st.paths)))
    })
    .await;
    let response = config_put_response(state, result, waited);
    if !response.status().is_success() {
        crate::stream::apply_failed(state, response.status());
    }
    response
}

/// Whether the query asks to apply when idle: `when=idle`; `None` for a
/// `when` that is neither `now` nor `idle`. Other parameters are ignored.
fn when_idle(query: Option<&str>) -> Option<bool> {
    let mut idle = false;
    for (key, value) in query
        .unwrap_or_default()
        .split('&')
        .filter_map(|p| p.split_once('='))
    {
        if key == "when" {
            idle = match value {
                "now" => false,
                "idle" => true,
                _ => return None,
            };
        }
    }
    Some(idle)
}

/// Wait until no call is on air on a mode that applying `body` would
/// interrupt, at most `state.idle.bound`; whether it had to wait. Nothing is
/// written before it returns, and it holds no lock while it waits. A body
/// that doesn't preview (invalid, unreadable files) doesn't wait: the apply
/// then answers with the same error it always does.
async fn wait_for_idle(state: &Arc<State>, body: &Bytes) -> Result<bool, Response> {
    let refuse = |status: StatusCode, message: String, busy: &[String]| {
        let mut answer = json!({ "applied": false, "error": message });
        if !busy.is_empty() {
            answer["busy"] = json!(busy);
        }
        (status, Json(answer)).into_response()
    };
    let Ok(_permit) = state.idle_waits.try_acquire() else {
        return Err(refuse(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many changes are already waiting for a call to end. Try again later.".into(),
            &[],
        ));
    };
    let restarts = {
        let _guard = state.apply_lock.lock().await;
        let st = Arc::clone(state);
        let body = body.clone();
        tokio::task::spawn_blocking(move || {
            let text = std::str::from_utf8(&body).unwrap_or_default();
            apply::preview::preview(text, &st.paths).map(|p| p.restarts)
        })
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default()
    };
    let mut shutdown = state.shutdown.clone();
    let outcome =
        apply::idle::restart_when_idle(&state.feed, "apply", &restarts, state.idle, &mut shutdown)
            .await;
    match outcome {
        apply::idle::Outcome::Idle { waited } => Ok(waited),
        apply::idle::Outcome::Busy(busy) => {
            let message = format!(
                "A call is still in progress on {}, so nothing was changed. Apply now to interrupt it, or try again later.",
                busy.join(" and ")
            );
            Err(refuse(StatusCode::CONFLICT, message, &busy))
        }
        apply::idle::Outcome::ShuttingDown => Err(refuse(
            StatusCode::SERVICE_UNAVAILABLE,
            "The hotspot is shutting down, so nothing was changed.".into(),
            &[],
        )),
    }
}

pub(crate) type ApplyResult = Result<
    Result<(apply::Report, Option<crate::feed::StationConfig>), ApplyError>,
    tokio::task::JoinError,
>;

pub(crate) fn config_put_response(
    state: &Arc<State>,
    result: ApplyResult,
    waited: Option<bool>,
) -> Response {
    match result {
        Ok(Ok((report, station))) => {
            tracing::info!(changed = ?report.changed, restarted = ?report.restarted, "config applied");
            state.broker.send_if_modified(|t| {
                let new = apply::broker_target(&state.paths);
                let changed = *t != new;
                *t = new;
                changed
            });
            state.feed.set_config(station.as_ref());
            state
                .auth
                .set_anonymous_view(apply::anonymous_view(&state.paths));
            state.metrics.set(&apply::metrics_settings(&state.paths));
            state.proxy.set(&apply::web_settings(&state.paths));
            state
                .layouts
                .configure(&apply::dashboard_settings(&state.paths));
            state
                .feed
                .hub()
                .set_default_layout(state.layouts.file().health());
            state
                .dmr_ids
                .send_if_modified(|s| replace_if_changed(s, apply::dmr_id_source(&state.paths)));
            state
                .talkgroups
                .send_if_modified(|s| replace_if_changed(s, apply::talkgroup_source(&state.paths)));
            state
                .reflectors
                .send_if_modified(|s| replace_if_changed(s, apply::reflector_source(&state.paths)));
            state
                .gps_source
                .send_if_modified(|s| replace_if_changed(s, apply::gps_source(&state.paths)));
            state
                .cw_id
                .send_if_modified(|s| replace_if_changed(s, apply::cw_id_settings(&state.paths)));
            state
                .aprs
                .send_if_modified(|s| replace_if_changed(s, apply::aprs_settings(&state.paths)));
            state
                .bm_key
                .settings
                .send_if_modified(|s| replace_if_changed(s, apply::bm_key_settings(&state.paths)));
            state.https.send_if_modified(|h| {
                replace_if_changed(h, crate::tls::settings_on_disk(&state.paths.config))
            });
            crate::stream::applied(state, &report);
            for e in &report.restart_errors {
                tracing::warn!(error = %e, "restart failed");
            }
            let restart_errors: Vec<&'static str> = report
                .restart_errors
                .iter()
                .map(|_| "service restart failed; see server logs")
                .collect();
            let mut answer = json!({
                "applied": true,
                "report": {
                    "config_changed": report.config_changed,
                    "changed": report.changed,
                    "restarted": report.restarted,
                    "restart_errors": restart_errors,
                }
            });
            // Only with `when=idle`, so the default answer stays as it was.
            if let Some(waited) = waited {
                answer["waited"] = json!(waited);
            }
            Json(answer).into_response()
        }
        Ok(Err(ApplyError::Invalid(errors))) => (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({ "applied": false, "errors": errors })),
        )
            .into_response(),
        Ok(Err(ApplyError::Render(e))) => {
            tracing::error!(error = %e, "apply render failed");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "applied": false, "error": "failed to render configuration; see server logs" })),
            )
                .into_response()
        }
        Ok(Err(ApplyError::Io(e))) => {
            tracing::error!(error = %e, "apply io failed");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "applied": false, "error": "failed to write configuration; see server logs" })),
            )
                .into_response()
        }
        Err(e) => {
            tracing::error!(error = %e, "apply task failed");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "applied": false, "error": "internal server error" })),
            )
                .into_response()
        }
    }
}

/// Current dashboard snapshot.
/// An anonymous viewer gets it without device paths and master addresses
/// (decision 53, [`crate::auth::viewer`]).
async fn status(
    AxState(state): AxState<Arc<State>>,
    principal: Option<axum::Extension<Principal>>,
    Local(local): Local,
) -> Response {
    let body = status_json(
        &state.feed.snapshot(),
        crate::auth::viewer::is_viewer(principal.as_ref()),
        local,
    );
    ([(header::CONTENT_TYPE, "application/json")], body).into_response()
}

/// The status snapshot as JSON text, redacted for a viewer; the host's
/// addresses stay for the local kiosk (decision 145).
fn status_json(snapshot: &crate::feed::Snapshot, viewer: bool, local: bool) -> String {
    if !viewer {
        return serde_json::to_string(snapshot).unwrap_or_default();
    }
    let mut value = serde_json::to_value(snapshot).unwrap_or_default();
    crate::auth::viewer::redact_status(&mut value, local);
    value.to_string()
}

/// The `heartbeat` event's data: the interval, so the page knows when one
/// is late, the server's clock (for the clock skew) and its version.
pub(crate) fn heartbeat_data(interval: std::time::Duration) -> String {
    let server_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX));
    json!({
        "interval_ms": u64::try_from(interval.as_millis()).unwrap_or(u64::MAX),
        "server_ms": server_ms,
        "version": crate::about::current().version,
        "revision": crate::about::current().commit,
    })
    .to_string()
}

/// What the status stream sends next.
enum StreamEvent {
    Status,
    Heartbeat,
}

/// Server-Sent Events: the full snapshot now, then again after every change
/// (coalesced: a burst of MQTT messages sends the latest state once), and a
/// `heartbeat` event every [`State::heartbeat`] (#187). The heartbeat replaces axum's keep-alive
/// comment: it keeps proxies from closing an idle stream too.
async fn status_stream(
    AxState(state): AxState<Arc<State>>,
    principal: Option<axum::Extension<Principal>>,
    client: crate::auth::http::Client,
    Local(local): Local,
    headers: HeaderMap,
) -> Response {
    use axum::response::sse::{Event, Sse};
    use tokio::sync::broadcast::error::RecvError;
    use tokio::time::MissedTickBehavior;

    let mut shutdown = state.shutdown.clone();
    if *shutdown.borrow_and_update() {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "error": "server is shutting down" })),
        )
            .into_response();
    }

    let viewer = crate::auth::viewer::is_viewer(principal.as_ref());
    let Some(slot) = crate::stream::slots::take(&state, viewer, &client) else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "error": "too many status stream subscribers" })),
        )
            .into_response();
    };

    let rx = state.feed.subscribe();
    let feed = Arc::clone(&state.feed);
    let interval = state.heartbeat;
    // The first snapshot shows the stream is up; the first heartbeat follows
    // one interval later.
    let mut beat = tokio::time::interval_at(tokio::time::Instant::now() + interval, interval);
    beat.set_missed_tick_behavior(MissedTickBehavior::Delay);
    // The stream ends when its session does (logout or expiry), or for an
    // anonymous viewer when the anonymous view goes off, checked at every
    // event, so at least once per heartbeat.
    let session = if viewer {
        None
    } else {
        crate::auth::http::session_id(&headers).map(str::to_owned)
    };
    let auth = Arc::clone(&state.auth);
    let stream = futures_util::stream::unfold(
        (
            rx,
            feed,
            shutdown,
            slot,
            beat,
            true,
            (session, viewer, auth),
        ),
        move |(mut rx, feed, mut shutdown, slot, mut beat, first, ended)| async move {
            let next = if first {
                StreamEvent::Status
            } else {
                if *shutdown.borrow() {
                    return None;
                }
                tokio::select! {
                    biased;
                    res = shutdown.changed() => {
                        if res.is_err() || *shutdown.borrow() {
                            return None;
                        }
                        StreamEvent::Status
                    }
                    recv = rx.recv() => {
                        if let Err(RecvError::Closed) = recv {
                            return None;
                        }
                        // Coalesce a burst: drop queued notifications, send the latest state once.
                        for _ in 0..SSE_COALESCE_MAX {
                            if rx.try_recv().is_err() {
                                break;
                            }
                        }
                        StreamEvent::Status
                    }
                    _ = beat.tick() => StreamEvent::Heartbeat,
                }
            };
            let (session, viewer, auth) = &ended;
            let allowed = match session.as_deref() {
                Some(id) => auth.sessions.is_live(id),
                // An anonymous viewer's stream ends when the owner turns the
                // anonymous view off (decision 53).
                None => !*viewer || auth.anonymous_reads(),
            };
            if !allowed {
                return None;
            }
            let event = match next {
                StreamEvent::Status => {
                    let data = status_json(&feed.snapshot(), *viewer, local);
                    Event::default().event("status").data(data)
                }
                StreamEvent::Heartbeat => Event::default()
                    .event("heartbeat")
                    .data(heartbeat_data(interval)),
            };
            Some((
                Ok::<Event, std::convert::Infallible>(event),
                (rx, feed, shutdown, slot, beat, false, ended),
            ))
        },
    );
    Sse::new(stream).into_response()
}

/// Whether the on-disk config exists and is valid. Never echoes its contents:
/// `errors` says where each mistake is and how to fix it, without excerpts.
pub(crate) async fn config_status(AxState(state): AxState<Arc<State>>) -> Json<serde_json::Value> {
    let result = match crate::stored::read_async(&state.config_path).await {
        Err(_) => json!({ "present": false, "valid": false }),
        Ok(text) => {
            let paths = state.paths.clone();
            let snapshot = state.feed.snapshot();
            let (report, dstar_gateway) = (snapshot.modem, snapshot.dstar_gateway);
            let checked = tokio::task::spawn_blocking(move || {
                // The file on disk keeps loading with a startup that matches
                // no reflector (NFR-12), so that is a warning here (#192), as
                // is an M17 reflector that isn't listed (#742), a mode its
                // modem can't run (#419), and REF on with no REF host loaded
                // (#634).
                let warnings = |config: ferrospot_config::Config| {
                    let startup = apply::check_startup_links(&config, &paths);
                    let mut warnings = apply::warnings(&config, startup);
                    let modes =
                        crate::capabilities::check(&config, Some(&config), report.as_ref(), true);
                    warnings.extend(modes.warnings);
                    warnings.extend(crate::dstar::ref_hosts_warning(
                        &config,
                        dstar_gateway.as_ref(),
                    ));
                    warnings
                };
                ferrospot_config::load_toml(&text)
                    .map(warnings)
                    .map_err(|e| {
                        let d = e.diagnostics(&text);
                        let errors: Vec<_> = d
                            .errors
                            .into_iter()
                            .map(ferrospot_config::Diagnostic::without_excerpt)
                            .collect();
                        (e.to_string(), errors, d.more)
                    })
            })
            .await;
            match checked {
                Ok(Ok(warnings)) => json!({
                    "present": true,
                    "valid": true,
                    "warnings": warnings,
                }),
                Ok(Err((error, errors, more))) => json!({
                    "present": true,
                    "valid": false,
                    "error": error,
                    "errors": errors,
                    "more": more,
                }),
                Err(e) => {
                    tracing::error!(error = %e, "config_status task failed");
                    json!({ "present": true, "valid": false, "error": "cannot validate config" })
                }
            }
        }
    };
    Json(result)
}

/// Serves the embedded web UI. A file with a precompressed copy beside it
/// (`<file>.gz`, written by `scripts/precompress.mjs` at build time, #267)
/// goes out as that copy with `Content-Encoding: gzip` when the browser
/// accepts gzip (`gzip_ok`): about a third of the bytes over a weak phone
/// link, and the Pi never compresses at run time.
///
/// Caching (#194): see [`static_cache_control`].
#[cfg(test)]
fn serve_static<F>(uri_path: &str, gzip_ok: bool, lookup: F) -> Response
where
    F: Fn(&str) -> Option<Cow<'static, [u8]>>,
{
    serve_static_at(uri_path, gzip_ok, "", false, lookup)
}

/// [`serve_static`] for an app the browser sees under `base` (`""` or such
/// as `/ferrospot`, #205 part B): `index.html` then goes out with its URLs
/// under the base and the base named for the app ([`rebase_html`]),
/// uncompressed (about 1 KB; the Pi doesn't compress at run time). With
/// `proxied` (a trusted proxy is configured) or a base, `index.html` also
/// says it varies with `X-Forwarded-Prefix`, so a cache in front never
/// hands one prefix's page to another.
fn serve_static_at<F>(
    uri_path: &str,
    gzip_ok: bool,
    base: &str,
    proxied: bool,
    lookup: F,
) -> Response
where
    F: Fn(&str) -> Option<Cow<'static, [u8]>>,
{
    let path = uri_path.trim_start_matches('/');
    if path == "api" || path.starts_with("api/") {
        return StatusCode::NOT_FOUND.into_response();
    }
    let served = served_asset(path, |p| lookup(p).is_some());
    let Some(data) = lookup(served) else {
        return (StatusCode::NOT_FOUND, "web UI not built").into_response();
    };
    let mime = mime_guess::from_path(served).first_or_octet_stream();
    let content_type = (header::CONTENT_TYPE, mime.as_ref().to_owned());
    let cache = (
        header::CACHE_CONTROL,
        static_cache_control(served).to_owned(),
    );
    let by_prefix = served == "index.html" && (proxied || !base.is_empty());
    if served == "index.html" && !base.is_empty() {
        let vary = (header::VARY, "x-forwarded-prefix".to_owned());
        return ([content_type, cache, vary], rebase_html(&data, base)).into_response();
    }
    let copy = lookup(&format!("{served}.gz"));
    // The answer depends on Accept-Encoding only for files with a copy, and
    // on the forwarded prefix for the page behind a proxy.
    let vary = match (copy.is_some(), by_prefix) {
        (true, true) => "accept-encoding, x-forwarded-prefix",
        (true, false) => "accept-encoding",
        (false, true) => "x-forwarded-prefix",
        (false, false) => "",
    };
    let mut res = match copy {
        Some(gz) if gzip_ok => {
            let encoding = (header::CONTENT_ENCODING, "gzip".to_owned());
            ([content_type, cache, encoding], gz).into_response()
        }
        _ => ([content_type, cache], data).into_response(),
    };
    if !vary.is_empty() {
        res.headers_mut()
            .insert(header::VARY, HeaderValue::from_static(vary));
    }
    res
}

/// How long a browser may keep an embedded file (#194). Vite writes every
/// file under `assets/` with a content hash in its name, so a new image
/// brings new names and an old name never changes: a year, `immutable`, and
/// a repeat visit asks the Pi for nothing but `index.html`. Every other file
/// (`index.html`, which names the current hashes, and the unhashed files from
/// `web/public`) is `no-cache`: kept, but checked on each load, so the first
/// load after an update already runs the new UI (NFR-12).
fn static_cache_control(served: &str) -> &'static str {
    if served.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    }
}

/// Whether the request's `Accept-Encoding` allows gzip: `gzip`, or else `*`,
/// listed without `q=0`.
pub(crate) fn accepts_gzip(headers: &HeaderMap) -> bool {
    let mut gzip = None;
    let mut any = None;
    let items = headers
        .get_all(header::ACCEPT_ENCODING)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','));
    for item in items {
        let mut parts = item.split(';');
        let coding = parts.next().unwrap_or_default().trim();
        let allowed = parts.all(|param| match param.split_once('=') {
            Some((k, v)) if k.trim().eq_ignore_ascii_case("q") => {
                v.trim().parse::<f32>().map_or(true, |q| q > 0.0)
            }
            _ => true,
        });
        if coding.eq_ignore_ascii_case("gzip") {
            gzip = Some(allowed);
        } else if coding == "*" {
            any = Some(allowed);
        }
    }
    gzip.or(any).unwrap_or(false)
}

async fn static_asset(uri: Uri, headers: HeaderMap, req: Request) -> Response {
    let resolved = crate::proxy::Resolved::of(req.extensions());
    let proxied = resolved.trusted_proxies() > 0;
    serve_static_at(
        uri.path(),
        accepts_gzip(&headers),
        &resolved.base,
        proxied,
        |p| WebAssets::get(p).map(|f| f.data),
    )
}

/// The meta element that tells the web app its base path
/// (`web/src/base.ts`). Read by the bundled script, so the CSP
/// (`script-src 'self'`, `base-uri 'none'`) holds.
const BASE_META: &str = "ferrospot-base";

/// `index.html` for an app under `base` (#205 part B): every root-relative
/// `src="/…"` and `href="/…"` (the build writes them so, `web/vite.config.ts`)
/// moves under the base, and a `<meta name="ferrospot-base">` after
/// `<head>` names it. `base` is a checked path (letters, digits, `- . _ ~`
/// and `/`), so nothing in it needs escaping. Protocol-relative `//…` URLs
/// are left alone.
fn rebase_html(html: &[u8], base: &str) -> Vec<u8> {
    let Ok(text) = std::str::from_utf8(html) else {
        return html.to_vec(); // coverage: ignore the build writes UTF-8
    };
    let mut out = text.to_owned();
    for attr in [" src=\"/", " href=\"/"] {
        let mut pieces = out.split(attr);
        let mut next = pieces.next().unwrap_or_default().to_owned();
        for piece in pieces {
            next.push_str(&attr[..attr.len() - 1]);
            if !piece.starts_with('/') {
                next.push_str(base);
            }
            next.push('/');
            next.push_str(piece);
        }
        out = next;
    }
    let meta = format!("<head>\n    <meta name=\"{BASE_META}\" content=\"{base}/\" />");
    out.replacen("<head>", &meta, 1).into_bytes()
}

/// The embedded file that answers `path`: the file itself, or `index.html` for
/// any other path, so the client-side router shows the page (a bookmark or
/// reload of `/config`). The content type follows the file served, never the
/// path asked for: `/config` would otherwise go out as a download.
fn served_asset(path: &str, exists: impl Fn(&str) -> bool) -> &str {
    if !path.is_empty() && exists(path) {
        path
    } else {
        "index.html"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt as _;
    use tower::ServiceExt as _;

    const EXAMPLE: &str = include_str!("../../../examples/ferrospot.toml");

    use crate::apply::tests::{Recorder, TempLayout};

    #[test]
    fn deep_links_are_served_as_the_app_page() {
        let exists = |p: &str| matches!(p, "index.html" | "assets/app.js");
        assert_eq!(served_asset("", exists), "index.html");
        assert_eq!(served_asset("assets/app.js", exists), "assets/app.js");
        // A route without an extension gets the app, typed as HTML.
        let served = served_asset("config", exists);
        assert_eq!(served, "index.html");
        assert_eq!(
            mime_guess::from_path(served).first_or_octet_stream(),
            "text/html"
        );
        assert_eq!(served_asset("assets/missing.js", exists), "index.html");
    }

    fn app(config_path: &str) -> Router {
        let t = TempLayout::new("app");
        let mut paths = t.paths.clone();
        paths.config = config_path.into();
        router(State::new(paths, Arc::new(Recorder::default())))
    }

    fn app_in(t: &TempLayout) -> Router {
        router(State::new(t.paths.clone(), Arc::new(Recorder::default())))
    }

    /// The router behind the `Host` check, as `main` serves it.
    fn app_behind_host_check(t: &TempLayout) -> Router {
        let allow = crate::host::Allowlist::new("127.0.0.1:8080".parse().unwrap(), "*");
        app_in(t).layer(middleware::from_fn_with_state(
            Arc::new(allow),
            crate::host::check,
        ))
    }

    fn put_toml(body: impl Into<Body>) -> Request<Body> {
        Request::put("/api/v1/config")
            .header(header::CONTENT_TYPE, "application/toml")
            .body(body.into())
            .unwrap()
    }

    fn post_validate_toml(body: impl Into<Body>) -> Request<Body> {
        Request::post("/api/v1/config/validate")
            .header(header::CONTENT_TYPE, "application/toml")
            .body(body.into())
            .unwrap()
    }

    #[tokio::test]
    async fn put_applies_then_get_returns_it() {
        let t = TempLayout::new("put");
        let app = app_in(&t);
        let (status, body) = call(app.clone(), put_toml(EXAMPLE)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["applied"], true);
        assert_eq!(body["report"]["restarted"][0], "mosquitto");

        let res = app
            .oneshot(Request::get("/api/v1/config").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(
            res.headers()[header::CONTENT_TYPE],
            "application/toml; charset=utf-8"
        );
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let text = std::str::from_utf8(&bytes).unwrap();
        // The settings, written out again (decision 36): same config, no comments.
        assert_eq!(
            ferrospot_config::load_toml(text).unwrap(),
            ferrospot_config::load_toml(EXAMPLE).unwrap()
        );
        assert!(!text.contains('#'), "{text}");
    }

    #[tokio::test]
    async fn get_of_an_unparsable_file_is_409_without_its_text() {
        let t = TempLayout::new("get409");
        std::fs::create_dir_all(t.paths.config.parent().unwrap()).unwrap();
        std::fs::write(
            &t.paths.config,
            "password = \"fixture-bm-password\"\n[station",
        )
        .unwrap();
        let req = Request::get("/api/v1/config").body(Body::empty()).unwrap();
        let (status, body) = call(app_in(&t), req).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(
            body,
            json!({ "error": "the config file has mistakes; see /api/v1/config/status" })
        );
    }

    /// The dashboard sends the tab to the setup only when the setup can open
    /// the file (#127, `web/src/setup/entry.tsx`): it tells from the status's
    /// `error` starting `config is not valid TOML:`. That prefix is exactly
    /// when `GET /config` answers 409, whatever the mistake's kind.
    #[tokio::test]
    async fn status_says_not_valid_toml_exactly_when_get_is_409() {
        let cases = [
            (
                "[station]\ncallsign = \"N0CALL\"\n\n[modem\nkind = \"null\"\n",
                true,
            ),
            (&*format!("{EXAMPLE}\n[nope]\n"), true),
            (
                &*EXAMPLE.replace("dmr_id = 1234567", "dmr_id = \"1234567\""),
                true,
            ),
            (&*EXAMPLE.replace("N0CALL", "nocall"), false),
        ];
        for (text, broken) in cases {
            let t = TempLayout::new("status409");
            std::fs::create_dir_all(t.paths.config.parent().unwrap()).unwrap();
            std::fs::write(&t.paths.config, text).unwrap();
            let get = Request::get("/api/v1/config").body(Body::empty()).unwrap();
            let (status, _) = call(app_in(&t), get).await;
            let req = Request::get("/api/v1/config/status")
                .body(Body::empty())
                .unwrap();
            let (_, body) = call(app_in(&t), req).await;
            assert_eq!(body["valid"], false, "{text}");
            let prefixed = body["error"]
                .as_str()
                .is_some_and(|e| e.starts_with("config is not valid TOML:"));
            assert_eq!(
                (prefixed, status == StatusCode::CONFLICT),
                (broken, broken),
                "{text}"
            );
        }
    }

    #[tokio::test]
    async fn put_rejects_invalid_without_writing() {
        let t = TempLayout::new("putbad");
        let (status, body) = call(app_in(&t), put_toml(EXAMPLE.replace("N0CALL", "nocall"))).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(body["errors"][0]["path"], "station.callsign");
        assert!(!t.paths.config.exists());
    }

    #[tokio::test]
    async fn status_snapshot_is_served() {
        let t = TempLayout::new("status");
        let req = Request::get("/api/v1/status").body(Body::empty()).unwrap();
        let (status, body) = call(app_in(&t), req).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["connected"], false);
        assert_eq!(body["last_heard"], serde_json::json!([]));
    }

    #[tokio::test]
    async fn status_stream_sends_snapshot_first() {
        let t = TempLayout::new("sse");
        let res = app_in(&t)
            .oneshot(
                Request::get("/api/v1/status/stream")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.headers()[header::CONTENT_TYPE], "text/event-stream");
        assert_eq!(
            res.headers()[header::CACHE_CONTROL],
            "no-cache, no-transform"
        );
        let mut body = res.into_body();
        let frame = body.frame().await.unwrap().unwrap();
        let text = String::from_utf8(frame.into_data().unwrap().to_vec()).unwrap();
        assert!(
            text.starts_with("event: status\ndata: {\"connected\":false"),
            "{text}"
        );
    }

    /// The next SSE frame's text, within a second.
    async fn next_frame(body: &mut Body) -> String {
        let frame = tokio::time::timeout(std::time::Duration::from_secs(1), body.frame())
            .await
            .expect("a frame within a second")
            .unwrap()
            .unwrap();
        String::from_utf8(frame.into_data().unwrap().to_vec()).unwrap()
    }

    #[tokio::test]
    async fn status_stream_sends_a_heartbeat_each_interval() {
        let t = TempLayout::new("sse-heartbeat");
        let mut state = State::new(t.paths.clone(), Arc::new(Recorder::default()));
        assert_eq!(state.heartbeat, HEARTBEAT_INTERVAL);
        assert_eq!(HEARTBEAT_INTERVAL.as_secs(), 5);
        state.heartbeat = std::time::Duration::from_millis(50);
        // Keep `app` alive: its state holds the shutdown sender.
        let app = router(state);
        let res = app
            .clone()
            .oneshot(
                Request::get("/api/v1/status/stream")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let mut body = res.into_body();
        assert!(next_frame(&mut body).await.starts_with("event: status\n"));
        let before = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis();
        for _ in 0..2 {
            let text = next_frame(&mut body).await;
            let data = text
                .strip_prefix("event: heartbeat\ndata: ")
                .unwrap_or_else(|| panic!("not a heartbeat: {text}"));
            let beat: serde_json::Value = serde_json::from_str(data.trim_end()).unwrap();
            assert_eq!(beat["interval_ms"], 50);
            assert_eq!(beat["version"], crate::about::current().version);
            let server_ms = u128::from(beat["server_ms"].as_u64().unwrap());
            assert!(server_ms + 1000 >= before, "{server_ms} vs {before}");
        }
        drop(app);
    }

    #[tokio::test]
    async fn status_stream_terminates_on_shutdown() {
        let t = TempLayout::new("sse-shutdown");
        let (tx, rx) = watch::channel(false);
        let app = router(State::with_shutdown(
            t.paths.clone(),
            Arc::new(Recorder::default()),
            rx,
            crate::auth::Auth::for_tests(),
        ));
        let res = app
            .clone()
            .oneshot(
                Request::get("/api/v1/status/stream")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let mut body = res.into_body();
        // First snapshot arrives immediately.
        assert!(body.frame().await.is_some());

        // Trigger graceful shutdown; stream must end promptly without hanging.
        tx.send(true).unwrap();
        let next = tokio::time::timeout(std::time::Duration::from_secs(1), body.frame())
            .await
            .expect("SSE stream must terminate on shutdown");
        assert!(next.is_none());

        // New subscribers after shutdown receive 503.
        let after = app
            .oneshot(
                Request::get("/api/v1/status/stream")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(after.status(), StatusCode::SERVICE_UNAVAILABLE);
    }

    #[tokio::test]
    async fn status_stream_enforces_subscriber_cap() {
        let t = TempLayout::new("sse-cap");
        let app = app_in(&t);
        let mut open = Vec::with_capacity(MAX_SSE_SUBSCRIBERS);
        for _ in 0..MAX_SSE_SUBSCRIBERS {
            let res = app
                .clone()
                .oneshot(
                    Request::get("/api/v1/status/stream")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::OK);
            open.push(res.into_body());
        }

        // Next subscriber exceeds cap -> 503.
        let rejected = app
            .clone()
            .oneshot(
                Request::get("/api/v1/status/stream")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(rejected.status(), StatusCode::SERVICE_UNAVAILABLE);

        // Dropping one stream releases its permit.
        open.pop();
        let allowed = app
            .oneshot(
                Request::get("/api/v1/status/stream")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(allowed.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn apply_points_feed_at_broker() {
        let t = TempLayout::new("broker");
        let state = State::new(t.paths.clone(), Arc::new(Recorder::default()));
        let mut rx = state.broker.subscribe();
        assert!(rx.borrow().is_none());
        let app = router(state);
        let (status, _) = call(app, put_toml(EXAMPLE)).await;
        assert_eq!(status, StatusCode::OK);
        // The router (and the sender) is gone after the request; the last
        // value stays readable.
        let target = rx.borrow_and_update().clone().expect("apply set a target");
        assert_eq!(target.host, "127.0.0.1");
        assert_eq!(target.credentials.unwrap().1, "internal-pw");
    }

    /// The reflector lists' updater follows the config (#741): on by
    /// default, also for a config without the table, and off when an apply
    /// says so.
    #[tokio::test]
    async fn apply_tells_the_reflector_updater_its_source() {
        let t = TempLayout::new("reflector-source");
        let state = State::new(t.paths.clone(), Arc::new(Recorder::default()));
        let mut rx = state.reflectors.subscribe();
        assert!(rx.borrow().is_none(), "no config yet: nothing to download");
        let app = router(state);
        let (status, _) = call(app.clone(), put_toml(EXAMPLE)).await;
        assert_eq!(status, StatusCode::OK);
        let source = rx.borrow_and_update().clone().expect("apply set a source");
        assert!(source.enabled);
        assert_eq!(source.url, "https://hostfiles.nz0p.com/reflectors.json");

        let off = format!("{EXAMPLE}\n[hostfiles.reflectors]\nenabled = false\n");
        let (status, _) = call(app, put_toml(off)).await;
        assert_eq!(status, StatusCode::OK);
        assert!(rx.has_changed().unwrap());
        assert!(!rx.borrow().as_ref().unwrap().enabled);
    }

    #[tokio::test]
    async fn services_reports_supervisor_state() {
        // Not under s6 (the test double has no scan directory): unknown.
        let t = TempLayout::new("svc");
        let req = Request::get("/api/v1/services")
            .body(Body::empty())
            .unwrap();
        let (status, body) = call(app_in(&t), req).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            body,
            json!({ "services": [
                { "name": "mosquitto", "state": "unknown" },
                { "name": "mmdvm-host", "state": "unknown" },
                { "name": "dmrgateway", "state": "unknown" },
                { "name": "ysfgateway", "state": "unknown" },
                { "name": "mmdvm-display", "state": "unknown" },
                { "name": "dstargateway", "state": "unknown" },
                { "name": "m17-gateway", "state": "unknown" },
            ], "waiting": [] })
        );

        // Under s6: read from the status files.
        let scan = t.root.join("service");
        let up = [
            &[0x40, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0][..],
            &[0; 12],
            &[0, 0, 0, 0, 0, 0, 0, 7],
            &[0, 0, 4],
        ]
        .concat();
        for svc in ["mosquitto", "mmdvm-host"] {
            std::fs::create_dir_all(scan.join(svc).join("supervise")).unwrap();
            std::fs::write(scan.join(svc).join("supervise/status"), &up).unwrap();
        }
        let app = router(State::new(
            t.paths.clone(),
            Arc::new(crate::apply::S6::new(scan)),
        ));
        let req = Request::get("/api/v1/services")
            .body(Body::empty())
            .unwrap();
        let (status, body) = call(app, req).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["services"][0]["name"], "mosquitto");
        assert_eq!(body["services"][0]["state"], "running");
        assert!(body["services"][0]["for_secs"].as_u64().unwrap() > 1_000_000_000);
        assert_eq!(body["services"][1]["state"], "waiting_for_config");
        assert_eq!(body["services"][2]["state"], "unknown");
        assert!(body["services"][2].get("for_secs").is_none());
    }

    #[tokio::test]
    async fn apply_sets_radio_and_modes_in_the_snapshot() {
        let t = TempLayout::new("station");
        let state = State::new(t.paths.clone(), Arc::new(Recorder::default()));
        let feed = Arc::clone(&state.feed);
        assert_eq!(feed.snapshot().radio, None, "no config yet");
        let req = Request::put("/api/v1/config")
            .header(header::CONTENT_TYPE, "application/toml")
            .body(Body::from(EXAMPLE))
            .unwrap();
        let (status, _) = call(router(state), req).await;
        assert_eq!(status, StatusCode::OK);
        let s = feed.snapshot();
        let radio = s.radio.expect("radio from the config");
        assert_eq!(radio.rx_frequency_hz, 438_800_000);
        assert_eq!(radio.tx_frequency_hz, 438_800_000);
        assert!(!radio.duplex);
        assert!(s.modes["DMR"].enabled);
        assert!(s.modes["YSF"].enabled);
    }

    /// The example with D-Star turned on as well.
    fn with_dstar() -> String {
        format!("{EXAMPLE}\n[dstar]\nenabled = true\n")
    }

    /// MMDVM-Host's report on a protocol 2 modem without D-Star.
    const NO_DSTAR: &[u8] = br#"{"Modem": {"timestamp": "t1", "open": true, "protocol": 2,
        "description": "MMDVM_HS_Hat-v1.6.1", "modes": ["DMR", "YSF"], "connection": "uart",
        "port": "/dev/ttyAMA0", "speed": 115200}}"#;

    #[tokio::test]
    async fn a_mode_the_firmware_lacks_is_refused_by_validate_and_put() {
        let t = TempLayout::new("modes-no");
        let state = State::new(t.paths.clone(), Arc::new(Recorder::default()));
        let feed = Arc::clone(&state.feed);
        let app = router(state);
        // The first config: nothing has reported, so it needs no override.
        let (status, _) = call(app.clone(), put_toml(EXAMPLE)).await;
        assert_eq!(status, StatusCode::OK);
        feed.apply("mmdvm-host", NO_DSTAR, "now");
        let (status, body) = call(app.clone(), post_validate_toml(with_dstar())).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(body["errors"][0]["path"], "dstar.enabled");
        let message = body["errors"][0]["message"].as_str().unwrap();
        assert!(
            message.contains("(MMDVM_HS_Hat-v1.6.1, protocol 2) doesn't support D-Star"),
            "{message}"
        );
        let before = std::fs::read_to_string(&t.paths.config).unwrap();
        let (status, body) = call(app.clone(), put_toml(with_dstar())).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(body["applied"], false);
        assert_eq!(body["errors"][0]["path"], "dstar.enabled");
        assert_eq!(std::fs::read_to_string(&t.paths.config).unwrap(), before);
        // The modes it does run go through.
        let (status, _) = call(app, post_validate_toml(EXAMPLE)).await;
        assert_eq!(status, StatusCode::OK);
    }

    #[tokio::test]
    async fn a_mode_that_cant_be_checked_needs_the_override() {
        let t = TempLayout::new("modes-unknown");
        let app = app_in(&t);
        let (status, _) = call(app.clone(), put_toml(EXAMPLE)).await;
        assert_eq!(status, StatusCode::OK);
        let (status, body) = call(app.clone(), post_validate_toml(with_dstar())).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(body["errors"][0]["path"], "dstar.enabled");
        let req = Request::post("/api/v1/config/validate?unknown_modes=allow")
            .header(header::CONTENT_TYPE, "application/toml")
            .body(Body::from(with_dstar()))
            .unwrap();
        let (status, body) = call(app.clone(), req).await;
        assert_eq!(status, StatusCode::OK);
        let warnings = body["warnings"].as_array().unwrap();
        assert!(
            warnings.iter().any(|w| w["path"] == "dstar.enabled"),
            "{warnings:?}"
        );
        let (status, _) = call(app.clone(), put_toml(with_dstar())).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        let req = Request::put("/api/v1/config?when=now&unknown_modes=allow")
            .header(header::CONTENT_TYPE, "application/toml")
            .body(Body::from(with_dstar()))
            .unwrap();
        let (status, body) = call(app, req).await;
        assert_eq!(status, StatusCode::OK, "{body}");
    }

    #[tokio::test]
    async fn moving_from_the_sx1255_to_a_serial_modem_applies_with_a_warning() {
        let t = TempLayout::new("modes-moved");
        let app = app_in(&t);
        let sx1255 = include_str!("../../../examples/sx1255.toml");
        let (status, body) = call(app.clone(), put_toml(sx1255)).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        // DMR and YSF weren't on, and no modem has reported the new radio.
        let (status, body) = call(app, put_toml(EXAMPLE)).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["applied"], true);
        let warnings = body["warnings"].as_array().unwrap();
        let paths: Vec<_> = warnings
            .iter()
            .map(|w| w["path"].as_str().unwrap())
            .collect();
        assert_eq!(paths, ["dmr.enabled", "ysf.enabled"]);
        assert!(
            warnings[0]["message"]
                .as_str()
                .unwrap()
                .starts_with("couldn't be checked")
        );
    }

    #[tokio::test]
    async fn a_stored_config_with_a_mode_the_firmware_lacks_only_warns() {
        let t = TempLayout::new("modes-stored");
        let state = State::new(t.paths.clone(), Arc::new(Recorder::default()));
        let feed = Arc::clone(&state.feed);
        std::fs::create_dir_all(t.paths.config.parent().unwrap()).unwrap();
        std::fs::write(&t.paths.config, with_dstar()).unwrap();
        feed.apply("mmdvm-host", NO_DSTAR, "now");
        let req = Request::get("/api/v1/config/status")
            .body(Body::empty())
            .unwrap();
        let (status, body) = call(router(state), req).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["valid"], true);
        let warnings = body["warnings"].as_array().unwrap();
        let dstar = warnings
            .iter()
            .find(|w| w["path"] == "dstar.enabled")
            .unwrap();
        assert!(
            dstar["message"]
                .as_str()
                .unwrap()
                .starts_with("is on, but this modem's firmware")
        );
    }

    #[tokio::test]
    async fn get_without_config_is_404() {
        let t = TempLayout::new("get404");
        let req = Request::get("/api/v1/config").body(Body::empty()).unwrap();
        let (status, _) = call(app_in(&t), req).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
    }

    async fn call(app: Router, req: Request<Body>) -> (StatusCode, serde_json::Value) {
        let res = app.oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap_or_default())
    }

    #[tokio::test]
    async fn health_is_ok_with_security_and_cache_headers() {
        let res = app("/nonexistent")
            .oneshot(Request::get("/api/v1/health").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(res.headers()[header::X_FRAME_OPTIONS], "DENY");
        assert_eq!(res.headers()[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        assert_eq!(res.headers()[header::REFERRER_POLICY], "no-referrer");
        assert_eq!(
            res.headers()[header::CONTENT_SECURITY_POLICY],
            CSP_HEADER_VALUE
        );
        assert_eq!(res.headers()[header::CACHE_CONTROL], "no-store");
        assert_eq!(res.headers()[header::PRAGMA], "no-cache");

        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["status"], "ok");
    }

    #[tokio::test]
    async fn validate_accepts_example_and_charset_param() {
        let req = Request::post("/api/v1/config/validate")
            .header(header::CONTENT_TYPE, "APPLICATION/TOML; charset=utf-8")
            .body(Body::from(EXAMPLE))
            .unwrap();
        let (status, body) = call(app("/nonexistent"), req).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["valid"], true);
    }

    #[tokio::test]
    async fn validate_reports_errors() {
        let bad = EXAMPLE.replace("N0CALL", "nocall");
        let (status, body) = call(app("/nonexistent"), post_validate_toml(bad)).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(body["errors"][0]["path"], "station.callsign");
    }

    /// A secret placeholder that reaches `/validate` is checked as the
    /// stored value, as an apply would write it, never as `"********"`.
    #[tokio::test]
    async fn validate_keeps_stored_secrets_instead_of_the_placeholder() {
        let t = TempLayout::new("validate-secret");
        let with = |password: &str| {
            format!(
                "{EXAMPLE}\n[mqtt]\nmode = \"external\"\nhost = \"broker.lan\"\n\
                 username = \"hotspot\"\npassword = \"{password}\"\n"
            )
        };
        let placeholder = ferrospot_config::secrets::PLACEHOLDER;
        // Nothing stored: the placeholder has nothing to keep.
        let (status, body) = call(app_in(&t), post_validate_toml(with(placeholder))).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert_eq!(body["errors"][0]["path"], "mqtt.password");
        std::fs::create_dir_all(t.paths.config.parent().unwrap()).unwrap();
        std::fs::write(&t.paths.config, with("fixture-stored-password")).unwrap();
        let (status, body) = call(app_in(&t), post_validate_toml(with(placeholder))).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["valid"], true);
        assert!(!body.to_string().contains("fixture-stored-password"));
    }

    #[tokio::test]
    async fn config_write_endpoints_require_toml_content_type() {
        let t = TempLayout::new("ct415");
        let app = app_in(&t);

        for req in [
            Request::put("/api/v1/config")
                .header(header::CONTENT_TYPE, "text/plain")
                .body(Body::from(EXAMPLE))
                .unwrap(),
            Request::put("/api/v1/config")
                .body(Body::from(EXAMPLE))
                .unwrap(),
            Request::post("/api/v1/config/validate")
                .header(header::CONTENT_TYPE, "text/plain")
                .body(Body::from(EXAMPLE))
                .unwrap(),
            Request::post("/api/v1/config/validate")
                .body(Body::from(EXAMPLE))
                .unwrap(),
        ] {
            let (status, _) = call(app.clone(), req).await;
            assert_eq!(status, StatusCode::UNSUPPORTED_MEDIA_TYPE);
        }
    }

    #[tokio::test]
    async fn config_write_endpoints_enforce_128kib_body_limit() {
        let t = TempLayout::new("limit413");
        let app = app_in(&t);
        let oversized = vec![b'a'; CONFIG_BODY_LIMIT + 1];

        let (put_status, _) = call(app.clone(), put_toml(oversized.clone())).await;
        assert_eq!(put_status, StatusCode::PAYLOAD_TOO_LARGE);

        let (val_status, _) = call(app, post_validate_toml(oversized)).await;
        assert_eq!(val_status, StatusCode::PAYLOAD_TOO_LARGE);
    }

    #[tokio::test]
    async fn api_rejects_cross_site_sec_fetch_site_and_origin() {
        let t = TempLayout::new("csrf");
        let app = app_behind_host_check(&t);

        // Allowed Sec-Fetch-Site values.
        for ok in ["same-origin", "none"] {
            let req = Request::get("/api/v1/health")
                .header("sec-fetch-site", ok)
                .body(Body::empty())
                .unwrap();
            let (status, _) = call(app.clone(), req).await;
            assert_eq!(status, StatusCode::OK, "sec-fetch-site={ok}");
        }

        // Disallowed Sec-Fetch-Site values.
        for bad in ["cross-site", "same-site", "unknown", ""] {
            let req = Request::get("/api/v1/health")
                .header("sec-fetch-site", bad)
                .body(Body::empty())
                .unwrap();
            let (status, _) = call(app.clone(), req).await;
            assert_eq!(status, StatusCode::FORBIDDEN, "sec-fetch-site={bad}");
        }

        // Matching Origin headers (case-insensitive, IPv6, default ports).
        for (origin, host) in [
            ("http://127.0.0.1:8080", "127.0.0.1:8080"),
            ("http://LOCALHOST:8080", "localhost:8080"),
            ("http://[::1]:8080", "[::1]:8080"),
            ("http://localhost", "localhost:80"),
            ("http://localhost:80", "localhost"),
            ("https://ferrospot.lan", "ferrospot.lan"),
            ("https://ferrospot.lan:443", "ferrospot.lan"),
        ] {
            let req = Request::get("/api/v1/health")
                .header(header::HOST, host)
                .header(header::ORIGIN, origin)
                .body(Body::empty())
                .unwrap();
            let (status, _) = call(app.clone(), req).await;
            assert_eq!(status, StatusCode::OK, "origin={origin} host={host}");
        }

        // Disallowed Origin headers.
        for (origin, host) in [
            ("null", Some("127.0.0.1:8080")),
            ("http://evil.example:8080", Some("127.0.0.1:8080")),
            ("http://127.0.0.1:9999", Some("127.0.0.1:8080")),
            ("http://127.0.0.1:8080/path", Some("127.0.0.1:8080")),
            ("http://127.0.0.1:8080", None),
            ("https://ferrospot.lan", Some("ferrospot.lan:80")),
            ("javascript:alert(1)", Some("127.0.0.1:8080")),
        ] {
            let mut builder = Request::get("/api/v1/health").header(header::ORIGIN, origin);
            if let Some(h) = host {
                builder = builder.header(header::HOST, h);
            }
            let (status, _) = call(app.clone(), builder.body(Body::empty()).unwrap()).await;
            assert_eq!(
                status,
                StatusCode::FORBIDDEN,
                "origin={origin} host={host:?}"
            );
        }

        // Duplicate Origin headers -> 403.
        let dup_origin = Request::get("/api/v1/health")
            .header(header::HOST, "127.0.0.1:8080")
            .header(header::ORIGIN, "http://127.0.0.1:8080")
            .header(header::ORIGIN, "http://evil.example:8080")
            .body(Body::empty())
            .unwrap();
        let (status, _) = call(app, dup_origin).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn validate_locates_syntax_errors_and_masks_secrets() {
        let bad = format!(
            "{EXAMPLE}\n[mqtt]\nmode = \"external\"\nhost = \"b\"\npassword \"fixture-pw\"\n"
        );
        let (status, body) = call(app("/nonexistent"), post_validate_toml(bad.clone())).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        let e = &body["errors"][0];
        assert_eq!(e["line"], bad.lines().count());
        assert_eq!(e["column"], 10);
        assert_eq!(e["kind"], "missing_equals");
        assert_eq!(e["excerpt"], "password [hidden]");
        assert!(e["hint"].as_str().unwrap().starts_with("Add `=`"));
        assert!(!body.to_string().contains("fixture-pw"));
    }

    #[tokio::test]
    async fn validate_locates_validation_errors() {
        let bad = EXAMPLE.replace("N0CALL", "nocall");
        let (_, body) = call(app("/nonexistent"), post_validate_toml(bad)).await;
        let e = &body["errors"][0];
        assert_eq!(
            (e["line"].as_u64(), e["column"].as_u64()),
            (Some(5), Some(12))
        );
        assert_eq!(e["excerpt"], "callsign = \"nocall\"");
        assert_eq!(body["more"], 0);
    }

    #[tokio::test]
    async fn status_locates_errors_without_quoting_the_file() {
        let dir = TempLayout::new("status-invalid");
        let path = dir.root.join("bad.toml");
        let text = EXAMPLE.replace("callsign = \"N0CALL\"", "callsign = N0CALL");
        std::fs::write(&path, &text).unwrap();
        let req = Request::get("/api/v1/config/status")
            .body(Body::empty())
            .unwrap();
        let (_, body) = call(app(path.to_str().unwrap()), req).await;
        assert_eq!(body["valid"], false);
        assert_eq!(
            body["error"],
            "config is not valid TOML: line 5, column 12: text values must be in double quotes"
        );
        let e = &body["errors"][0];
        assert_eq!(
            (e["line"].as_u64(), e["column"].as_u64()),
            (Some(5), Some(12))
        );
        assert_eq!(e["kind"], "unquoted_string");
        assert!(e["hint"].is_string());
        assert!(e.get("excerpt").is_none());
        assert_eq!(body["more"], 0);
        assert!(!body.to_string().contains("callsign = N0CALL"));
    }

    #[tokio::test]
    async fn status_reports_missing_config() {
        let req = Request::get("/api/v1/config/status")
            .body(Body::empty())
            .unwrap();
        let (_, body) = call(app("/nonexistent/ferrospot.toml"), req).await;
        assert_eq!(body["present"], false);
    }

    /// A stored config with an enabled `BrandMeister` network without a
    /// password (#457, decision 91): startup renders it with the network
    /// switched off, but the status still reports the mistake, so Settings
    /// shows it, and validate and apply still refuse the config.
    #[tokio::test]
    async fn a_network_rendered_without_its_password_is_still_reported_and_refused() {
        let t = TempLayout::new("status-nopassword");
        std::fs::create_dir_all(t.paths.config.parent().expect("a config folder")).expect("mkdir");
        let config = EXAMPLE.replacen(
            "\n[ysf]\n",
            "\n[[dmr.networks]]\nname = \"BM\"\naddress = \"3102.master.brandmeister.network\"\n\n[ysf]\n",
            1,
        );
        std::fs::write(&t.paths.config, &config).expect("write config");
        apply::reconcile(&t.paths, &Recorder::default())
            .expect("rendered with the network off")
            .expect("a config");
        assert!(t.paths.rendered_dir.join("DMRGateway.ini").exists());

        let (status, body) = call(
            app_in(&t),
            Request::get("/api/v1/config/status")
                .body(Body::empty())
                .expect("a request"),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["valid"], false, "{body}");
        let errors = body["errors"].as_array().expect("errors");
        assert_eq!(errors.len(), 1, "{body}");
        assert_eq!(errors[0]["path"], "dmr.networks[0].password");
        assert_eq!(errors[0]["kind"], "missing_key");
        let message = errors[0]["message"].as_str().expect("a message");
        assert!(
            message.starts_with("BM: enter your Hotspot Security password"),
            "{message}"
        );

        let (status, body) = call(app_in(&t), post_validate_toml(config.clone())).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert_eq!(body["errors"][0]["path"], "dmr.networks[0].password");
        let (status, body) = call(app_in(&t), put_toml(config)).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert_eq!(body["applied"], false);
    }

    #[tokio::test]
    async fn config_status_redacts_secrets_on_parse_and_validation_errors() {
        let t = TempLayout::new("status-redact");
        std::fs::create_dir_all(t.paths.config.parent().unwrap()).unwrap();

        // Malformed TOML containing a secret on the broken line.
        let secret = "TOP_SECRET_PASSWORD_98765";
        std::fs::write(
            &t.paths.config,
            format!("[station]\npassword = \"{secret}\" ???\n"),
        )
        .unwrap();
        let (status, body) = call(
            app_in(&t),
            Request::get("/api/v1/config/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["present"], true);
        assert_eq!(body["valid"], false);
        let err = body["error"].as_str().unwrap_or("");
        assert_ne!(err, "");
        assert!(!err.contains(secret), "parse error leaked secret: {err}");

        assert!(err.contains("line 2, column "), "{err}");

        // A password of the wrong type, which serde's own message would quote.
        let mistyped = "98765432";
        std::fs::write(
            &t.paths.config,
            format!(
                "{EXAMPLE}\n[mqtt]\nmode = \"external\"\nhost = \"broker.lan\"\npassword = {mistyped}\n"
            ),
        )
        .unwrap();
        let (_, body) = call(
            app_in(&t),
            Request::get("/api/v1/config/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(body["valid"], false);
        let err = body["error"].as_str().unwrap_or("");
        assert_ne!(err, "");
        assert!(!err.contains(mistyped), "type error leaked a value: {err}");

        // Valid TOML failing semantic validation: reports field path, not raw values.
        let invalid = EXAMPLE.replace("N0CALL", "nocall");
        std::fs::write(&t.paths.config, invalid).unwrap();
        let (status, body) = call(
            app_in(&t),
            Request::get("/api/v1/config/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["present"], true);
        assert_eq!(body["valid"], false);
        let err = body["error"].as_str().unwrap_or("");
        assert!(err.contains("station.callsign"), "{err}");
        assert!(!err.contains("nocall"), "{err}");
    }

    #[test]
    fn parse_error_position_counts_lines_and_characters() {
        for (text, position) in [
            ("= 1", "line 1, column 1:"),
            ("a = 1\nb = ?\n", "line 2, column 5:"),
            ("a = 1\r\n\"é\" = ?\n", "line 2, column 7:"),
        ] {
            let Err(ferrospot_config::LoadError::Parse(err)) = ferrospot_config::load_toml(text)
            else {
                panic!("{text:?} should not parse");
            };
            let summary = ferrospot_config::LoadError::Parse(err).to_string();
            assert!(summary.contains(position), "{text:?}: {summary}");
        }
    }

    #[tokio::test]
    async fn config_put_sanitizes_io_and_restart_errors() {
        // 1. Missing internal MQTT password triggers ApplyError::Io containing filesystem path.
        let t = TempLayout::new("put-io-redact");
        std::fs::remove_file(&t.paths.mqtt_internal_pass).unwrap();
        let (status, body) = call(app_in(&t), put_toml(EXAMPLE)).await;
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(body["applied"], false);
        let err = body["error"].as_str().unwrap_or("");
        assert!(
            !err.contains("mqtt-internal.pass"),
            "IO error leaked secret path: {err}"
        );

        // 2. Service restart failure must not echo raw s6-svc / service stderr.
        let t2 = TempLayout::new("put-restart-redact");
        let svc = Arc::new(Recorder {
            fail: Some("dmrgateway"),
            ..Recorder::default()
        });
        let app = router(State::new(t2.paths.clone(), svc));
        let (status, body) = call(app, put_toml(EXAMPLE)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["applied"], true);
        let restart_errs = body["report"]["restart_errors"].as_array().unwrap();
        assert_eq!(restart_errs.len(), 1);
        let msg = restart_errs[0].as_str().unwrap();
        assert!(
            !msg.contains("down") && !msg.contains("dmrgateway"),
            "restart error leaked raw detail: {msg}"
        );
    }

    #[tokio::test]
    async fn unknown_api_and_exact_api_routes_are_404() {
        let app = app("/nonexistent");
        for path in ["/api", "/api/", "/api/v1/nope"] {
            let res = app
                .clone()
                .oneshot(Request::get(path).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::NOT_FOUND, "{path}");
            assert_eq!(res.headers()[header::X_FRAME_OPTIONS], "DENY");
            assert_eq!(res.headers()[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        }
    }

    #[test]
    fn spa_fallback_uses_index_html_mime_never_requested_path() {
        let lookup = |p: &str| match p {
            "index.html" => Some(Cow::Borrowed(&b"<!doctype html>"[..])),
            "app.js" => Some(Cow::Borrowed(&b"console.log(1);"[..])),
            _ => None,
        };

        let js = serve_static("/app.js", true, lookup);
        assert_eq!(js.status(), StatusCode::OK);
        assert!(
            js.headers()[header::CONTENT_TYPE]
                .to_str()
                .unwrap()
                .contains("javascript")
        );

        for missing in ["/missing.js", "/missing.svg", "/dashboard/settings"] {
            let res = serve_static(missing, true, lookup);
            assert_eq!(res.status(), StatusCode::OK, "{missing}");
            assert_eq!(
                res.headers()[header::CONTENT_TYPE],
                "text/html",
                "SPA fallback for {missing} must use text/html"
            );
        }

        assert_eq!(
            serve_static("/api", true, lookup).status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            serve_static("/api/v1/nope", true, lookup).status(),
            StatusCode::NOT_FOUND
        );
    }

    #[tokio::test]
    async fn precompressed_copy_goes_to_browsers_that_accept_gzip() {
        async fn body(res: Response) -> Bytes {
            res.into_body().collect().await.unwrap().to_bytes()
        }
        let lookup = |p: &str| match p {
            "index.html" => Some(Cow::Borrowed(&b"<!doctype html>"[..])),
            "app.js" => Some(Cow::Borrowed(&b"console.log(1);"[..])),
            "app.js.gz" => Some(Cow::Borrowed(&b"\x1f\x8bgz"[..])),
            _ => None,
        };

        let gz = serve_static("/app.js", true, lookup);
        assert_eq!(gz.headers()[header::CONTENT_ENCODING], "gzip");
        assert_eq!(gz.headers()[header::VARY], "accept-encoding");
        // The type is the file's, not the copy's.
        assert!(
            gz.headers()[header::CONTENT_TYPE]
                .to_str()
                .unwrap()
                .contains("javascript")
        );
        assert_eq!(&body(gz).await[..], b"\x1f\x8bgz");

        let plain = serve_static("/app.js", false, lookup);
        assert!(plain.headers().get(header::CONTENT_ENCODING).is_none());
        assert_eq!(plain.headers()[header::VARY], "accept-encoding");
        assert_eq!(&body(plain).await[..], b"console.log(1);");

        // No copy: the file as it is, whatever the browser accepts.
        let html = serve_static("/", true, lookup);
        assert!(html.headers().get(header::CONTENT_ENCODING).is_none());
        assert!(html.headers().get(header::VARY).is_none());
        assert_eq!(&body(html).await[..], b"<!doctype html>");
    }

    #[tokio::test]
    async fn security_headers_keep_the_static_cache_policy() {
        // The middleware sets Cache-Control only for the API and the stream;
        // a static file's own policy must reach the browser unchanged.
        let app = Router::new()
            .fallback(|uri: Uri| async move {
                serve_static(uri.path(), false, |p| match p {
                    "index.html" => Some(Cow::Borrowed(&b"<!doctype html>"[..])),
                    "assets/app-Hash1.js" => Some(Cow::Borrowed(&b"1"[..])),
                    _ => None,
                })
            })
            .layer(middleware::from_fn(security_headers));
        for (path, want) in [
            (
                "/assets/app-Hash1.js",
                "public, max-age=31536000, immutable",
            ),
            ("/settings", "no-cache"),
        ] {
            let req = Request::get(path).body(Body::empty()).unwrap();
            let res = app.clone().oneshot(req).await.unwrap();
            assert_eq!(res.headers()[header::CACHE_CONTROL], want, "{path}");
            assert_eq!(res.headers()[header::X_FRAME_OPTIONS], "DENY");
        }
    }

    #[test]
    fn hashed_assets_are_immutable_and_the_rest_is_revalidated() {
        let lookup = |p: &str| match p {
            "index.html" => Some(Cow::Borrowed(&b"<!doctype html>"[..])),
            "favicon.svg" => Some(Cow::Borrowed(&b"<svg/>"[..])),
            "assets/index-AbC123.js" => Some(Cow::Borrowed(&b"1"[..])),
            "assets/index-AbC123.js.gz" => Some(Cow::Borrowed(&b"\x1f\x8b"[..])),
            _ => None,
        };
        let cache = |path: &str, gzip: bool| {
            serve_static(path, gzip, lookup).headers()[header::CACHE_CONTROL]
                .to_str()
                .unwrap()
                .to_owned()
        };
        let year = "public, max-age=31536000, immutable";
        // A hashed asset, as its gzip copy and as it is.
        assert_eq!(cache("/assets/index-AbC123.js", true), year);
        assert_eq!(cache("/assets/index-AbC123.js", false), year);
        // index.html, asked for directly, at the root or as the fallback for
        // a client route or an asset name that no longer exists.
        for path in ["/index.html", "/", "/activity", "/assets/gone-Old999.js"] {
            assert_eq!(cache(path, true), "no-cache", "{path}");
        }
        // An unhashed file from web/public.
        assert_eq!(cache("/favicon.svg", true), "no-cache");
        // Neither an API path nor a missing build gets a cache header.
        assert!(
            serve_static("/api/v1/x", true, lookup)
                .headers()
                .get(header::CACHE_CONTROL)
                .is_none()
        );
        assert!(
            serve_static("/", true, |_| None)
                .headers()
                .get(header::CACHE_CONTROL)
                .is_none()
        );
    }

    #[test]
    fn accept_encoding_gzip_unless_refused() {
        let accepts = |values: &[&str]| {
            let mut h = HeaderMap::new();
            for v in values {
                h.append(header::ACCEPT_ENCODING, HeaderValue::from_str(v).unwrap());
            }
            accepts_gzip(&h)
        };
        assert!(accepts(&["gzip, deflate, br, zstd"]));
        assert!(accepts(&["br", "GZIP;q=0.5"]));
        assert!(accepts(&["*"]));
        assert!(accepts(&["gzip;q=nonsense"]));
        assert!(accepts(&["gzip;level=1"]));
        assert!(!accepts(&[]));
        assert!(!accepts(&["identity"]));
        assert!(!accepts(&["br, gzip;q=0"]));
        assert!(!accepts(&["gzip; q=0.0, *"]));
        assert!(!accepts(&["*;q=0"]));
        assert!(accepts(&["*;q=0, gzip"]));
    }

    #[test]
    fn missing_web_ui_is_404_for_every_path() {
        let nothing = |_: &str| None;
        for path in ["/", "/config", "/app.js"] {
            assert_eq!(
                serve_static(path, true, nothing).status(),
                StatusCode::NOT_FOUND,
                "{path}"
            );
        }
    }

    /// #109: the web UI shows a viewer "isn't on the air yet" when a snapshot
    /// has no `station`. The station facts are read from the config on disk
    /// while the state is built, before the server listens, so a hotspot
    /// with a valid config never sends a snapshot without them, not even
    /// right after a restart; without one (or with a broken one) it does.
    #[test]
    fn the_first_snapshot_has_the_station_when_a_valid_config_is_on_disk() {
        let first = |t: &TempLayout| {
            let (_stop, rx) = watch::channel(false);
            let st = State::with_shutdown(
                t.paths.clone(),
                Arc::new(Recorder::default()),
                rx,
                crate::auth::Auth::for_tests(),
            );
            let (_, data) = st.feed.snapshot_event(crate::stream::Topics::DEFAULT);
            let mut v: serde_json::Value = serde_json::from_str(&data).unwrap();
            crate::auth::viewer::redact_snapshot(&mut v, false);
            (
                st.feed.snapshot().station.is_some(),
                v["status"].get("station").is_some(),
            )
        };
        let t = TempLayout::new("first-snapshot");
        assert_eq!(first(&t), (false, false), "no config file");
        std::fs::create_dir_all(t.paths.config.parent().unwrap()).unwrap();
        std::fs::write(&t.paths.config, "not = [valid").unwrap();
        assert_eq!(first(&t), (false, false), "invalid config");
        crate::apply::apply(
            crate::apply::preview::tests::FULL,
            &t.paths,
            &Recorder::default(),
        )
        .unwrap();
        assert_eq!(
            first(&t),
            (true, true),
            "valid config: also in a viewer's snapshot"
        );
    }
}

#[cfg(test)]
mod coverage_tests;

#[cfg(test)]
pub(crate) mod security_tests;

#[cfg(test)]
mod secret_tests;

#[cfg(test)]
mod idle_tests;

#[cfg(test)]
mod base_tests;

#[cfg(test)]
mod dmr_id_tests;
