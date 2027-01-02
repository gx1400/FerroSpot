//! The login endpoints end to end through the router, and the [`Auth`]
//! bookkeeping around the setup code.

use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Instant;

use axum::Router;
use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{HeaderMap, HeaderValue, Request, StatusCode, header};
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use tower::ServiceExt as _;

use super::http::{Client, csrf_ok, session_id};
use super::*;
use crate::app::{State, router};
use crate::apply::tests::{Recorder, TempLayout};

const PW: &str = "correct horse battery";

fn auth() -> Arc<Auth> {
    Arc::new(Auth::new(Box::new(LocalAccounts::in_memory(
        PasswordParams::TEST,
    ))))
}

fn app_with(t: &TempLayout, auth: &Arc<Auth>) -> Router {
    let (_tx, rx) = tokio::sync::watch::channel(false);
    router(State::with_shutdown(
        t.paths.clone(),
        Arc::new(Recorder::default()),
        rx,
        Arc::clone(auth),
    ))
}

struct Reply {
    status: StatusCode,
    headers: HeaderMap,
    body: Value,
}

async fn send(app: &Router, req: Request<Body>) -> Reply {
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let headers = res.headers().clone();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    Reply {
        status,
        headers,
        body: serde_json::from_slice(&bytes).unwrap_or_default(),
    }
}

fn json_req(path: &str, body: &Value) -> Request<Body> {
    Request::post(path)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

fn from(addr: &str, mut req: Request<Body>) -> Request<Body> {
    let addr: SocketAddr = addr.parse().unwrap();
    req.extensions_mut().insert(ConnectInfo(addr));
    req
}

fn with_cookie(mut req: Request<Body>, cookie: &str) -> Request<Body> {
    req.headers_mut()
        .insert(header::COOKIE, HeaderValue::from_str(cookie).unwrap());
    req
}

/// `fsp_session=<id>` from a `Set-Cookie` header.
fn cookie_of(r: &Reply) -> String {
    let set = r.headers[header::SET_COOKIE].to_str().unwrap();
    set.split(';').next().unwrap().to_owned()
}

fn session_get(cookie: Option<&str>) -> Request<Body> {
    let req = Request::get("/api/v1/auth/session")
        .body(Body::empty())
        .unwrap();
    match cookie {
        Some(c) => with_cookie(req, c),
        None => req,
    }
}

async fn create_admin(app: &Router, auth: &Auth) -> Reply {
    let code = auth.current_setup_code().expect("a setup code");
    send(
        app,
        json_req(
            "/api/v1/auth/setup",
            &json!({ "setup_code": code, "username": "admin", "password": PW }),
        ),
    )
    .await
}

#[tokio::test]
async fn first_run_setup_creates_the_admin_and_signs_in() {
    let t = TempLayout::new("auth-setup");
    let auth = auth();
    let app = app_with(&t, &auth);

    // No admin: the session endpoint says so and a code exists.
    let r = send(&app, session_get(None)).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(
        r.body,
        json!({ "authenticated": false, "setup_required": true, "anonymous_view": false })
    );
    let code = auth.current_setup_code().unwrap();

    // Login before setup points at setup.
    let r = send(
        &app,
        json_req(
            "/api/v1/auth/login",
            &json!({ "username": "admin", "password": PW }),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::CONFLICT);
    assert_eq!(r.body["setup_required"], true);

    // A weak password is refused before the code is tried.
    let r = send(
        &app,
        json_req(
            "/api/v1/auth/setup",
            &json!({ "setup_code": "AAAA-AAAA", "username": "admin", "password": "short" }),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(r.body["error"].as_str().unwrap().contains("12 characters"));
    assert_eq!(auth.current_setup_code().unwrap(), code, "not a wrong try");

    // A wrong code.
    let r = send(
        &app,
        json_req(
            "/api/v1/auth/setup",
            &json!({ "setup_code": "AAAA-AAAA", "username": "admin", "password": PW }),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    assert!(r.body["error"].as_str().unwrap().contains("container log"));

    // Malformed bodies.
    for body in [json!({ "setup_code": code }), json!({ "x": 1 })] {
        let r = send(&app, json_req("/api/v1/auth/setup", &body)).await;
        assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert!(r.body["error"].is_string());
    }
    let r = send(
        &app,
        Request::post("/api/v1/auth/setup")
            .body(Body::from("{}"))
            .unwrap(),
    )
    .await;
    assert_eq!(r.status, StatusCode::UNSUPPORTED_MEDIA_TYPE);

    // The right code (typed in lowercase).
    let r = send(
        &app,
        json_req(
            "/api/v1/auth/setup",
            &json!({ "setup_code": code.to_lowercase(), "username": "admin", "password": PW }),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::CREATED);
    assert_eq!(r.body["authenticated"], true);
    assert_eq!(
        r.body["user"],
        json!({ "username": "admin", "role": "admin" })
    );
    let csrf = r.body["csrf_token"].as_str().unwrap().to_owned();
    let set = r.headers[header::SET_COOKIE].to_str().unwrap().to_owned();
    assert!(set.starts_with("fsp_session="), "{set}");
    for attr in ["Path=/", "HttpOnly", "SameSite=Strict", "Max-Age=2592000"] {
        assert!(set.contains(attr), "{set}");
    }
    assert!(!set.contains("Secure"), "plain HTTP: {set}");
    assert!(!auth.setup_required());
    assert!(auth.current_setup_code().is_none(), "the code is used up");

    // The cookie is a session.
    let cookie = cookie_of(&r);
    let r = send(&app, session_get(Some(&cookie))).await;
    assert_eq!(r.body["authenticated"], true);
    assert_eq!(r.body["csrf_token"], csrf);

    // Setup can't run twice.
    let r = send(
        &app,
        json_req(
            "/api/v1/auth/setup",
            &json!({ "setup_code": code, "username": "other", "password": PW }),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::CONFLICT);

    // Signed out, the session endpoint no longer asks for setup.
    let r = send(&app, session_get(None)).await;
    assert_eq!(
        r.body,
        json!({ "authenticated": false, "setup_required": false, "anonymous_view": true })
    );
}

#[tokio::test]
async fn login_logout_and_csrf() {
    let t = TempLayout::new("auth-login");
    let auth = auth();
    auth.ensure_setup_code();
    let app = app_with(&t, &auth);
    let setup_cookie = cookie_of(&create_admin(&app, &auth).await);

    let r = send(
        &app,
        json_req(
            "/api/v1/auth/login",
            &json!({ "username": "admin", "password": "wrong password!" }),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    assert_eq!(r.body["error"], "Wrong user name or password.");
    assert!(r.headers.get(header::SET_COOKIE).is_none());

    // Overlong input is refused without hashing.
    let r = send(
        &app,
        json_req(
            "/api/v1/auth/login",
            &json!({ "username": "admin", "password": "x".repeat(300) }),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);

    let r = send(
        &app,
        json_req("/api/v1/auth/login", &json!({ "username": "admin" })),
    )
    .await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY);

    let r = send(
        &app,
        json_req(
            "/api/v1/auth/login",
            &json!({ "username": "Admin", "password": PW }),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    let cookie = cookie_of(&r);
    assert_ne!(cookie, setup_cookie, "a new session ID at every login");
    let csrf = r.body["csrf_token"].as_str().unwrap().to_owned();

    // Logout needs the CSRF token.
    let r = send(
        &app,
        with_cookie(
            Request::post("/api/v1/auth/logout")
                .body(Body::empty())
                .unwrap(),
            &cookie,
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    assert_eq!(
        send(&app, session_get(Some(&cookie))).await.body["authenticated"],
        true
    );

    let r = send(
        &app,
        with_cookie(
            Request::post("/api/v1/auth/logout")
                .header("x-csrf-token", &csrf)
                .header("x-forwarded-proto", "https")
                .body(Body::empty())
                .unwrap(),
            &cookie,
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    let set = r.headers[header::SET_COOKIE].to_str().unwrap();
    assert!(
        set.starts_with("fsp_session=;") && set.contains("Max-Age=0"),
        "{set}"
    );
    assert!(set.contains("; Path=/;"), "the path it was set on: {set}");
    assert!(set.ends_with("; Secure"), "{set}");
    assert_eq!(
        send(&app, session_get(Some(&cookie))).await.body["authenticated"],
        false,
        "the server ended the session"
    );
    // The other session (from setup) is still alive.
    assert_eq!(
        send(&app, session_get(Some(&setup_cookie))).await.body["authenticated"],
        true
    );

    // Logout without a session just clears the cookie.
    let r = send(
        &app,
        Request::post("/api/v1/auth/logout")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
}

/// A forwarded `https` from any TLS-terminating proxy makes the cookie
/// `Secure`: stricter only, so believed from anyone.
#[tokio::test]
async fn https_sessions_get_secure_cookies() {
    for (tag, name, value) in [
        (
            "auth-https",
            "forwarded",
            "for=10.0.0.1;proto=https;host=hotspot.lan",
        ),
        ("auth-https-xfp", "x-forwarded-proto", "https"),
    ] {
        let t = TempLayout::new(tag);
        let auth = auth();
        auth.ensure_setup_code();
        let app = app_with(&t, &auth);
        let code = auth.current_setup_code().unwrap();
        let mut req = json_req(
            "/api/v1/auth/setup",
            &json!({ "setup_code": code, "username": "admin", "password": PW }),
        );
        req.headers_mut()
            .insert(name, HeaderValue::from_static(value));
        let r = send(&app, req).await;
        assert_eq!(r.status, StatusCode::CREATED);
        let set = r.headers[header::SET_COOKIE].to_str().unwrap();
        assert!(set.ends_with("; Secure"), "{name}: {set}");
    }
}

/// FerroSpot's own HTTPS listener marks its requests with `ViaTls`; that
/// alone makes the cookie `Secure`. Without it (plain HTTP), it isn't.
#[tokio::test]
async fn own_tls_sessions_get_secure_cookies() {
    for (tag, tls) in [("auth-viatls", true), ("auth-plain", false)] {
        let t = TempLayout::new(tag);
        let auth = auth();
        auth.ensure_setup_code();
        let app = app_with(&t, &auth);
        let code = auth.current_setup_code().unwrap();
        let mut req = json_req(
            "/api/v1/auth/setup",
            &json!({ "setup_code": code, "username": "admin", "password": PW }),
        );
        if tls {
            req.extensions_mut().insert(crate::host::ViaTls);
        }
        let r = send(&app, req).await;
        assert_eq!(r.status, StatusCode::CREATED);
        let set = r.headers[header::SET_COOKIE].to_str().unwrap();
        assert_eq!(set.ends_with("; Secure"), tls, "{set}");
    }
}

#[tokio::test]
async fn failed_logins_are_rate_limited_per_address_and_account() {
    let t = TempLayout::new("auth-limit");
    let auth = auth();
    auth.ensure_setup_code();
    let app = app_with(&t, &auth);
    assert_eq!(create_admin(&app, &auth).await.status, StatusCode::CREATED);

    let wrong = json!({ "username": "admin", "password": "wrong password!" });
    for _ in 0..MAX_FAILS_PER_ADDRESS {
        let r = send(
            &app,
            from("192.0.2.1:5000", json_req("/api/v1/auth/login", &wrong)),
        )
        .await;
        assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    }
    let right = json!({ "username": "admin", "password": PW });
    let r = send(
        &app,
        from("192.0.2.1:5001", json_req("/api/v1/auth/login", &right)),
    )
    .await;
    assert_eq!(
        r.status,
        StatusCode::TOO_MANY_REQUESTS,
        "even the right password"
    );
    let wait: u64 = r.headers[header::RETRY_AFTER]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!(wait > 0 && wait <= FAIL_WINDOW.as_secs(), "{wait}");

    // Another address still gets in, and success clears its count.
    let r = send(
        &app,
        from("192.0.2.2:5000", json_req("/api/v1/auth/login", &right)),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);

    // The account limit counts failures from every address.
    for i in 0..MAX_FAILS_PER_ACCOUNT {
        let addr = format!("198.51.100.{}:5000", i + 1);
        let r = send(&app, from(&addr, json_req("/api/v1/auth/login", &wrong))).await;
        assert_eq!(r.status, StatusCode::UNAUTHORIZED, "{i}");
    }
    let r = send(
        &app,
        from("203.0.113.9:5000", json_req("/api/v1/auth/login", &right)),
    )
    .await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS);
}

/// The admin store, counting how many sign-ins reach the password hash.
#[derive(Debug)]
struct Counting {
    inner: LocalAccounts,
    hashes: Arc<std::sync::atomic::AtomicUsize>,
}

impl IdentitySource for Counting {
    fn has_admin(&self) -> bool {
        self.inner.has_admin()
    }
    fn verify_password(&self, username: &str, password: &str) -> Option<Identity> {
        self.hashes
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        self.inner.verify_password(username, password)
    }
    fn create_admin(&self, username: &str, password: &str) -> Result<Identity, AuthError> {
        self.inner.create_admin(username, password) // coverage: ignore the admin is made directly
    }
    fn change_password(&self, name: &str, current: &str, new: &str) -> Result<bool, AuthError> {
        self.hashes
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        self.inner.change_password(name, current, new)
    }
}

fn counting_auth() -> (Arc<Auth>, Arc<std::sync::atomic::AtomicUsize>) {
    let inner = LocalAccounts::in_memory(PasswordParams::TEST);
    inner.create_admin("admin", PW).unwrap();
    let hashes = Arc::default();
    let auth = Auth::new(Box::new(Counting {
        inner,
        hashes: Arc::clone(&hashes),
    }));
    (Arc::new(auth), hashes)
}

/// A source that doesn't say what its users may do leaves their API keys
/// with nothing (#183): the trait's default is no role.
#[test]
fn a_source_without_roles_gives_its_keys_nothing() {
    let (auth, _) = counting_auth();
    assert!(auth.identities.has_admin());
    assert_eq!(auth.identities.role_of("admin"), None);
}

/// Send `n` sign-ins at once, from the addresses `addr(i)` gives.
async fn parallel_logins(
    app: &Router,
    n: usize,
    body: &Value,
    addr: impl Fn(usize) -> String,
) -> Vec<StatusCode> {
    let replies = futures_util::future::join_all(
        (0..n).map(|i| send(app, from(&addr(i), json_req("/api/v1/auth/login", body)))),
    )
    .await;
    replies.into_iter().map(|r| r.status).collect()
}

fn count(statuses: &[StatusCode], s: StatusCode) -> usize {
    statuses.iter().filter(|&&x| x == s).count()
}

#[tokio::test]
async fn parallel_wrong_passwords_from_one_address_hash_at_most_the_limit() {
    let t = TempLayout::new("auth-par-addr");
    let (auth, hashes) = counting_auth();
    let app = app_with(&t, &auth);
    let wrong = json!({ "username": "admin", "password": "wrong password!" });
    let got = parallel_logins(&app, 50, &wrong, |i| format!("192.0.2.1:{}", 5000 + i)).await;
    let reached = hashes.load(std::sync::atomic::Ordering::SeqCst);
    assert_eq!(reached, MAX_FAILS_PER_ADDRESS, "{got:?}");
    assert_eq!(count(&got, StatusCode::UNAUTHORIZED), MAX_FAILS_PER_ADDRESS);
    assert_eq!(
        count(&got, StatusCode::TOO_MANY_REQUESTS),
        50 - MAX_FAILS_PER_ADDRESS
    );
}

#[tokio::test]
async fn parallel_wrong_passwords_for_one_account_hash_at_most_the_limit() {
    let t = TempLayout::new("auth-par-account");
    let (auth, hashes) = counting_auth();
    let app = app_with(&t, &auth);
    let wrong = json!({ "username": "Admin", "password": "wrong password!" });
    let got = parallel_logins(&app, 50, &wrong, |i| format!("198.51.100.{}:5000", i + 1)).await;
    let reached = hashes.load(std::sync::atomic::Ordering::SeqCst);
    assert_eq!(reached, MAX_FAILS_PER_ACCOUNT, "{got:?}");
    assert_eq!(
        count(&got, StatusCode::TOO_MANY_REQUESTS),
        50 - MAX_FAILS_PER_ACCOUNT
    );

    // The refused requests gave their address counts back: an address the
    // account limit turned away still has all its own tries.
    let other = json!({ "username": "nobody", "password": "wrong password!" });
    let got = parallel_logins(&app, MAX_FAILS_PER_ADDRESS, &other, |_| {
        "198.51.100.50:6000".to_owned()
    })
    .await;
    assert_eq!(
        count(&got, StatusCode::UNAUTHORIZED),
        MAX_FAILS_PER_ADDRESS,
        "{got:?}"
    );
}

#[tokio::test]
async fn a_full_hash_queue_answers_busy_at_once() {
    let t = TempLayout::new("auth-busy");
    let (auth, hashes) = counting_auth();
    let app = app_with(&t, &auth);
    // The hash slot busy and the wait queue full.
    let hashing = auth.hashing.try_acquire().unwrap();
    let queue = auth
        .hash_queue
        .try_acquire_many(u32::try_from(MAX_HASH_QUEUE).unwrap())
        .unwrap();
    let right = json!({ "username": "admin", "password": PW });
    let r = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        send(
            &app,
            from("192.0.2.7:5000", json_req("/api/v1/auth/login", &right)),
        ),
    )
    .await
    .expect("answers without waiting for the hash");
    assert_eq!(r.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        r.headers[header::RETRY_AFTER],
        HASH_BUSY_RETRY.as_secs().to_string()
    );
    assert_eq!(hashes.load(std::sync::atomic::Ordering::SeqCst), 0);

    // Busy refusals don't count against the address or the account.
    let wrong = json!({ "username": "admin", "password": "wrong password!" });
    for _ in 0..MAX_FAILS_PER_ADDRESS {
        let r = send(
            &app,
            from("192.0.2.7:5000", json_req("/api/v1/auth/login", &wrong)),
        )
        .await;
        assert_eq!(r.status, StatusCode::SERVICE_UNAVAILABLE);
    }
    drop((queue, hashing));
    let r = send(
        &app,
        from("192.0.2.7:5000", json_req("/api/v1/auth/login", &right)),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
}

#[tokio::test]
async fn a_full_hash_queue_holds_setup_too() {
    let t = TempLayout::new("auth-busy-setup");
    let auth = auth();
    auth.ensure_setup_code();
    let app = app_with(&t, &auth);
    let _queue = auth
        .hash_queue
        .try_acquire_many(u32::try_from(MAX_HASH_QUEUE).unwrap())
        .unwrap();
    let r = create_admin(&app, &auth).await;
    assert_eq!(r.status, StatusCode::SERVICE_UNAVAILABLE);
    assert!(auth.setup_required());
}

/// The admin store, whose hashes wait until the test lets them go and which
/// records the most running at once.
#[derive(Debug, Default)]
struct Gated {
    inner: Option<LocalAccounts>,
    state: std::sync::Mutex<GateState>,
    changed: std::sync::Condvar,
}

#[derive(Debug, Default)]
struct GateState {
    started: usize,
    running: usize,
    most: usize,
    /// Hashes the test has let finish, not yet taken.
    passes: usize,
    open: bool,
}

impl Gated {
    fn new(with_admin: bool) -> Arc<Self> {
        let inner = LocalAccounts::in_memory(PasswordParams::TEST);
        if with_admin {
            inner.create_admin("admin", PW).unwrap();
        }
        Arc::new(Self {
            inner: Some(inner),
            ..Self::default()
        })
    }
    fn hash<T>(&self, f: impl FnOnce(&LocalAccounts) -> T) -> T {
        let mut s = self.state.lock().unwrap();
        s.started += 1;
        s.running += 1;
        s.most = s.most.max(s.running);
        self.changed.notify_all();
        while !s.open && s.passes == 0 {
            s = self.changed.wait(s).unwrap();
        }
        if !s.open {
            s.passes -= 1;
        }
        drop(s);
        let out = f(self.inner.as_ref().unwrap());
        self.state.lock().unwrap().running -= 1;
        out
    }
    fn get(&self) -> (usize, usize, usize) {
        let s = self.state.lock().unwrap();
        (s.started, s.running, s.most)
    }
    /// Let one hash finish.
    fn pass(&self) {
        self.state.lock().unwrap().passes += 1;
        self.changed.notify_all();
    }
    fn open(&self) {
        self.state.lock().unwrap().open = true;
        self.changed.notify_all();
    }
}

/// `Box<dyn IdentitySource>` over a shared [`Gated`].
#[derive(Debug)]
struct GatedSource(Arc<Gated>);

impl IdentitySource for GatedSource {
    fn has_admin(&self) -> bool {
        self.0.inner.as_ref().unwrap().has_admin()
    }
    fn verify_password(&self, username: &str, password: &str) -> Option<Identity> {
        self.0.hash(|a| a.verify_password(username, password))
    }
    fn create_admin(&self, username: &str, password: &str) -> Result<Identity, AuthError> {
        self.0.hash(|a| a.create_admin(username, password))
    }
    fn change_password(&self, name: &str, current: &str, new: &str) -> Result<bool, AuthError> {
        self.0.hash(|a| a.change_password(name, current, new))
    }
}

/// The test's handle on a [`Gated`]: lets every hash go when dropped, so a
/// failing test ends instead of waiting on a blocked hash.
struct Gate(Arc<Gated>);

impl std::ops::Deref for Gate {
    type Target = Gated;
    fn deref(&self) -> &Gated {
        &self.0
    }
}

impl Drop for Gate {
    fn drop(&mut self) {
        self.0.open();
    }
}

fn gated_auth(with_admin: bool) -> (Arc<Auth>, Gate) {
    let gate = Gated::new(with_admin);
    let auth = Arc::new(Auth::new(Box::new(GatedSource(Arc::clone(&gate)))));
    (auth, Gate(gate))
}

/// Wait (up to 5 s) until `done` holds.
async fn until(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + std::time::Duration::from_secs(5);
    while !done() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        tokio::time::sleep(std::time::Duration::from_millis(2)).await;
    }
}

fn spawn_send(app: &Router, req: Request<Body>) -> tokio::task::JoinHandle<StatusCode> {
    let app = app.clone();
    tokio::spawn(async move { send(&app, req).await.status })
}

/// A request dropped while its hash runs (the client went away) keeps both
/// slots until the hash ends: no second hash starts beside it.
async fn dropped_mid_hash_keeps_the_slots(
    auth: &Auth,
    gate: &Gated,
    app: &Router,
    req: impl Fn(usize) -> Request<Body>,
) {
    let first = spawn_send(app, req(0));
    until("the first hash", || gate.get().0 == 1).await;
    first.abort();
    assert!(first.await.unwrap_err().is_cancelled());
    assert_eq!(auth.hash_queue.available_permits(), MAX_HASH_QUEUE - 1);

    let second = spawn_send(app, req(1));
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    assert_eq!(gate.get(), (1, 1, 1), "a second hash started");
    assert_eq!(auth.hash_queue.available_permits(), MAX_HASH_QUEUE - 2);

    gate.pass();
    until("the second hash", || gate.get().0 == 2).await;
    assert_eq!(gate.get().2, 1, "two hashes ran at once");
    assert_eq!(auth.hash_queue.available_permits(), MAX_HASH_QUEUE - 1);
    gate.pass();
    second.await.unwrap();
    until("the slots back", || {
        auth.hash_queue.available_permits() == MAX_HASH_QUEUE
            && auth.hashing.available_permits() == 1
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sign_in_dropped_mid_hash_holds_its_slots_until_the_hash_ends() {
    let t = TempLayout::new("auth-drop-login");
    let (auth, gate) = gated_auth(true);
    let app = app_with(&t, &auth);
    let wrong = json!({ "username": "admin", "password": "wrong password!" });
    dropped_mid_hash_keeps_the_slots(&auth, &gate, &app, |i| {
        from(
            &format!("192.0.2.{}:5000", i + 20),
            json_req("/api/v1/auth/login", &wrong),
        )
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_setup_dropped_mid_hash_holds_its_slots_until_the_hash_ends() {
    let t = TempLayout::new("auth-drop-setup");
    let (auth, gate) = gated_auth(false);
    auth.ensure_setup_code();
    let app = app_with(&t, &auth);
    let code = auth.current_setup_code().unwrap();
    dropped_mid_hash_keeps_the_slots(&auth, &gate, &app, |i| {
        let body = json!({ "setup_code": code, "username": format!("admin{i}"), "password": PW });
        json_req("/api/v1/auth/setup", &body)
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn sign_ins_past_the_hash_queue_are_answered_busy() {
    let t = TempLayout::new("auth-queue-bound");
    let (auth, gate) = gated_auth(true);
    let app = app_with(&t, &auth);
    let n = MAX_HASH_QUEUE + 8;
    // Each from its own address for its own account, so no limit answers.
    let wrong = |i: usize| json!({ "username": format!("user{i}"), "password": "wrong password!" });
    let tasks: Vec<_> = (0..n)
        .map(|i| {
            spawn_send(
                &app,
                from(
                    &format!("198.51.100.{}:5000", i + 1),
                    json_req("/api/v1/auth/login", &wrong(i)),
                ),
            )
        })
        .collect();
    // One hashes, the rest of the queue waits, and the others are refused
    // while those are still held. The admitted sign-in takes its queue place
    // before the refusals, but may reach the hash after them: wait for both.
    until("the refusals and the held hash", || {
        tasks.iter().filter(|h| h.is_finished()).count() == n - MAX_HASH_QUEUE
            && gate.get() == (1, 1, 1)
    })
    .await;
    assert_eq!(gate.get(), (1, 1, 1));
    assert_eq!(auth.hash_queue.available_permits(), 0);

    gate.open();
    let mut got = Vec::new();
    for h in tasks {
        got.push(h.await.unwrap());
    }
    assert_eq!(gate.get().0, MAX_HASH_QUEUE, "{got:?}");
    assert_eq!(gate.get().2, 1, "two hashes ran at once");
    assert_eq!(count(&got, StatusCode::UNAUTHORIZED), MAX_HASH_QUEUE);
    assert_eq!(
        count(&got, StatusCode::SERVICE_UNAVAILABLE),
        n - MAX_HASH_QUEUE
    );

    // The places came back: the next sign-in is answered as usual, and a
    // refusal carried `Retry-After`.
    let right = json!({ "username": "admin", "password": PW });
    let r = send(
        &app,
        from(
            "198.51.100.200:5000",
            json_req("/api/v1/auth/login", &right),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    let _held = auth
        .hash_queue
        .try_acquire_many(u32::try_from(MAX_HASH_QUEUE).unwrap())
        .unwrap();
    let r = send(
        &app,
        from(
            "198.51.100.201:5000",
            json_req("/api/v1/auth/login", &right),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        r.headers[header::RETRY_AFTER],
        HASH_BUSY_RETRY.as_secs().to_string()
    );
}

#[tokio::test]
async fn a_successful_sign_in_leaves_no_count_behind() {
    let t = TempLayout::new("auth-clear");
    let (auth, _) = counting_auth();
    let app = app_with(&t, &auth);
    let wrong = json!({ "username": "admin", "password": "wrong password!" });
    let right = json!({ "username": "admin", "password": PW });
    // A right password among wrong ones sent at once.
    let mut bodies = vec![wrong.clone(); MAX_FAILS_PER_ADDRESS - 1];
    bodies.push(right.clone());
    let replies = futures_util::future::join_all(bodies.iter().map(|b| {
        send(
            &app,
            from("192.0.2.9:5000", json_req("/api/v1/auth/login", b)),
        )
    }))
    .await;
    assert_eq!(replies.last().unwrap().status, StatusCode::OK);

    // Both counts start again from nothing.
    for i in 0..MAX_FAILS_PER_ADDRESS {
        let r = send(
            &app,
            from("192.0.2.9:5000", json_req("/api/v1/auth/login", &wrong)),
        )
        .await;
        assert_eq!(r.status, StatusCode::UNAUTHORIZED, "{i}");
    }
    let r = send(
        &app,
        from("192.0.2.9:5000", json_req("/api/v1/auth/login", &wrong)),
    )
    .await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS);
    let r = send(
        &app,
        from("192.0.2.10:5000", json_req("/api/v1/auth/login", &right)),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    for i in 0..MAX_FAILS_PER_ACCOUNT {
        let addr = format!("203.0.113.{}:5000", i + 1);
        let r = send(&app, from(&addr, json_req("/api/v1/auth/login", &wrong))).await;
        assert_eq!(r.status, StatusCode::UNAUTHORIZED, "{i}");
    }
}

#[tokio::test]
async fn wrong_setup_codes_are_rate_limited_and_burn_the_code() {
    let t = TempLayout::new("auth-code-limit");
    let auth = auth();
    auth.ensure_setup_code();
    let app = app_with(&t, &auth);
    let first = auth.current_setup_code().unwrap();
    let wrong = json!({ "setup_code": "AAAA-AAAA", "username": "admin", "password": PW });
    for _ in 0..CODE_MAX_FAILURES {
        let r = send(
            &app,
            from(
                "[2001:db8:1:2::5]:5000",
                json_req("/api/v1/auth/setup", &wrong),
            ),
        )
        .await;
        assert_eq!(r.status, StatusCode::FORBIDDEN);
    }
    let second = auth.current_setup_code().unwrap();
    assert_ne!(first, second, "a burned code is replaced");

    for _ in CODE_MAX_FAILURES..u32::try_from(MAX_FAILS_PER_ADDRESS).unwrap() {
        // Another host in the same /64 shares the limit.
        let r = send(
            &app,
            from(
                "[2001:db8:1:2::6]:5000",
                json_req("/api/v1/auth/setup", &wrong),
            ),
        )
        .await;
        assert_eq!(r.status, StatusCode::FORBIDDEN);
    }
    let right = json!({ "setup_code": auth.current_setup_code().unwrap(), "username": "admin", "password": PW });
    let r = send(
        &app,
        from(
            "[2001:db8:1:2::7]:5000",
            json_req("/api/v1/auth/setup", &right),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS);
    // From elsewhere, the current code works.
    let r = send(
        &app,
        from(
            "[2001:db8:9::1]:5000",
            json_req("/api/v1/auth/setup", &right),
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::CREATED);
}

#[tokio::test]
async fn a_failing_account_store_is_a_server_error() {
    let t = TempLayout::new("auth-store-fail");
    // The account file's directory is a regular file.
    let blocker = t.root.join("blocker");
    let auth = Arc::new(Auth::new(Box::new(
        LocalAccounts::open(&blocker.join("accounts.json"), PasswordParams::TEST).unwrap(),
    )));
    std::fs::write(&blocker, "").unwrap();
    auth.ensure_setup_code();
    let app = app_with(&t, &auth);
    let r = create_admin(&app, &auth).await;
    assert_eq!(r.status, StatusCode::INTERNAL_SERVER_ERROR);
    assert!(auth.setup_required());
}

#[test]
fn the_setup_code_is_renewed_when_expired_or_burned_and_dropped_after_setup() {
    let auth = Auth::new(Box::new(LocalAccounts::in_memory(PasswordParams::TEST)));
    let t0 = Instant::now();
    assert!(auth.current_setup_code().is_none());
    assert!(!auth.check_setup_code_at("AAAA-AAAA", t0), "no code yet");
    let first = auth
        .current_setup_code()
        .expect("a failed check issues one");
    auth.ensure_setup_code_at(t0);
    assert_eq!(auth.current_setup_code().unwrap(), first, "still valid");
    auth.ensure_setup_code_at(t0 + CODE_TTL);
    let second = auth.current_setup_code().unwrap();
    assert_ne!(second, first, "expired: replaced");
    assert!(auth.check_setup_code(&second));
    assert!(!auth.check_setup_code(&first));

    auth.identities.create_admin("admin", PW).unwrap();
    auth.finish_setup();
    auth.ensure_setup_code();
    assert!(
        auth.current_setup_code().is_none(),
        "no code once an admin exists"
    );
    assert!(!auth.check_setup_code(&second));
}

#[test]
fn request_helpers() {
    let id = "a".repeat(64);
    let mut h = HeaderMap::new();
    h.append(header::COOKIE, HeaderValue::from_static("theme=dark"));
    h.append(
        header::COOKIE,
        HeaderValue::from_str(&format!("x=1; fsp_session={id}")).unwrap(),
    );
    assert_eq!(session_id(&h), Some(id.as_str()));
    for bad in ["fsp_session=short", "fsp_session=", "other=1"] {
        let mut h = HeaderMap::new();
        h.insert(header::COOKIE, HeaderValue::from_static(bad));
        assert_eq!(session_id(&h), None, "{bad}");
    }

    let auth = Auth::new(Box::new(LocalAccounts::in_memory(PasswordParams::TEST)));
    let (_, session) = auth
        .sessions
        .create(Identity {
            username: "admin".into(),
            role: Role::Admin,
            source: "local",
        })
        .unwrap();
    let mut h = HeaderMap::new();
    assert!(!csrf_ok(&h, &session));
    h.insert(
        "x-csrf-token",
        HeaderValue::from_str(&session.csrf_token).unwrap(),
    );
    assert!(csrf_ok(&h, &session));
    h.append(
        "x-csrf-token",
        HeaderValue::from_str(&session.csrf_token).unwrap(),
    );
    assert!(!csrf_ok(&h, &session), "two tokens");
    h.insert("x-csrf-token", HeaderValue::from_static("nope"));
    assert!(!csrf_ok(&h, &session));
}

#[test]
fn rate_limit_keys_group_ipv6_by_64() {
    let key = |addr: Option<&str>| {
        Client {
            addr: addr.map(|a| a.parse::<IpAddr>().unwrap()),
            https: false,
            cookie_path: "/".into(),
        }
        .key()
    };
    assert_eq!(key(Some("192.0.2.1")), "192.0.2.1");
    assert_eq!(key(Some("2001:db8:a:b:c:d:e:f")), "2001:db8:a:b::/64");
    assert_eq!(key(Some("::ffff:192.0.2.1")), "192.0.2.1");
    assert_eq!(key(None), "unknown");
}

#[test]
fn credential_rules() {
    assert!(check_new_credentials("admin", PW).is_ok());
    assert!(check_new_credentials("n0call.ops-1_x", "ünïcødé pässwörd").is_ok());
    for (user, pw) in [
        ("", PW),
        (&*"a".repeat(33), PW),
        ("ad min", PW),
        ("admin", "only11chars"),
        ("admin", &*"x".repeat(257)),
        ("admin", "password\nwith newline"),
    ] {
        assert!(
            matches!(check_new_credentials(user, pw), Err(AuthError::Invalid(_))),
            "{user:?} {pw:?}"
        );
    }
    assert!(check_new_credentials("admin", "twelve chars").is_ok());
}

#[test]
fn byte_helpers() {
    assert_eq!(hex(&[0, 0xab, 0xff]), "00abff");
    assert!(constant_time_eq(b"abc", b"abc"));
    assert!(!constant_time_eq(b"abc", b"abd"));
    assert!(!constant_time_eq(b"abc", b"ab"));
    let a: [u8; 16] = random_bytes().unwrap();
    let b: [u8; 16] = random_bytes().unwrap();
    assert_ne!(a, b);
    assert_eq!(
        AuthError::AdminExists.to_string(),
        "an admin account already exists"
    );
}

#[test]
fn the_setup_code_goes_to_the_log_and_nothing_else_secret_does() {
    crate::app::security_tests::capture_logs();
    let auth = Auth::new(Box::new(LocalAccounts::in_memory(PasswordParams::TEST)));
    auth.ensure_setup_code();
    let code = auth.current_setup_code().unwrap();
    let logs = crate::app::security_tests::take_logs();
    assert!(
        logs.contains(&format!(
            "Setup code: {code} (valid 30 minutes; enter it in the web UI"
        )),
        "{logs}"
    );
    auth.identities.create_admin("admin", PW).unwrap();
    assert!(auth.identities.verify_password("admin", PW).is_some());
    let logs = crate::app::security_tests::take_logs();
    assert!(logs.contains("admin account created"), "{logs}");
    assert!(!logs.contains(PW) && !logs.contains("argon2"), "{logs}");
}

/// A source that never shows an admin but refuses to create one, as when a
/// second setup races the first.
#[derive(Debug)]
struct Racing;

impl IdentitySource for Racing {
    fn has_admin(&self) -> bool {
        false
    }
    fn verify_password(&self, _: &str, _: &str) -> Option<Identity> {
        None
    }
    fn create_admin(&self, _: &str, _: &str) -> Result<Identity, AuthError> {
        Err(AuthError::AdminExists)
    }
    fn change_password(&self, _: &str, _: &str, _: &str) -> Result<bool, AuthError> {
        Ok(false)
    }
}

#[tokio::test]
async fn a_setup_that_loses_the_race_is_a_conflict() {
    let t = TempLayout::new("auth-race");
    let auth = Arc::new(Auth::new(Box::new(Racing)));
    auth.ensure_setup_code();
    let app = app_with(&t, &auth);
    let r = create_admin(&app, &auth).await;
    assert_eq!(r.status, StatusCode::CONFLICT);
    assert!(Racing.verify_password("a", "b").is_none());
}

const EXAMPLE: &str = include_str!("../../../../examples/ferrospot.toml");

#[tokio::test]
async fn every_api_route_but_health_and_sign_in_needs_a_session() {
    let t = TempLayout::new("auth-required");
    let auth = auth();
    auth.ensure_setup_code();
    let app = app_with(&t, &auth);

    for path in [
        "/api/v1/status",
        "/api/v1/status/stream",
        "/api/v1/config",
        "/api/v1/config/status",
        "/api/v1/config/schema",
        "/api/v1/config/band-plan",
        "/api/v1/services",
        "/api/v1/hostfiles/ysf-reflectors",
        "/api/v1/hostfiles/dmr-talkgroups",
        "/api/v1/hostfiles/dstar-reflectors",
        "/api/v1/hostfiles/m17-reflectors",
        "/api/v1/nope",
        "/api",
    ] {
        let r = send(&app, Request::get(path).body(Body::empty()).unwrap()).await;
        assert_eq!(r.status, StatusCode::UNAUTHORIZED, "{path}");
        assert_eq!(r.body["login_required"], true, "{path}");
    }
    // The body sets a BrandMeister API key (#508): like every setting, it
    // changes only with a session (every account is an admin) and the CSRF
    // token.
    let body = format!(
        "{EXAMPLE}\n[[dmr.networks]]\nname = \"BM\"\naddress = \"3102.master.brandmeister.network\"\n\
         password = \"pw\"\napi_key = \"fixture-bm-api-key\"\n"
    );
    let put = |csrf: Option<&str>, cookie: &str| {
        let mut b = Request::put("/api/v1/config")
            .header(header::CONTENT_TYPE, "application/toml")
            .header(header::COOKIE, cookie);
        if let Some(c) = csrf {
            b = b.header("x-csrf-token", c);
        }
        b.body(Body::from(body.clone())).unwrap()
    };
    assert_eq!(
        send(&app, put(None, "fsp_session=0")).await.status,
        StatusCode::UNAUTHORIZED
    );
    // Open: the health check, the sign-in endpoints and the app's files.
    let r = send(
        &app,
        Request::get("/api/v1/health").body(Body::empty()).unwrap(),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(send(&app, session_get(None)).await.status, StatusCode::OK);
    let r = send(&app, Request::get("/").body(Body::empty()).unwrap()).await;
    assert_ne!(r.status, StatusCode::UNAUTHORIZED);

    let signed_in = create_admin(&app, &auth).await;
    let cookie = cookie_of(&signed_in);
    let csrf = signed_in.body["csrf_token"].as_str().unwrap().to_owned();
    let r = send(
        &app,
        with_cookie(
            Request::get("/api/v1/status").body(Body::empty()).unwrap(),
            &cookie,
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.body["connected"], false);

    // Changes need the CSRF token too.
    let r = send(&app, put(None, &cookie)).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    assert!(r.body["error"].as_str().unwrap().contains("CSRF"));
    let r = send(&app, put(Some("0000"), &cookie)).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    assert!(!t.paths.config.exists());
    let r = send(&app, put(Some(&csrf), &cookie)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["applied"], true);
    let stored = std::fs::read_to_string(&t.paths.config).unwrap();
    assert!(stored.contains("fixture-bm-api-key"));
}

#[tokio::test]
async fn the_live_stream_ends_with_its_session() {
    let t = TempLayout::new("auth-sse");
    let auth = auth();
    auth.ensure_setup_code();
    let (_tx, rx) = tokio::sync::watch::channel(false);
    let mut state = State::with_shutdown(
        t.paths.clone(),
        Arc::new(Recorder::default()),
        rx,
        Arc::clone(&auth),
    );
    state.heartbeat = std::time::Duration::from_millis(20);
    let app = router(state);
    let signed_in = create_admin(&app, &auth).await;
    let cookie = cookie_of(&signed_in);
    let res = app
        .clone()
        .oneshot(with_cookie(
            Request::get("/api/v1/status/stream")
                .body(Body::empty())
                .unwrap(),
            &cookie,
        ))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let mut body = res.into_body();
    assert!(body.frame().await.is_some(), "the first snapshot");
    assert!(body.frame().await.is_some(), "a heartbeat");

    let id = cookie.trim_start_matches("fsp_session=");
    auth.sessions.remove(id);
    let end = tokio::time::timeout(std::time::Duration::from_secs(2), body.frame())
        .await
        .expect("the stream ends within a heartbeat");
    assert!(end.is_none());
}

// The route policy (decision 53, #228): one table, deny by default.

use super::policy::{Access, ROUTES, RouterExt as _};

/// Every request an anonymous visitor may make, and nothing else: signing
/// in, the health check and the read-only dashboard.
const ANONYMOUS_ALLOWED: &[(&str, &str)] = &[
    ("GET", "/api/v1/health"),
    ("GET", "/api/v1/auth/session"),
    ("POST", "/api/v1/auth/setup"),
    ("POST", "/api/v1/auth/login"),
    ("POST", "/api/v1/auth/logout"),
    ("GET", "/api/v1/status"),
    ("GET", "/api/v1/status/stream"),
    ("GET", "/api/v1/stream"),
    ("GET", "/api/v1/services"),
    ("GET", "/api/v1/about"),
    ("GET", "/api/v1/layout/default"),
    ("GET", "/api/v1/layout/policy"),
    ("GET", "/api/v1/gps"),
    ("GET", "/api/v1/links"),
];

const METHODS: [&str; 7] = ["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"];

/// Every path the table names, plus some it doesn't.
fn probe_paths() -> Vec<&'static str> {
    let mut paths: Vec<&str> = ROUTES.iter().map(|r| r.path).collect();
    paths.extend([
        "/api",
        "/api/v1",
        "/api/v1/nope",
        "/api/v1/auth/nope",
        "/api/v1/config/nope",
    ]);
    paths.sort_unstable();
    paths.dedup();
    paths
}

fn request(method: &str, path: &str, cookie: Option<&str>) -> Request<Body> {
    let mut b = Request::builder()
        .method(method)
        .uri(path)
        .header(header::CONTENT_TYPE, "application/toml");
    if let Some(c) = cookie {
        b = b.header(header::COOKIE, c);
    }
    b.body(Body::empty()).unwrap()
}

/// The status, and whether the reply asks to sign in. Reads the body only
/// of a 401, so the endless live stream isn't waited for.
async fn probe(app: &Router, req: Request<Body>) -> (StatusCode, bool) {
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    if status != StatusCode::UNAUTHORIZED {
        return (status, false);
    }
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let body: Value = serde_json::from_slice(&bytes).unwrap_or_default();
    (status, body["login_required"] == true)
}

/// An app whose admin exists, and the admin's cookie and CSRF token.
async fn app_with_admin(t: &TempLayout) -> (Router, Arc<Auth>, String, String) {
    let auth = auth();
    auth.ensure_setup_code();
    let app = app_with(t, &auth);
    let signed_in = create_admin(&app, &auth).await;
    let cookie = cookie_of(&signed_in);
    let csrf = signed_in.body["csrf_token"].as_str().unwrap().to_owned();
    (app, auth, cookie, csrf)
}

#[test]
fn the_anonymous_rows_of_the_table_are_exactly_the_allowlist() {
    let mut open: Vec<(&str, &str)> = ROUTES
        .iter()
        .filter(|r| matches!(r.access, Access::Public | Access::Viewer))
        .map(|r| (r.method, r.path))
        .collect();
    // `/metrics` needs a session or an allowed address, never the anonymous
    // view (#299); `metrics::tests` covers it.
    let scrape: Vec<(&str, &str)> = ROUTES
        .iter()
        .filter(|r| r.access == Access::Scrape)
        .map(|r| (r.method, r.path))
        .collect();
    assert_eq!(scrape, [("GET", "/metrics")]);
    let mut allowed = ANONYMOUS_ALLOWED.to_vec();
    open.sort_unstable();
    allowed.sort_unstable();
    assert_eq!(open, allowed);
    for r in ROUTES {
        // The anonymous view only ever reads.
        if r.access == Access::Viewer {
            assert_eq!(r.method, "GET", "{}", r.path);
        }
        assert_eq!(
            ROUTES
                .iter()
                .filter(|o| o.path == r.path && o.method == r.method)
                .count(),
            1,
            "one row per route: {} {}",
            r.method,
            r.path
        );
    }
    // Even masked, the config is for signed-in people only.
    assert_eq!(
        super::policy::access(&axum::http::Method::GET, "/api/v1/config"),
        Access::SignedIn
    );
    assert_eq!(
        super::policy::access(&axum::http::Method::HEAD, "/api/v1/status"),
        Access::Viewer
    );
    assert_eq!(
        super::policy::access(&axum::http::Method::GET, "/api/v1/nope"),
        Access::SignedIn,
        "no row: sign in (deny by default)"
    );
}

#[test]
fn only_the_station_default_layout_needs_an_admin() {
    // What one account changes for everyone (#426); each new admin row is
    // a decision, so it's named here.
    let admin: Vec<(&str, &str)> = ROUTES
        .iter()
        .filter(|r| r.access == Access::Admin)
        .map(|r| (r.method, r.path))
        .collect();
    assert_eq!(
        admin,
        [
            ("PUT", "/api/v1/layout/default"),
            ("DELETE", "/api/v1/layout/default"),
            // Not a change, but it names a path in the config (#426 B6b).
            ("GET", "/api/v1/layout/default/source"),
        ]
    );
    for method in [axum::http::Method::PUT, axum::http::Method::DELETE] {
        assert_eq!(
            super::policy::access(&method, "/api/v1/layout/default"),
            Access::Admin
        );
    }
    // Reading it stays open to viewers.
    assert_eq!(
        super::policy::access(&axum::http::Method::GET, "/api/v1/layout/default"),
        Access::Viewer
    );
}

#[tokio::test]
async fn the_table_names_every_method_the_router_answers() {
    // Let every request through, so only the router decides: a method a
    // path doesn't route is 405, any other answer means it is routed.
    let t = TempLayout::new("policy-routes");
    // As `main` builds it, with the HTTPS status route.
    let addr: SocketAddr = "127.0.0.1:0".parse().unwrap();
    let tls = crate::tls::Https::new(
        crate::tls::Options::new(addr),
        Arc::new(crate::host::Allowlist::new(addr, "")),
    );
    let app = crate::app::router_with(
        State::new(t.paths.clone(), Arc::new(Recorder::default())),
        tls.router(),
    );
    for path in ROUTES.iter().map(|r| r.path) {
        for method in ["GET", "POST", "PUT", "DELETE", "PATCH"] {
            let listed = ROUTES.iter().any(|r| r.path == path && r.method == method);
            let res = app
                .clone()
                .oneshot(request(method, path, None))
                .await
                .unwrap();
            let routed = res.status() != StatusCode::METHOD_NOT_ALLOWED;
            assert_eq!(routed, listed, "{method} {path}: {}", res.status());
        }
    }
}

#[test]
#[should_panic(expected = "has no row in auth::policy::ROUTES")]
fn a_route_without_a_row_is_refused() {
    let _ =
        Router::<Arc<State>>::new().api_route("/api/v1/unlisted", axum::routing::get(|| async {}));
}

#[tokio::test]
async fn anonymous_requests_reach_only_the_allowlist() {
    let t = TempLayout::new("policy-anonymous");
    let (app, auth, _, _) = app_with_admin(&t).await;
    assert!(auth.anonymous_reads(), "on by default");
    for path in probe_paths() {
        for method in METHODS {
            let (status, login_required) = probe(&app, request(method, path, None)).await;
            let as_get = if method == "HEAD" { "GET" } else { method };
            let allowed = ANONYMOUS_ALLOWED.contains(&(as_get, path));
            if !allowed {
                assert_eq!(status, StatusCode::UNAUTHORIZED, "{method} {path}");
                // A reply to HEAD has no body.
                assert!(login_required || method == "HEAD", "{method} {path}");
            }
        }
    }
    // Every change needs a session, whatever the anonymous view.
    for r in ROUTES.iter().filter(|r| r.access != Access::Public) {
        if r.method != "GET" {
            let (status, _) = probe(&app, request(r.method, r.path, None)).await;
            assert_eq!(status, StatusCode::UNAUTHORIZED, "{} {}", r.method, r.path);
        }
    }
    // The dashboard's reads work.
    for path in ["/api/v1/status", "/api/v1/services", "/api/v1/about"] {
        let r = send(&app, Request::get(path).body(Body::empty()).unwrap()).await;
        assert_eq!(r.status, StatusCode::OK, "{path}");
    }
    let (status, _) = probe(&app, request("HEAD", "/api/v1/status", None)).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn a_service_restart_needs_a_session_and_its_csrf_token() {
    let t = TempLayout::new("policy-restart");
    let auth = auth();
    auth.ensure_setup_code();
    let rec = Arc::new(Recorder::default());
    let (_tx, rx) = tokio::sync::watch::channel(false);
    let app = router(State::with_shutdown(
        t.paths.clone(),
        rec.clone(),
        rx,
        Arc::clone(&auth),
    ));
    let signed_in = create_admin(&app, &auth).await;
    let cookie = cookie_of(&signed_in);
    let csrf = signed_in.body["csrf_token"].as_str().unwrap().to_owned();
    assert!(auth.anonymous_reads(), "the anonymous view is on");
    let path = "/api/v1/services/mmdvm-host/restart";
    let restart = |cookie: Option<&str>, csrf: Option<&str>, site: Option<&str>| {
        let mut b = Request::post(path);
        for (name, value) in [("cookie", cookie), ("x-csrf-token", csrf)] {
            if let Some(v) = value {
                b = b.header(name, v);
            }
        }
        if let Some(s) = site {
            b = b.header("sec-fetch-site", s);
        }
        b.body(Body::empty()).unwrap()
    };
    let r = send(&app, restart(None, None, None)).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    let r = send(&app, restart(Some(&cookie), None, None)).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    assert!(r.body["error"].as_str().unwrap().contains("CSRF"));
    let r = send(&app, restart(Some(&cookie), Some("0000"), None)).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let r = send(
        &app,
        restart(Some(&cookie), Some(&csrf), Some("cross-site")),
    )
    .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    assert!(rec.restarted.lock().unwrap().is_empty());
    let r = send(
        &app,
        restart(Some(&cookie), Some(&csrf), Some("same-origin")),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(*rec.restarted.lock().unwrap(), ["mmdvm-host"]);
}

/// A layout whose config is the example file.
fn with_example(tag: &str) -> TempLayout {
    let t = TempLayout::new(tag);
    std::fs::create_dir_all(t.paths.config.parent().unwrap()).unwrap();
    std::fs::write(&t.paths.config, EXAMPLE).unwrap();
    t
}

fn get(path: &str) -> Request<Body> {
    Request::get(path).body(Body::empty()).unwrap()
}

#[tokio::test]
async fn viewers_get_less_than_signed_in_users() {
    let t = with_example("policy-viewer-reads");
    let (app, _, cookie, _) = app_with_admin(&t).await;

    // The status, without the modem's device path.
    let viewer = send(&app, get("/api/v1/status")).await;
    let user = send(&app, with_cookie(get("/api/v1/status"), &cookie)).await;
    assert!(
        user.body["station"]["modem_port"].is_string(),
        "{}",
        user.body
    );
    assert!(
        viewer.body["station"].get("modem_port").is_none(),
        "{}",
        viewer.body
    );
    assert_eq!(
        viewer.body["station"]["dmr_id"],
        user.body["station"]["dmr_id"]
    );
    // The radio's id (#181) is the same for both.
    assert!(viewer.body["radio_id"].is_string(), "{}", viewer.body);
    assert_eq!(viewer.body["radio_id"], user.body["radio_id"]);

    // The About page: build facts alone.
    let viewer = send(&app, get("/api/v1/about")).await;
    let user = send(&app, with_cookie(get("/api/v1/about"), &cookie)).await;
    assert!(viewer.body.get("updates").is_none(), "{}", viewer.body);
    assert_eq!(viewer.body["build"], user.body["build"]);
    // The version, its commit and channel for scripts, to viewers too (#420).
    assert_eq!(viewer.body["version"], user.body["build"]["version"]);
    assert_eq!(viewer.body["channel"], "dev");
    assert!(user.body["updates"].is_object());

    // The config's status is for signed-in users.
    let r = send(&app, get("/api/v1/config/status")).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    let r = send(&app, with_cookie(get("/api/v1/config/status"), &cookie)).await;
    assert_eq!(r.body["valid"], true, "{}", r.body);
}

/// The HAT's ID EEPROM (#751): everyone gets the board, only signed-in
/// users its UUID, in the status and in the stream's snapshot.
#[tokio::test]
async fn the_hat_uuid_is_for_signed_in_users() {
    let t = with_example("policy-hat");
    let auth = auth();
    auth.ensure_setup_code();
    let (_tx, rx) = tokio::sync::watch::channel(false);
    let state = State::with_shutdown(
        t.paths.clone(),
        Arc::new(Recorder::default()),
        rx,
        Arc::clone(&auth),
    );
    state.feed.set_hat(Some(crate::hat::Hat {
        product: Some("SX1255 HAT rev A".into()),
        product_id: Some("0x1255".into()),
        product_ver: Some("0x0001".into()),
        vendor: Some("M17 Foundation".into()),
        uuid: Some("00000000-0000-4000-8000-000000001255".into()),
    }));
    let app = router(state);
    let cookie = cookie_of(&create_admin(&app, &auth).await);

    let user = send(&app, with_cookie(get("/api/v1/status"), &cookie)).await;
    assert_eq!(
        user.body["hat"]["uuid"], "00000000-0000-4000-8000-000000001255",
        "{}",
        user.body
    );
    let viewer = send(&app, get("/api/v1/status")).await;
    assert!(viewer.body["hat"].get("uuid").is_none(), "{}", viewer.body);
    let mut without = user.body["hat"].clone();
    without.as_object_mut().unwrap().remove("uuid");
    assert_eq!(viewer.body["hat"], without, "the rest is the same");

    let res = app.clone().oneshot(get("/api/v1/stream")).await.unwrap();
    let mut body = res.into_body();
    let snapshot = next_event(&mut body, "snapshot").await;
    assert_eq!(snapshot["status"]["hat"]["product"], "SX1255 HAT rev A");
    assert!(
        snapshot["status"]["hat"].get("uuid").is_none(),
        "{snapshot}"
    );
}

/// The host's addresses (#972, decision 145): signed-in users and the
/// hotspot's own kiosk get them; any other viewer, and a loopback request
/// that came through a proxy, doesn't, in the status and in the stream.
#[tokio::test]
async fn host_addresses_are_for_the_kiosk_and_signed_in_users() {
    let t = with_example("policy-addresses");
    let auth = auth();
    auth.ensure_setup_code();
    let (_tx, rx) = tokio::sync::watch::channel(false);
    let state = State::with_shutdown(
        t.paths.clone(),
        Arc::new(Recorder::default()),
        rx,
        Arc::clone(&auth),
    );
    state
        .feed
        .set_addresses(Some(vec![crate::host_addrs::Iface {
            name: "eth0".into(),
            ipv4: Some("192.168.1.20".parse().unwrap()),
            ipv6: Some("2600:1700:a1b2:10::20".parse().unwrap()),
        }]));
    let feed = Arc::clone(&state.feed);
    let app = router(state);
    let cookie = cookie_of(&create_admin(&app, &auth).await);
    let want = json!([{ "name": "eth0", "ipv4": "192.168.1.20", "ipv6": "2600:1700:a1b2:10::20" }]);

    let has = |body: &Value| body.get("addresses").cloned();
    let user = send(
        &app,
        from(
            "192.168.1.50:5000",
            with_cookie(get("/api/v1/status"), &cookie),
        ),
    )
    .await;
    assert_eq!(has(&user.body), Some(want.clone()), "a session");
    let kiosk = send(&app, from("127.0.0.1:5000", get("/api/v1/status"))).await;
    assert_eq!(has(&kiosk.body), Some(want.clone()), "the local kiosk");
    let lan = send(&app, from("192.168.1.50:5000", get("/api/v1/status"))).await;
    assert_eq!(lan.status, StatusCode::OK);
    assert_eq!(has(&lan.body), None, "a viewer on the LAN");
    assert_eq!(lan.body["host"], kiosk.body["host"], "the host name stays");
    let mut proxied = from("127.0.0.1:5000", get("/api/v1/status"));
    proxied
        .headers_mut()
        .insert("x-forwarded-for", HeaderValue::from_static("203.0.113.9"));
    let proxied = send(&app, proxied).await;
    assert_eq!(
        has(&proxied.body),
        None,
        "loopback through an untrusted proxy"
    );

    // The typed stream: its first snapshot, then the live `modem` event a
    // change of address sends (`Client::next`).
    let principals = [
        ("kiosk", "127.0.0.1:5000", true),
        ("LAN", "192.168.1.50:5000", false),
    ];
    let mut streams = Vec::new();
    for (who, peer, shown) in principals {
        let res = app
            .clone()
            .oneshot(from(peer, get("/api/v1/stream")))
            .await
            .unwrap();
        let mut body = res.into_body();
        let (id, snapshot) = next_frame(&mut body, "snapshot").await;
        assert_eq!(
            snapshot["status"].get("addresses").is_some(),
            shown,
            "{who}: {snapshot}"
        );
        streams.push((body, id.expect("the snapshot has an id")));
    }
    let renewed = crate::host_addrs::Iface {
        name: "eth0".into(),
        ipv4: Some("192.168.1.21".parse().unwrap()),
        ipv6: None,
    };
    feed.set_addresses(Some(vec![renewed]));
    let renewed = json!([{ "name": "eth0", "ipv4": "192.168.1.21" }]);
    for ((who, _, shown), (body, _)) in principals.iter().zip(&mut streams) {
        let modem = next_event(body, "modem").await;
        let want = shown.then(|| renewed.clone());
        assert_eq!(has(&modem), want, "{who}, live: {modem}");
    }

    // A reconnect with `Last-Event-ID` replays that `modem` event, gated the
    // same way.
    for ((who, peer, shown), (_, id)) in principals.iter().zip(&streams) {
        let mut req = from(peer, get("/api/v1/stream"));
        req.headers_mut()
            .insert("last-event-id", HeaderValue::from_str(id).unwrap());
        let res = app.clone().oneshot(req).await.unwrap();
        let mut body = res.into_body();
        let modem = next_event(&mut body, "modem").await;
        let want = shown.then(|| renewed.clone());
        assert_eq!(has(&modem), want, "{who}, replayed: {modem}");
    }

    // The status stream's first `status` event.
    for (who, peer, shown) in principals {
        let res = app
            .clone()
            .oneshot(from(peer, get("/api/v1/status/stream")))
            .await
            .unwrap();
        let mut body = res.into_body();
        let status = next_event(&mut body, "status").await;
        let want = shown.then(|| renewed.clone());
        assert_eq!(has(&status), want, "{who}, status stream: {status}");
    }
}

/// The station's lookup default (`[web] lookup`, #304) is in the status
/// for signed-in users and, while the anonymous view is on, for viewers;
/// with it off a viewer gets nothing (decision 53).
#[tokio::test]
async fn the_station_lookup_default_reaches_viewers_and_users() {
    let t = TempLayout::new("policy-lookup");
    std::fs::create_dir_all(t.paths.config.parent().expect("a config dir")).expect("mkdir");
    std::fs::write(
        &t.paths.config,
        format!("{EXAMPLE}\n[web]\nlookup = \"off\"\n"),
    )
    .expect("write the config");
    let (app, auth, cookie, _) = app_with_admin(&t).await;

    let viewer = send(&app, get("/api/v1/status")).await;
    let user = send(&app, with_cookie(get("/api/v1/status"), &cookie)).await;
    assert_eq!(viewer.body["station"]["lookup"], "off", "{}", viewer.body);
    assert_eq!(user.body["station"]["lookup"], "off", "{}", user.body);

    auth.set_anonymous_view(false);
    let viewer = send(&app, get("/api/v1/status")).await;
    assert_eq!(viewer.status, StatusCode::UNAUTHORIZED);
    assert!(viewer.body.get("station").is_none(), "{}", viewer.body);
    let user = send(&app, with_cookie(get("/api/v1/status"), &cookie)).await;
    assert_eq!(user.body["station"]["lookup"], "off", "{}", user.body);

    // The example config has none: QRZ.com.
    let t = with_example("policy-lookup-default");
    let (app, _, _, _) = app_with_admin(&t).await;
    let viewer = send(&app, get("/api/v1/status")).await;
    assert_eq!(viewer.body["station"]["lookup"], "qrz", "{}", viewer.body);
}

/// The data of the next SSE event of `event` type on `body`.
async fn next_event(body: &mut Body, event: &str) -> Value {
    next_frame(body, event).await.1
}

/// The id (if any) and data of the next SSE event of `event` type on `body`.
async fn next_frame(body: &mut Body, event: &str) -> (Option<String>, Value) {
    let want = format!("event: {event}\n");
    loop {
        let frame = tokio::time::timeout(std::time::Duration::from_secs(5), body.frame())
            .await
            .expect("an event in time")
            .expect("the stream goes on")
            .unwrap();
        let Ok(data) = frame.into_data() else {
            continue;
        };
        let text = String::from_utf8_lossy(&data).into_owned();
        if text.contains(&want) {
            let id = text
                .lines()
                .find_map(|l| l.strip_prefix("id: "))
                .map(str::to_owned);
            let line = text.lines().find(|l| l.starts_with("data: ")).unwrap();
            return (id, serde_json::from_str(&line["data: ".len()..]).unwrap());
        }
    }
}

#[tokio::test]
async fn the_typed_stream_tells_viewers_less() {
    let t = with_example("policy-typed-stream");
    let auth = auth_with_admin();
    let (_tx, rx) = tokio::sync::watch::channel(false);
    let mut state = State::with_shutdown(
        t.paths.clone(),
        Arc::new(Recorder::default()),
        rx,
        Arc::clone(&auth),
    );
    state.heartbeat = std::time::Duration::from_millis(20);
    let feed = Arc::clone(&state.feed);
    let app = router(state);

    // Logs are for signed-in users.
    let r = send(&app, get("/api/v1/stream?topics=log")).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    assert_eq!(r.body["login_required"], true);

    // A stale cookie is no session: its holder is a viewer like anyone.
    let res = app
        .clone()
        .oneshot(with_cookie(get("/api/v1/stream"), "fsp_session=0"))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let mut body = res.into_body();
    let snapshot = next_event(&mut body, "snapshot").await;
    assert!(snapshot.get("config").is_none(), "{snapshot}");
    assert!(snapshot["status"]["station"].get("modem_port").is_none());
    assert!(snapshot["status"]["station"]["dmr_id"].is_number());
    // The radio's id and name are no secret (#181): a viewer gets them too.
    let radio_id = feed.snapshot().radio_id.expect("an id");
    assert_eq!(snapshot["status"]["radio_id"], radio_id.as_str());
    assert_eq!(snapshot["history"]["radio_id"], radio_id.as_str());
    next_event(&mut body, "heartbeat").await;

    // A config status and an apply never reach a viewer; service states do.
    let hub = feed.hub();
    hub.config(json!({ "present": true, "valid": false, "errors": ["station.callsign"] }));
    hub.apply(&json!({ "applied": true }));
    hub.services(json!({ "run": [{ "name": "mmdvm-host", "state": "up" }] }));
    let service = next_event(&mut body, "service").await;
    assert_eq!(service["run"][0]["name"], "mmdvm-host");

    // Off: the viewer's stream ends within a heartbeat.
    auth.set_anonymous_view(false);
    let end = tokio::time::timeout(std::time::Duration::from_secs(2), body.frame())
        .await
        .expect("the stream ends within a heartbeat");
    assert!(end.is_none());
}

const STREAMS: [&str; 2] = ["/api/v1/stream", "/api/v1/status/stream"];

/// Open a live stream: its body, or `None` when every slot it may have is
/// taken.
async fn open_stream(app: &Router, req: Request<Body>) -> Option<Body> {
    let res = app.clone().oneshot(req).await.unwrap();
    if res.status() == StatusCode::OK {
        return Some(res.into_body());
    }
    assert_eq!(res.status(), StatusCode::SERVICE_UNAVAILABLE);
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(
        serde_json::from_slice::<Value>(&bytes).unwrap(),
        json!({ "error": "too many status stream subscribers" })
    );
    None
}

/// #565: viewers share 24 of the 32 slots, so signed-in users always find
/// one; the total stays 32, and every stream that ends gives its slot back.
#[tokio::test]
async fn viewers_leave_stream_slots_for_signed_in_users() {
    let t = TempLayout::new("stream-viewer-share");
    let (app, _, cookie, _) = app_with_admin(&t).await;
    let viewer = |n: usize| {
        let addr = format!("192.0.2.{}:5000", n + 1);
        open_stream(&app, from(&addr, get(STREAMS[n % 2])))
    };
    let user = |n: usize| {
        let req = with_cookie(get(STREAMS[n % 2]), &cookie);
        open_stream(&app, from("192.0.2.200:5000", req))
    };

    let mut viewers = Vec::new();
    for n in 0..24 {
        viewers.push(viewer(n).await.expect("a slot for a viewer"));
    }
    for n in 24..26 {
        assert!(viewer(n).await.is_none(), "viewer {n} is over the share");
    }
    let mut users = Vec::new();
    for n in 0..8 {
        users.push(user(n).await.expect("a slot for a signed-in user"));
    }
    for n in 0..2 {
        assert!(user(n).await.is_none(), "32 streams are open");
    }

    viewers.pop();
    users.push(user(0).await.expect("the viewer's slot is free again"));
    assert!(viewer(24).await.is_none(), "32 streams are open");
    users.pop();
    viewers.push(viewer(25).await.expect("the user's slot is free again"));
}

/// #565: one client address holds at most 4 viewer streams, IPv6 by its /64,
/// and clients without a known address share one allowance.
#[tokio::test]
async fn one_address_holds_a_few_viewer_streams() {
    let t = TempLayout::new("stream-viewer-address");
    let (app, _, cookie, _) = app_with_admin(&t).await;
    let request = |addr: Option<&str>, path: &str| match addr {
        Some(addr) => from(addr, get(path)),
        None => get(path),
    };
    let mut others = Vec::new();
    for [a, b] in [
        [Some("192.0.2.1:5000"), Some("192.0.2.1:5001")],
        [
            Some("[2001:db8:0:1::1]:5000"),
            Some("[2001:db8:0:1:f::2]:5000"),
        ],
        [None, None],
    ] {
        let mut open = Vec::new();
        for (addr, path) in [(a, 0), (b, 1), (a, 1), (b, 0)] {
            let stream = open_stream(&app, request(addr, STREAMS[path])).await;
            open.push(stream.expect("within the allowance"));
        }
        for path in STREAMS {
            let fifth = open_stream(&app, request(b, path)).await;
            assert!(fifth.is_none(), "{b:?} {path}");
        }
        // Signing in lifts the limit; a stream that ends makes room.
        let signed_in = with_cookie(request(b, STREAMS[0]), &cookie);
        assert!(open_stream(&app, signed_in).await.is_some(), "{b:?}");
        open.pop();
        let again = open_stream(&app, request(b, STREAMS[0])).await;
        open.push(again.expect("a slot is free again"));
        others.append(&mut open);
    }
}

/// The open health route (#420, decision 86): the build's full version and
/// commit only to a signed-in caller or while the anonymous view is on (the
/// About page shows the build to viewers then); the network otherwise gets
/// the bare Cargo.toml version, as before.
#[tokio::test]
async fn health_gives_the_full_version_only_to_those_who_see_the_build() {
    let t = TempLayout::new("policy-health-version");
    let (app, auth, cookie, _) = app_with_admin(&t).await;
    let bare = env!("CARGO_PKG_VERSION");
    let full = format!("{bare}-dev+unknown");

    auth.set_anonymous_view(false);
    let anonymous = send(&app, get("/api/v1/health")).await;
    assert_eq!(anonymous.status, StatusCode::OK);
    assert_eq!(anonymous.body["version"], bare);
    assert!(
        anonymous.body.get("revision").is_none(),
        "{}",
        anonymous.body
    );
    let user = send(&app, with_cookie(get("/api/v1/health"), &cookie)).await;
    assert_eq!(user.body["version"], full.as_str());
    assert_eq!(user.body["revision"], Value::Null);
    // /api/v1/about stays closed to them as before.
    assert_eq!(
        send(&app, get("/api/v1/about")).await.status,
        StatusCode::UNAUTHORIZED
    );

    auth.set_anonymous_view(true);
    let viewer = send(&app, get("/api/v1/health")).await;
    assert_eq!(viewer.body["version"], full.as_str());
    assert!(viewer.body.get("revision").is_some(), "{}", viewer.body);
}

#[tokio::test]
async fn the_security_settings_turn_the_anonymous_view_off_and_on() {
    let t = TempLayout::new("policy-settings");
    let (app, auth, cookie, csrf) = app_with_admin(&t).await;
    let put = |body: &str, csrf: Option<&str>| {
        let mut b = Request::put("/api/v1/auth/settings")
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::COOKIE, &cookie);
        if let Some(c) = csrf {
            b = b.header("x-csrf-token", c);
        }
        b.body(Body::from(body.to_owned())).unwrap()
    };
    let off = r#"{"anonymous_view": false}"#;

    // Signed in only, with the CSRF token for the change.
    let r = send(&app, get("/api/v1/auth/settings")).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    let r = send(&app, with_cookie(get("/api/v1/auth/settings"), &cookie)).await;
    assert_eq!(r.body, json!({ "anonymous_view": true }));
    assert_eq!(
        send(&app, put(off, None)).await.status,
        StatusCode::FORBIDDEN
    );

    // No config yet, a body that isn't the setting, a file that isn't TOML.
    let r = send(&app, put(off, Some(&csrf))).await;
    assert_eq!(r.status, StatusCode::CONFLICT, "{}", r.body);
    assert_eq!(r.body["applied"], false);
    for bad in [
        "",
        "{}",
        r#"{"anonymous_view": "no"}"#,
        r#"{"anonymous_view": true, "x": 1}"#,
    ] {
        let r = send(&app, put(bad, Some(&csrf))).await;
        assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
    }
    std::fs::create_dir_all(&t.paths.config).unwrap();
    let r = send(&app, put(off, Some(&csrf))).await;
    assert_eq!(
        r.status,
        StatusCode::INTERNAL_SERVER_ERROR,
        "unreadable: {}",
        r.body
    );
    std::fs::remove_dir(&t.paths.config).unwrap();
    std::fs::write(&t.paths.config, "[station\n").unwrap();
    let r = send(&app, put(off, Some(&csrf))).await;
    assert_eq!(r.status, StatusCode::CONFLICT, "{}", r.body);

    // Off: written in place, applied, effective at once. A key stored
    // under its old name (#841) is saved under the new one.
    let old_key = EXAMPLE.replacen("# default_link = \"FCS00120\"", "startup = \"FCS00120\"", 1);
    let commented = format!("# my hotspot\n{old_key}");
    std::fs::write(&t.paths.config, &commented).unwrap();
    let r = send(&app, put(off, Some(&csrf))).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["applied"], true);
    assert!(!auth.anonymous_reads());
    let file = std::fs::read_to_string(&t.paths.config).unwrap();
    assert!(file.starts_with("# my hotspot\n"), "{file}");
    assert!(file.contains("[auth]\nanonymous_view = false\n"), "{file}");
    assert!(file.contains("\ndefault_link = \"FCS00120\""), "{file}");
    assert_eq!(
        send(&app, get("/api/v1/status")).await.status,
        StatusCode::UNAUTHORIZED
    );
    let r = send(&app, with_cookie(get("/api/v1/auth/settings"), &cookie)).await;
    assert_eq!(r.body, json!({ "anonymous_view": false }));

    // And on again.
    let r = send(&app, put(r#"{"anonymous_view": true}"#, Some(&csrf))).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert!(auth.anonymous_reads());
    assert_eq!(
        send(&app, get("/api/v1/status")).await.status,
        StatusCode::OK
    );
}

#[tokio::test]
async fn a_failed_security_change_is_reported() {
    // A config the apply refuses (a station without a callsign): nothing
    // changes, and the answer says why.
    let t = TempLayout::new("policy-settings-invalid");
    let (app, auth, cookie, csrf) = app_with_admin(&t).await;
    std::fs::create_dir_all(t.paths.config.parent().unwrap()).unwrap();
    std::fs::write(&t.paths.config, "[station]\n").unwrap();
    let r = send(
        &app,
        Request::put("/api/v1/auth/settings")
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::COOKIE, &cookie)
            .header("x-csrf-token", &csrf)
            .body(Body::from(r#"{"anonymous_view": false}"#))
            .unwrap(),
    )
    .await;
    assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{}", r.body);
    assert_eq!(r.body["applied"], false);
    assert!(auth.anonymous_reads(), "unchanged");
}

#[tokio::test]
async fn turning_the_anonymous_view_off_gates_every_page() {
    let t = TempLayout::new("policy-off");
    let (app, auth, cookie, csrf) = app_with_admin(&t).await;

    // Off through the config, as Settings → Security does it.
    let off = format!("{EXAMPLE}\n[auth]\nanonymous_view = false\n");
    let r = send(
        &app,
        Request::put("/api/v1/config")
            .header(header::CONTENT_TYPE, "application/toml")
            .header(header::COOKIE, &cookie)
            .header("x-csrf-token", &csrf)
            .body(Body::from(off))
            .unwrap(),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert!(!auth.anonymous_reads());

    for path in probe_paths() {
        for method in METHODS {
            let as_get = if method == "HEAD" { "GET" } else { method };
            let public = ROUTES
                .iter()
                .any(|r| r.access == Access::Public && r.method == as_get && r.path == path);
            if !public {
                let (status, login_required) = probe(&app, request(method, path, None)).await;
                assert_eq!(status, StatusCode::UNAUTHORIZED, "{method} {path}");
                // A reply to HEAD has no body.
                assert!(login_required || method == "HEAD", "{method} {path}");
            }
        }
    }
    let r = send(&app, session_get(None)).await;
    assert_eq!(r.body["anonymous_view"], false);
    // Signed in, everything still works.
    let r = send(
        &app,
        with_cookie(
            Request::get("/api/v1/status").body(Body::empty()).unwrap(),
            &cookie,
        ),
    )
    .await;
    assert_eq!(r.status, StatusCode::OK);

    // A restart reads the setting from the file.
    let (_tx, rx) = tokio::sync::watch::channel(false);
    let fresh = auth_with_admin();
    let _ = State::with_shutdown(
        t.paths.clone(),
        Arc::new(Recorder::default()),
        rx,
        Arc::clone(&fresh),
    );
    assert!(!fresh.anonymous_reads());
}

/// An [`Auth`] whose admin exists.
fn auth_with_admin() -> Arc<Auth> {
    let auth = auth();
    auth.identities.create_admin("admin", PW).unwrap();
    auth
}

#[test]
fn the_setting_is_read_from_the_config_file_and_fails_closed() {
    let t = TempLayout::new("policy-file");
    assert!(crate::apply::anonymous_view(&t.paths), "no file: on");
    std::fs::create_dir_all(&t.paths.config).unwrap();
    assert!(!crate::apply::anonymous_view(&t.paths), "unreadable: off");

    let auth = auth_with_admin();
    assert!(auth.anonymous_reads());
    auth.set_anonymous_view(false);
    assert!(!auth.anonymous_reads());
    auth.set_anonymous_view(false);
    auth.set_anonymous_view(true);
    assert!(auth.anonymous_reads());
    // Before first-run setup the setup page is all there is (decision 41).
    let fresh = self::auth();
    assert!(!fresh.anonymous_reads());
}

#[tokio::test]
async fn an_anonymous_live_stream_ends_when_the_anonymous_view_goes_off() {
    let t = TempLayout::new("policy-sse");
    let auth = auth_with_admin();
    let (_tx, rx) = tokio::sync::watch::channel(false);
    let mut state = State::with_shutdown(
        t.paths.clone(),
        Arc::new(Recorder::default()),
        rx,
        Arc::clone(&auth),
    );
    state.heartbeat = std::time::Duration::from_millis(20);
    let app = router(state);
    let res = app
        .oneshot(
            Request::get("/api/v1/status/stream")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let mut body = res.into_body();
    assert!(body.frame().await.is_some(), "the first snapshot");
    assert!(body.frame().await.is_some(), "a heartbeat");
    auth.set_anonymous_view(false);
    let end = tokio::time::timeout(std::time::Duration::from_secs(2), body.frame())
        .await
        .expect("the stream ends within a heartbeat");
    assert!(end.is_none());
}

/// `under_voltage` (#443) in `GET /api/v1/health`: to loopback, a signed-in
/// user or anyone while the view is open, as the stream's `health` is; never
/// while it is unknown.
#[tokio::test]
async fn health_tells_under_voltage_to_who_sees_the_dashboard() {
    let t = TempLayout::new("auth-power");
    let auth = auth();
    auth.ensure_setup_code();
    let (_tx, rx) = tokio::sync::watch::channel(false);
    let state = State::with_shutdown(
        t.paths.clone(),
        Arc::new(Recorder::default()),
        rx,
        Arc::clone(&auth),
    );
    let feed = Arc::clone(&state.feed);
    let app = router(state);
    let cookie = cookie_of(&create_admin(&app, &auth).await);
    auth.set_anonymous_view(false);
    let health = |addr: &str, cookie: Option<&str>| {
        let req = Request::get("/api/v1/health")
            .body(Body::empty())
            .expect("a request");
        let req = from(addr, req);
        match cookie {
            Some(c) => with_cookie(req, c),
            None => req,
        }
    };
    let local = send(&app, health("127.0.0.1:4000", None)).await;
    assert!(local.body.get("under_voltage").is_none(), "{}", local.body);

    feed.hub().set_power(crate::power::Power::Seen);
    let local = send(&app, health("127.0.0.1:4000", None)).await;
    assert_eq!(local.body["under_voltage"], "seen");
    let user = send(&app, health("192.168.1.9:4000", Some(&cookie))).await;
    assert_eq!(user.body["under_voltage"], "seen");
    let remote = send(&app, health("192.168.1.9:4000", None)).await;
    assert!(
        remote.body.get("under_voltage").is_none(),
        "{}",
        remote.body
    );
    auth.set_anonymous_view(true);
    let viewer = send(&app, health("192.168.1.9:4000", None)).await;
    assert_eq!(viewer.body["under_voltage"], "seen");
    assert!(viewer.body.get("clock_synced").is_none(), "{}", viewer.body);

    // `clock_synced` (#442) goes to the same callers, with or without it.
    feed.hub().set_clock(crate::clock::Clock::Unsynced);
    let viewer = send(&app, health("192.168.1.9:4000", None)).await;
    assert_eq!(viewer.body["clock_synced"], false);
    assert_eq!(viewer.body["under_voltage"], "seen");
    auth.set_anonymous_view(false);
    let remote = send(&app, health("192.168.1.9:4000", None)).await;
    assert!(remote.body.get("clock_synced").is_none(), "{}", remote.body);
    assert!(
        remote.body.get("under_voltage").is_none(),
        "{}",
        remote.body
    );
    feed.hub().set_power(crate::power::Power::Unknown);
    feed.hub().set_clock(crate::clock::Clock::Synced);
    let user = send(&app, health("192.168.1.9:4000", Some(&cookie))).await;
    assert_eq!(user.body["clock_synced"], true);
    assert!(user.body.get("under_voltage").is_none(), "{}", user.body);
}

mod password;
