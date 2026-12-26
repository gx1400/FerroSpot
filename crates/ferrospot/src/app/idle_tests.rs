//! `PUT /api/v1/config?when=idle` (#179): the apply waits for the calls its
//! restarts would interrupt, writes nothing while it waits, and gives up
//! after its bound. Without the parameter it applies at once, as before.

use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::http::Request;
use http_body_util::BodyExt as _;
use tower::ServiceExt as _;

use super::*;
use crate::apply::preview::tests::FULL;
use crate::apply::tests::{Recorder, TempLayout};
use crate::feed::Feed;

const DMR_START: &[u8] = br#"{"DMR":{"timestamp":"t1","source":"network","action":"start","slot":2,"src_id":1000003,"dst_id":91,"group":"yes"}}"#;
const DMR_END: &[u8] = br#"{"DMR":{"timestamp":"t2","source":"network","action":"end","slot":2,"duration":1.0,"loss":0.0,"ber":0.0}}"#;

/// A layout with FULL applied, and an app whose restarts are recorded.
struct Rig {
    t: TempLayout,
    services: Arc<Recorder>,
    feed: Arc<Feed>,
    app: Router,
    stop: watch::Sender<bool>,
}

impl Rig {
    fn new(tag: &str, bound: Duration, configure: impl FnOnce(&mut State)) -> Self {
        let t = TempLayout::new(tag);
        apply::apply(FULL, &t.paths, &Recorder::default()).unwrap();
        let services = Arc::new(Recorder::default());
        let (stop, rx) = watch::channel(false);
        let svc: Arc<dyn Services> = services.clone();
        let mut state = State::with_shutdown(t.paths.clone(), svc, rx, Auth::for_tests());
        state.idle = apply::idle::Policy {
            hang: Duration::from_millis(20),
            bound,
            poll: Duration::from_millis(5),
        };
        configure(&mut state);
        let feed = Arc::clone(&state.feed);
        Self {
            t,
            services,
            feed,
            app: router(state),
            stop,
        }
    }

    fn restarted(&self) -> Vec<String> {
        self.services.restarted.lock().unwrap().clone()
    }

    fn config(&self) -> String {
        std::fs::read_to_string(&self.t.paths.config).unwrap()
    }

    async fn put(&self, query: &str, body: impl Into<Body>) -> (StatusCode, serde_json::Value) {
        let req = Request::put(format!("/api/v1/config{query}"))
            .header(header::CONTENT_TYPE, "application/toml")
            .body(body.into())
            .unwrap();
        let res = self.app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap())
    }
}

/// Restarts DMRGateway and MMDVM-Host.
fn dmr_change() -> String {
    FULL.replace("color_code = 1", "color_code = 2")
}

/// Restarts YSFGateway only, after `base`.
fn ysf_change(base: &str) -> String {
    base.replace("suffix = \"ND\"", "suffix = \"RPT\"")
}

#[tokio::test]
async fn without_when_idle_the_apply_happens_at_once_as_before() {
    let rig = Rig::new("idle-now", Duration::from_secs(30), |_| {});
    rig.feed.apply("mmdvm-host", DMR_START, "t1");
    let (status, body) = rig.put("", dmr_change()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["applied"], true);
    assert!(body.get("waited").is_none(), "{body}");
    assert_eq!(rig.restarted(), ["mmdvm-host", "dmrgateway"]);
    // `when=now` and unrelated parameters are the same.
    for query in ["?when=now", "?x=1&when=now", "?when"] {
        let (status, body) = rig.put(query, FULL).await;
        assert_eq!(status, StatusCode::OK, "{query}");
        assert!(body.get("waited").is_none(), "{query}: {body}");
    }
}

#[tokio::test]
async fn an_unknown_when_is_refused_before_anything_is_written() {
    let rig = Rig::new("idle-bad", Duration::from_secs(30), |_| {});
    let (status, body) = rig.put("?when=later", dmr_change()).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(
        body,
        serde_json::json!({ "applied": false, "error": "The when parameter must be now or idle." })
    );
    assert_eq!(rig.config(), FULL);
    assert_eq!(rig.restarted(), Vec::<String>::new());
}

#[tokio::test]
async fn when_idle_applies_at_once_if_the_restarts_interrupt_no_call() {
    let rig = Rig::new("idle-free", Duration::from_secs(30), |_| {});
    let (status, body) = rig.put("?when=idle", dmr_change()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        (&body["applied"], &body["waited"]),
        (&true.into(), &false.into())
    );
    // A DMR call doesn't hold back a change that only restarts YSFGateway.
    rig.feed.apply("mmdvm-host", DMR_START, "t1");
    let (status, body) = rig.put("?when=idle", ysf_change(&dmr_change())).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["waited"], false);
    assert_eq!(rig.restarted(), ["mmdvm-host", "dmrgateway", "ysfgateway"]);
}

#[tokio::test]
async fn when_idle_waits_for_the_call_and_its_hang_time() {
    let rig = Rig::new("idle-wait", Duration::from_secs(30), |_| {});
    rig.feed.apply("mmdvm-host", DMR_START, "t1");
    let feed = Arc::clone(&rig.feed);
    let config = rig.t.paths.config.clone();
    let ender = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(100)).await;
        // Nothing written while the call is on air.
        assert_eq!(std::fs::read_to_string(&config).unwrap(), FULL);
        feed.apply("mmdvm-host", DMR_END, "t2");
    });
    let (status, body) = rig.put("?when=idle", dmr_change()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        (&body["applied"], &body["waited"]),
        (&true.into(), &true.into())
    );
    ender.await.unwrap();
    assert_eq!(rig.config(), dmr_change());
    assert_eq!(rig.restarted(), ["mmdvm-host", "dmrgateway"]);
}

#[tokio::test]
async fn when_idle_gives_up_after_its_bound_and_changes_nothing() {
    let rig = Rig::new("idle-busy", Duration::from_millis(50), |_| {});
    rig.feed.apply("mmdvm-host", DMR_START, "t1");
    let (status, body) = rig.put("?when=idle", dmr_change()).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(
        body,
        serde_json::json!({
            "applied": false,
            "busy": ["DMR"],
            "error": "A call is still in progress on DMR, so nothing was changed. Apply now to interrupt it, or try again later.",
        })
    );
    assert_eq!(rig.config(), FULL);
    assert_eq!(rig.restarted(), Vec::<String>::new());
}

#[tokio::test]
async fn when_idle_stops_waiting_at_shutdown() {
    let rig = Rig::new("idle-stop", Duration::from_secs(30), |_| {});
    rig.feed.apply("mmdvm-host", DMR_START, "t1");
    let stop = rig.stop.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(30)).await;
        stop.send_replace(true);
    });
    let (status, body) = rig.put("?when=idle", dmr_change()).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        body,
        serde_json::json!({
            "applied": false,
            "error": "The hotspot is shutting down, so nothing was changed.",
        })
    );
    assert_eq!(rig.config(), FULL);
    assert_eq!(rig.restarted(), Vec::<String>::new());
}

#[tokio::test]
async fn too_many_waiting_applies_are_refused() {
    let rig = Rig::new("idle-full", Duration::from_secs(30), |s| {
        s.idle_waits.forget_permits(MAX_IDLE_WAITS);
    });
    let (status, body) = rig.put("?when=idle", dmr_change()).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        body,
        serde_json::json!({
            "applied": false,
            "error": "Too many changes are already waiting for a call to end. Try again later.",
        })
    );
    assert_eq!(rig.config(), FULL);
}

#[tokio::test]
async fn an_invalid_config_does_not_wait_and_gets_the_usual_errors() {
    let rig = Rig::new("idle-invalid", Duration::from_secs(30), |_| {});
    rig.feed.apply("mmdvm-host", DMR_START, "t1");
    let (status, body) = rig
        .put("?when=idle", FULL.replace("N0CALL", "nocall"))
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["applied"], false);
    assert!(body["errors"].is_array(), "{body}");
    assert_eq!(rig.config(), FULL);
}

#[tokio::test]
async fn a_waiting_apply_is_listed_in_the_services_answer() {
    let rig = Rig::new("idle-listed", Duration::from_secs(30), |_| {});
    rig.feed.apply("mmdvm-host", DMR_START, "t1");
    let app = rig.app.clone();
    let feed = Arc::clone(&rig.feed);
    let lister = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(80)).await;
        let res = app
            .oneshot(
                Request::get("/api/v1/services")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        feed.apply("mmdvm-host", DMR_END, "t2");
        body["waiting"].clone()
    });
    let (status, _) = rig.put("?when=idle", dmr_change()).await;
    assert_eq!(status, StatusCode::OK);
    let waiting = lister.await.unwrap();
    assert_eq!(waiting.as_array().map(Vec::len), Some(1), "{waiting}");
    assert_eq!(waiting[0]["job"], "apply");
    assert_eq!(
        waiting[0]["services"],
        serde_json::json!(["mmdvm-host", "dmrgateway"])
    );
    assert_eq!(waiting[0]["modes"], serde_json::json!(["DMR"]));
    assert_eq!(rig.feed.waits().list(), Vec::new());
}

async fn health_from(rig: &Rig, peer: [u8; 4]) -> serde_json::Value {
    let mut req = Request::get("/api/v1/health").body(Body::empty()).unwrap();
    req.extensions_mut()
        .insert(axum::extract::ConnectInfo(std::net::SocketAddr::from((
            peer, 4000,
        ))));
    let res = rig.app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
async fn health_reports_busy_modes_to_loopback_or_while_the_view_is_open() {
    let rig = Rig::new("idle-health", Duration::from_secs(30), |s| {
        s.auth.set_anonymous_view(false);
    });
    assert_eq!(
        health_from(&rig, [127, 0, 0, 1]).await["busy"],
        serde_json::json!([])
    );
    rig.feed.apply("mmdvm-host", DMR_START, "t1");
    assert_eq!(
        health_from(&rig, [127, 0, 0, 1]).await["busy"],
        serde_json::json!(["DMR"])
    );
    // From the network, only while anonymous viewers see the calls anyway.
    let remote = health_from(&rig, [192, 168, 1, 9]).await;
    assert!(remote.get("busy").is_none(), "{remote}");
    assert_eq!(remote["status"], "ok");
    // The build's full version and commit (#420) likewise: the network gets
    // the bare Cargo.toml version, as before, and no revision.
    assert_eq!(remote["version"], env!("CARGO_PKG_VERSION"));
    assert!(remote.get("revision").is_none(), "{remote}");
    let local = health_from(&rig, [127, 0, 0, 1]).await;
    let full = format!("{}-dev+unknown", env!("CARGO_PKG_VERSION"));
    assert_eq!(local["version"], full.as_str());
    assert_eq!(local["revision"], serde_json::Value::Null);
}

/// `ferrospot --wait-idle` against the real server over TCP.
#[tokio::test]
async fn wait_idle_follows_the_server_over_http() {
    let rig = Rig::new("idle-cli", Duration::from_secs(30), |s| {
        s.auth.set_anonymous_view(false);
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = rig.app.clone();
    tokio::spawn(async move {
        axum::serve(
            listener,
            app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .await
        .unwrap();
    });
    let cli = |max: Duration| {
        tokio::task::spawn_blocking(move || {
            let mut out = Vec::new();
            let rc = crate::waitidle::run(addr, max, &mut out);
            (rc, String::from_utf8(out).unwrap())
        })
    };
    // Idle: at once.
    assert_eq!(
        cli(Duration::from_secs(10)).await.unwrap(),
        (0, String::new())
    );
    // A call that doesn't end in time.
    rig.feed.apply("mmdvm-host", DMR_START, "t1");
    let (rc, out) = cli(Duration::from_millis(600)).await.unwrap();
    assert_eq!(rc, crate::waitidle::EX_TEMPFAIL, "{out}");
    // A call that ends: the wait ends with it (and the 20 ms hang time).
    let waiting = cli(Duration::from_secs(10));
    tokio::time::sleep(Duration::from_millis(700)).await;
    rig.feed.apply("mmdvm-host", DMR_END, "t2");
    let (rc, out) = waiting.await.unwrap();
    assert_eq!(rc, 0, "{out}");
    assert!(
        out.starts_with("a call is in progress on DMR; waiting"),
        "{out}"
    );
    assert!(out.ends_with("the call ended\n"), "{out}");
}

const MODEM_OPEN: &[u8] = br#"{"Modem":{"timestamp":"t1","open":true,"protocol":2}}"#;
const MODEM_CLOSED: &[u8] = br#"{"Modem":{"timestamp":"t2","open":false}}"#;

/// `modem_open` (#190): to loopback, with the serial modem of FULL.
#[tokio::test]
async fn health_reports_the_modem_to_loopback() {
    let rig = Rig::new("idle-modem", Duration::from_secs(30), |s| {
        s.auth.set_anonymous_view(false);
    });
    let local = || health_from(&rig, [127, 0, 0, 1]);
    assert_eq!(local().await["modem_open"], serde_json::Value::Null);
    assert!(local().await.get("modem_open").is_some());
    rig.feed.apply("mmdvm-host", MODEM_OPEN, "t1");
    assert_eq!(local().await["modem_open"], true);
    rig.feed.apply("mmdvm-host", MODEM_CLOSED, "t2");
    assert_eq!(local().await["modem_open"], false);
    let remote = health_from(&rig, [192, 168, 1, 9]).await;
    assert!(remote.get("modem_open").is_none(), "{remote}");
    // No serial modem configured: nothing to check.
    rig.feed.set_config(None);
    assert!(local().await.get("modem_open").is_none());
}

/// No `modem_open` with an external broker (#190): the feed can't ask
/// MMDVM-Host for the modem there, so a missed report would stay `null`.
#[tokio::test]
async fn health_leaves_the_modem_out_with_an_external_broker() {
    let rig = Rig::new("idle-modem-ext", Duration::from_secs(30), |s| {
        s.auth.set_anonymous_view(false);
        let external = ferrospot_config::model::Mqtt::External {
            host: "broker.lan".into(),
            port: 1883,
            username: None,
            password: None,
            topic_prefix: None,
            tls: false,
            tls_port: None,
            ca_file: None,
        };
        s.broker
            .send_replace(Some(BrokerTarget::from_config(&external, 1883, None)));
    });
    let local = || health_from(&rig, [127, 0, 0, 1]);
    // FULL's serial modem is configured, yet nothing to wait for.
    assert!(
        rig.feed
            .snapshot()
            .station
            .is_some_and(|s| s.modem == "serial")
    );
    let answer = local().await;
    assert!(answer.get("modem_open").is_none(), "{answer}");
    assert!(answer.get("busy").is_some(), "{answer}");
    rig.feed.apply("mmdvm-host", MODEM_OPEN, "t1");
    assert!(local().await.get("modem_open").is_none());
}

/// `ferrospot --health-check` against the real server over TCP.
#[tokio::test]
async fn health_check_follows_the_modem_over_http() {
    let rig = Rig::new("idle-hc", Duration::from_secs(30), |s| {
        s.auth.set_anonymous_view(false);
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = rig.app.clone();
    tokio::spawn(async move {
        axum::serve(
            listener,
            app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .await
        .unwrap();
    });
    // Not open yet: the check waits for it.
    let waiting = tokio::task::spawn_blocking(move || {
        let mut out = Vec::new();
        let rc = crate::healthcheck::run(addr, &mut out);
        (rc, String::from_utf8(out).unwrap())
    });
    tokio::time::sleep(Duration::from_millis(1500)).await;
    rig.feed.apply("mmdvm-host", MODEM_OPEN, "t1");
    assert_eq!(
        waiting.await.unwrap(),
        (0, "healthy, the modem is open\n".to_owned())
    );
}
