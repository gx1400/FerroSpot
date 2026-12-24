//! DMR IDs through the config API (#490, decision 97): a station ID that
//! isn't a 6- or 7-digit DMR ID is refused with its value and why, and the
//! config on disk is kept; kept values only warn and are never rewritten.

use std::sync::Arc;

use axum::body::Body;
use axum::http::Request;
use http_body_util::BodyExt as _;
use tower::ServiceExt as _;

use super::*;
use crate::apply::tests::{Recorder, TempLayout};

const PISTAR: &str = include_str!("../../../ferrospot-config/tests/fixtures/pistar-essid.toml");

fn app(t: &TempLayout) -> Router {
    router(State::new(t.paths.clone(), Arc::new(Recorder::default())))
}

fn send(method: &str, uri: &str, body: &str) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .header(header::CONTENT_TYPE, "application/toml")
        .body(Body::from(body.to_owned()))
        .expect("a request")
}

async fn call(t: &TempLayout, req: Request<Body>) -> (StatusCode, serde_json::Value) {
    let res = app(t).oneshot(req).await.expect("an answer");
    let status = res.status();
    let bytes = res.into_body().collect().await.expect("a body").to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or_default())
}

/// A layout whose config file is `text`, as an older image left it.
fn stored(name: &str, text: &str) -> TempLayout {
    let t = TempLayout::new(name);
    std::fs::create_dir_all(t.paths.config.parent().expect("a folder")).expect("mkdir");
    std::fs::write(&t.paths.config, text).expect("write config");
    t
}

fn on_disk(t: &TempLayout) -> String {
    std::fs::read_to_string(&t.paths.config).expect("a config file")
}

fn with_station(id: &str) -> String {
    PISTAR.replace("dmr_id = 319257703", &format!("dmr_id = {id}"))
}

#[tokio::test]
async fn a_station_id_that_isnt_a_dmr_id_is_refused_with_its_value_and_why() {
    let before = with_station("1234567");
    let t = stored("dmrid-refused", &before);
    // Pi-Star's General ID (a login ID) and suffix 00 never load; a 6-digit
    // repeater ID plus a suffix loads (it fits 24 bits) and is refused by the
    // apply's checks.
    let cases = [
        (
            "319257703",
            "Put 3192577 here, and the suffix 03 on your BrandMeister",
        ),
        ("319257700", "319257700 ends in 00"),
        ("12345601", "12345601 has 8 digits"),
    ];
    let uris = [
        ("PUT", "/api/v1/config"),
        ("POST", "/api/v1/config/validate"),
        ("POST", "/api/v1/config/preview"),
    ];
    for ((id, why), (method, uri)) in cases.iter().flat_map(|c| uris.map(|u| (c, u))) {
        let (status, body) = call(&t, send(method, uri, &with_station(id))).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{uri}: {body}");
        assert_eq!(body["errors"][0]["path"], "station.dmr_id");
        let message = body["errors"][0]["message"].as_str().expect("a message");
        assert!(message.contains(why), "{message}");
    }
    // The Pi-Star fixture as sent, comments and all, is refused too.
    let (status, _) = call(&t, send("PUT", "/api/v1/config", PISTAR)).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(on_disk(&t), before);
}

#[tokio::test]
async fn kept_login_ids_warn_and_are_saved_unchanged() {
    // A repeater ID with a suffix on BrandMeister, saved by an older image.
    let old = with_station("1234567").replace("pass_all_tg", "id = 31234501\npass_all_tg");
    let t = stored("dmrid-kept", &old);
    apply::reconcile(&t.paths, &Recorder::default())
        .expect("renders")
        .expect("a config");
    let status = Request::get("/api/v1/config/status").body(Body::empty());
    let (_, body) = call(&t, status.expect("a request")).await;
    assert_eq!(body["valid"], true, "{body}");
    assert_eq!(body["warnings"][0]["path"], "dmr.networks[0].id", "{body}");

    // Saving another change keeps it as it is.
    let edited = old.replace("color_code = 1", "color_code = 2");
    let (status, body) = call(&t, send("PUT", "/api/v1/config", &edited)).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(on_disk(&t).contains("id = 31234501\n"));

    // A new value is checked.
    let changed = edited.replace("id = 31234501", "id = 31234502");
    let (status, body) = call(&t, send("PUT", "/api/v1/config", &changed)).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert_eq!(body["errors"][0]["path"], "dmr.networks[0].id");

    // A valid login ID on another radio ID is saved as sent.
    let other = edited.replace("id = 31234501", "id = 312345699");
    let (status, body) = call(&t, send("PUT", "/api/v1/config", &other)).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(on_disk(&t).contains("id = 312345699\n"));
}
