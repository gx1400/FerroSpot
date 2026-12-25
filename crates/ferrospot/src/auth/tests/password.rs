//! `POST /api/v1/auth/password` (#701): change your own password.

use std::os::unix::fs::PermissionsExt as _;

use super::*;

const NEW: &str = "new horse battery staple";
const WRONG: &str = "wrong password!";

fn admin() -> Identity {
    Identity {
        username: "admin".into(),
        role: Role::Admin,
        source: "local",
    }
}

fn post(cookie: &str, csrf: &str, body: &Value) -> Request<Body> {
    let mut req = with_cookie(json_req("/api/v1/auth/password", body), cookie);
    req.headers_mut()
        .insert("x-csrf-token", HeaderValue::from_str(csrf).unwrap());
    req
}

fn change(cookie: &str, csrf: &str, current: &str, new: &str) -> Request<Body> {
    let body = json!({ "current_password": current, "new_password": new });
    post(cookie, csrf, &body)
}

/// A session made directly: its cookie and CSRF token.
fn session(auth: &Auth) -> (String, String) {
    let (id, s) = auth.sessions.create(admin()).unwrap();
    (format!("fsp_session={id}"), s.csrf_token)
}

async fn login(app: &Router, password: &str) -> Reply {
    let body = json!({ "username": "admin", "password": password });
    send(app, json_req("/api/v1/auth/login", &body)).await
}

async fn signed_in(app: &Router, cookie: &str) -> bool {
    send(app, session_get(Some(cookie))).await.body["authenticated"] == true
}

#[tokio::test]
async fn a_change_ends_every_other_session_and_gives_this_browser_a_new_one() {
    let t = TempLayout::new("pw-change");
    let (app, _auth, cookie, csrf) = app_with_admin(&t).await;
    let other = cookie_of(&login(&app, PW).await);

    let r = send(&app, change(&cookie, &csrf, PW, NEW)).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    let set = r.headers[header::SET_COOKIE].to_str().unwrap();
    assert!(
        set.ends_with("; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000"),
        "{set}"
    );
    let new_cookie = cookie_of(&r);
    assert_ne!(new_cookie, cookie, "a new session ID");
    assert!(!signed_in(&app, &cookie).await, "the old ID is dead");
    assert!(!signed_in(&app, &other).await, "the other browser is out");
    let s = send(&app, session_get(Some(&new_cookie))).await;
    assert_eq!(s.body["user"]["username"], "admin");
    let new_csrf = s.body["csrf_token"].as_str().unwrap().to_owned();
    assert_ne!(new_csrf, csrf, "a new CSRF token");

    assert_eq!(login(&app, PW).await.status, StatusCode::UNAUTHORIZED);
    assert_eq!(login(&app, NEW).await.status, StatusCode::OK);
    // The old cookie and token do nothing; the new pair works straight away.
    let r = send(&app, change(&cookie, &csrf, NEW, PW)).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    let r = send(&app, change(&new_cookie, &new_csrf, NEW, PW)).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    assert_eq!(login(&app, PW).await.status, StatusCode::OK);
}

#[tokio::test]
async fn a_wrong_current_password_is_a_403_and_counts_as_a_failed_sign_in() {
    let t = TempLayout::new("pw-wrong");
    let (auth, hashes) = counting_auth();
    let app = app_with(&t, &auth);
    let (cookie, csrf) = session(&auth);
    let hash_count = || hashes.load(std::sync::atomic::Ordering::SeqCst);

    let r = send(&app, change(&cookie, &csrf, WRONG, NEW)).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    assert_eq!(
        r.body,
        json!({ "error": "That isn't your current password.", "wrong_password": true })
    );
    assert!(r.headers.get(header::SET_COOKIE).is_none());
    assert!(signed_in(&app, &cookie).await, "still signed in");
    assert_eq!(hash_count(), 1);
    // Too long to be a password: refused without a hash or a count.
    let r = send(&app, change(&cookie, &csrf, &"x".repeat(257), NEW)).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    assert_eq!(r.body["wrong_password"], true);
    assert_eq!(hash_count(), 1);

    // The address's ten tries are the sign-in's ten.
    for i in 1..MAX_FAILS_PER_ADDRESS {
        let r = send(&app, change(&cookie, &csrf, WRONG, NEW)).await;
        assert_eq!(r.status, StatusCode::FORBIDDEN, "{i}");
    }
    let r = send(&app, change(&cookie, &csrf, PW, NEW)).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "even when right");
    let wait: u64 = r.headers[header::RETRY_AFTER]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!((1..=900).contains(&wait), "{wait}");
    assert_eq!(login(&app, PW).await.status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(hash_count(), MAX_FAILS_PER_ADDRESS);
    assert!(signed_in(&app, &cookie).await);

    // And the other way round: failed sign-ins from another address use up
    // the account's twenty, which the change shares.
    let elsewhere = |req| from("203.0.113.9:5000", req);
    let wrong = json!({ "username": "admin", "password": WRONG });
    for _ in 0..MAX_FAILS_PER_ACCOUNT - MAX_FAILS_PER_ADDRESS {
        let r = send(&app, elsewhere(json_req("/api/v1/auth/login", &wrong))).await;
        assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    }
    let from_a_third = from("198.51.100.7:5000", change(&cookie, &csrf, PW, NEW));
    let r = send(&app, from_a_third).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        auth.by_address.keys(),
        2,
        "the third address got its try back"
    );
    assert!(auth.identities.verify_password("admin", PW).is_some());
}

#[tokio::test]
async fn a_broken_rule_or_a_busy_server_is_refused_before_the_hash() {
    let t = TempLayout::new("pw-rules");
    let (auth, hashes) = counting_auth();
    let app = app_with(&t, &auth);
    let (cookie, csrf) = session(&auth);

    let long = "é".repeat(129);
    for (new, message) in [
        ("short", "The password must be at least 12 characters long."),
        (&*long, "The password must be at most 256 bytes long."),
        (
            "a tab\tin the password",
            "The password must not contain control characters.",
        ),
    ] {
        let r = send(&app, change(&cookie, &csrf, PW, new)).await;
        assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{message}");
        assert_eq!(r.body["error"], message);
    }
    for body in [
        json!({ "current_password": PW }),
        json!({ "current_password": PW, "new_password": NEW, "username": "x" }),
    ] {
        let r = send(&app, post(&cookie, &csrf, &body)).await;
        assert_eq!(r.status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    }

    let queue = Arc::clone(&auth.hash_queue);
    let full = queue
        .try_acquire_many_owned(u32::try_from(MAX_HASH_QUEUE).unwrap())
        .unwrap();
    let r = send(&app, change(&cookie, &csrf, PW, NEW)).await;
    assert_eq!(r.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(r.headers[header::RETRY_AFTER], "5");
    drop(full);

    assert_eq!(hashes.load(std::sync::atomic::Ordering::SeqCst), 0);
    assert_eq!(auth.by_address.keys() + auth.by_account.keys(), 0);
    assert!(signed_in(&app, &cookie).await);
}

#[tokio::test]
async fn it_needs_a_live_session_and_its_csrf_token() {
    let t = TempLayout::new("pw-session");
    let (app, auth, cookie, csrf) = app_with_admin(&t).await;
    let body = json!({ "current_password": PW, "new_password": NEW });

    let r = send(&app, json_req("/api/v1/auth/password", &body)).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    assert_eq!(r.body["login_required"], true);

    let no_token = with_cookie(json_req("/api/v1/auth/password", &body), &cookie);
    let r = send(&app, no_token).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    assert!(
        r.body["wrong_password"].is_null(),
        "not the wrong-password 403"
    );
    let r = send(&app, change(&cookie, "0".repeat(64).as_str(), PW, NEW)).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);

    // A session that ended (expired, signed out elsewhere) is a 401, as on
    // every route: the web app shows the sign-in page for it.
    auth.sessions
        .remove(cookie.trim_start_matches("fsp_session="));
    let r = send(&app, change(&cookie, &csrf, PW, NEW)).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    assert_eq!(r.body["login_required"], true);
    assert!(auth.identities.verify_password("admin", PW).is_some());

    // The handler itself refuses a request without a session.
    let (_tx, rx) = tokio::sync::watch::channel(false);
    let recorder = Arc::new(Recorder::default());
    let open = router(State::with_shutdown(
        t.paths.clone(),
        recorder,
        rx,
        Auth::for_tests(),
    ));
    let r = send(&open, json_req("/api/v1/auth/password", &body)).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn the_account_file_is_replaced_whole_and_stays_private() {
    let t = TempLayout::new("pw-file");
    let path = t.root.join("acct/accounts.json");
    let store = LocalAccounts::open(&path, PasswordParams::TEST).unwrap();
    let auth = Arc::new(Auth::new(Box::new(store)));
    auth.ensure_setup_code();
    let app = app_with(&t, &auth);
    let first = create_admin(&app, &auth).await;
    let csrf = first.body["csrf_token"].as_str().unwrap();
    let before = std::fs::read_to_string(&path).unwrap();

    let r = send(&app, change(&cookie_of(&first), csrf, PW, NEW)).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    let cookie = cookie_of(&r);
    let after = std::fs::read_to_string(&path).unwrap();
    assert_ne!(after, before);
    assert!(
        after.contains("$argon2id$") && !after.contains(NEW),
        "{after}"
    );
    let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o600);
    let dir = std::fs::read_dir(path.parent().unwrap()).unwrap();
    assert_eq!(dir.count(), 1, "no temporary file left behind");
    let reread = LocalAccounts::open(&path, PasswordParams::TEST).unwrap();
    assert!(reread.verify_password("admin", NEW).is_some());
    assert!(reread.verify_password("admin", PW).is_none());

    // A file that can't be replaced: a 500, and nothing has changed.
    std::fs::remove_file(&path).unwrap();
    std::fs::create_dir_all(path.join("x")).unwrap();
    let s = send(&app, session_get(Some(&cookie))).await;
    let csrf = s.body["csrf_token"].as_str().unwrap();
    let r = send(&app, change(&cookie, csrf, NEW, PW)).await;
    assert_eq!(r.status, StatusCode::INTERNAL_SERVER_ERROR);
    assert!(signed_in(&app, &cookie).await);
    assert!(auth.identities.verify_password("admin", NEW).is_some());
    assert!(auth.identities.verify_password("admin", PW).is_none());
}

/// The client goes away while the hash runs: the change still finishes as a
/// whole, so the old sessions don't outlive the old password.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_change_dropped_mid_hash_still_ends_the_sessions() {
    let t = TempLayout::new("pw-dropped");
    let (auth, gate) = gated_auth(true);
    let app = app_with(&t, &auth);
    let (cookie, csrf) = session(&auth);
    let (other, _) = session(&auth);
    let live = |c: &str| auth.sessions.is_live(c.trim_start_matches("fsp_session="));

    let sent = spawn_send(&app, change(&cookie, &csrf, PW, NEW));
    until("the hash", || gate.get().0 == 1).await;
    sent.abort();
    assert!(sent.await.unwrap_err().is_cancelled());
    assert!(live(&cookie) && live(&other), "nothing changed yet");
    gate.pass();
    until("the sessions to end", || !live(&cookie) && !live(&other)).await;
    gate.open();
    assert!(auth.identities.verify_password("admin", NEW).is_some());
    assert_eq!(auth.sessions.len(), 1, "the new session nobody received");
}

/// A sign-in whose password check began before a change finished gets no
/// session: it may have passed with the old password.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sign_in_checked_before_a_change_gets_no_session() {
    let t = TempLayout::new("pw-race");
    let (auth, gate) = gated_auth(true);
    let app = app_with(&t, &auth);
    let sent = {
        let app = app.clone();
        tokio::spawn(async move { login(&app, PW).await })
    };
    until("the hash", || gate.get().0 == 1).await;
    auth.sessions.replace_user(admin()).unwrap();
    gate.pass();
    let r = sent.await.unwrap();
    assert_eq!(r.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(r.headers[header::RETRY_AFTER], "5");
    assert!(r.headers.get(header::SET_COOKIE).is_none());
    assert_eq!(auth.sessions.len(), 1, "only the change's own session");
    gate.open();
    assert_eq!(login(&app, PW).await.status, StatusCode::OK, "the retry");
}

#[test]
fn a_change_logs_who_and_from_where_and_never_a_password() {
    crate::app::security_tests::capture_logs();
    let auth = auth_with_admin();
    assert!(
        auth.change_password(admin(), WRONG, NEW, "192.0.2.1")
            .unwrap()
            .is_none()
    );
    auth.by_address.reserve("192.0.2.1").unwrap();
    auth.by_account.reserve("admin").unwrap();
    let changed = auth.change_password(admin(), PW, NEW, "192.0.2.1");
    assert!(changed.unwrap().is_some());
    assert_eq!(auth.by_address.keys() + auth.by_account.keys(), 0);
    let logs = crate::app::security_tests::take_logs();
    assert!(
        logs.contains("password changed, other sessions ended")
            && logs.contains("username=admin")
            && logs.contains("client=192.0.2.1"),
        "{logs}"
    );
    for secret in [PW, NEW, WRONG, "argon2"] {
        assert!(!logs.contains(secret), "{logs}");
    }

    let ids = &auth.identities;
    assert!(!ids.change_password("nobody", NEW, PW).unwrap());
    assert!(matches!(
        ids.change_password("admin", NEW, "short"),
        Err(AuthError::Invalid(_))
    ));
    assert!(
        ids.change_password("ADMIN", NEW, PW).unwrap(),
        "as at sign-in"
    );
    assert!(!Racing.change_password("a", "b", "c").unwrap());
}
