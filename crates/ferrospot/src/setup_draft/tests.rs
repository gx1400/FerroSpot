//! The setup draft: the checks on a body, its file, and the routes through
//! the router with a real session (the policy rows of #127 part B).

use std::os::unix::fs::PermissionsExt as _;
use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use tower::ServiceExt as _;

use super::*;
use crate::app::router;
use crate::app::security_tests::{capture_logs, take_logs};
use crate::apply::tests::{Recorder, TempLayout};
use crate::auth::{Auth, LocalAccounts, PasswordParams};

const SECRET: &str = "draft-test-secret";

fn draft() -> Value {
    json!({
        "version": 1,
        "step": "modem",
        "config": {
            // A draft may be an invalid config.
            "station": { "callsign": "N0CALLTOOLONG", "dmr_id": "not a number" },
            "dmr": { "networks": [
                // The BrandMeister API key is a secret too (decision 116).
                { "name": "BM", "password": SECRET, "api_key": SECRET },
                { "name": "TGIF", "password": "********" },
            ] },
        },
    })
}

fn err_of(v: Value) -> String {
    parse(v).expect_err("refused")
}

#[test]
fn a_draft_is_kept_as_json_without_its_secrets() {
    let d = parse(draft()).expect("a draft");
    assert_eq!(d.step, "modem");
    let text = serde_json::to_string(&d).expect("JSON");
    assert!(!text.contains(SECRET), "{text}");
    assert_eq!(
        serde_json::to_value(&d).expect("JSON")["config"]["dmr"]["networks"],
        json!([{ "name": "BM" }, { "name": "TGIF", "password": "********" }])
    );
    assert_eq!(
        serde_json::to_value(&d).expect("JSON")["config"]["station"]["callsign"],
        "N0CALLTOOLONG"
    );
    let empty = parse(json!({ "version": 1, "step": "a-1", "config": {} })).expect("a draft");
    assert!(empty.config.is_empty());
}

#[test]
fn other_versions_shapes_and_steps_are_refused() {
    assert!(err_of(json!({})).contains("needs \"version\": 1"));
    for v in [json!(2), json!("1"), json!(1.5), json!(null)] {
        let e = err_of(json!({ "version": v, "step": "station", "config": {} }));
        assert!(e.contains("is not supported"), "{v}: {e}");
    }
    let e = err_of(json!({ "version": 1, "step": "station", "config": {}, "token": "x" }));
    assert!(e.starts_with("Not a setup draft: unknown field"), "{e}");
    assert!(err_of(json!({ "version": 1, "step": "station" })).contains("missing field"));
    assert!(
        err_of(json!({ "version": 1, "step": "station", "config": [] }))
            .starts_with("Not a setup draft")
    );
    for bad in [
        "",
        "Station",
        "a b",
        "../x",
        "é",
        &"a".repeat(MAX_STEP_LEN + 1),
    ] {
        let e = err_of(json!({ "version": 1, "step": bad, "config": {} }));
        assert!(e.starts_with("step: \""), "{bad:?}: {e}");
    }
    assert!(parse(json!({ "version": 1, "step": "a".repeat(MAX_STEP_LEN), "config": {} })).is_ok());
}

#[test]
fn the_file_is_beside_the_config() {
    assert_eq!(
        file(Path::new("/config/ferrospot.toml")),
        PathBuf::from("/config/setup-draft.json")
    );
}

#[tokio::test]
async fn writes_are_atomic_and_private_and_damage_reads_as_none() {
    capture_logs();
    let t = TempLayout::new("setup-draft-store");
    let path = file(&t.paths.config);
    assert_eq!(read(&path).await, None, "nothing yet");
    remove(&path).await.expect("removing nothing is fine");

    let d = parse(draft()).expect("a draft");
    write(path.clone(), &d).await.expect("written");
    assert_eq!(read(&path).await, Some(d.clone()));
    let mode = std::fs::metadata(&path).expect("file").permissions().mode() & 0o777;
    assert_eq!(mode, 0o600);
    let on_disk = std::fs::read_to_string(&path).expect("file");
    assert!(!on_disk.contains(SECRET), "{on_disk}");
    // No temporary file is left beside it.
    let tmp = std::fs::read_dir(path.parent().expect("dir"))
        .expect("dir")
        .filter(|e| {
            e.as_ref()
                .is_ok_and(|e| e.file_name().to_string_lossy().contains(".tmp"))
        })
        .count();
    assert_eq!(tmp, 0);

    for text in [
        "{ not json",
        r#"{"version":2}"#,
        r#"{"version":1,"step":"X","config":{}}"#,
    ] {
        std::fs::write(&path, text).expect("written");
        assert_eq!(read(&path).await, None, "{text}");
        assert!(take_logs().contains("damaged"), "{text}");
    }
    remove(&path).await.expect("removed");
    assert!(!path.exists());

    // A directory where the file should be: unreadable, unwritable, and
    // not removed.
    std::fs::create_dir_all(path.join("x")).expect("dir");
    assert_eq!(read(&path).await, None);
    assert!(take_logs().contains("cannot read"));
    assert!(write(path.clone(), &d).await.is_err());
    assert!(remove(&path).await.is_err());
    assert!(path.is_dir());
}

// --- Through the router -------------------------------------------------------

struct Signed {
    app: Router,
    t: TempLayout,
    cookie: String,
    csrf: String,
}

async fn send(app: &Router, req: Request<Body>) -> (StatusCode, Value) {
    let res = app.clone().oneshot(req).await.expect("answered");
    let status = res.status();
    let bytes = res.into_body().collect().await.expect("body").to_bytes();
    let body = serde_json::from_slice(&bytes)
        .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into_owned()));
    (status, body)
}

/// An app whose admin is signed in.
async fn app(tag: &str) -> Signed {
    let t = TempLayout::new(tag);
    let auth = Arc::new(Auth::new(Box::new(LocalAccounts::in_memory(
        PasswordParams::TEST,
    ))));
    auth.ensure_setup_code();
    let (_tx, rx) = tokio::sync::watch::channel(false);
    let app = router(crate::app::State::with_shutdown(
        t.paths.clone(),
        Arc::new(Recorder::default()),
        rx,
        Arc::clone(&auth),
    ));
    let code = auth.current_setup_code().expect("a setup code");
    let setup =
        json!({ "setup_code": code, "username": "admin", "password": "correct horse battery" });
    let res = app
        .clone()
        .oneshot(
            Request::post("/api/v1/auth/setup")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(setup.to_string()))
                .expect("request"),
        )
        .await
        .expect("answered");
    assert_eq!(res.status(), StatusCode::CREATED);
    let cookie = res.headers()[header::SET_COOKIE]
        .to_str()
        .expect("text")
        .split(';')
        .next()
        .expect("a cookie")
        .to_owned();
    let bytes = res.into_body().collect().await.expect("body").to_bytes();
    let body: Value = serde_json::from_slice(&bytes).expect("JSON");
    let csrf = body["csrf_token"].as_str().expect("a token").to_owned();
    Signed {
        app,
        t,
        cookie,
        csrf,
    }
}

impl Signed {
    fn get(&self) -> Request<Body> {
        Request::get(PATH)
            .header(header::COOKIE, &self.cookie)
            .body(Body::empty())
            .expect("request")
    }

    fn write(&self, method: &str, body: &str) -> Request<Body> {
        Request::builder()
            .method(method)
            .uri(PATH)
            .header(header::COOKIE, &self.cookie)
            .header("x-csrf-token", &self.csrf)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_owned()))
            .expect("request")
    }
}

#[tokio::test]
async fn a_signed_in_user_saves_reads_and_clears_the_draft() {
    let s = app("setup-draft-routes").await;
    assert_eq!(send(&s.app, s.get()).await, (StatusCode::OK, Value::Null));

    let (status, _) = send(&s.app, s.write("PUT", &draft().to_string())).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, got) = send(&s.app, s.get()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(got["step"], "modem");
    assert_eq!(got["config"]["dmr"]["networks"][0], json!({ "name": "BM" }));
    let on_disk = std::fs::read_to_string(file(&s.t.paths.config)).expect("file");
    assert!(!on_disk.contains(SECRET));

    let (status, body) = send(&s.app, s.write("PUT", r#"{"version":1,"step":"x"}"#)).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(
        body["error"]
            .as_str()
            .expect("why")
            .contains("missing field")
    );
    let (status, _) = send(&s.app, s.write("PUT", "{ not json")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let untyped = Request::put(PATH)
        .header(header::COOKIE, &s.cookie)
        .header("x-csrf-token", &s.csrf)
        .body(Body::from(draft().to_string()))
        .expect("request");
    assert_eq!(
        send(&s.app, untyped).await.0,
        StatusCode::UNSUPPORTED_MEDIA_TYPE
    );
    let big = json!({ "version": 1, "step": "x", "config": { "pad": "a".repeat(BODY_LIMIT) } });
    let (status, _) = send(&s.app, s.write("PUT", &big.to_string())).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    // Refused writes leave the saved draft as it was.
    assert_eq!(send(&s.app, s.get()).await.1["step"], "modem");

    for _ in 0..2 {
        let (status, _) = send(&s.app, s.write("DELETE", "")).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
    }
    assert_eq!(send(&s.app, s.get()).await, (StatusCode::OK, Value::Null));
}

/// A secret where `drop_secrets` can't reach it (a table or list of the
/// wrong kind on its way, an `options` that isn't text) is refused, never
/// stored (decision 96).
#[tokio::test]
async fn a_draft_with_a_secret_out_of_reach_is_refused() {
    let s = app("setup-draft-shapes").await;
    let (status, _) = send(&s.app, s.write("PUT", &draft().to_string())).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let saved = std::fs::read_to_string(file(&s.t.paths.config)).expect("file");
    for (config, path) in [
        (
            json!({ "dmr": { "networks": { "bm": { "password": SECRET } } } }),
            "config.dmr.networks: must be a list.",
        ),
        (
            json!({ "dmr": { "networks": [[{ "password": SECRET }]] } }),
            "config.dmr.networks[0]: must be a table.",
        ),
        (
            json!({ "dmr": { "networks": [{ "options": [format!("PASS={SECRET}")] }] } }),
            "config.dmr.networks[0].options: must be text.",
        ),
        (
            json!({ "dmr": { "networks": [{ "options": { "PASS": SECRET } }] } }),
            "config.dmr.networks[0].options: must be text.",
        ),
        (
            json!({ "dmr": [{ "networks": [{ "password": SECRET }] }] }),
            "config.dmr: must be a table.",
        ),
        (
            json!({ "mqtt": [{ "mode": "external", "password": SECRET }] }),
            "config.mqtt: must be a table.",
        ),
        (
            json!({ "station": { "options": { "PASS": SECRET } } }),
            "config.station.options: must be text.",
        ),
    ] {
        let body = json!({ "version": 1, "step": "x", "config": config });
        let (status, got) = send(&s.app, s.write("PUT", &body.to_string())).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert_eq!(got["error"], path, "{body}");
        let on_disk = std::fs::read_to_string(file(&s.t.paths.config)).expect("file");
        assert!(!on_disk.contains(SECRET), "{body}: {on_disk}");
        assert_eq!(on_disk, saved, "{body}");
    }
}

#[tokio::test]
async fn a_draft_needs_a_session_and_writes_its_csrf_token() {
    let s = app("setup-draft-auth").await;
    for method in ["GET", "PUT", "DELETE"] {
        let req = Request::builder()
            .method(method)
            .uri(PATH)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(draft().to_string()))
            .expect("request");
        assert_eq!(
            send(&s.app, req).await.0,
            StatusCode::UNAUTHORIZED,
            "{method}"
        );
        let no_csrf = Request::builder()
            .method(method)
            .uri(PATH)
            .header(header::COOKIE, &s.cookie)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(draft().to_string()))
            .expect("request");
        let want = if method == "GET" {
            StatusCode::OK
        } else {
            StatusCode::FORBIDDEN
        };
        assert_eq!(send(&s.app, no_csrf).await.0, want, "{method}");
    }
    assert!(!file(&s.t.paths.config).exists());
}

#[tokio::test]
async fn a_draft_that_cannot_be_stored_says_where_to_look() {
    capture_logs();
    let s = app("setup-draft-fail").await;
    std::fs::create_dir_all(file(&s.t.paths.config).join("x")).expect("dir");
    let (status, body) = send(&s.app, s.write("PUT", &draft().to_string())).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert!(
        body["error"]
            .as_str()
            .expect("why")
            .contains("System → Logs")
    );
    let (status, body) = send(&s.app, s.write("DELETE", "")).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert!(
        body["error"]
            .as_str()
            .expect("why")
            .contains("System → Logs")
    );
    let logs = take_logs();
    assert!(logs.contains("cannot save the setup draft"), "{logs}");
    assert!(logs.contains("cannot remove the setup draft"), "{logs}");
    assert!(!logs.contains(SECRET));
}

// --- Dropped by an apply ------------------------------------------------------

use crate::apply::preview::tests::FULL;

/// A draft on disk, saved as the setup saves it.
async fn saved(t: &TempLayout) -> PathBuf {
    let path = file(&t.paths.config);
    std::fs::create_dir_all(path.parent().expect("dir")).expect("dir");
    write(path.clone(), &parse(draft()).expect("a draft"))
        .await
        .expect("written");
    path
}

#[tokio::test]
async fn any_successful_apply_drops_the_draft_and_no_other_does() {
    capture_logs();
    let t = TempLayout::new("setup-draft-apply");
    let path = saved(&t).await;
    let invalid = FULL.replacen("callsign = \"N0CALL\"", "callsign = \"N0CALLTOOLONG\"", 1);
    for refused in ["not = [valid", invalid.as_str()] {
        let e = crate::apply::apply(refused, &t.paths, &Recorder::default());
        assert!(e.is_err(), "{refused}");
        assert!(path.exists(), "a refused apply keeps the draft: {refused}");
    }
    crate::apply::apply(FULL, &t.paths, &Recorder::default()).expect("applied");
    assert!(!path.exists(), "an applied config drops the draft");
    // Unchanged, and with no draft to drop: still applied, nothing logged.
    crate::apply::apply(FULL, &t.paths, &Recorder::default()).expect("applied");
    let logs = take_logs();
    assert!(
        !logs.contains("cannot remove the draft after an apply"),
        "{logs}"
    );

    // An apply that fails writing (here: the config file is a directory)
    // keeps the draft too.
    let t = TempLayout::new("setup-draft-apply-fails");
    let path = saved(&t).await;
    std::fs::create_dir_all(&t.paths.config).expect("dir");
    assert!(crate::apply::apply(FULL, &t.paths, &Recorder::default()).is_err());
    assert!(path.exists(), "a failed apply keeps the draft");
}

/// The draft can't be removed: the apply still succeeds, and says so in the
/// log.
#[test]
fn a_draft_that_cannot_be_dropped_after_an_apply_is_logged() {
    capture_logs();
    let t = TempLayout::new("setup-draft-apply-stuck");
    let path = file(&t.paths.config);
    std::fs::create_dir_all(path.join("x")).expect("dir");
    crate::apply::apply(FULL, &t.paths, &Recorder::default()).expect("still applied");
    assert!(path.is_dir());
    let logs = take_logs();
    assert!(
        logs.contains("WARN") && logs.contains("cannot remove the draft after an apply"),
        "{logs}"
    );
}

/// A save under way while a config is applied: the apply drops the draft
/// after the save has written it, so none is left behind.
#[test]
fn an_apply_drops_a_draft_whose_save_was_under_way() {
    let t = TempLayout::new("setup-draft-race");
    let path = file(&t.paths.config);
    // A save under way: it holds the lock until its file is written.
    let saving = changing();
    let paths = t.paths.clone();
    let applying = std::thread::spawn(move || {
        crate::apply::apply(FULL, &paths, &Recorder::default()).map(|_| ())
    });
    // Time for an apply that didn't wait for the save to end entirely.
    let until = std::time::Instant::now() + std::time::Duration::from_millis(300);
    while !applying.is_finished() && std::time::Instant::now() < until {
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    std::fs::create_dir_all(path.parent().expect("dir")).expect("dir");
    let text = serde_json::to_vec(&parse(draft()).expect("a draft")).expect("JSON");
    crate::apply::write_private(&path, &text).expect("written");
    drop(saving);
    applying.join().expect("no panic").expect("applied");
    assert!(t.paths.config.exists(), "the config was applied");
    assert!(!path.exists(), "the draft saved meanwhile is dropped");
}

/// Through the router: `PUT /api/v1/config` (Settings, or any client) drops
/// the draft once it is applied; one refused keeps it.
#[tokio::test]
async fn a_config_applied_from_settings_drops_the_draft() {
    let s = app("setup-draft-settings").await;
    let (status, _) = send(&s.app, s.write("PUT", &draft().to_string())).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let put = |body: String| {
        Request::put("/api/v1/config")
            .header(header::COOKIE, &s.cookie)
            .header("x-csrf-token", &s.csrf)
            .header(header::CONTENT_TYPE, "application/toml")
            .body(Body::from(body))
            .expect("request")
    };
    let invalid = FULL.replacen("callsign = \"N0CALL\"", "callsign = \"N0CALLTOOLONG\"", 1);
    let (status, body) = send(&s.app, put(invalid)).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert_eq!(send(&s.app, s.get()).await.1["step"], "modem", "kept");

    let (status, body) = send(&s.app, put(FULL.to_owned())).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["applied"], true);
    assert_eq!(send(&s.app, s.get()).await, (StatusCode::OK, Value::Null));
}
