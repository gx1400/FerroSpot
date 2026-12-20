//! `POST /api/v1/services/restart` (#126): one managed service, through the
//! restart-when-idle gate.

use std::sync::Arc;
use std::time::Duration;

use axum::body::Body as AxBody;
use axum::http::{Request, StatusCode, header};
use http_body_util::BodyExt as _;
use serde_json::Value;
use tokio::sync::watch;
use tower::ServiceExt as _;

use super::restart::PATH;
use crate::app::State;
use crate::apply::Services;
use crate::apply::tests::{Recorder, TempLayout};
use crate::auth::Auth;

const DMR_START: &[u8] = br#"{"DMR":{"timestamp":"t1","source":"network","action":"start","slot":2,"src_id":1000003,"dst_id":91,"group":"yes"}}"#;
const DMR_END: &[u8] = br#"{"DMR":{"timestamp":"t2","source":"network","action":"end","slot":2,"duration":1.0,"loss":0.0,"ber":0.0}}"#;

struct Rig {
    _t: TempLayout,
    services: Arc<Recorder>,
    feed: Arc<crate::feed::Feed>,
    app: axum::Router,
    _stop: watch::Sender<bool>,
}

impl Rig {
    fn new(tag: &str, recorder: Recorder, bound: Duration, waits: usize) -> Self {
        let t = TempLayout::new(tag);
        let services = Arc::new(recorder);
        let (stop, rx) = watch::channel(false);
        let svc: Arc<dyn Services> = services.clone();
        let mut state = State::with_shutdown(t.paths.clone(), svc, rx, Auth::for_tests());
        state.idle = crate::apply::idle::Policy {
            hang: Duration::from_millis(20),
            bound,
            poll: Duration::from_millis(5),
        };
        state.idle_waits = tokio::sync::Semaphore::new(waits);
        let feed = Arc::clone(&state.feed);
        Self {
            _t: t,
            services,
            feed,
            app: crate::app::router(state),
            _stop: stop,
        }
    }

    fn restarted(&self) -> Vec<String> {
        self.services.restarted.lock().unwrap().clone()
    }

    async fn post(&self, body: &str) -> (StatusCode, Value) {
        let req = Request::post(PATH)
            .header(header::CONTENT_TYPE, "application/json")
            .body(AxBody::from(body.to_owned()))
            .unwrap();
        let res = self.app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap_or_default())
    }
}

#[tokio::test]
async fn an_idle_service_restarts_at_once() {
    let rig = Rig::new("rst-now", Recorder::default(), Duration::from_secs(5), 4);
    let (status, body) = rig.post(r#"{"service":"ysfgateway"}"#).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["restarted"], "ysfgateway");
    assert_eq!(rig.restarted(), ["ysfgateway"]);
    // A DMR call doesn't hold back YSFGateway.
    rig.feed.apply("mmdvm-host", DMR_START, "t1");
    let (status, _) = rig.post(r#"{"service":"ysfgateway"}"#).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn only_a_managed_service_is_accepted() {
    let rig = Rig::new("rst-name", Recorder::default(), Duration::from_secs(5), 4);
    for bad in [
        r#"{"service":"sshd"}"#,
        r#"{"service":"../mosquitto"}"#,
        r#"{"service":""}"#,
    ] {
        let (status, body) = rig.post(bad).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
        assert!(
            body["error"]
                .as_str()
                .unwrap()
                .starts_with("There is no service")
        );
    }
    assert_eq!(rig.restarted(), Vec::<String>::new());
}

#[tokio::test]
async fn a_failed_restart_says_where_to_look() {
    let recorder = Recorder {
        fail: Some("mosquitto"),
        ..Recorder::default()
    };
    let rig = Rig::new("rst-fail", recorder, Duration::from_secs(5), 4);
    let (status, body) = rig.post(r#"{"service":"mosquitto"}"#).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(
        body["error"],
        "The service didn't restart. Open System → Logs to see why."
    );
}

#[tokio::test]
async fn a_busy_service_waits_for_the_call_then_restarts() {
    let rig = Rig::new("rst-wait", Recorder::default(), Duration::from_secs(30), 4);
    rig.feed.apply("mmdvm-host", DMR_START, "t1");
    let (status, body) = rig.post(r#"{"service":"dmrgateway"}"#).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert_eq!(body["waiting"], serde_json::json!(["DMR"]));
    // Listed as waiting, so the page can say so.
    let mut listed = false;
    for _ in 0..200 {
        if rig.feed.waits().list().iter().any(|w| w.job == "restart") {
            listed = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert!(listed);
    assert_eq!(
        rig.restarted(),
        Vec::<String>::new(),
        "nothing restarted on the air"
    );
    rig.feed.apply("mmdvm-host", DMR_END, "t2");
    for _ in 0..400 {
        if !rig.restarted().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert_eq!(rig.restarted(), ["dmrgateway"]);
}

#[tokio::test]
async fn a_wait_that_runs_out_restarts_nothing() {
    let rig = Rig::new(
        "rst-busy",
        Recorder::default(),
        Duration::from_millis(40),
        4,
    );
    rig.feed.apply("mmdvm-host", DMR_START, "t1");
    let (status, _) = rig.post(r#"{"service":"mmdvm-host"}"#).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    for _ in 0..100 {
        if rig.feed.waits().list().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    tokio::time::sleep(Duration::from_millis(60)).await;
    assert_eq!(rig.feed.waits().list().len(), 0);
    assert_eq!(rig.restarted(), Vec::<String>::new());
}

#[tokio::test]
async fn too_many_waits_are_refused() {
    let rig = Rig::new("rst-full", Recorder::default(), Duration::from_secs(5), 0);
    let (status, body) = rig.post(r#"{"service":"dmrgateway"}"#).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert!(body["error"].as_str().unwrap().contains("Try again later"));
}

#[tokio::test]
async fn a_background_wait_without_a_free_slot_gives_up() {
    // The handler saw a free slot, but another wait took it first.
    let t = TempLayout::new("rst-race");
    let services = Arc::new(Recorder::default());
    let svc: Arc<dyn Services> = services.clone();
    let mut state = State::new(t.paths.clone(), svc);
    state.idle_waits = tokio::sync::Semaphore::new(0);
    super::restart::after_idle(Arc::new(state), "dmrgateway").await;
    assert_eq!(*services.restarted.lock().unwrap(), Vec::<String>::new());
}
