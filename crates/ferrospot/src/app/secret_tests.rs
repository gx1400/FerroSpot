//! No API response carries a stored secret (decision 36), and secrets
//! survive a read-edit-write round trip through the API.
//!
//! A config with every kind of secret (DMR network passwords, a
//! `BrandMeister` API key, an external broker's password, a passphrase in a
//! network's `options`) is applied, then
//! every endpoint is called in the ways that could echo it: reads, a
//! round-trip of `GET /api/v1/config`, invalid documents, documents that
//! carry the secrets themselves, a broken file on disk. No body, log line on
//! the test's thread or rendered file may contain any of the fixture secrets.

use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::http::Request;
use http_body_util::BodyExt as _;
use tower::ServiceExt as _;

use super::*;
use crate::apply::preview::tests::FULL;
use crate::apply::tests::{Recorder, TempLayout};
use ferrospot_config::secrets::PLACEHOLDER;

const SECRETS: [&str; 5] = [
    "fixture-bm-api-key",
    "fixture-bm-password",
    "fixture-tgif-password",
    "fixture-mqtt-password",
    "fixture-options-pass",
];

/// The `BrandMeister` network's master in [`stored`].
const BM_MASTER: &str = "bm-master.brandmeister.example";

/// FULL with a `BrandMeister` API key (its API a closed local port), a
/// passphrase in the TGIF options and an external broker with a password.
fn stored() -> String {
    let text = FULL
        .replace(
            "options = \"TS2=31672\"",
            "options = \"TS2=31672;PASS=fixture-options-pass\"",
        )
        .replace(
            "\"bm-master.example.net\"\npassword = \"fixture-bm-password\"\n",
            &format!(
                "\"{BM_MASTER}\"\npassword = \"fixture-bm-password\"\napi_key = \"fixture-bm-api-key\"\n"
            ),
        )
        .replacen(
            "[dmr]\n",
            "[dmr]\nbrandmeister_api = \"http://127.0.0.1:9/v2\"\n",
            1,
        );
    format!(
        "{text}\n[mqtt]\nmode = \"external\"\nhost = \"broker.lan\"\nusername = \"hotspot\"\n\
         password = \"fixture-mqtt-password\"\n"
    )
}

/// [`stored`] with an API key that has a space in it.
fn bad_key() -> String {
    stored().replace("fixture-bm-api-key", "fixture-bm-api-key with a space")
}

fn applied(tag: &str) -> TempLayout {
    let t = TempLayout::new(tag);
    crate::apply::apply(&stored(), &t.paths, &Recorder::default()).unwrap();
    t
}

fn app_in(t: &TempLayout) -> Router {
    router(State::new(t.paths.clone(), Arc::new(Recorder::default())))
}

fn toml_req(method: Method, path: &str, body: impl Into<Body>) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(path)
        .header(header::CONTENT_TYPE, "application/toml")
        .body(body.into())
        .unwrap()
}

fn get(path: &str) -> Request<Body> {
    Request::get(path).body(Body::empty()).unwrap()
}

/// Status and body; an event stream is read up to its first event.
async fn call(app: Router, req: Request<Body>) -> (StatusCode, String) {
    let res = app.oneshot(req).await.unwrap();
    let status = res.status();
    let mut body = res.into_body();
    let mut out = Vec::new();
    let read = tokio::time::timeout(Duration::from_secs(5), async {
        while let Some(frame) = body.frame().await {
            if let Ok(data) = frame.unwrap().into_data() {
                out.extend_from_slice(&data);
                if out.starts_with(b"event: status\n") {
                    break;
                }
            }
        }
    });
    read.await
        .expect("the response neither ended nor sent an event");
    (status, String::from_utf8(out).unwrap())
}

fn assert_no_secret(what: &str, body: &str) {
    for secret in SECRETS {
        assert!(!body.contains(secret), "{what} returned {secret}: {body}");
    }
}

/// The config as `GET /api/v1/config` shows it.
async fn shown(t: &TempLayout) -> String {
    let (status, body) = call(app_in(t), get("/api/v1/config")).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    body
}

fn on_disk(t: &TempLayout) -> ferrospot_config::Config {
    ferrospot_config::load_toml(&std::fs::read_to_string(&t.paths.config).unwrap()).unwrap()
}

#[tokio::test]
async fn no_endpoint_returns_a_stored_secret() {
    super::security_tests::capture_logs();
    let t = applied("leak-all");
    let shown = shown(&t).await;
    assert!(
        shown.contains(&format!("password = \"{PLACEHOLDER}\"")),
        "{shown}"
    );
    // The API key reads as the same mask.
    assert!(
        shown.contains(&format!("api_key = \"{PLACEHOLDER}\"")),
        "{shown}"
    );
    let full = stored();
    let invalid = full.replace("\"N0CALL\"", "\"nocall\"");
    let moved = shown.replace(BM_MASTER, "elsewhere.example.net");
    let broken = format!("{full}\npassword = \"fixture-bm-password\n");
    // A key with a mistake: its error message must not quote it.
    let bad_key = bad_key();

    let mut requests: Vec<(String, Request<Body>)> = [
        ("health", get("/api/v1/health")),
        ("config", get("/api/v1/config")),
        ("schema", get("/api/v1/config/schema")),
        ("config status", get("/api/v1/config/status")),
        ("status", get("/api/v1/status")),
        ("status stream", get("/api/v1/status/stream")),
        ("services", get("/api/v1/services")),
        ("links", get("/api/v1/links")),
        ("system", get("/api/v1/system")),
        ("unknown API path", get("/api/v1/config/export")),
    ]
    .into_iter()
    .map(|(name, req)| (name.to_owned(), req))
    .collect();
    for (name, body) in [
        ("shown", shown.clone()),
        ("stored", full.clone()),
        ("invalid", invalid.clone()),
        ("moved", moved.clone()),
        ("broken", broken.clone()),
        ("bad key", bad_key.clone()),
    ] {
        for (endpoint, method, path) in [
            ("validate", Method::POST, "/api/v1/config/validate"),
            ("preview", Method::POST, preview::PATH),
        ] {
            requests.push((
                format!("{endpoint} of {name}"),
                toml_req(method, path, body.clone()),
            ));
        }
    }
    for (name, req) in requests {
        let (_, body) = call(app_in(&t), req).await;
        assert_no_secret(&name, &body);
    }
    // Writes, last: each leaves the stored secrets in place.
    for (name, body, want) in [
        ("put of shown", shown.clone(), StatusCode::OK),
        ("put of invalid", invalid, StatusCode::UNPROCESSABLE_ENTITY),
        ("put of moved", moved, StatusCode::UNPROCESSABLE_ENTITY),
        ("put of broken", broken, StatusCode::UNPROCESSABLE_ENTITY),
        ("put of bad key", bad_key, StatusCode::UNPROCESSABLE_ENTITY),
        ("put of stored", full.clone(), StatusCode::OK),
    ] {
        let (status, body) = call(app_in(&t), toml_req(Method::PUT, "/api/v1/config", body)).await;
        assert_eq!(status, want, "{name}: {body}");
        assert_no_secret(name, &body);
        assert_no_secret("config after a put", &self::shown(&t).await);
    }
    // A broken file on disk: neither the config nor its status quotes it.
    std::fs::write(&t.paths.config, format!("{full}\n[station")).unwrap();
    for path in ["/api/v1/config", "/api/v1/config/status", "/api/v1/status"] {
        let (_, body) = call(app_in(&t), get(path)).await;
        assert_no_secret(path, &body);
    }
    assert_no_secret("the log", &super::security_tests::take_logs());
}

/// The `BrandMeister` API key check in `GET /api/v1/links` (#508): a
/// signed-in client gets its status, an anonymous viewer doesn't, and
/// neither gets the key. The fixture's API is a closed local port, so the
/// check answers `unreachable`.
#[tokio::test]
async fn the_links_show_the_key_check_but_never_the_key() {
    super::security_tests::capture_logs();
    let t = applied("leak-links-key");
    let (state, signed_in) = with_an_admin(&t);
    let mut reports = state.bm_key.report.subscribe();
    crate::bm_api::start(&state);
    reports.wait_for(Option::is_some).await.unwrap();
    let app = router(state);
    for (who, req, want) in [
        ("signed in", signed_in, Some("unreachable")),
        ("a viewer", get("/api/v1/links"), None),
    ] {
        let (status, body) = call(app.clone(), req).await;
        assert_eq!(status, StatusCode::OK, "{who}: {body}");
        assert_no_secret(who, &body);
        let key = &targets(&body, "dmr")["api_key"];
        assert_eq!(key["status"].as_str(), want, "{who}: {body}");
    }
    assert_no_secret("the log", &super::security_tests::take_logs());
}

/// A state with an admin account and the anonymous view on (the default),
/// and a `GET /api/v1/links` with the admin's session.
fn with_an_admin(t: &TempLayout) -> (State, Request<Body>) {
    let auth = Arc::new(crate::auth::Auth::new(Box::new(
        crate::auth::LocalAccounts::in_memory(crate::auth::PasswordParams::TEST),
    )));
    let admin = auth
        .identities
        .create_admin("Admin", "correct horse battery")
        .unwrap();
    let (session, _) = auth.sessions.create(admin).unwrap();
    assert!(auth.anonymous_reads(), "the anonymous view is on");
    let state = State::with_shutdown(
        t.paths.clone(),
        Arc::new(Recorder::default()),
        tokio::sync::watch::channel(false).1,
        auth,
    );
    let signed_in = Request::get("/api/v1/links")
        .header(
            header::COOKIE,
            format!("{}={session}", crate::auth::http::SESSION_COOKIE),
        )
        .body(Body::empty())
        .unwrap();
    (state, signed_in)
}

/// The `targets` of `mode`'s provider in a `GET /api/v1/links` answer.
fn targets(body: &str, mode: &str) -> serde_json::Value {
    let list: serde_json::Value = serde_json::from_str(body).unwrap();
    let providers = list["providers"].as_array().unwrap();
    let p = providers.iter().find(|p| p["mode"] == mode).unwrap();
    p["capabilities"]["targets"].clone()
}

/// Your own M17 reflectors (#740) carry addresses, so only a signed-in
/// answer lists them; a viewer's says `"own": []` and holds no address
/// (decision 98), though the names stay in `reflectors`.
#[tokio::test]
async fn the_links_keep_your_own_addresses_from_viewers() {
    let config = format!(
        "{}\n[hostfiles.own]\nm17 = [\"M17-SEC 198.51.100.77 17000\"]\n",
        include_str!("../../../../examples/sx1255.toml")
    );
    let t = TempLayout::new("leak-links-own");
    crate::apply::apply(&config, &t.paths, &Recorder::default()).unwrap();
    let (state, signed_in) = with_an_admin(&t);
    let app = router(state);
    let mine = serde_json::json!([
        {"name": "M17-SEC", "address": "198.51.100.77", "replaces": false}
    ]);
    for (who, req, want) in [
        ("signed in", signed_in, mine),
        ("a viewer", get("/api/v1/links"), serde_json::json!([])),
    ] {
        let (status, body) = call(app.clone(), req).await;
        assert_eq!(status, StatusCode::OK, "{who}: {body}");
        let targets = targets(&body, "m17");
        assert_eq!(targets["own"], want, "{who}: {body}");
        assert!(
            targets["reflectors"]
                .as_array()
                .unwrap()
                .contains(&"M17-SEC".into()),
            "{who}: {body}"
        );
        if who == "a viewer" {
            assert!(!body.contains("198.51.100.77"), "{who}: {body}");
        }
    }
}

/// The typed event stream (`config` and `apply` events) after a good
/// apply and one refused for a bad key.
#[tokio::test]
async fn the_event_stream_carries_no_secret() {
    let t = applied("leak-stream");
    let app = app_in(&t);
    let res = app.clone().oneshot(get("/api/v1/stream")).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let mut body = res.into_body();
    let changed = stored().replace("\"N0CALL\"", "\"N0CALM\"");
    for (doc, want) in [
        (changed, StatusCode::OK),
        (bad_key(), StatusCode::UNPROCESSABLE_ENTITY),
    ] {
        let (status, _) = call(app.clone(), toml_req(Method::PUT, "/api/v1/config", doc)).await;
        assert_eq!(status, want);
    }
    let mut seen = Vec::new();
    while let Ok(Some(Ok(frame))) =
        tokio::time::timeout(Duration::from_millis(500), body.frame()).await
    {
        seen.extend_from_slice(&frame.into_data().unwrap_or_default());
    }
    let seen = String::from_utf8(seen).unwrap();
    assert_eq!(seen.matches("event: apply\n").count(), 2, "{seen}");
    assert_no_secret("the event stream", &seen);
}

#[tokio::test]
async fn get_edit_put_keeps_the_stored_secrets() {
    let t = applied("leak-roundtrip");
    let before = on_disk(&t);
    let ini_before = std::fs::read_to_string(t.paths.rendered_dir.join("DMRGateway.ini")).unwrap();
    let edited = shown(&t).await.replace("\"N0CALL\"", "\"N0CALM\"");

    // The preview sees only the callsign change.
    let (status, body) = call(
        app_in(&t),
        toml_req(Method::POST, preview::PATH, edited.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["changes"].as_array().unwrap().len(), 1, "{body}");
    assert_eq!(v["changes"][0]["path"], "station.callsign");

    let (status, body) = call(app_in(&t), toml_req(Method::PUT, "/api/v1/config", edited)).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let after = on_disk(&t);
    assert_eq!(after.station.callsign, "N0CALM");
    assert_eq!(after.dmr, before.dmr);
    assert_eq!(after.mqtt, before.mqtt);
    let ini = std::fs::read_to_string(t.paths.rendered_dir.join("DMRGateway.ini")).unwrap();
    for secret in [
        "fixture-bm-password",
        "fixture-tgif-password",
        "fixture-options-pass",
    ] {
        assert!(ini.contains(secret), "{secret} lost from the INI");
    }
    assert_ne!(ini, ini_before, "the callsign is in the INI too");
    // The API key is for the hotspot itself: in no rendered file.
    for file in std::fs::read_dir(&t.paths.rendered_dir).unwrap() {
        let text = std::fs::read_to_string(file.unwrap().path()).unwrap_or_default();
        assert!(!text.contains("fixture-bm-api-key"), "{text}");
    }
}

#[tokio::test]
async fn an_explicit_value_replaces_and_leaving_it_out_clears() {
    let t = applied("leak-change");
    let shown = shown(&t).await;
    let placeholder = format!("password = \"{PLACEHOLDER}\"\n");
    // A new BM password, the TGIF password and options passphrase left out.
    let edited = shown
        .replacen(&placeholder, "password = \"fixture-new-password\"\n", 1)
        .replacen(&placeholder, "", 1)
        .replace(";PASS=[hidden]", "");
    let (status, body) = call(app_in(&t), toml_req(Method::PUT, "/api/v1/config", edited)).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let after = on_disk(&t);
    assert_eq!(
        after.dmr.networks[0].password.as_deref(),
        Some("fixture-new-password")
    );
    assert_eq!(after.dmr.networks[1].password, None);
    assert_eq!(after.dmr.networks[1].options.as_deref(), Some("TS2=31672"));
    let ferrospot_config::model::Mqtt::External { password, .. } = after.mqtt else {
        panic!("broker mode changed")
    };
    assert_eq!(password.as_deref(), Some("fixture-mqtt-password"));
    // The new password isn't shown either.
    assert!(!self::shown(&t).await.contains("fixture-new-password"));
}

#[tokio::test]
async fn a_placeholder_with_nothing_stored_is_refused_with_its_location() {
    let t = applied("leak-nothing");
    let shown = shown(&t).await;
    let fresh = TempLayout::new("leak-fresh");
    let (status, body) = call(
        app_in(&fresh),
        toml_req(Method::PUT, "/api/v1/config", shown.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["errors"][0]["path"], "dmr.networks[0].api_key");
    assert_eq!(v["errors"][1]["path"], "dmr.networks[0].password");
    assert!(!fresh.paths.config.exists());

    // The preview locates it in the document.
    let (status, body) = call(
        app_in(&fresh),
        toml_req(Method::POST, preview::PATH, shown.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["errors"][0]["path"], "dmr.networks[0].api_key");
    assert!(v["errors"][0]["line"].is_number(), "{body}");
}
