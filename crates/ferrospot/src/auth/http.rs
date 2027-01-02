//! The login endpoints under `/api/v1/auth`, the session cookie and the CSRF
//! token check.
//!
//! - `GET /api/v1/auth/session`: who is signed in (and their CSRF token), or
//!   whether first-run setup still has to create the admin.
//! - `POST /api/v1/auth/setup`: create the first admin with the setup code
//!   from the container log, and sign in.
//! - `POST /api/v1/auth/login`, `POST /api/v1/auth/logout`.
//! - `POST /api/v1/auth/password`: change your own password (#701).
//!
//! [`require_login`] applies [`policy::ROUTES`] to every API request.

use std::convert::Infallible;
use std::net::IpAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::rejection::JsonRejection;
use axum::extract::{DefaultBodyLimit, FromRequestParts, Request, State as AxState};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;

use super::policy::{self, Access, RouterExt as _};
use super::{
    Auth, AuthError, Principal, Session, check_new_credentials, check_new_password,
    constant_time_eq,
};
use crate::app::State;

/// The session cookie.
pub const SESSION_COOKIE: &str = "fsp_session";
/// The header that carries the CSRF token.
pub const CSRF_HEADER: &str = "x-csrf-token";
/// Login and setup bodies are a few short strings.
const BODY_LIMIT: usize = 4 * 1024;

pub fn routes() -> Router<Arc<State>> {
    Router::new()
        .api_route("/api/v1/auth/session", get(session_info))
        .api_route("/api/v1/auth/setup", post(setup))
        .api_route("/api/v1/auth/login", post(login))
        .api_route("/api/v1/auth/logout", post(logout))
        .api_route("/api/v1/auth/password", post(change_password))
        .api_route(
            super::settings::PATH,
            get(super::settings::get).put(super::settings::put),
        )
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
}

/// Each `/api` request gets what [`policy::access`] says: public routes pass;
/// viewer routes pass without a session while [`Auth::anonymous_reads`]; the
/// rest need a live session (an admin's for an [`Access::Admin`] row), and
/// every request that may change something (not `GET`, `HEAD` or
/// `OPTIONS`) also its CSRF token. The handlers find
/// the [`Principal`] in the request's extensions. The web app's static files
/// load without a session: they hold no data, and the app needs them to show
/// the sign-in page.
pub async fn require_login(
    AxState(state): AxState<Arc<State>>,
    mut req: Request,
    next: Next,
) -> Response {
    let path = req.uri().path();
    // `/metrics` is outside `/api` but in the table, so it is checked too.
    let api = path == "/api" || path.starts_with("/api/") || policy::knows(path);
    let access = policy::access(req.method(), path);
    if access == Access::Scrape {
        return crate::metrics::gate(&state, req, next).await;
    }
    if !api || access == Access::Public || state.auth.is_open() {
        return next.run(req).await;
    }
    let reads = matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS);
    let principal = match current_session(&state.auth, req.headers()) {
        Some(session) => {
            if !reads && !csrf_ok(req.headers(), &session) {
                return error(
                    StatusCode::FORBIDDEN,
                    "Missing or wrong CSRF token. Reload the page and try again.",
                );
            }
            if access == Access::Admin && session.identity.role != super::Role::Admin {
                // coverage: ignore-start every account is an admin until #183
                return error(StatusCode::FORBIDDEN, "Only an admin can do this.");
                // coverage: ignore-end
            }
            Principal::User
        }
        None if access == Access::Viewer && reads && state.auth.anonymous_reads() => {
            Principal::Viewer
        }
        None => return login_required(),
    };
    req.extensions_mut().insert(principal);
    next.run(req).await
}

/// Where a request comes from, as far as this server can tell: the client
/// address [`crate::proxy`] resolved (the socket peer, or behind a trusted
/// reverse proxy the forwarded client; `None` when unknown, which counts as
/// one shared `unknown` rate-limit key), whether the browser talks HTTPS,
/// and the path the browser sees the app under.
#[derive(Debug, Clone)]
pub struct Client {
    pub addr: Option<IpAddr>,
    /// Served over HTTPS: the cookie gets `Secure`.
    pub https: bool,
    /// The session cookie's `Path`: `/`, or the base path such as
    /// `/ferrospot` (#205 part B).
    pub cookie_path: String,
}

impl<S: Send + Sync> FromRequestParts<S> for Client {
    type Rejection = Infallible;

    fn from_request_parts(
        parts: &mut Parts,
        _: &S,
    ) -> impl Future<Output = Result<Self, Infallible>> + Send {
        let resolved = crate::proxy::Resolved::of(&parts.extensions);
        // The public URL counts only for requests to its own host: the same
        // hotspot opened at its LAN address over plain HTTP must still get
        // a cookie the browser keeps.
        let public_https = resolved.public_url().is_some_and(|u| {
            u.https
                && parts
                    .extensions
                    .get::<crate::host::Authority>()
                    .is_some_and(|a| a.host == u.host)
        });
        std::future::ready(Ok(Self {
            addr: resolved.client,
            // FerroSpot's own TLS (decision 24), a trusted proxy's word, the
            // public URL, or any TLS-terminating proxy's header (stricter
            // only, so believed from anyone).
            https: resolved.via_tls
                || resolved.forwarded_https == Some(true)
                || public_https
                || says_https(&parts.headers),
            cookie_path: resolved.cookie_path().to_owned(),
        }))
    }
}

/// Whether the browser talks HTTPS: `X-Forwarded-Proto: https` or
/// `Forwarded: proto=https` (any hop) from a TLS-terminating proxy. Trusting
/// these from anyone is safe here: they can only make the cookie stricter
/// (`Secure`), and only on the response to the sender's own request.
fn says_https(headers: &HeaderMap) -> bool {
    let values = |name: header::HeaderName| {
        headers
            .get_all(name)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|v| v.split([',', ';']))
            .map(|v| v.trim().replace('"', "").to_ascii_lowercase())
            .collect::<Vec<_>>()
    };
    values(header::HeaderName::from_static("x-forwarded-proto"))
        .iter()
        .any(|p| p == "https")
        || values(header::FORWARDED).iter().any(|p| p == "proto=https")
}

impl Client {
    /// The key the sign-in and live stream limits count by: the address, with
    /// IPv6 by its /64 (one household or host usually holds a whole /64).
    pub(crate) fn key(&self) -> String {
        match self.addr {
            Some(IpAddr::V6(a)) if a.to_ipv4_mapped().is_none() => {
                let s = a.segments();
                format!("{:x}:{:x}:{:x}:{:x}::/64", s[0], s[1], s[2], s[3])
            }
            Some(IpAddr::V6(a)) => a
                .to_ipv4_mapped()
                .map_or_else(String::new, |v4| v4.to_string()),
            Some(IpAddr::V4(a)) => a.to_string(),
            None => "unknown".into(),
        }
    }
}

/// The session ID from the request's cookie, if it has one of the right shape.
pub fn session_id(headers: &HeaderMap) -> Option<&str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(name, _)| *name == SESSION_COOKIE)
        .map(|(_, value)| value.trim())
        .filter(|v| v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// The live session of this request.
pub fn current_session(auth: &Auth, headers: &HeaderMap) -> Option<Session> {
    session_id(headers).and_then(|id| auth.sessions.get(id))
}

/// Whether the request carries the session's CSRF token.
pub fn csrf_ok(headers: &HeaderMap, session: &Session) -> bool {
    let mut values = headers.get_all(CSRF_HEADER).iter();
    match (values.next(), values.next()) {
        (Some(v), None) => constant_time_eq(v.as_bytes(), session.csrf_token.as_bytes()),
        _ => false,
    }
}

fn cookie(value: &str, max_age: Duration, client: &Client) -> HeaderValue {
    let secure = if client.https { "; Secure" } else { "" };
    let path = &client.cookie_path;
    let text = format!(
        "{SESSION_COOKIE}={value}; Path={path}; HttpOnly; SameSite=Strict; Max-Age={}{secure}",
        max_age.as_secs()
    );
    // Hex IDs, fixed text and a checked base path only.
    HeaderValue::from_str(&text).unwrap_or_else(|_| HeaderValue::from_static("")) // coverage: ignore always valid
}

fn session_body(session: &Session) -> serde_json::Value {
    json!({
        "authenticated": true,
        "user": { "username": session.identity.username, "role": session.identity.role },
        "csrf_token": session.csrf_token,
    })
}

fn login_required() -> Response {
    (
        StatusCode::UNAUTHORIZED,
        Json(json!({ "error": "Sign in first.", "login_required": true })),
    )
        .into_response()
}

fn error(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({ "error": message }))).into_response()
}

fn too_many(retry_after: Duration) -> Response {
    crate::metrics::global().login_failed(crate::metrics::LoginFailure::RateLimited);
    let mut res = error(
        StatusCode::TOO_MANY_REQUESTS,
        "Too many failed attempts. Wait a few minutes, then try again.",
    );
    res.headers_mut().insert(
        header::RETRY_AFTER,
        HeaderValue::from(retry_after.as_secs()),
    );
    res
}

/// The hash queue is full (#564): answer at once instead of queueing.
fn busy() -> Response {
    let mut res = error(
        StatusCode::SERVICE_UNAVAILABLE,
        "The hotspot is busy with other sign-ins. Try again in a few seconds.",
    );
    res.headers_mut().insert(
        header::RETRY_AFTER,
        HeaderValue::from(super::HASH_BUSY_RETRY.as_secs()),
    );
    res
}

/// A place in the hash queue, then the hash slot, or `None` when the queue
/// is full (#564). Both are owned: the caller moves them into the blocking
/// hash, so they are freed when the hash ends, not when the request does (a
/// client that goes away can't start a second hash beside a running one).
async fn hash_slots(
    auth: &super::Auth,
) -> Option<(
    tokio::sync::OwnedSemaphorePermit,
    tokio::sync::OwnedSemaphorePermit,
)> {
    let place = Arc::clone(&auth.hash_queue).try_acquire_owned().ok()?;
    // The semaphores are never closed, so this waits and never fails.
    let slot = Arc::clone(&auth.hashing).acquire_owned().await.ok()?;
    Some((place, slot))
}

fn bad_body(rejection: &JsonRejection) -> Response {
    error(rejection.status(), &rejection.body_text())
}

/// Start a session for `identity`: 200 (or `status`) with the cookie.
/// `epoch` is [`super::Sessions::epoch`] from before the password check: if
/// a password changed since (#701), no session starts and the client is
/// told to try again, which then checks against the new password.
fn sign_in(
    auth: &Auth,
    identity: super::Identity,
    client: &Client,
    status: StatusCode,
    epoch: u64,
) -> Response {
    match auth.sessions.create_since(identity, epoch) {
        Ok(Some((id, session))) => {
            let mut res = (status, Json(session_body(&session))).into_response();
            res.headers_mut()
                .insert(header::SET_COOKIE, cookie(&id, super::SESSION_MAX, client));
            res
        }
        Ok(None) => busy(),
        // coverage: ignore-start needs a failing system random source
        Err(e) => {
            tracing::error!(error = %e, "cannot start a session");
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Cannot sign in; see the server log.",
            )
        } // coverage: ignore-end
    }
}

async fn session_info(AxState(state): AxState<Arc<State>>, headers: HeaderMap) -> Response {
    let auth = &state.auth;
    if let Some(session) = current_session(auth, &headers) {
        return Json(session_body(&session)).into_response();
    }
    let setup_required = auth.setup_required();
    if setup_required {
        // A code that expired while nobody looked: log a new one now.
        auth.ensure_setup_code();
    }
    Json(json!({
        "authenticated": false,
        "setup_required": setup_required,
        "anonymous_view": auth.anonymous_reads(),
    }))
    .into_response()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SetupBody {
    setup_code: String,
    username: String,
    password: String,
}

async fn setup(
    AxState(state): AxState<Arc<State>>,
    client: Client,
    body: Result<Json<SetupBody>, JsonRejection>,
) -> Response {
    let auth = Arc::clone(&state.auth);
    let epoch = auth.sessions.epoch();
    if !auth.setup_required() {
        return error(
            StatusCode::CONFLICT,
            "An admin account already exists. Sign in instead.",
        );
    }
    let Json(body) = match body {
        Ok(b) => b,
        Err(e) => return bad_body(&e),
    };
    if let Err(AuthError::Invalid(message)) = check_new_credentials(&body.username, &body.password)
    {
        return error(StatusCode::UNPROCESSABLE_ENTITY, message);
    }
    let key = client.key();
    // Counted before the code is checked, so parallel requests can't all
    // pass the limit (#564); only a wrong code keeps the count.
    let reserved = match auth.by_address.reserve(&key) {
        Ok(r) => r,
        Err(wait) => return too_many(wait),
    };
    if !auth.check_setup_code(&body.setup_code) {
        crate::metrics::global().login_failed(crate::metrics::LoginFailure::SetupCode);
        tracing::warn!(client = %key, "wrong setup code");
        return error(
            StatusCode::FORBIDDEN,
            "That setup code is wrong or has expired. Use the newest \"Setup code\" line in the container log.",
        );
    }
    auth.by_address.release(&key, reserved);
    let Some(slots) = hash_slots(&auth).await else {
        return busy();
    };
    let a = Arc::clone(&auth);
    let created = tokio::task::spawn_blocking(move || {
        let _slots = slots;
        a.identities.create_admin(&body.username, &body.password)
    })
    .await;
    match created {
        Ok(Ok(identity)) => {
            auth.finish_setup();
            auth.by_address.clear(&key);
            sign_in(&auth, identity, &client, StatusCode::CREATED, epoch)
        }
        Ok(Err(AuthError::AdminExists)) => error(
            StatusCode::CONFLICT,
            "An admin account already exists. Sign in instead.",
        ),
        Ok(Err(AuthError::Invalid(message))) => error(StatusCode::UNPROCESSABLE_ENTITY, message), // coverage: ignore checked above
        Ok(Err(e @ AuthError::Store(_))) => {
            tracing::error!(error = %e, "cannot create the admin account");
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Cannot save the admin account; see the server log.",
            )
        }
        // coverage: ignore-start only if the blocking task panics
        Err(e) => {
            tracing::error!(error = %e, "setup task failed");
            error(StatusCode::INTERNAL_SERVER_ERROR, "internal server error")
        } // coverage: ignore-end
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LoginBody {
    username: String,
    password: String,
}

async fn login(
    AxState(state): AxState<Arc<State>>,
    client: Client,
    body: Result<Json<LoginBody>, JsonRejection>,
) -> Response {
    let auth = Arc::clone(&state.auth);
    let Json(body) = match body {
        Ok(b) => b,
        Err(e) => return bad_body(&e),
    };
    if auth.setup_required() {
        auth.ensure_setup_code();
        return (
            StatusCode::CONFLICT,
            Json(json!({
                "error": "There is no admin account yet. Create it with the setup code from the container log.",
                "setup_required": true,
            })),
        )
            .into_response();
    }
    if body.password.len() > super::MAX_PASSWORD_BYTES
        || body.username.chars().count() > super::MAX_USERNAME_CHARS
    {
        crate::metrics::global().login_failed(crate::metrics::LoginFailure::Password);
        return error(StatusCode::UNAUTHORIZED, "Wrong user name or password.");
    }
    let addr_key = client.key();
    let account_key = body.username.to_ascii_lowercase();
    let epoch = auth.sessions.epoch();
    // The attempt is counted when it starts, under each limiter's lock, so
    // requests sent in parallel can't all pass before the first failure is
    // recorded (#564). A success clears both; a request that never reaches
    // the hash gives its counts back.
    let by_address = match auth.by_address.reserve(&addr_key) {
        Ok(r) => r,
        Err(wait) => return too_many(wait),
    };
    let by_account = match auth.by_account.reserve(&account_key) {
        Ok(r) => r,
        Err(wait) => {
            auth.by_address.release(&addr_key, by_address);
            return too_many(wait);
        }
    };
    // A request dropped while it waits here keeps its counts without being
    // hashed: on purpose, so going away can't hand tries back.
    let Some(slots) = hash_slots(&auth).await else {
        auth.by_address.release(&addr_key, by_address);
        auth.by_account.release(&account_key, by_account);
        return busy();
    };
    let a = Arc::clone(&auth);
    let verified = tokio::task::spawn_blocking(move || {
        let _slots = slots;
        a.identities.verify_password(&body.username, &body.password)
    })
    .await
    .unwrap_or_default();
    if let Some(identity) = verified {
        auth.by_address.clear(&addr_key);
        auth.by_account.clear(&account_key);
        tracing::info!(username = %identity.username, client = %addr_key, "signed in");
        sign_in(&auth, identity, &client, StatusCode::OK, epoch)
    } else {
        crate::metrics::global().login_failed(crate::metrics::LoginFailure::Password);
        // Already counted by the reservations above.
        // Not the user name: it may be a password typed into the wrong field.
        tracing::warn!(client = %addr_key, "failed sign-in");
        error(StatusCode::UNAUTHORIZED, "Wrong user name or password.")
    }
}

async fn logout(
    AxState(state): AxState<Arc<State>>,
    client: Client,
    headers: HeaderMap,
) -> Response {
    if let Some(id) = session_id(&headers)
        && let Some(session) = state.auth.sessions.get(id)
    {
        if !csrf_ok(&headers, &session) {
            return error(StatusCode::FORBIDDEN, "Missing or wrong CSRF token.");
        }
        state.auth.sessions.remove(id);
        tracing::info!(username = %session.identity.username, "signed out");
    }
    let mut res = StatusCode::NO_CONTENT.into_response();
    res.headers_mut()
        .insert(header::SET_COOKIE, cookie("", Duration::ZERO, &client));
    res
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PasswordBody {
    current_password: String,
    new_password: String,
}

/// `403` with a flag: the CSRF check answers `403` too, and `401` would
/// mean the session ended.
fn wrong_password() -> Response {
    crate::metrics::global().login_failed(crate::metrics::LoginFailure::Password);
    (
        StatusCode::FORBIDDEN,
        Json(json!({ "error": "That isn't your current password.", "wrong_password": true })),
    )
        .into_response()
}

/// Change the signed-in account's password (#701). A wrong current password
/// counts against the sign-in limits; on success every session of the
/// account ends and this browser gets a new one (`204` with the cookie; its
/// CSRF token is in `GET /api/v1/auth/session`).
async fn change_password(
    AxState(state): AxState<Arc<State>>,
    client: Client,
    headers: HeaderMap,
    body: Result<Json<PasswordBody>, JsonRejection>,
) -> Response {
    let auth = Arc::clone(&state.auth);
    // `require_login` checked the session and its CSRF token.
    let Some(session) = current_session(&auth, &headers) else {
        return login_required();
    };
    let Json(body) = match body {
        Ok(b) => b,
        Err(e) => return bad_body(&e),
    };
    if let Err(AuthError::Invalid(message)) = check_new_password(&body.new_password) {
        return error(StatusCode::UNPROCESSABLE_ENTITY, message);
    }
    if body.current_password.len() > super::MAX_PASSWORD_BYTES {
        return wrong_password();
    }
    let addr_key = client.key();
    let account_key = session.identity.username.to_ascii_lowercase();
    // Counted before the hash and shared with sign-in, as there (#564).
    let by_address = match auth.by_address.reserve(&addr_key) {
        Ok(r) => r,
        Err(wait) => return too_many(wait),
    };
    let by_account = match auth.by_account.reserve(&account_key) {
        Ok(r) => r,
        Err(wait) => {
            auth.by_address.release(&addr_key, by_address);
            return too_many(wait);
        }
    };
    let Some(slots) = hash_slots(&auth).await else {
        auth.by_address.release(&addr_key, by_address);
        auth.by_account.release(&account_key, by_account);
        return busy();
    };
    let (a, key) = (Arc::clone(&auth), addr_key.clone());
    // The whole change runs in the blocking task: once the password is
    // stored, the other sessions end even if this request has gone away.
    let changed = tokio::task::spawn_blocking(move || {
        let _slots = slots;
        a.change_password(
            session.identity,
            &body.current_password,
            &body.new_password,
            &key,
        )
    })
    .await;
    match changed {
        Ok(Ok(Some((id, _)))) => {
            let mut res = StatusCode::NO_CONTENT.into_response();
            res.headers_mut()
                .insert(header::SET_COOKIE, cookie(&id, super::SESSION_MAX, &client));
            res
        }
        Ok(Ok(None)) => {
            tracing::warn!(client = %addr_key, "wrong current password");
            wrong_password()
        }
        Ok(Err(AuthError::Invalid(message))) => error(StatusCode::UNPROCESSABLE_ENTITY, message), // coverage: ignore checked above
        Ok(Err(e)) => {
            tracing::error!(error = %e, "cannot change the password");
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Cannot save the new password; see the server log.",
            )
        }
        // coverage: ignore-start only if the blocking task panics
        Err(e) => {
            tracing::error!(error = %e, "password task failed");
            error(StatusCode::INTERNAL_SERVER_ERROR, "internal server error")
        } // coverage: ignore-end
    }
}

#[cfg(test)]
mod https_tests {
    use super::*;

    #[test]
    fn a_forwarded_https_from_any_hop_counts() {
        let with = |pairs: &[(&'static str, &'static str)]| {
            let mut h = HeaderMap::new();
            for (k, v) in pairs {
                h.append(*k, HeaderValue::from_static(v));
            }
            says_https(&h)
        };
        assert!(!with(&[]));
        assert!(with(&[("x-forwarded-proto", "https")]));
        assert!(with(&[("x-forwarded-proto", "http, HTTPS")]));
        assert!(with(&[("forwarded", "for=1.2.3.4;proto=\"https\"")]));
        assert!(with(&[("forwarded", "proto=http, proto=https")]));
        assert!(!with(&[("x-forwarded-proto", "http")]));
        assert!(!with(&[("forwarded", "for=1.2.3.4;proto=http")]));
    }
}
