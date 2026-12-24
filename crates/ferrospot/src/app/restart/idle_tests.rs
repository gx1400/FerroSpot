//! `POST /api/v1/services/{name}/restart?when=idle` (#126): restart at once
//! when no call the restart would cut off is on air; otherwise wait in the
//! background, listed in the feed's waits, until the call ends, the bound
//! passes, the wait is stopped (`DELETE`) or replaced (a restart now).

use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::http::Request;
use http_body_util::BodyExt as _;
use tokio::sync::{Semaphore, watch};
use tower::ServiceExt as _;

use super::*;
use crate::apply::tests::{Recorder, TempLayout};

const DMR_START: &[u8] = br#"{"DMR":{"timestamp":"t1","source":"network","action":"start","slot":2,"src_id":1000003,"dst_id":91,"group":"yes"}}"#;
const DMR_END: &[u8] = br#"{"DMR":{"timestamp":"t2","source":"network","action":"end","slot":2,"duration":1.0,"loss":0.0,"ber":0.0}}"#;

/// A state with a short gate, its recorded restarts and its shutdown.
struct Rig {
    _t: TempLayout,
    rec: Arc<Recorder>,
    state: Arc<State>,
    stop: watch::Sender<bool>,
}

impl Rig {
    fn new(tag: &str, rec: Recorder, configure: impl FnOnce(&mut State)) -> Self {
        let t = TempLayout::new(tag);
        let rec = Arc::new(rec);
        let (stop, rx) = watch::channel(false);
        let mut state = State::with_shutdown(
            t.paths.clone(),
            rec.clone(),
            rx,
            crate::auth::Auth::for_tests(),
        );
        state.idle = idle::Policy {
            hang: Duration::from_millis(20),
            bound: Duration::from_secs(5),
            poll: Duration::from_millis(5),
        };
        configure(&mut state);
        Self {
            _t: t,
            rec,
            state: Arc::new(state),
            stop,
        }
    }

    fn restarted(&self) -> Vec<String> {
        self.rec.restarted.lock().unwrap().clone()
    }

    async fn post(&self, service: &str, query: Option<&str>) -> (StatusCode, serde_json::Value) {
        let res = handler(
            AxState(Arc::clone(&self.state)),
            Ok(Path(service.to_owned())),
            RawQuery(query.map(str::to_owned)),
            HeaderMap::new(),
        )
        .await;
        body(res).await
    }

    async fn delete(&self, service: &str) -> (StatusCode, serde_json::Value) {
        body(
            stop(
                AxState(Arc::clone(&self.state)),
                Ok(Path(service.to_owned())),
                HeaderMap::new(),
            )
            .await,
        )
        .await
    }

    fn call_on_air(&self) {
        self.state.feed.apply("mmdvm-host", DMR_START, "t1");
    }

    fn call_ends(&self) {
        self.state.feed.apply("mmdvm-host", DMR_END, "t2");
    }

    fn last(&self, service: &str) -> Option<&'static str> {
        self.state.restarts.last(service).map(|l| l.result)
    }

    fn system(&self) -> serde_json::Value {
        serde_json::to_value(crate::system::report(&self.state, 0)).unwrap()
    }
}

async fn body(res: Response) -> (StatusCode, serde_json::Value) {
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or_default())
}

/// Wait (at most 2 s) until `cond` holds.
async fn until(what: &str, cond: impl Fn() -> bool) {
    for _ in 0..400 {
        if cond() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    panic!("timed out waiting until {what}");
}

/// Long enough for a running wait to see the feed again several times.
async fn a_few_polls() {
    tokio::time::sleep(Duration::from_millis(80)).await;
}

#[tokio::test]
async fn with_no_call_on_air_it_restarts_at_once() {
    let rig = Rig::new("idle-now", Recorder::default(), |_| {});
    for query in ["when=idle", "when=now", "x=1&when=idle"] {
        let (status, body) = rig.post("dmrgateway", Some(query)).await;
        assert_eq!(status, StatusCode::OK, "{query}");
        assert_eq!(body, json!({ "restarted": "dmrgateway" }));
    }
    assert_eq!(rig.restarted().len(), 3);
    let row = &rig.system()["services"];
    let dmr = row
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["name"] == "dmrgateway")
        .unwrap();
    assert_eq!(dmr["last_restart"]["result"], "restarted");
    assert!(dmr["last_restart"]["at"].as_u64().unwrap() > 0);
    assert!(dmr["last_restart"].get("modes").is_none());
    // A busy mode the service doesn't carry doesn't hold it back.
    rig.call_on_air();
    let (status, _) = rig.post("ysfgateway", Some("when=idle")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(rig.restarted().last().unwrap(), "ysfgateway");
}

#[tokio::test]
async fn an_unknown_when_is_400_and_restarts_nothing() {
    let rig = Rig::new("idle-bad", Recorder::default(), |_| {});
    for query in ["when=later", "when=", "when=IDLE"] {
        let (status, body) = rig.post("mmdvm-host", Some(query)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{query}");
        assert_eq!(body, json!({ "error": BAD_WHEN }));
    }
    assert_eq!(rig.restarted(), Vec::<String>::new());
}

#[tokio::test]
async fn a_call_on_air_holds_the_restart_until_it_ends() {
    let rig = Rig::new("idle-wait", Recorder::default(), |_| {});
    rig.call_on_air();
    let (status, body) = rig.post("dmrgateway", Some("when=idle")).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert_eq!(body, json!({ "waiting": "dmrgateway", "modes": ["DMR"] }));
    until("the wait is listed", || {
        !rig.state.feed.waits().list().is_empty()
    })
    .await;
    let waits = rig.state.feed.waits().list();
    assert_eq!(
        (waits[0].job, waits[0].services.as_slice()),
        (JOB, ["dmrgateway".to_owned()].as_slice())
    );
    // `/api/v1/system` lists it too, so a reload or a second tab sees it.
    assert_eq!(rig.system()["waiting"][0]["job"], "restart");
    // A second request joins the first one.
    let (status, _) = rig.post("dmrgateway", Some("when=idle")).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    a_few_polls().await;
    assert_eq!(rig.state.feed.waits().list().len(), 1);
    assert!(rig.restarted().is_empty(), "nothing restarts mid-call");
    assert_eq!(rig.last("dmrgateway"), None);
    rig.call_ends();
    until("it restarts", || rig.last("dmrgateway").is_some()).await;
    assert_eq!(rig.restarted(), ["dmrgateway"]);
    assert_eq!(rig.last("dmrgateway"), Some("restarted"));
    assert_eq!(rig.state.feed.waits().list(), Vec::new());
    assert!(!rig.state.restarts.waiting("dmrgateway"));
    assert_eq!(rig.system()["waiting"], json!([]));
}

#[tokio::test]
async fn with_no_call_on_air_a_request_joins_a_running_wait() {
    let rig = Rig::new("idle-join", Recorder::default(), |_| {});
    // A wait for the service is registered (its call just ended, say).
    let (_id, _stopped) = rig.state.restarts.start("dmrgateway").unwrap();
    let (status, body) = rig.post("dmrgateway", Some("when=idle")).await;
    assert_eq!(
        (status, body),
        (
            StatusCode::ACCEPTED,
            json!({ "waiting": "dmrgateway", "modes": [] })
        )
    );
    assert_eq!(rig.restarted(), Vec::<String>::new(), "no second restart");
}

#[tokio::test]
async fn stop_waiting_ends_the_wait_without_a_restart() {
    let rig = Rig::new("idle-stop", Recorder::default(), |_| {});
    rig.call_on_air();
    let (status, _) = rig.post("mmdvm-host", Some("when=idle")).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    until("the wait is listed", || {
        !rig.state.feed.waits().list().is_empty()
    })
    .await;
    let (status, body) = rig.delete("mmdvm-host").await;
    assert_eq!((status, body), (StatusCode::OK, json!({ "stopped": true })));
    until("the wait leaves the list", || {
        rig.state.feed.waits().list().is_empty()
    })
    .await;
    assert_eq!(rig.last("mmdvm-host"), Some("cancelled"));
    rig.call_ends();
    a_few_polls().await;
    assert_eq!(rig.restarted(), Vec::<String>::new());
    // From a second tab, or after it ended: nothing to stop.
    let (status, body) = rig.delete("mmdvm-host").await;
    assert_eq!(
        (status, body),
        (StatusCode::OK, json!({ "stopped": false }))
    );
    assert_eq!(rig.last("mmdvm-host"), Some("cancelled"));
}

#[tokio::test]
async fn the_route_answers_delete() {
    let t = TempLayout::new("idle-route");
    let rec = Arc::new(Recorder::default());
    let app = super::super::router(State::new(t.paths.clone(), rec.clone()));
    let req = Request::delete("/api/v1/services/dmrgateway/restart")
        .body(Body::empty())
        .unwrap();
    let (status, body) = body(app.oneshot(req).await.unwrap().into_response()).await;
    assert_eq!(
        (status, body),
        (StatusCode::OK, json!({ "stopped": false }))
    );
    assert!(rec.restarted.lock().unwrap().is_empty());
}

#[tokio::test]
async fn restart_now_replaces_the_wait() {
    let rig = Rig::new("idle-replace", Recorder::default(), |_| {});
    rig.call_on_air();
    let (status, _) = rig.post("dmrgateway", Some("when=idle")).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    until("the wait is listed", || {
        !rig.state.feed.waits().list().is_empty()
    })
    .await;
    let (status, body) = rig.post("dmrgateway", None).await;
    assert_eq!(
        (status, body),
        (StatusCode::OK, json!({ "restarted": "dmrgateway" }))
    );
    until("the wait leaves the list", || {
        rig.state.feed.waits().list().is_empty()
    })
    .await;
    rig.call_ends();
    a_few_polls().await;
    assert_eq!(rig.restarted(), ["dmrgateway"], "restarted once, not twice");
    assert_eq!(rig.last("dmrgateway"), Some("restarted"));
}

#[tokio::test]
async fn a_call_still_on_air_after_the_bound_restarts_nothing() {
    let rig = Rig::new("idle-busy", Recorder::default(), |s| {
        s.idle.bound = Duration::from_millis(60);
    });
    rig.call_on_air();
    let (status, _) = rig.post("mmdvm-host", Some("when=idle")).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    until("it gives up", || rig.last("mmdvm-host").is_some()).await;
    let last = rig.state.restarts.last("mmdvm-host").unwrap();
    assert_eq!(
        (last.result, last.modes.as_slice()),
        ("busy", ["DMR".to_owned()].as_slice())
    );
    let row = rig.system()["services"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["name"] == "mmdvm-host")
        .cloned()
        .unwrap();
    assert_eq!(row["last_restart"]["modes"], json!(["DMR"]));
    assert_eq!(rig.restarted(), Vec::<String>::new());
    assert_eq!(rig.state.feed.waits().list(), Vec::new());
    assert!(!rig.state.restarts.waiting("mmdvm-host"));
    assert_eq!(
        rig.state.idle_waits.available_permits(),
        crate::app::MAX_IDLE_WAITS
    );
}

#[tokio::test]
async fn a_failed_restart_after_the_wait_is_recorded() {
    let rec = Recorder {
        fail: Some("dmrgateway"),
        ..Recorder::default()
    };
    let rig = Rig::new("idle-fail", rec, |_| {});
    rig.call_on_air();
    let (status, _) = rig.post("dmrgateway", Some("when=idle")).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    rig.call_ends();
    until("it tried", || rig.last("dmrgateway").is_some()).await;
    assert_eq!(rig.last("dmrgateway"), Some("failed"));
}

#[tokio::test]
async fn waits_share_the_bound_on_waiting_changes() {
    let rig = Rig::new("idle-many", Recorder::default(), |s| {
        s.idle_waits = Arc::new(Semaphore::new(1));
    });
    rig.call_on_air();
    let (status, _) = rig.post("dmrgateway", Some("when=idle")).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    // The same service joins its wait, even with no permit left.
    let (status, body) = rig.post("dmrgateway", Some("when=idle")).await;
    assert_eq!(
        (status, body["waiting"].clone()),
        (StatusCode::ACCEPTED, json!("dmrgateway"))
    );
    // Another one is refused, like a fifth waiting apply.
    let (status, body) = rig.post("mmdvm-host", Some("when=idle")).await;
    assert_eq!(
        (status, body),
        (StatusCode::TOO_MANY_REQUESTS, json!({ "error": TOO_MANY }))
    );
    rig.call_ends();
    until("it restarts", || !rig.restarted().is_empty()).await;
    until("the permit is back", || {
        rig.state.idle_waits.available_permits() == 1
    })
    .await;
}

#[tokio::test]
async fn shutdown_ends_a_wait_without_a_restart() {
    let rig = Rig::new("idle-shutdown", Recorder::default(), |_| {});
    rig.call_on_air();
    let (status, _) = rig.post("mmdvm-host", Some("when=idle")).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    until("the wait is listed", || {
        !rig.state.feed.waits().list().is_empty()
    })
    .await;
    rig.stop.send_replace(true);
    until("the wait ends", || {
        !rig.state.restarts.waiting("mmdvm-host")
    })
    .await;
    assert_eq!(rig.restarted(), Vec::<String>::new());
    assert_eq!(rig.last("mmdvm-host"), None);
    assert_eq!(rig.state.feed.waits().list(), Vec::new());
}

#[tokio::test]
async fn a_shutdown_during_the_apply_lock_restarts_nothing() {
    let rig = Rig::new("idle-lock-shutdown", Recorder::default(), |_| {});
    let guard = rig.state.apply_lock.lock().await;
    let st = Arc::clone(&rig.state);
    let task = tokio::spawn(async move { restart_now(&st, "mosquitto").await });
    a_few_polls().await;
    rig.stop.send_replace(true);
    drop(guard);
    let res = task.await.unwrap();
    assert_eq!(res.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(rig.restarted(), Vec::<String>::new());
}

#[tokio::test]
async fn a_wait_stopped_as_the_gate_opens_restarts_nothing() {
    let rig = Rig::new("idle-race", Recorder::default(), |_| {});
    // Not registered (stopped already) while the gate is open.
    let (_tx, rx) = oneshot::channel();
    let permit = Arc::clone(&rig.state.idle_waits)
        .try_acquire_owned()
        .unwrap();
    after_idle(Arc::clone(&rig.state), "mmdvm-host", 99, rx, permit).await;
    assert_eq!(rig.restarted(), Vec::<String>::new());
    assert_eq!(rig.last("mmdvm-host"), None);
}

#[test]
fn jobs_keep_one_wait_per_service() {
    let jobs = Jobs::default();
    let (a, _rx_a) = jobs.start("dmrgateway").unwrap();
    assert!(jobs.start("dmrgateway").is_none());
    let (b, mut rx_b) = jobs.start("ysfgateway").unwrap();
    assert_ne!(a, b);
    assert!(jobs.waiting("dmrgateway") && jobs.waiting("ysfgateway"));
    assert!(!jobs.finish("dmrgateway", b), "another job's id");
    assert_eq!(rx_b.try_recv(), Err(oneshot::error::TryRecvError::Empty));
    assert!(jobs.stop("ysfgateway"));
    assert_eq!(
        rx_b.try_recv(),
        Err(oneshot::error::TryRecvError::Closed),
        "the stopped wait is woken"
    );
    assert!(!jobs.stop("ysfgateway"));
    assert!(!jobs.finish("ysfgateway", b), "stopped first");
    assert!(jobs.finish("dmrgateway", a));
    assert!(!jobs.waiting("dmrgateway"));
    jobs.record("dmrgateway", "busy", vec!["DMR".to_owned()]);
    let last = jobs.last("dmrgateway").unwrap();
    assert_eq!(
        serde_json::to_value(&last).unwrap(),
        json!({ "result": "busy", "at": last.at, "modes": ["DMR"] })
    );
    assert_eq!(jobs.last("mmdvm-host"), None);
}
