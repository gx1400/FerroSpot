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
        "/api/v1/nope",
        "/api",
    ] {
        let r = send(&app, Request::get(path).body(Body::empty()).unwrap()).await;
        assert_eq!(r.status, StatusCode::UNAUTHORIZED, "{path}");
        assert_eq!(r.body["login_required"], true, "{path}");
    }
    let put = |csrf: Option<&str>, cookie: &str| {
        let mut b = Request::put("/api/v1/config")
            .header(header::CONTENT_TYPE, "application/toml")
            .header(header::COOKIE, cookie);
        if let Some(c) = csrf {
            b = b.header("x-csrf-token", c);
        }
        b.body(Body::from(EXAMPLE)).unwrap()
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
    let r = send(&app, put(Some(&csrf), &cookie)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["applied"], true);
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
    ("GET", "/api/v1/gps"),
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

    // The About page: build facts alone.
    let viewer = send(&app, get("/api/v1/about")).await;
    let user = send(&app, with_cookie(get("/api/v1/about"), &cookie)).await;
    assert!(viewer.body.get("updates").is_none(), "{}", viewer.body);
    assert_eq!(viewer.body["build"], user.body["build"]);
    assert!(user.body["updates"].is_object());

    // The config's status is for signed-in users.
    let r = send(&app, get("/api/v1/config/status")).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    let r = send(&app, with_cookie(get("/api/v1/config/status"), &cookie)).await;
    assert_eq!(r.body["valid"], true, "{}", r.body);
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
            let line = text.lines().find(|l| l.starts_with("data: ")).unwrap();
            return serde_json::from_str(&line["data: ".len()..]).unwrap();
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

    // Off: written in place, applied, effective at once.
    let commented = format!("# my hotspot\n{EXAMPLE}");
    std::fs::write(&t.paths.config, &commented).unwrap();
    let r = send(&app, put(off, Some(&csrf))).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    assert_eq!(r.body["applied"], true);
    assert!(!auth.anonymous_reads());
    let file = std::fs::read_to_string(&t.paths.config).unwrap();
    assert!(file.starts_with("# my hotspot\n"), "{file}");
    assert!(file.contains("[auth]\nanonymous_view = false\n"), "{file}");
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
}
