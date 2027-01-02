//! DMR IDs through the config API (#490, decision 97): a station ID that
//! isn't a 6- or 7-digit DMR ID is refused with its value and why, and the
//! config on disk is kept; a login ID in it gets a proposed fix, made only
//! once confirmed; kept values only warn and are never rewritten.

use std::sync::Arc;

use axum::body::Body;
use axum::http::Request;
use http_body_util::BodyExt as _;
use tower::ServiceExt as _;

use super::*;
use crate::apply::tests::{Recorder, TempLayout};

const PISTAR: &str = include_str!("../../../ferrospot-config/tests/fixtures/pistar-essid.toml");

/// The endpoints that check a config: apply, validate, preview.
const URIS: [(&str, &str); 3] = [
    ("PUT", "/api/v1/config"),
    ("POST", "/api/v1/config/validate"),
    ("POST", "/api/v1/config/preview"),
];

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
    for ((id, why), (method, uri)) in cases.iter().flat_map(|c| URIS.map(|u| (c, u))) {
        let (status, body) = call(&t, send(method, uri, &with_station(id))).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{uri}: {body}");
        assert_eq!(body["errors"][0]["path"], "station.dmr_id");
        let message = body["errors"][0]["message"].as_str().expect("a message");
        assert!(message.contains(why), "{message}");
    }
    assert_eq!(on_disk(&t), before);
}

#[tokio::test]
async fn a_login_id_as_station_id_is_offered_a_fix_and_cancel_keeps_the_config() {
    let before = with_station("1234567");
    let t = stored("dmrid-fix", &before);
    let want = json!({
        "field": "station.dmr_id",
        "old": 319_257_703,
        "station_id": 3_192_577,
        "essid": 3,
        "network": 0,
        "network_name": "BM",
    });
    for (method, uri) in URIS {
        let (status, body) = call(&t, send(method, uri, PISTAR)).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{uri}: {body}");
        assert_eq!(body["errors"][0]["path"], "station.dmr_id", "{uri}");
        assert_eq!(body["fix"], want, "{uri}");
    }
    // Cancelling sends nothing more: the config stays as it was.
    assert_eq!(on_disk(&t), before);
}

#[tokio::test]
async fn a_confirmed_fix_is_previewed_and_applied_keeping_comments() {
    let t = stored("dmrid-confirm", &with_station("1234567"));
    for (method, uri) in URIS.iter().rev() {
        let confirmed = format!("{uri}?fix=dmr_id");
        let (status, body) = call(&t, send(method, &confirmed, PISTAR)).await;
        assert_eq!(status, StatusCode::OK, "{uri}: {body}");
    }
    let text = on_disk(&t);
    assert!(
        text.contains("dmr_id = 3192577 # General ID from Pi-Star"),
        "{text}"
    );
    let config = ferrospot_config::load_toml(&text).expect("valid");
    // The network gets the suffix, not a second copy of the DMR ID (decision 112).
    assert_eq!(config.dmr.networks[0].essid, Some(3));
    assert_eq!(config.dmr.networks[0].id, None);
    assert_eq!(config.dmr.networks[0].login_id(3_192_577), 319_257_703);
    // DMRGateway logs in to BrandMeister with the ID the suffix makes.
    let ini =
        std::fs::read_to_string(t.paths.rendered_dir.join("DMRGateway.ini")).expect("rendered");
    let network = ini
        .split("\n[")
        .find(|s| s.starts_with("DMR Network 1]"))
        .expect("a BrandMeister section");
    assert!(network.lines().any(|l| l == "Id=319257703"), "{network}");
    let host =
        std::fs::read_to_string(t.paths.rendered_dir.join("MMDVM-Host.ini")).expect("rendered");
    assert!(host.lines().any(|l| l == "Id=3192577"), "{host}");
}

#[tokio::test]
async fn an_id_that_cant_be_split_gets_no_fix_even_when_asked() {
    let before = with_station("1234567");
    let t = stored("dmrid-unsplittable", &before);
    for id in ["12345601", "319257700"] {
        for (method, uri) in URIS {
            let confirmed = format!("{uri}?fix=dmr_id");
            let (status, body) = call(&t, send(method, &confirmed, &with_station(id))).await;
            assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{uri}: {body}");
            assert!(body.get("fix").is_none(), "{body}");
        }
    }
    assert_eq!(on_disk(&t), before);
}

#[tokio::test]
async fn a_network_with_another_suffix_gets_no_fix_and_both_are_named() {
    let before = with_station("1234567");
    let t = stored("dmrid-other-suffix", &before);
    let other = PISTAR.replace("pass_all_tg", "essid = 4\npass_all_tg");
    for (method, uri) in URIS {
        let confirmed = format!("{uri}?fix=dmr_id");
        let (status, body) = call(&t, send(method, &confirmed, &other)).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{uri}: {body}");
        assert!(body.get("fix").is_none(), "{body}");
        let message = body["errors"][0]["message"].as_str().expect("a message");
        assert!(
            message.contains("suffix 03")
                && message.contains("suffix 04 your BrandMeister network \"BM\" has (`essid = 4`)"),
            "{message}"
        );
    }
    assert_eq!(on_disk(&t), before);
}

#[tokio::test]
async fn a_network_with_another_login_id_gets_no_fix_and_keeps_it() {
    let before = with_station("1234567");
    let t = stored("dmrid-other-login", &before);
    let other = PISTAR.replace("pass_all_tg", "id = 319257704\npass_all_tg");
    for (method, uri) in URIS {
        let confirmed = format!("{uri}?fix=dmr_id");
        let (status, body) = call(&t, send(method, &confirmed, &other)).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{uri}: {body}");
        assert!(body.get("fix").is_none(), "{body}");
        let message = body["errors"][0]["message"].as_str().expect("a message");
        assert!(
            message.contains("Put 3192577 here")
                && message.contains("\"BM\" has `id = 319257704`")
                && !message.contains("essid"),
            "{message}"
        );
    }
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
