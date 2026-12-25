//! `POST /api/v1/config/preview` (#40, FR-7): what applying a candidate
//! config would change and which services it would restart, without applying
//! it, and which modes those restarts would interrupt right now (`busy`,
//! #179). Behind the same guards as `PUT /api/v1/config` (`Host`,
//! `Origin`/`Sec-Fetch-Site`, `Content-Type: application/toml`, 128 KiB).
//!
//! Exposes nothing `GET /api/v1/config` doesn't already: current non-secret
//! values may appear in `old`, secret ones never do (only `secret: true`).
//! Secret placeholders (`"********"`, `[hidden]`) keep the stored values, as
//! in the apply (decision 36).
//! Logs nothing from the request body.

use std::sync::Arc;

use axum::Json;
use axum::body::Bytes;
use axum::extract::{RawQuery, State as AxState};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde_json::json;

use super::State;
use crate::apply::preview::{self, Preview, PreviewError};

pub(super) const PATH: &str = "/api/v1/config/preview";

pub(super) async fn config_preview(
    AxState(state): AxState<Arc<State>>,
    RawQuery(query): RawQuery,
    body: Bytes,
) -> Response {
    if std::str::from_utf8(&body).is_err() {
        return (StatusCode::BAD_REQUEST, "body must be UTF-8 TOML").into_response();
    }
    // `?fix=dmr_id` previews the DMR ID fix a refused answer offered (#490).
    let body = super::confirmed_fix(query.as_deref(), body);
    let sent = body.clone();
    // Read the files as no apply is half-way through writing them.
    let _guard = state.apply_lock.lock().await;
    let st = Arc::clone(&state);
    let result = tokio::task::spawn_blocking(move || {
        let text = std::str::from_utf8(&body).unwrap_or_default();
        preview::preview(text, &st.paths)
    })
    .await;
    let response = respond(result, |restarts| {
        crate::apply::idle::affected(state.feed.busy_modes(state.idle.hang), restarts)
    });
    super::with_fix_proposal(response, &sent).await
}

/// The answer for a finished preview task; a panic in it (`Err`) is a 500.
/// `busy` names the modes the restarts would interrupt now.
fn respond(
    result: Result<Result<Preview, PreviewError>, tokio::task::JoinError>,
    busy: impl FnOnce(&[&str]) -> Vec<String>,
) -> Response {
    match result {
        Ok(Ok(p)) => Json(json!({
            "valid": true,
            "current": p.current,
            "changes": p.changes.changes,
            "more": p.changes.more,
            "busy": busy(&p.restarts),
            "restarts": p.restarts,
        }))
        .into_response(),
        Ok(Err(PreviewError::Invalid(d))) => (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({ "valid": false, "errors": d.errors, "more": d.more })),
        )
            .into_response(),
        Ok(Err(PreviewError::Apply(e))) => internal_error(&e),
        Err(e) => internal_error(&e),
    }
}

/// Logs the error (paths, OS errors and our own INI section and key names;
/// never a config value) and answers without it.
fn internal_error(e: &dyn std::fmt::Display) -> Response {
    tracing::error!(error = %e, "config preview failed");
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({ "error": "Could not work out what the changes would do. Open System → Logs to see why, then try again." })),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use axum::Router;
    use axum::body::Body;
    use axum::http::{Request, header};
    use axum::middleware;
    use http_body_util::BodyExt as _;
    use tower::ServiceExt as _;

    use super::super::router;
    use super::*;
    use crate::apply::preview::tests::{FULL, section_edits, tree};
    use crate::apply::tests::{Recorder, TempLayout};

    const SECRET: &str = "fixture-new-secret";

    struct Setup {
        t: TempLayout,
        services: Arc<Recorder>,
    }

    impl Setup {
        /// A layout where FULL is applied, and a router whose restarts are
        /// recorded from here on.
        fn applied(tag: &str) -> Self {
            let t = TempLayout::new(tag);
            crate::apply::apply(FULL, &t.paths, &Recorder::default()).unwrap();
            Self {
                t,
                services: Arc::new(Recorder::default()),
            }
        }

        fn app(&self) -> Router {
            let services: Arc<dyn crate::apply::Services> = self.services.clone();
            router(State::new(self.t.paths.clone(), services))
        }

        /// As `main` serves it: behind the `Host` check.
        fn app_behind_host_check(&self) -> Router {
            let allow = crate::host::Allowlist::new("127.0.0.1:8080".parse().unwrap(), "");
            self.app().layer(middleware::from_fn_with_state(
                Arc::new(allow),
                crate::host::check,
            ))
        }

        fn restarted(&self) -> Vec<String> {
            self.services.restarted.lock().unwrap().clone()
        }
    }

    fn preview_req(body: impl Into<Body>) -> Request<Body> {
        Request::post(PATH)
            .header(header::CONTENT_TYPE, "application/toml")
            .body(body.into())
            .unwrap()
    }

    async fn call(app: Router, req: Request<Body>) -> (StatusCode, String) {
        let res = app.oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (status, String::from_utf8(bytes.to_vec()).unwrap())
    }

    fn json(text: &str) -> serde_json::Value {
        serde_json::from_str(text).unwrap()
    }

    #[tokio::test]
    async fn valid_without_changes() {
        let s = Setup::applied("api-same");
        let (status, body) = call(s.app(), preview_req(FULL)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            json(&body),
            serde_json::json!({
                "valid": true,
                "current": "valid",
                "changes": [],
                "more": 0,
                "busy": [],
                "restarts": [],
            })
        );
    }

    #[tokio::test]
    async fn busy_names_the_modes_the_restarts_would_interrupt_now() {
        const DMR_START: &[u8] = br#"{"DMR":{"timestamp":"t1","source":"rf","action":"start","slot":2,"src_id":1000003,"dst_id":91,"group":"yes"}}"#;
        let s = Setup::applied("api-busy");
        let services: Arc<dyn crate::apply::Services> = s.services.clone();
        let state = State::new(s.t.paths.clone(), services);
        let feed = Arc::clone(&state.feed);
        let app = router(state);
        feed.apply("mmdvm-host", DMR_START, "t1");
        let busy = |body: &str| json(body)["busy"].clone();
        // A DMR change restarts DMRGateway and MMDVM-Host: DMR is busy.
        let dmr = FULL.replace("color_code = 1", "color_code = 2");
        let (status, body) = call(app.clone(), preview_req(dmr)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(busy(&body), serde_json::json!(["DMR"]));
        // A YSF-only change restarts YSFGateway, which a DMR call doesn't
        // need.
        let ysf = FULL.replace("suffix = \"ND\"", "suffix = \"RPT\"");
        let (_, body) = call(app.clone(), preview_req(ysf)).await;
        assert_eq!(json(&body)["restarts"], serde_json::json!(["ysfgateway"]));
        assert_eq!(busy(&body), serde_json::json!([]));
        assert_eq!(s.restarted(), Vec::<String>::new());
    }

    /// #438: a calibration offset reviews as an MMDVM-Host restart, and with
    /// a call on air it waits like any change that restarts MMDVM-Host.
    #[tokio::test]
    async fn a_modem_offset_restarts_mmdvm_host_when_idle() {
        const DMR_START: &[u8] = br#"{"DMR":{"timestamp":"t1","source":"rf","action":"start","slot":2,"src_id":1000003,"dst_id":91,"group":"yes"}}"#;
        let s = Setup::applied("api-offset");
        let services: Arc<dyn crate::apply::Services> = s.services.clone();
        let state = State::new(s.t.paths.clone(), services);
        let feed = Arc::clone(&state.feed);
        let app = router(state);
        let modem = "[modem]\nkind = \"serial\"\nport = \"/dev/ttyAMA0\"\n";
        assert!(FULL.contains(modem), "the fixture's modem section");
        let text = FULL.replace(modem, &format!("{modem}rx_offset_hz = -150\n"));
        let (status, body) = call(app.clone(), preview_req(text.clone())).await;
        assert_eq!(status, StatusCode::OK);
        let v = json(&body);
        assert_eq!(
            v["changes"],
            serde_json::json!([{
                "path": "modem.rx_offset_hz",
                "kind": "changed",
                "old": 0,
                "new": -150,
                "secret": false,
            }])
        );
        assert_eq!(v["restarts"], serde_json::json!(["mmdvm-host"]));
        assert_eq!(v["busy"], serde_json::json!([]));
        feed.apply("mmdvm-host", DMR_START, "t1");
        let (_, body) = call(app, preview_req(text)).await;
        assert_eq!(json(&body)["busy"], serde_json::json!(["DMR"]));
        assert_eq!(s.restarted(), Vec::<String>::new());
    }

    #[tokio::test]
    async fn valid_with_changes() {
        let s = Setup::applied("api-changes");
        let text = FULL
            .replace("438800000", "438812500")
            .replace("fixture-bm-password", SECRET);
        let (status, body) = call(s.app(), preview_req(text)).await;
        assert_eq!(status, StatusCode::OK);
        assert!(!body.contains(SECRET) && !body.contains("fixture-bm-password"));
        let v = json(&body);
        assert_eq!(v["valid"], true);
        assert_eq!(v["more"], 0);
        assert_eq!(
            v["changes"],
            serde_json::json!([
                {
                    "path": "dmr.networks[0].password",
                    "kind": "changed",
                    "old": null,
                    "new": null,
                    "secret": true,
                },
                {
                    "path": "rf.rx_frequency_hz",
                    "kind": "changed",
                    "old": 438_800_000,
                    "new": 438_812_500,
                    "secret": false,
                },
                {
                    "path": "rf.tx_frequency_hz",
                    "kind": "changed",
                    "old": 438_800_000,
                    "new": 438_812_500,
                    "secret": false,
                },
            ])
        );
        assert_eq!(
            v["restarts"],
            serde_json::json!(["mmdvm-host", "dmrgateway", "ysfgateway"])
        );
    }

    #[tokio::test]
    async fn invalid_gets_diagnostics() {
        let s = Setup::applied("api-invalid");
        let text = FULL.replace("\"N0CALL\"", "\"nocall\"");
        let (status, body) = call(s.app(), preview_req(text)).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        let v = json(&body);
        assert_eq!(v["valid"], false);
        assert_eq!(v["more"], 0);
        assert_eq!(v["errors"][0]["path"], "station.callsign");
        assert!(v["errors"][0]["line"].is_number());
        assert!(v.get("changes").is_none());
    }

    /// #192: a startup that matches no reflector in the host file is a
    /// mistake in the candidate, with the name to use.
    #[tokio::test]
    async fn an_unknown_ysf_startup_gets_a_suggestion() {
        let s = Setup::applied("api-ysf-startup");
        crate::apply::coverage_tests::write_hosts(&s.t, crate::apply::coverage_tests::HOSTS);
        let text = FULL.replace("\"FCS00120\"", "\"KCWide\"");
        let (status, body) = call(s.app(), preview_req(text)).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        let v = json(&body);
        assert_eq!(v["errors"][0]["path"], "ysf.startup");
        assert!(v["errors"][0]["line"].is_number());
        let message = v["errors"][0]["message"].as_str().unwrap();
        assert!(message.ends_with("Did you mean US-KCWide?"), "{message}");
        let text = FULL.replace("\"FCS00120\"", "\"US-KCWide\"");
        let (status, _) = call(s.app(), preview_req(text)).await;
        assert_eq!(status, StatusCode::OK);
    }

    /// #134: a passphrase inside a network's `options` is masked in the
    /// preview and in the excerpt of a mistake on that line, and a change
    /// to it alone still shows (and restarts DMRGateway).
    #[tokio::test]
    async fn options_passphrases_are_masked() {
        let s = Setup::applied("api-options");
        let text = FULL.replace(
            "options = \"TS2=31672\"",
            &format!("options = \"TS2=31672;PASS={SECRET}\""),
        );
        let (status, body) = call(s.app(), preview_req(text)).await;
        assert_eq!(status, StatusCode::OK);
        assert!(!body.contains(SECRET), "{body}");
        let v = json(&body);
        assert_eq!(
            v["changes"],
            serde_json::json!([{
                "path": "dmr.networks[1].options",
                "kind": "changed",
                "old": "TS2=31672",
                "new": "TS2=31672;PASS=[hidden]",
                "secret": false,
            }])
        );
        assert_eq!(v["restarts"], serde_json::json!(["dmrgateway"]));

        // A mistake on the options line: too long.
        let text = FULL.replace(
            "options = \"TS2=31672\"",
            &format!("options = \"PASS={SECRET};{}\"", "TS2=91;".repeat(50)),
        );
        let (status, body) = call(s.app(), preview_req(text)).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert!(!body.contains(SECRET), "{body}");
        let excerpt = json(&body)["errors"][0]["excerpt"].clone();
        assert!(
            excerpt
                .as_str()
                .unwrap()
                .starts_with("options = \"PASS=[hidden];TS2=91;"),
            "{excerpt}"
        );
    }

    /// #134: the passphrase is masked only where it is shown. The rendered
    /// DMRGateway INI gets the real value; `GET /api/v1/config` masks it
    /// too (decision 36), and saving that back keeps it.
    #[tokio::test]
    async fn options_passphrase_is_kept_where_it_is_used() {
        let t = TempLayout::new("api-options-kept");
        let options = format!("TS2=31672;PASS={SECRET};");
        let text = FULL.replace(
            "options = \"TS2=31672\"",
            &format!("options = \"{options}\""),
        );
        crate::apply::apply(&text, &t.paths, &Recorder::default()).unwrap();
        let ini = std::fs::read_to_string(t.paths.rendered_dir.join("DMRGateway.ini")).unwrap();
        assert!(ini.contains(&format!("\nOptions={options}\n")), "{ini}");
        let app = router(State::new(t.paths.clone(), Arc::new(Recorder::default())));
        let req = Request::get("/api/v1/config").body(Body::empty()).unwrap();
        let (status, body) = call(app.clone(), req).await;
        assert_eq!(status, StatusCode::OK);
        assert!(!body.contains(SECRET), "{body}");
        assert!(body.contains("TS2=31672;PASS=[hidden];"), "{body}");
        let put = Request::put("/api/v1/config")
            .header(header::CONTENT_TYPE, "application/toml")
            .body(Body::from(body))
            .unwrap();
        let (status, _) = call(app, put).await;
        assert_eq!(status, StatusCode::OK);
        let ini = std::fs::read_to_string(t.paths.rendered_dir.join("DMRGateway.ini")).unwrap();
        assert!(ini.contains(&format!("\nOptions={options}\n")), "{ini}");
    }

    #[tokio::test]
    async fn a_syntax_error_hides_secrets_in_the_excerpt() {
        let s = Setup::applied("api-syntax");
        let text = format!("{FULL}\n[mqtt]\nmode = \"external\"\npassword = \"{SECRET}\n");
        let (status, body) = call(s.app(), preview_req(text)).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert!(!body.contains(SECRET), "{body}");
        assert_eq!(json(&body)["valid"], false);
    }

    #[tokio::test]
    async fn wrong_or_missing_content_type_is_415() {
        let s = Setup::applied("api-415");
        for ct in [Some("application/json"), Some("text/plain"), None] {
            let mut req = Request::post(PATH);
            if let Some(ct) = ct {
                req = req.header(header::CONTENT_TYPE, ct);
            }
            let (status, _) = call(s.app(), req.body(Body::from(FULL)).unwrap()).await;
            assert_eq!(status, StatusCode::UNSUPPORTED_MEDIA_TYPE, "{ct:?}");
        }
        // Two Content-Type headers are refused too.
        let twice = Request::post(PATH)
            .header(header::CONTENT_TYPE, "application/toml")
            .header(header::CONTENT_TYPE, "application/toml")
            .body(Body::from(FULL))
            .unwrap();
        let (status, _) = call(s.app(), twice).await;
        assert_eq!(status, StatusCode::UNSUPPORTED_MEDIA_TYPE);
    }

    #[tokio::test]
    async fn too_large_is_413() {
        let s = Setup::applied("api-413");
        let big = format!("{FULL}\n#{}\n", "x".repeat(128 * 1024));
        let (status, _) = call(s.app(), preview_req(big)).await;
        assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    }

    #[tokio::test]
    async fn not_utf8_is_400() {
        let s = Setup::applied("api-400");
        let (status, _) = call(s.app(), preview_req(&b"\xff\xfe"[..])).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn only_post_is_allowed() {
        let s = Setup::applied("api-405");
        for method in ["GET", "PUT"] {
            let req = Request::builder()
                .method(method)
                .uri(PATH)
                .header(header::CONTENT_TYPE, "application/toml")
                .body(Body::from(FULL))
                .unwrap();
            let (status, _) = call(s.app(), req).await;
            assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED, "{method}");
        }
    }

    #[tokio::test]
    async fn cross_origin_and_foreign_hosts_are_refused() {
        let s = Setup::applied("api-guards");
        let cases = [
            (
                "127.0.0.1:8080",
                Some(("origin", "http://evil.example")),
                StatusCode::FORBIDDEN,
            ),
            (
                "127.0.0.1:8080",
                Some(("sec-fetch-site", "cross-site")),
                StatusCode::FORBIDDEN,
            ),
            ("evil.example", None, StatusCode::FORBIDDEN),
            (
                "127.0.0.1:8080",
                Some(("origin", "http://127.0.0.1:8080")),
                StatusCode::OK,
            ),
        ];
        for (host, extra, want) in cases {
            let mut req = Request::post(PATH)
                .header(header::HOST, host)
                .header(header::CONTENT_TYPE, "application/toml");
            if let Some((name, value)) = extra {
                req = req.header(name, value);
            }
            let (status, _) = call(
                s.app_behind_host_check(),
                req.body(Body::from(FULL)).unwrap(),
            )
            .await;
            assert_eq!(status, want, "{host} {extra:?}");
        }
    }

    #[tokio::test]
    async fn nothing_is_written_or_restarted() {
        let s = Setup::applied("api-untouched");
        // Starting writes the radio id (#181); previews write nothing.
        let app = s.app();
        let before = tree(&s.t.root);
        for (_, text) in section_edits() {
            let (status, _) = call(app.clone(), preview_req(text)).await;
            assert_eq!(status, StatusCode::OK);
        }
        let (status, _) = call(app, preview_req("[station")).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(tree(&s.t.root), before);
        assert_eq!(s.restarted(), Vec::<String>::new());
    }

    #[tokio::test]
    async fn preview_matches_the_following_put() {
        let s = Setup::applied("api-agree");
        let text = format!("{FULL}\n[mqtt]\nmode = \"external\"\nhost = \"broker.lan\"\n");
        let (_, body) = call(s.app(), preview_req(text.clone())).await;
        let restarts = json(&body)["restarts"].clone();
        let put = Request::put("/api/v1/config")
            .header(header::CONTENT_TYPE, "application/toml")
            .body(Body::from(text))
            .unwrap();
        let (status, body) = call(s.app(), put).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(json(&body)["report"]["restarted"], restarts);
        assert_eq!(serde_json::json!(s.restarted()), restarts);
    }

    #[tokio::test]
    async fn a_panicking_preview_task_is_500_without_details() {
        let join_error = tokio::task::spawn_blocking(|| {
            panic!("preview panicked (expected by this test)");
        })
        .await
        .unwrap_err();
        let res = respond(Err(join_error), |_| Vec::new());
        assert_eq!(res.status(), StatusCode::INTERNAL_SERVER_ERROR);
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let body = String::from_utf8(bytes.to_vec()).unwrap();
        assert_eq!(
            json(&body),
            serde_json::json!({ "error": "Could not work out what the changes would do. Open System → Logs to see why, then try again." })
        );
    }

    #[tokio::test]
    async fn read_failures_are_500_without_details() {
        let s = Setup::applied("api-500");
        std::fs::remove_file(&s.t.paths.mqtt_internal_pass).unwrap();
        let (status, body) = call(s.app(), preview_req(FULL)).await;
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(
            json(&body),
            serde_json::json!({ "error": "Could not work out what the changes would do. Open System → Logs to see why, then try again." })
        );
        assert!(!body.contains("mqtt-internal"));
    }
}
