//! HTTP routes: JSON API under `/api/v1`, embedded web UI everywhere else.

use std::borrow::Cow;
use std::path::PathBuf;
use std::sync::Arc;

use axum::Router;
use axum::extract::{DefaultBodyLimit, Request, State as AxState};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, Uri, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, body::Bytes};
use rust_embed::RustEmbed;
use serde_json::json;
use tokio::sync::{Semaphore, watch};

use crate::apply::{self, ApplyError, Paths, Services};
use crate::feed::{BrokerTarget, Feed};
use crate::host::Authority;

mod preview;

/// Maximum concurrent SSE status subscribers.
pub const MAX_SSE_SUBSCRIBERS: usize = 32;

/// Maximum request body size for config endpoints (128 KiB).
const CONFIG_BODY_LIMIT: usize = 128 * 1024;

/// Maximum queued broadcast notifications drained per SSE burst coalesce step.
const SSE_COALESCE_MAX: usize = 64;

/// How often the status stream sends a `heartbeat` event (#187), so a page
/// can tell a quiet hotspot from one that has stopped sending.
pub const HEARTBEAT_INTERVAL: std::time::Duration = std::time::Duration::from_secs(5);

const CSP_HEADER_VALUE: &str = "default-src 'self'; script-src 'self'; style-src 'self'; \
    img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; \
    form-action 'self'; frame-ancestors 'none'";

const SEC_FETCH_SITE: HeaderName = HeaderName::from_static("sec-fetch-site");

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
    /// Live dashboard status.
    pub feed: Arc<Feed>,
    /// Where the feed connects; updated after each apply.
    pub broker: watch::Sender<Option<BrokerTarget>>,
    /// Signals long-lived SSE streams to terminate on graceful shutdown.
    pub shutdown: watch::Receiver<bool>,
    /// Keeps the default shutdown channel open when constructed via [`State::new`].
    #[cfg(test)]
    shutdown_guard: Option<watch::Sender<bool>>,
    /// Bounds concurrent SSE subscribers.
    pub sse_permits: Arc<Semaphore>,
    /// Interval of the status stream's `heartbeat` events
    /// ([`HEARTBEAT_INTERVAL`]; shorter in tests).
    pub heartbeat: std::time::Duration,
}

impl State {
    #[cfg(test)]
    pub fn new(paths: Paths, services: Arc<dyn Services>) -> Self {
        let (tx, rx) = watch::channel(false);
        let mut state = Self::with_shutdown(paths, services, rx);
        state.shutdown_guard = Some(tx);
        state
    }

    pub fn with_shutdown(
        paths: Paths,
        services: Arc<dyn Services>,
        shutdown: watch::Receiver<bool>,
    ) -> Self {
        let broker = watch::Sender::new(apply::broker_target(&paths));
        let feed = Arc::new(Feed::default());
        feed.set_config(apply::station_config(&paths).as_ref());
        feed.set_host(crate::feed::host_name());
        Self {
            config_path: paths.config.clone(),
            paths,
            services,
            apply_lock: tokio::sync::Mutex::new(()),
            feed,
            broker,
            shutdown,
            #[cfg(test)]
            shutdown_guard: None,
            sse_permits: Arc::new(Semaphore::new(MAX_SSE_SUBSCRIBERS)),
            heartbeat: HEARTBEAT_INTERVAL,
        }
    }
}

pub fn router(state: State) -> Router {
    let config_write_routes = Router::new()
        .route("/api/v1/config", get(config_get).put(config_put))
        .route("/api/v1/config/validate", post(config_validate))
        .route(preview::PATH, post(preview::config_preview))
        .layer(DefaultBodyLimit::max(CONFIG_BODY_LIMIT))
        .layer(middleware::from_fn(require_toml_content_type));

    Router::new()
        .route("/api/v1/health", get(health))
        .merge(config_write_routes)
        .route("/api/v1/config/schema", get(config_schema))
        .route("/api/v1/status", get(status))
        .route("/api/v1/status/stream", get(status_stream))
        .route("/api/v1/config/status", get(config_status))
        .route("/api/v1/services", get(crate::supervise::get))
        .fallback(static_asset)
        .layer(middleware::from_fn(api_origin_guard))
        .layer(middleware::from_fn(security_headers))
        .with_state(Arc::new(state))
}

#[derive(Clone, Copy)]
enum CachePolicy {
    Default,
    NoStore,
    Stream,
}

async fn security_headers(req: Request, next: Next) -> Response {
    let path = req.uri().path();
    let cache = if path == "/api/v1/status/stream" {
        CachePolicy::Stream
    } else if path == "/api/v1" || path.starts_with("/api/v1/") {
        CachePolicy::NoStore
    } else {
        CachePolicy::Default
    };

    let mut res = next.run(req).await;
    let headers = res.headers_mut();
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
    match cache {
        CachePolicy::Stream => {
            headers.insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("no-cache, no-transform"),
            );
        }
        CachePolicy::NoStore => {
            headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            headers.insert(header::PRAGMA, HeaderValue::from_static("no-cache"));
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

fn origin_matches(origin: &str, request: &Authority) -> bool {
    let Some((scheme, authority)) = parse_origin(origin) else {
        return false;
    };
    let Some((o_host, o_port)) = crate::host::split_host(authority) else {
        return false;
    };
    if o_host != request.host {
        return false;
    }
    let default_port = if scheme.eq_ignore_ascii_case("https") {
        443
    } else {
        80
    };
    o_port.unwrap_or(default_port) == request.port.unwrap_or(default_port)
}

/// CSRF / browser-origin defence on `/api/*`.
///
/// Enforces `Sec-Fetch-Site` and `Origin` when present (browsers send them;
/// non-browser CLI tools like `curl` typically omit them). Runs inside
/// [`crate::host::check`], which supplies the request's [`Authority`]; without
/// one, any `Origin` is refused.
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
            let ok = origin_val.to_str().is_ok_and(|origin| {
                req.extensions()
                    .get::<Authority>()
                    .is_some_and(|request| origin_matches(origin, request))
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

async fn health() -> Json<serde_json::Value> {
    Json(json!({ "status": "ok", "version": env!("CARGO_PKG_VERSION") }))
}

async fn config_schema() -> Json<serde_json::Value> {
    Json(ferrospot_config::json_schema())
}

/// Validate a TOML config document without applying it. Each error has the
/// line, column and a masked excerpt of the line (the caller sent the text),
/// plus how to fix it.
async fn config_validate(AxState(state): AxState<Arc<State>>, body: Bytes) -> Response {
    if std::str::from_utf8(&body).is_err() {
        return (StatusCode::BAD_REQUEST, "body must be UTF-8 TOML").into_response();
    }
    let result = tokio::task::spawn_blocking(move || {
        let text = std::str::from_utf8(&body).unwrap_or_default();
        let config = ferrospot_config::load_toml(text).map_err(|e| e.diagnostics(text))?;
        // A startup that matches no reflector is an error here, as for an
        // apply (#192).
        let mut startup = apply::check_ysf_startup(&config, &state.paths);
        if let Some(e) = startup.error.take() {
            return Err(ferrospot_config::LoadError::Invalid(vec![e]).diagnostics(text));
        }
        Ok(apply::warnings(&config, startup))
    })
    .await;
    match result {
        Ok(Ok(warnings)) => Json(json!({
            "valid": true,
            "errors": [],
            "warnings": warnings,
        }))
        .into_response(),
        Ok(Err(d)) => (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({ "valid": false, "errors": d.errors, "more": d.more })),
        )
            .into_response(),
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
async fn config_get(AxState(state): AxState<Arc<State>>) -> Response {
    match tokio::fs::read_to_string(&state.config_path).await {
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
async fn config_put(AxState(state): AxState<Arc<State>>, body: Bytes) -> Response {
    if std::str::from_utf8(&body).is_err() {
        return (StatusCode::BAD_REQUEST, "body must be UTF-8 TOML").into_response();
    }
    let _guard = state.apply_lock.lock().await;
    let st = Arc::clone(&state);
    let result = tokio::task::spawn_blocking(move || {
        let text = std::str::from_utf8(&body).unwrap_or_default();
        apply::apply(text, &st.paths, st.services.as_ref())
            .map(|report| (report, apply::station_config(&st.paths)))
    })
    .await;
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
            for e in &report.restart_errors {
                tracing::warn!(error = %e, "restart failed");
            }
            let restart_errors: Vec<&'static str> = report
                .restart_errors
                .iter()
                .map(|_| "service restart failed; see server logs")
                .collect();
            Json(json!({
                "applied": true,
                "report": {
                    "config_changed": report.config_changed,
                    "changed": report.changed,
                    "restarted": report.restarted,
                    "restart_errors": restart_errors,
                }
            }))
            .into_response()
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
async fn status(AxState(state): AxState<Arc<State>>) -> Json<crate::feed::Snapshot> {
    Json(state.feed.snapshot())
}

/// The `heartbeat` event's data: the interval, so the page knows when one
/// is late, the server's clock (for the clock skew) and its version.
fn heartbeat_data(interval: std::time::Duration) -> String {
    let server_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX));
    json!({
        "interval_ms": u64::try_from(interval.as_millis()).unwrap_or(u64::MAX),
        "server_ms": server_ms,
        "version": env!("CARGO_PKG_VERSION"),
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
async fn status_stream(AxState(state): AxState<Arc<State>>) -> Response {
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

    let Ok(permit) = Arc::clone(&state.sse_permits).try_acquire_owned() else {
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
    let stream = futures_util::stream::unfold(
        (rx, feed, shutdown, permit, beat, true),
        move |(mut rx, feed, mut shutdown, permit, mut beat, first)| async move {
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
            let event = match next {
                StreamEvent::Status => {
                    let data = serde_json::to_string(&feed.snapshot()).unwrap_or_default();
                    Event::default().event("status").data(data)
                }
                StreamEvent::Heartbeat => Event::default()
                    .event("heartbeat")
                    .data(heartbeat_data(interval)),
            };
            Some((
                Ok::<Event, std::convert::Infallible>(event),
                (rx, feed, shutdown, permit, beat, false),
            ))
        },
    );
    Sse::new(stream).into_response()
}

/// Whether the on-disk config exists and is valid. Never echoes its contents:
/// `errors` says where each mistake is and how to fix it, without excerpts.
async fn config_status(AxState(state): AxState<Arc<State>>) -> Json<serde_json::Value> {
    let result = match tokio::fs::read_to_string(&state.config_path).await {
        Err(_) => json!({ "present": false, "valid": false }),
        Ok(text) => {
            let paths = state.paths.clone();
            let checked = tokio::task::spawn_blocking(move || {
                // The file on disk keeps loading with a startup that matches
                // no reflector (NFR-12), so that is a warning here (#192).
                let warnings = |config: ferrospot_config::Config| {
                    let startup = apply::check_ysf_startup(&config, &paths);
                    apply::warnings(&config, startup)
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

fn serve_static<F>(uri_path: &str, lookup: F) -> Response
where
    F: Fn(&str) -> Option<Cow<'static, [u8]>>,
{
    let path = uri_path.trim_start_matches('/');
    if path == "api" || path.starts_with("api/") {
        return StatusCode::NOT_FOUND.into_response();
    }
    let served = served_asset(path, |p| lookup(p).is_some());
    match lookup(served) {
        Some(data) => {
            let mime = mime_guess::from_path(served).first_or_octet_stream();
            ([(header::CONTENT_TYPE, mime.as_ref())], data).into_response()
        }
        None => (StatusCode::NOT_FOUND, "web UI not built").into_response(),
    }
}

async fn static_asset(uri: Uri) -> Response {
    serve_static(uri.path(), |p| WebAssets::get(p).map(|f| f.data))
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
            assert_eq!(beat["version"], env!("CARGO_PKG_VERSION"));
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
            ]})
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

        let js = serve_static("/app.js", lookup);
        assert_eq!(js.status(), StatusCode::OK);
        assert!(
            js.headers()[header::CONTENT_TYPE]
                .to_str()
                .unwrap()
                .contains("javascript")
        );

        for missing in ["/missing.js", "/missing.svg", "/dashboard/settings"] {
            let res = serve_static(missing, lookup);
            assert_eq!(res.status(), StatusCode::OK, "{missing}");
            assert_eq!(
                res.headers()[header::CONTENT_TYPE],
                "text/html",
                "SPA fallback for {missing} must use text/html"
            );
        }

        assert_eq!(serve_static("/api", lookup).status(), StatusCode::NOT_FOUND);
        assert_eq!(
            serve_static("/api/v1/nope", lookup).status(),
            StatusCode::NOT_FOUND
        );
    }

    #[test]
    fn missing_web_ui_is_404_for_every_path() {
        let nothing = |_: &str| None;
        for path in ["/", "/config", "/app.js"] {
            assert_eq!(
                serve_static(path, nothing).status(),
                StatusCode::NOT_FOUND,
                "{path}"
            );
        }
    }
}

#[cfg(test)]
mod coverage_tests;

#[cfg(test)]
mod security_tests;

#[cfg(test)]
mod secret_tests;
