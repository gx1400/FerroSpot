//! Link control through the router, with a real session and the feed
//! connected to an in-process broker that records what is published.

use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use tokio::sync::watch;
use tower::ServiceExt as _;

use super::*;
use crate::app::router;
use crate::apply::tests::{EXAMPLE, Recorder, TempLayout};
use crate::auth::{Auth, LocalAccounts, PasswordParams};
use crate::feed::coverage_tests::{FakeBroker, Seen, wait_for};
use crate::feed::{BrokerTarget, Feed};

mod keep;
mod m17_probe;

const PW: &str = "correct horse battery";

const HOSTS: &str = r#"{"reflectors": [
  {"designator": "32453", "country": "US", "name": "KCWide", "use_xx_prefix": false,
   "description": "Kansas City", "ipv4": "192.0.2.1", "ipv6": null, "port": 42000, "user_count": "010"},
  {"designator": "00006", "country": "GR", "name": "HELLAS Zone A", "use_xx_prefix": false,
   "description": null, "ipv4": "192.0.2.2", "ipv6": null, "port": 42000, "user_count": "000"}
]}"#;

/// A `BrandMeister` network whose slot-2 private calls go to it.
const BM: &str = "\n[[dmr.networks]]\nname = \"BM\"\naddress = \"3102.master.brandmeister.network\"\nport = 62031\npassword = \"fixture-pw\"\npass_all_pc = [2]\n";

/// Nothing listens on the discard port: connection refused at once.
const OFFLINE: &str = "http://127.0.0.1:9/v2";

struct Bed {
    app: Router,
    auth: Arc<Auth>,
    feed: Arc<Feed>,
    state: Arc<crate::app::State>,
    t: TempLayout,
    cookie: String,
    csrf: String,
    /// The `BrandMeister` API key check's reports, running when the config
    /// has a key.
    key_reports: watch::Receiver<Option<crate::bm_api::Report>>,
    /// The router's services: which ones it restarted.
    services: Arc<Recorder>,
    /// Held, so waits for idle in the router don't end as a shutdown;
    /// `true` shuts the router's waits down.
    shutdown: watch::Sender<bool>,
    /// The router's limit on waits for idle.
    idle_waits: Arc<tokio::sync::Semaphore>,
}

impl Bed {
    /// A signed-in admin, `config` on disk, the host files in place, and the
    /// feed not connected.
    async fn new(tag: &str, config: &str) -> Self {
        Self::with(tag, config, |_| {}).await
    }

    /// [`Bed::new`], with the router waiting for idle by `idle`.
    async fn with_idle(tag: &str, config: &str, idle: crate::apply::idle::Policy) -> Self {
        Self::with(tag, config, move |s| s.idle = idle).await
    }

    /// [`Self::new`], with `tweak` run on the router's state first.
    async fn with(tag: &str, config: &str, tweak: impl FnOnce(&mut crate::app::State)) -> Self {
        // Never `BrandMeister`'s real API: a closed local port unless the
        // test serves one.
        let config = &if config.contains("brandmeister_api") {
            config.to_owned()
        } else {
            config.replacen(
                "[dmr]\n",
                &format!("[dmr]\nbrandmeister_api = \"{OFFLINE}\"\n"),
                1,
            )
        };
        let t = TempLayout::new(tag);
        std::fs::create_dir_all(t.paths.config.parent().unwrap()).unwrap();
        std::fs::write(&t.paths.config, config).unwrap();
        std::fs::create_dir_all(&t.paths.hostfiles_dir).unwrap();
        std::fs::write(t.paths.hostfiles_dir.join("YSFHosts.json"), HOSTS).unwrap();
        std::fs::write(&t.paths.fcs_rooms, "# rooms\nFCS00290;Room 90;;;\n").unwrap();
        let auth = Arc::new(Auth::new(Box::new(LocalAccounts::in_memory(
            PasswordParams::TEST,
        ))));
        auth.ensure_setup_code();
        let (shutdown, rx) = watch::channel(false);
        let services = Arc::new(Recorder::default());
        let mut state = crate::app::State::with_shutdown(
            t.paths.clone(),
            Arc::clone(&services) as Arc<dyn crate::apply::Services>,
            rx,
            Arc::clone(&auth),
        );
        // An unlink stands this long before it is saved (#930).
        state.m17_saves.settle = std::time::Duration::from_millis(50);
        tweak(&mut state);
        let idle_waits = Arc::clone(&state.idle_waits);
        let feed = Arc::clone(&state.feed);
        let key_reports = state.bm_key.report.subscribe();
        if config.contains("api_key") {
            crate::bm_api::start(&state);
        }
        let shared = Arc::new(crate::app::State::with_shutdown(
            t.paths.clone(),
            Arc::new(Recorder::default()),
            watch::channel(false).1,
            Arc::clone(&auth),
        ));
        let app = router(state);
        let code = auth.current_setup_code().unwrap();
        let res = app
            .clone()
            .oneshot(
                Request::post("/api/v1/auth/setup")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({ "setup_code": code, "username": "Admin", "password": PW })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::CREATED);
        let cookie = res.headers()[header::SET_COOKIE]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_owned();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        Self {
            app,
            auth,
            feed,
            state: shared,
            t,
            cookie,
            csrf: body["csrf_token"].as_str().unwrap().to_owned(),
            key_reports,
            services,
            shutdown,
            idle_waits,
        }
    }

    /// Connect the feed to a fresh in-process broker.
    async fn connect(&self) -> FakeBroker {
        let mut broker = FakeBroker::start().await;
        let target = BrokerTarget::from_config(&Mqtt::Embedded, broker.port, None);
        let (tx, rx) = watch::channel(Some(target));
        tokio::spawn(crate::feed::run(Arc::clone(&self.feed), rx));
        // Keep the target alive for the test's length.
        std::mem::forget(tx);
        broker
            .expect(|s| *s == Seen::Subscribe("+/json".into()))
            .await;
        wait_for(&self.feed, |s| s.connected).await;
        broker
    }

    async fn send(&self, req: Request<Body>) -> (StatusCode, Value) {
        let res = self.app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (
            status,
            serde_json::from_slice(&bytes)
                .unwrap_or(Value::String(String::from_utf8_lossy(&bytes).into_owned())),
        )
    }

    async fn list(&self) -> Value {
        self.list_query("").await
    }

    /// The list, signed in, with `query` (`?watch=dmr`).
    async fn list_query(&self, query: &str) -> Value {
        let req = Request::get(format!("{PATH}{query}"))
            .header(header::COOKIE, &self.cookie)
            .body(Body::empty())
            .unwrap();
        let (status, body) = self.send(req).await;
        assert_eq!(status, StatusCode::OK);
        body
    }

    async fn post(&self, mode: &str, body: Value) -> (StatusCode, Value) {
        let req = Request::post(format!("{PATH}/{mode}"))
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::COOKIE, &self.cookie)
            .header("x-csrf-token", &self.csrf)
            .body(Body::from(body.to_string()))
            .unwrap();
        self.send(req).await
    }
}

fn provider<'a>(list: &'a Value, mode: &str) -> &'a Value {
    list["providers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["mode"] == mode)
        .unwrap()
}

fn published(topic: &str, payload: &str) -> impl Fn(&Seen) -> bool {
    let want = Seen::Publish(topic.into(), payload.as_bytes().to_vec());
    move |s| *s == want
}

#[tokio::test]
async fn viewers_see_the_links_and_only_a_session_changes_them() {
    let bed = Bed::new("links-policy", EXAMPLE).await;
    // The anonymous view is on: a viewer reads the same list a session does
    // (#509), and can't change anything.
    assert!(bed.auth.anonymous_reads());
    let get = Request::get(PATH).body(Body::empty()).unwrap();
    let (status, viewed) = bed.send(get).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(viewed, bed.list().await);
    assert_eq!(provider(&viewed, "ysf")["state"]["linked"], Value::Null);
    let post = Request::post(format!("{PATH}/ysf"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(r#"{"action":"unlink"}"#))
        .unwrap();
    assert_eq!(bed.send(post).await.0, StatusCode::UNAUTHORIZED);
    // Signed in, without the CSRF token: refused too.
    let post = Request::post(format!("{PATH}/ysf"))
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::COOKIE, &bed.cookie)
        .body(Body::from(r#"{"action":"unlink"}"#))
        .unwrap();
    assert_eq!(bed.send(post).await.0, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn ysf_links_unlinks_and_joins_fcs_rooms_with_its_remote_commands() {
    let bed = Bed::new("links-ysf", EXAMPLE).await;
    let list = bed.list().await;
    let ysf = provider(&list, "ysf");
    assert_eq!(ysf["call_mode"], "YSF");
    assert_eq!(ysf["capabilities"]["how"], "live");
    assert_eq!(
        ysf["capabilities"]["actions"],
        json!(["link", "unlink", "keep"])
    );
    assert_eq!(ysf["capabilities"]["targets"]["kind"], "ysf-reflectors");
    assert_eq!(ysf["capabilities"]["parrot"]["how"], "link");
    assert_eq!(ysf["state"], json!({ "linked": null, "gateway": null }));

    let mut broker = bed.connect().await;
    for (target, sent) in [
        ("US-KCWide", "LinkYSF 32453"),
        ("us-kcwide", "LinkYSF 32453"),
        ("00006", "LinkYSF 00006"),
        (" FCS00290 ", "LinkFCS 00290"),
        ("fcs00290", "LinkFCS 00290"),
    ] {
        let (status, body) = bed
            .post("ysf", json!({ "action": "link", "target": target }))
            .await;
        assert_eq!(status, StatusCode::ACCEPTED, "{target}: {body}");
        assert_eq!(body["sent"], json!([sent]));
        assert_eq!(body["how"], "live");
        broker.expect(published(ysf::TOPIC, sent)).await;
    }
    let (status, body) = bed.post("ysf", json!({ "action": "unlink" })).await;
    assert_eq!(
        (status, &body["sent"]),
        (StatusCode::ACCEPTED, &json!(["UnLink"]))
    );
    broker.expect(published(ysf::TOPIC, "UnLink")).await;
}

#[tokio::test]
async fn ysf_refuses_targets_it_does_not_know() {
    let bed = Bed::new("links-ysf-bad", EXAMPLE).await;
    for (target, says) in [
        ("", "Choose a reflector"),
        ("FCS0029", "five digits"),
        ("FCS0029x", "five digits"),
        ("FCS00999", "isn't in the hotspot's list of FCS rooms"),
        ("US-Nowhere", "isn't in the YSF reflector list"),
        ("99999", "isn't in the YSF reflector list"),
    ] {
        let (status, body) = bed
            .post("ysf", json!({ "action": "link", "target": target }))
            .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{target}");
        assert!(
            body["error"].as_str().unwrap().contains(says),
            "{target}: {body}"
        );
    }
    let (status, _) = bed.post("ysf", json!({ "action": "link" })).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    std::fs::remove_file(bed.t.paths.hostfiles_dir.join("YSFHosts.json")).unwrap();
    let (status, body) = bed
        .post("ysf", json!({ "action": "link", "target": "US-KCWide" }))
        .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert!(
        body["error"]
            .as_str()
            .unwrap()
            .contains("reflector list yet")
    );
}

#[tokio::test]
async fn requests_that_cannot_be_carried_out_say_why() {
    let bed = Bed::new("links-refusals", EXAMPLE).await;
    let (status, body) = bed.post("nxdn", json!({ "action": "unlink" })).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(
        body["error"]
            .as_str()
            .unwrap()
            .contains("Choose YSF, DMR, D-Star or M17")
    );
    for bad in [
        json!({ "action": "jump" }),
        json!({ "action": "unlink", "extra": 1 }),
    ] {
        assert_eq!(bed.post("ysf", bad).await.0, StatusCode::BAD_REQUEST);
    }
    // The feed isn't connected: nothing can be sent.
    let (status, body) = bed.post("ysf", json!({ "action": "unlink" })).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert!(body["error"].as_str().unwrap().contains("aren't connected"));

    // A mode that is off.
    std::fs::write(
        &bed.t.paths.config,
        EXAMPLE.replace("[ysf]\nenabled = true", "[ysf]\nenabled = false"),
    )
    .unwrap();
    let (status, body) = bed.post("ysf", json!({ "action": "unlink" })).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(body["error"].as_str().unwrap().starts_with("YSF is off"));
    let ysf = bed.list().await;
    assert_eq!(provider(&ysf, "ysf")["capabilities"]["how"], "unavailable");

    // An external broker takes no commands (decision 11).
    std::fs::write(
        &bed.t.paths.config,
        format!("{EXAMPLE}\n[mqtt]\nmode = \"external\"\nhost = \"broker.lan\"\n"),
    )
    .unwrap();
    let list = bed.list().await;
    for mode in ["ysf", "dmr"] {
        let caps = &provider(&list, mode)["capabilities"];
        assert_eq!(caps["how"], "unavailable");
        assert_eq!(caps["reason"], EXTERNAL_BROKER);
    }
    let (status, body) = bed.post("ysf", json!({ "action": "unlink" })).await;
    assert_eq!(
        (status, body["error"].as_str()),
        (StatusCode::CONFLICT, Some(EXTERNAL_BROKER))
    );

    // No config at all.
    std::fs::remove_file(&bed.t.paths.config).unwrap();
    let list = bed.list().await;
    assert_eq!(provider(&list, "ysf")["capabilities"]["reason"], NO_CONFIG);
    let (status, body) = bed.post("dmr", json!({ "action": "unlink" })).await;
    assert_eq!(
        (status, body["error"].as_str()),
        (StatusCode::CONFLICT, Some(NO_CONFIG))
    );
}

#[tokio::test]
async fn a_call_on_air_needs_a_confirmation() {
    let bed = Bed::new("links-busy", EXAMPLE).await;
    let mut broker = bed.connect().await;
    bed.feed.apply(
        "mmdvm-host",
        br#"{"YSF":{"timestamp":"t","src_callsign":"N0CALL","source":"rf","action":"start","dg-id":0}}"#,
        "2026-12-20T20:00:00Z",
    );
    wait_for(&bed.feed, |s| {
        s.last_heard.iter().any(|c| c.state == "start")
    })
    .await;
    let (status, body) = bed.post("ysf", json!({ "action": "unlink" })).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["confirm_required"], true);
    assert_eq!(body["busy"], json!(["YSF"]));
    assert!(body["error"].as_str().unwrap().contains("cuts it off"));
    // DMR isn't on air: its refusal is another one.
    let (status, body) = bed
        .post("dmr", json!({ "action": "unlink", "slot": 2 }))
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body.get("confirm_required"), None);
    let (status, _) = bed
        .post("ysf", json!({ "action": "unlink", "confirm": true }))
        .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    broker.expect(published(ysf::TOPIC, "UnLink")).await;
}

#[tokio::test]
async fn dmr_without_a_dynamic_rule_is_changed_from_the_radio() {
    let bed = Bed::new("links-dmr-radio", &format!("{EXAMPLE}{BM}")).await;
    let list = bed.list().await;
    let caps = &provider(&list, "dmr")["capabilities"];
    assert_eq!(caps["how"], "unavailable");
    assert!(
        caps["reason"]
            .as_str()
            .unwrap()
            .contains("picked from the radio")
    );
    // Simplex: slot 2 only. No rule and nothing passed: not routed.
    let slot = &caps["targets"]["slots"][0];
    assert_eq!(
        (&slot["slot"], &slot["how"]),
        (&json!(2), &json!("unavailable"))
    );
    assert_eq!(slot["reason"]["kind"], "not_routed");
    let text = slot["reason"]["text"].as_str().unwrap();
    assert!(text.starts_with("Slot 2 isn't routed"), "{text}");
    assert_eq!(
        caps["parrot"],
        json!({ "how": "radio", "private_call": 9990, "slots": [2], "network": "BM" })
    );
    let (status, _) = bed
        .post(
            "dmr",
            json!({ "action": "link", "slot": 2, "target": "91" }),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    // Not `BrandMeister`: no parrot.
    std::fs::write(
        &bed.t.paths.config,
        format!("{EXAMPLE}{}", BM.replace("brandmeister", "tgif")),
    )
    .unwrap();
    let list = bed.list().await;
    let caps = &provider(&list, "dmr")["capabilities"];
    assert_eq!(caps.get("parrot"), None);
    let slot = &caps["targets"]["slots"][0];
    assert_eq!(slot["how"], "unavailable");
    assert_eq!(slot["reason"]["kind"], "no_brandmeister");
}

#[tokio::test]
async fn dmr_slots_routed_by_a_rewrite_are_changed_from_the_radio() {
    let slot2 = |list: &Value| provider(list, "dmr")["capabilities"]["targets"]["slots"][0].clone();
    let radio = |kind: &str| json!({ "slot": 2, "how": "radio", "reason": { "kind": kind, "config_key": "dmr.networks[].tg_dyn_rewrite" } });
    // A `TGRewrite` from slot 2, no `PassAllTG` (examples/ferrospot.toml).
    let with = |rules: &str| format!("{EXAMPLE}{}", BM.replace("pass_all_pc = [2]\n", rules));
    let bed = Bed::new(
        "links-dmr-rewrite",
        &with("tg_rewrite = [[2, 9, 2, 9, 1]]\n"),
    )
    .await;
    assert_eq!(slot2(&bed.list().await), radio("rewrite"));
    // A `TypeRewrite` from slot 2 routes it too.
    std::fs::write(
        &bed.t.paths.config,
        with("type_rewrite = [[2, 9990, 2, 9990, 1]]\n"),
    )
    .unwrap();
    assert_eq!(slot2(&bed.list().await), radio("rewrite"));
    // A rewrite from slot 1 doesn't route slot 2.
    std::fs::write(
        &bed.t.paths.config,
        with("tg_rewrite = [[1, 9, 1, 9, 1]]\n"),
    )
    .unwrap();
    assert_eq!(slot2(&bed.list().await)["reason"]["kind"], "not_routed");
    // A disabled network's rewrite routes nothing.
    std::fs::write(
        &bed.t.paths.config,
        format!(
            "{}{}",
            with(""),
            BM.replace("\"BM\"", "\"BM2\"")
                .replace("3102", "3103")
                .replace(
                    "pass_all_pc = [2]\n",
                    "enabled = false\ntg_rewrite = [[2, 9, 2, 9, 1]]\n"
                )
        ),
    )
    .unwrap();
    assert_eq!(slot2(&bed.list().await)["reason"]["kind"], "not_routed");
    // Pass-all wins over a rewrite.
    std::fs::write(
        &bed.t.paths.config,
        with("tg_rewrite = [[2, 9, 2, 9, 1]]\npass_all_tg = [2]\n"),
    )
    .unwrap();
    assert_eq!(slot2(&bed.list().await), radio("pass_all"));
}

#[test]
fn only_a_signed_in_client_watching_dmr_gets_the_short_cache() {
    use axum::Extension;

    use crate::auth::Principal;
    let user = Extension(Principal::User);
    let viewer = Extension(Principal::Viewer);
    assert_eq!(max_age(Some("dmr"), Some(&user)), profile::WATCHED);
    // A viewer's `?watch=dmr` is ignored (decisions 98 and 105).
    assert_eq!(max_age(Some("dmr"), Some(&viewer)), profile::FRESH);
    assert_eq!(max_age(None, Some(&user)), profile::FRESH);
    assert_eq!(max_age(Some("ysf"), Some(&user)), profile::FRESH);
    // Open auth store: no principal, everyone is the owner.
    assert_eq!(max_age(Some("dmr"), None), profile::WATCHED);
}

#[tokio::test]
async fn dmr_selects_and_clears_a_dynamic_talkgroup_per_slot() {
    // Slot 1 also passes all talkgroups: its rule still makes it live.
    let rules = "tg_dyn_rewrite = [[2, 1, 4000, 5000, 8, 3999, 9], [1, 1, 4000, 5000, 9, 99], [1, 100, 4001, 5000, 9, 10]]\npass_all_pc = [1, 2]\npass_all_tg = [1]\n";
    let config = format!(
        "{}{}",
        EXAMPLE.replace("duplex = false", "duplex = true"),
        BM.replace("pass_all_pc = [2]\n", rules)
    );
    let bed = Bed::new("links-dmr-live", &config).await;
    let list = bed.list().await;
    let dmr = provider(&list, "dmr");
    let caps = &dmr["capabilities"];
    assert_eq!(caps["how"], "live");
    assert_eq!(caps["parrot"]["slots"], json!([1, 2]));
    assert_eq!(
        caps["targets"]["slots"],
        json!([
            { "slot": 1, "how": "live", "reason": { "kind": "rule", "talkgroup": 9 }, "ranges": [[1, 99], [100, 109]], "networks": ["BM"] },
            { "slot": 2, "how": "live", "reason": { "kind": "rule", "talkgroup": 8 }, "ranges": [[1, 3999]], "networks": ["BM"] },
        ])
    );
    assert_eq!(dmr["state"], json!({ "networks": {}, "selected": {} }));

    // Two live slots: say which.
    let (status, body) = bed
        .post("dmr", json!({ "action": "link", "target": "91" }))
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["error"], "Choose slot 1 or slot 2.");
    for (target, slot) in [("9", 2), ("4000", 2), ("abc", 2), ("5000", 1), ("200", 1)] {
        let (status, _) = bed
            .post(
                "dmr",
                json!({ "action": "link", "slot": slot, "target": target }),
            )
            .await;
        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{target} on {slot}"
        );
    }
    let (status, _) = bed
        .post(
            "dmr",
            json!({ "action": "link", "slot": 3, "target": "91" }),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    let mut broker = bed.connect().await;
    let (status, body) = bed
        .post(
            "dmr",
            json!({ "action": "link", "slot": 2, "target": " 3100 " }),
        )
        .await;
    assert_eq!(
        (status, &body["sent"]),
        (StatusCode::ACCEPTED, &json!(["DynTG 2 3100"]))
    );
    broker.expect(published(dmr::TOPIC, "DynTG 2 3100")).await;
    assert_eq!(bed.feed.snapshot().dmr_selected_tg.get(&2), Some(&3100));
    let list = bed.list().await;
    assert_eq!(
        provider(&list, "dmr")["state"]["selected"],
        json!({ "2": 3100 })
    );

    // Slot 1 has two rules with different disconnect calls: both are sent.
    let (status, body) = bed
        .post("dmr", json!({ "action": "unlink", "slot": 1 }))
        .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert_eq!(body["sent"], json!(["DynTG 1 4000", "DynTG 1 4001"]));
    broker.expect(published(dmr::TOPIC, "DynTG 1 4001")).await;
    let (status, _) = bed
        .post("dmr", json!({ "action": "unlink", "slot": 2 }))
        .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    broker.expect(published(dmr::TOPIC, "DynTG 2 4000")).await;
    assert!(bed.feed.snapshot().dmr_selected_tg.is_empty());
}

#[tokio::test]
async fn dmr_with_one_live_slot_needs_no_slot_and_skips_bad_rules() {
    // Simplex carries slot 2 only, so the slot-1 rule doesn't count.
    let rules = "tg_dyn_rewrite = [[2, 1, 4000, 5000, 9, 3999], [1, 1, 4000, 5000, 9, 99]]\n";
    let bed = Bed::new(
        "links-dmr-one",
        &format!("{EXAMPLE}{}", BM.replace("pass_all_pc = [2]\n", rules)),
    )
    .await;
    let list = bed.list().await;
    assert_eq!(
        provider(&list, "dmr")["capabilities"]["targets"]["slots"],
        json!([{ "slot": 2, "how": "live", "reason": { "kind": "rule", "talkgroup": 9 }, "ranges": [[1, 3999]], "networks": ["BM"] }])
    );
    let mut broker = bed.connect().await;
    let (status, _) = bed
        .post("dmr", json!({ "action": "link", "target": "91" }))
        .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    broker.expect(published(dmr::TOPIC, "DynTG 2 91")).await;
    let (status, _) = bed
        .post(
            "dmr",
            json!({ "action": "link", "slot": 1, "target": "91" }),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn a_full_queue_is_reported_as_nothing_sent() {
    let bed = Bed::new("links-full", EXAMPLE).await;
    let (client, events) =
        rumqttc::AsyncClient::new(rumqttc::MqttOptions::new("t", "127.0.0.1", 1), 1);
    drop(events);
    bed.feed.set_commander(Some(client));
    assert_eq!(
        bed.feed.command("x/command", "y"),
        Err(CommandError::Failed)
    );
    let (status, body) = bed.post("ysf", json!({ "action": "unlink" })).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert!(body["error"].as_str().unwrap().contains("too busy"));
}

/// A provider that changes the config, the way one for a gateway without
/// live commands (M17) does.
struct Restarting;

impl Provider for Restarting {
    fn mode(&self) -> &'static str {
        "test"
    }
    fn call_mode(&self) -> &'static str {
        "YSF"
    }
    fn enabled(&self, _: &Config) -> bool {
        true
    }
    fn capabilities(&self, _: &Context<'_>) -> Capabilities {
        Capabilities {
            how: How::Restart,
            reason: None,
            actions: vec![Action::Link],
            targets: Value::Null,
            parrot: None,
        }
    }
    fn state(&self, _: &Snapshot) -> Value {
        Value::Null
    }
    fn plan(&self, ctx: &Context<'_>, _: &LinkRequest) -> Result<Plan, Refusal> {
        Ok(Plan::Config {
            toml: ctx.config_text.replace("color_code = 1", "color_code = 2"),
            restore: None,
        })
    }
}

/// A provider that is never available.
struct Never;

impl Provider for Never {
    fn mode(&self) -> &'static str {
        "never"
    }
    fn call_mode(&self) -> &'static str {
        "M17"
    }
    fn enabled(&self, _: &Config) -> bool {
        true
    }
    fn capabilities(&self, _: &Context<'_>) -> Capabilities {
        Capabilities {
            how: How::Unavailable,
            reason: None,
            actions: Vec::new(),
            targets: Value::Null,
            parrot: None,
        }
    }
    fn state(&self, _: &Snapshot) -> Value {
        Value::Null
    }
    fn plan(&self, _: &Context<'_>, _: &LinkRequest) -> Result<Plan, Refusal> {
        Err(Refusal::new(StatusCode::IM_A_TEAPOT, "unused"))
    }
}

async fn body_of(res: Response) -> (StatusCode, Value) {
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap())
}

#[tokio::test]
async fn a_config_plan_applies_like_put_config_when_idle() {
    let bed = Bed::new("links-config", EXAMPLE).await;
    // Nothing on air: the edited config is applied at once.
    let request = LinkRequest {
        action: Action::Link,
        target: Some("x".into()),
        slot: None,
        confirm: false,
        preview: false,
    };
    let (status, body) = body_of(run(&bed.state, &Restarting, &request).await).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["applied"], true);
    let text = std::fs::read_to_string(&bed.t.paths.config).unwrap();
    assert!(text.contains("color_code = 2"));
    // Unavailable without a reason still says something.
    let (status, body) = body_of(run(&bed.state, &Never, &request).await).await;
    assert_eq!(
        (status, body["error"].as_str()),
        (StatusCode::CONFLICT, Some(NO_CONFIG))
    );
}

// --- BrandMeister device profile (#413, #509) ------------------------------

use crate::dmrid::tests::fetch_tests::{Reply, Server, ok, status};

/// rig-pi5's answer (`GET /v2/device/319257703/profile`, 2026-12-21), with a
/// dynamic, a timed and a blocked group added in the shapes measured on
/// other devices that day.
const PROFILE: &str = r#"{"autoStatic":null,"clusters":[],
"blockedGroups":[{"talkgroup":310,"repeater":319257703,"slot":3,"timeout":0}],
"dynamicSubscriptions":[{"talkgroup":3100,"repeaterid":319257703,"slot":1,"timeout":1797908608}],
"staticSubscriptions":[{"talkgroup":"312752","slot":"1","repeaterid":"319257703"},{"talkgroup":"313136","slot":"2","repeaterid":"319257703"}],
"timedSubscriptions":[{"recordid":1,"repeaterid":319257703,"talkgroup":73452,"slot":2,"data":{"monday":1,"start":84600,"stop":86400}}]}"#;

/// A simplex hotspot's: everything on slot 0, and an auto-static.
const SIMPLEX: &str = r#"{"autoStatic":{"talkgroup":6969,"repeaterid":319257703},"blockedGroups":[],"timedSubscriptions":[],
"staticSubscriptions":[{"talkgroup":"91","slot":"0"}],"dynamicSubscriptions":[{"talkgroup":6969,"slot":0,"timeout":1797908608}]}"#;

/// A talkgroup the host file has no name for.
fn tg(talkgroup: u32) -> Value {
    json!({ "talkgroup": talkgroup, "name": null })
}

/// A slot that passes all talkgroups, with no rule: switched on the radio.
fn pass_all(slot: u8) -> Value {
    let reason = json!({ "kind": "pass_all", "config_key": "dmr.networks[].tg_dyn_rewrite" });
    json!({ "slot": slot, "how": "radio", "reason": reason })
}

/// A radio slot with the five lists (statics, dynamic, timed, auto-static,
/// blocked).
fn radio_slot(slot: u8, lists: [Value; 5]) -> Value {
    let mut out = pass_all(slot);
    for ((_, _, key), list) in profile::Kind::ALL.iter().zip(lists) {
        out[*key] = list;
    }
    out
}

fn bm_with(api: &str, duplex: bool) -> String {
    format!(
        "{}{}",
        EXAMPLE
            .replace("duplex = false", &format!("duplex = {duplex}"))
            .replacen(
                "[dmr]\n",
                &format!("[dmr]\nbrandmeister_api = \"{api}\"\n"),
                1
            ),
        BM.replace(
            "pass_all_pc = [2]\n",
            "id = 319257703\npass_all_tg = [1, 2]\npass_all_pc = [1, 2]\n"
        )
    )
}

#[tokio::test]
async fn dmr_lists_each_kind_of_brandmeister_group_per_slot() {
    let server = Server::start(|_, _| ok(PROFILE, "\"x\"")).await;
    let bed = Bed::new("links-profile", &bm_with(&server.url("/v2/"), true)).await;
    std::fs::write(
        bed.t.paths.hostfiles_dir.join("groups.txt"),
        "{\n\"313136\": \"Missouri Statewide\"\n}\n",
    )
    .unwrap();
    // FerroSpot's own selection is its own field, whatever BrandMeister has.
    bed.feed.set_dmr_selected(1, Some(91));
    let list = bed.list().await;
    let dmr = provider(&list, "dmr");
    let targets = &dmr["capabilities"]["targets"];
    let dynamic = json!([{ "talkgroup": 3100, "name": null, "until": 1_797_908_608_u64 }]);
    let missouri = json!([{ "talkgroup": 313_136, "name": "Missouri Statewide" }]);
    let (none, blocked) = (json!([]), json!([tg(310)]));
    assert_eq!(
        targets["slots"],
        json!([
            radio_slot(
                1,
                [
                    json!([tg(312_752)]),
                    dynamic,
                    none.clone(),
                    none.clone(),
                    blocked.clone()
                ]
            ),
            radio_slot(
                2,
                [missouri, none.clone(), json!([tg(73452)]), none, blocked]
            ),
        ])
    );
    assert_eq!(dmr["state"]["selected"], json!({ "1": 91 }));
    assert_eq!(targets["profile"]["source"], "brandmeister_api");
    assert_eq!(targets["profile"]["network"], "BM");
    assert_eq!(targets["profile"]["editable"], false);
    assert!(targets["profile"]["fetched_at"].as_u64().unwrap() > 1_700_000_000);
    let asked = server.request(0);
    assert!(
        asked.starts_with("get /v2/device/319257703/profile http/1.1"),
        "{asked}"
    );
    // Public: no key is sent.
    assert!(!asked.contains("authorization"), "{asked}");
    // Cached: the next lists ask nobody, watched (it's younger than 30 s)
    // or not, signed in or a viewer.
    let again = bed.list().await;
    assert_eq!(provider(&again, "dmr")["capabilities"]["targets"], *targets);
    let watched = bed.list_query("?watch=dmr").await;
    assert_eq!(
        provider(&watched, "dmr")["capabilities"]["targets"],
        *targets
    );
    let viewer = Request::get(format!("{PATH}?watch=dmr"))
        .body(Body::empty())
        .unwrap();
    assert_eq!(bed.send(viewer).await.0, StatusCode::OK);
    assert_eq!(server.count(), 1);
}

/// The API key end to end (#508): checked with `getRepeater` on a fake
/// `BrandMeister`, shown to a session only, and never in the answer.
#[tokio::test]
async fn the_api_key_check_is_shown_signed_in_without_the_key() {
    let key = "planted-links-key-508";
    let server = Server::start(move |_, head| {
        if !head.contains("getrepeater") {
            ok(PROFILE, "\"x\"")
        } else if head.contains(&format!("authorization: bearer {key}")) {
            status(200, "")
        } else {
            status(401, "")
        }
    })
    .await;
    let config = bm_with(&server.url("/v2/"), true).replace(
        "id = 319257703\n",
        &format!("id = 319257703\napi_key = \"{key}\"\n"),
    );
    let mut bed = Bed::new("links-api-key", &config).await;
    let report = bed
        .key_reports
        .wait_for(Option::is_some)
        .await
        .unwrap()
        .clone();
    assert_eq!(report.unwrap().status, crate::bm_api::KeyStatus::Valid);
    let list = bed.list().await;
    let shown = &provider(&list, "dmr")["capabilities"]["targets"]["api_key"];
    assert_eq!(shown["network"], "BM");
    assert_eq!(shown["status"], "valid");
    assert!(shown["checked_at"].as_u64().unwrap() > 1_700_000_000);
    assert!(!list.to_string().contains(key));
    // A viewer (the anonymous view) doesn't learn about the key.
    let (_, viewed) = bed
        .send(Request::get(PATH).body(Body::empty()).unwrap())
        .await;
    let targets = &provider(&viewed, "dmr")["capabilities"]["targets"];
    assert!(
        targets["slots"].is_array() && targets["api_key"].is_null(),
        "{viewed}"
    );
    let asked: Vec<String> = (0..server.count()).map(|i| server.request(i)).collect();
    assert!(
        asked
            .iter()
            .any(|h| h.starts_with("get /v2/device/319257703/action/getrepeater ")),
        "{asked:?}"
    );
}

/// A `groups.txt` the user put there in the line form (docs/nextion.md)
/// names the statics too.
#[tokio::test]
async fn dmr_names_a_static_from_a_line_form_groups_file() {
    let server = Server::start(|_, _| ok(PROFILE, "\"x\"")).await;
    let bed = Bed::new("links-lines", &bm_with(&server.url("/v2/"), true)).await;
    std::fs::write(
        bed.t.paths.hostfiles_dir.join("groups.txt"),
        "313136 Missouri Statewide\n",
    )
    .unwrap();
    let list = bed.list().await;
    let slots = &provider(&list, "dmr")["capabilities"]["targets"]["slots"];
    assert_eq!(
        slots[1]["statics"],
        json!([{ "talkgroup": 313_136, "name": "Missouri Statewide" }])
    );
}

#[tokio::test]
async fn dmr_profiles_that_cannot_be_read_show_nothing_and_back_off() {
    for (tag, reply) in [
        ("links-profile-fail", status(500, "")),
        ("links-profile-429", status(429, "Retry-After: 600\r\n")),
    ] {
        let server = Server::start(move |_, _| reply.clone()).await;
        let bed = Bed::new(tag, &bm_with(&server.url("/v2"), true)).await;
        for _ in 0..2 {
            let list = bed.list_query("?watch=dmr").await;
            let caps = &provider(&list, "dmr")["capabilities"];
            assert_eq!(caps.get("error"), None);
            assert_eq!(caps["targets"].get("profile"), None);
            // The lists are left out, not empty: unknown isn't none.
            assert_eq!(caps["targets"]["slots"], json!([pass_all(1), pass_all(2)]));
        }
        // Backing off, watched or not: one try only.
        assert_eq!(server.count(), 1, "{tag}");
    }
}

#[tokio::test]
async fn simplex_groups_on_slot_zero_show_on_the_hotspots_slot() {
    // `x-ratelimit-remaining: 0` doesn't stop this answer being used.
    let reply = ok(SIMPLEX, "\"x\"\r\nx-ratelimit-remaining: 0");
    let server = Server::start(move |_, _| reply.clone()).await;
    let bed = Bed::new("links-profile-simplex", &bm_with(&server.url("/v2"), false)).await;
    let list = bed.list().await;
    let dynamic = json!([{ "talkgroup": 6969, "name": null, "until": 1_797_908_608_u64 }]);
    assert_eq!(
        provider(&list, "dmr")["capabilities"]["targets"]["slots"],
        json!([radio_slot(
            2,
            [
                json!([tg(91)]),
                dynamic,
                json!([]),
                json!([tg(6969)]),
                json!([])
            ]
        )])
    );
}

#[tokio::test]
async fn profiles_need_a_brandmeister_network_and_a_good_answer() {
    let none = std::path::Path::new("/nonexistent");
    let fresh = profile::FRESH;
    // Not `BrandMeister`: nothing asked.
    let tgif =
        ferrospot_config::load_toml(&bm_with(OFFLINE, true).replace("master.brandmeister", "tgif"))
            .unwrap();
    assert_eq!(profile::read(&tgif, none, fresh).await, None);
    // A 304, an answer that isn't a profile, and no answer at all.
    for reply in [
        status(304, ""),
        ok(r#"[{"talkgroup":"91","slot":"1"}]"#, "\"x\""),
        Reply::Silent,
    ] {
        let server = Server::start(move |_, _| reply.clone()).await;
        let config = ferrospot_config::load_toml(&bm_with(&server.url("/v2"), true)).unwrap();
        assert_eq!(profile::read(&config, none, fresh).await, None);
    }
}

#[test]
fn profiles_back_off_doubling_to_half_an_hour() {
    use std::time::Duration;
    assert_eq!(profile::backoff(1), Duration::from_secs(30));
    assert_eq!(profile::backoff(2), Duration::from_mins(1));
    assert_eq!(profile::backoff(4), Duration::from_mins(4));
    assert_eq!(profile::backoff(99), profile::MAX_BACKOFF);
}

fn group(kind: profile::Kind, slot: u8, talkgroup: u32, until: Option<u64>) -> profile::Group {
    profile::Group {
        kind,
        slot,
        talkgroup,
        name: None,
        until,
    }
}

#[test]
fn profiles_parse_each_kind_and_skip_the_rest() {
    use profile::Kind;
    let body = br#"{
        "staticSubscriptions":[{"talkgroup":"312752","slot":"1"},{"talkgroup":"x","slot":"1"},{"talkgroup":"9","slot":"4"},{"slot":"1"}],
        "dynamicSubscriptions":[{"talkgroup":3100,"slot":1,"timeout":1797908608},{"talkgroup":91,"slot":2,"timeout":0}],
        "timedSubscriptions":[{"talkgroup":73452,"slot":1,"data":{"monday":1}},{"talkgroup":73452,"slot":1,"data":{"tuesday":1}}],
        "autoStatic":{"talkgroup":6969,"repeaterid":732076602},
        "blockedGroups":[{"talkgroup":310,"repeater":312100,"slot":3,"timeout":0}],
        "clusters":[]
    }"#;
    assert_eq!(
        profile::parse(body).unwrap(),
        [
            group(Kind::Static, 1, 312_752, None),
            group(Kind::Dynamic, 1, 3100, Some(1_797_908_608)),
            group(Kind::Dynamic, 2, 91, None),
            group(Kind::Timed, 1, 73452, None),
            group(Kind::AutoStatic, 0, 6969, None),
            group(Kind::Blocked, 3, 310, None),
        ]
    );
    // Empty lists sent as `{}`, and a `null` auto-static, are nothing.
    let empty = br#"{"staticSubscriptions":[],"dynamicSubscriptions":{},"timedSubscriptions":{},"autoStatic":null,"blockedGroups":{}}"#;
    assert_eq!(profile::parse(empty).unwrap(), []);
    assert!(profile::parse(b"nope").is_err());
}

#[test]
fn a_group_is_on_its_slot_slot_three_on_both_and_slot_zero_on_a_simplex_hotspot() {
    let on = |slot, at, duplex| group(profile::Kind::Blocked, slot, 1, None).on(at, duplex);
    assert!(on(1, 1, true) && !on(1, 2, true));
    assert!(on(3, 1, true) && on(3, 2, true));
    assert!(on(0, 2, false) && !on(0, 2, true));
}

/// A profile is a download (SR-10): any answer must parse or fail without a
/// panic, and what parses stays in bounds.
#[test]
fn arbitrary_profiles_parse_or_fail_within_bounds() {
    // Bytes that keep a mutated profile close to JSON.
    const JSONISH: &[u8] = b"{}[],:\"0123456789-.e trufalsn";
    fn check(body: &[u8]) {
        let Ok(groups) = profile::parse(body) else {
            return;
        };
        assert!(
            groups.len() <= profile::MAX_GROUPS,
            "{} groups",
            groups.len()
        );
        for g in groups {
            assert!(g.slot <= 3, "slot {}", g.slot);
            assert!((1..=0x00FF_FFFF).contains(&g.talkgroup), "{}", g.talkgroup);
        }
    }
    // Deterministic LCG, so a failure reproduces.
    let mut state: u32 = 0x5EED;
    let mut next = move || {
        state = state.wrapping_mul(1_103_515_245).wrapping_add(12_345);
        state.to_be_bytes()[1]
    };
    for _ in 0..2_000 {
        let len = usize::from(next()) * 2;
        let random: Vec<u8> = (0..len).map(|_| next()).collect();
        check(&random);
    }
    for fixture in [PROFILE, SIMPLEX] {
        for _ in 0..3_000 {
            let mut body = fixture.as_bytes().to_vec();
            for _ in 0..=next() % 4 {
                let at = (usize::from(next()) << 8 | usize::from(next())) % body.len().max(1);
                match next() % 4 {
                    0 if !body.is_empty() => {
                        body[at] = JSONISH[usize::from(next()) % JSONISH.len()];
                    }
                    1 if !body.is_empty() => body[at] = next(),
                    2 if !body.is_empty() => {
                        let end = (at + usize::from(next() % 16)).min(body.len());
                        body.drain(at..end);
                    }
                    _ => body.truncate(at),
                }
            }
            check(&body);
        }
    }
    // More groups than are kept, and numbers out of every range.
    let statics: Vec<String> = (1..=300)
        .map(|tg| format!(r#"{{"talkgroup":{tg},"slot":1}}"#))
        .chain([
            r#"{"talkgroup":16777216,"slot":1}"#.into(),
            r#"{"talkgroup":0,"slot":1}"#.into(),
            r#"{"talkgroup":-1,"slot":1}"#.into(),
            r#"{"talkgroup":"99999999999999999999","slot":1}"#.into(),
            r#"{"talkgroup":1,"slot":256}"#.into(),
            r#"{"talkgroup":1,"slot":1.5}"#.into(),
            r#"{"talkgroup":[1],"slot":{}}"#.into(),
        ])
        .collect();
    let body = format!(r#"{{"staticSubscriptions":[{}]}}"#, statics.join(","));
    assert_eq!(
        profile::parse(body.as_bytes()).unwrap().len(),
        profile::MAX_GROUPS
    );
    check(body.as_bytes());
}

#[tokio::test]
async fn dstar_links_and_unlinks_through_the_gateway_remote_control() {
    use crate::dstar::remote::tests::{Fake, link_record};
    let off = Bed::new("links-dstar-off", EXAMPLE).await;
    let list = off.list().await;
    assert_eq!(
        provider(&list, "dstar")["capabilities"]["how"],
        "unavailable"
    );
    let (status, _) = off
        .post("dstar", json!({ "action": "link", "target": "XRF757 C" }))
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "D-Star off");

    let bed = Bed::new(
        "links-dstar",
        &format!("{EXAMPLE}\n[dstar]\nenabled = true\n"),
    )
    .await;
    let list = bed.list().await;
    let d = provider(&list, "dstar");
    assert_eq!(d["call_mode"], "D-Star");
    assert_eq!(d["capabilities"]["how"], "live");
    assert_eq!(
        d["capabilities"]["targets"]["prefixes"],
        json!(["XRF", "DCS", "XLX"])
    );
    assert_eq!(d["capabilities"]["parrot"]["urcall"], "       E");
    assert_eq!(d["state"], json!({ "links": null }));

    // Refused before the gateway is asked.
    for (target, says) in [
        ("", "Choose a reflector"),
        ("YSF123 C", "isn't a D-Star reflector module"),
        ("REF001 C", "REF reflectors need DPlus"),
    ] {
        let (status, body) = bed
            .post("dstar", json!({ "action": "link", "target": target }))
            .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{target}");
        assert!(
            body["error"].as_str().unwrap().contains(says),
            "{target}: {body}"
        );
    }

    // No gateway listening: nothing changed, and the answer says so.
    let idle = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    *dstar::TEST_ADDR.lock().unwrap() = Some(idle.local_addr().unwrap());
    let (status, body) = bed
        .post("dstar", json!({ "action": "link", "target": "XRF757 C" }))
        .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{body}");
    assert!(
        body["error"]
            .as_str()
            .unwrap()
            .contains("didn't take the change")
    );

    // A gateway that refuses the unlink: nothing reported as done.
    let refusing = Fake::start("dstar-pw", link_record("XRF757 C", 0, 1), &[b"UNL"]);
    *dstar::TEST_ADDR.lock().unwrap() = Some(refusing.addr);
    let (status, body) = bed.post("dstar", json!({ "action": "unlink" })).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{body}");
    assert!(
        body["error"]
            .as_str()
            .unwrap()
            .contains("didn't take the change")
    );

    let fake = Fake::start("dstar-pw", link_record("XRF757 C", 0, 1), &[]);
    *dstar::TEST_ADDR.lock().unwrap() = Some(fake.addr);
    // As radios type it, without the space.
    let (status, body) = bed
        .post("dstar", json!({ "action": "link", "target": "xrf757c" }))
        .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    let rpt = dstar_repeater(
        &ferrospot_config::load_toml(&format!("{EXAMPLE}\n[dstar]\nenabled = true\n")).unwrap(),
    );
    assert_eq!(
        body["sent"],
        json!([format!("link {} to XRF757 C", rpt.trim())])
    );
    // The links read back are in the snapshot.
    assert_eq!(
        bed.feed.snapshot().dstar_links.unwrap()[0].reflector,
        "XRF757 C"
    );
    let (status, body) = bed.post("dstar", json!({ "action": "unlink" })).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    let seen = fake.seen.lock().unwrap().clone();
    let tags: Vec<_> = seen
        .iter()
        .map(|r| String::from_utf8_lossy(&r[..3]).into_owned())
        .collect();
    // Link, read back; read, unlink the one link, read back.
    assert_eq!(tags, ["LNK", "GRP", "GRP", "UNL", "GRP"]);
    assert_eq!(&seen[3][15..], b"XRF757 C");

    // A missing password file.
    std::fs::remove_file(bed.t.paths.dstar_remote_pass()).unwrap();
    let (status, body) = bed.post("dstar", json!({ "action": "unlink" })).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert!(
        body["error"]
            .as_str()
            .unwrap()
            .contains("control password is missing")
    );
    *dstar::TEST_ADDR.lock().unwrap() = None;
    // Without a test gateway, the real loopback port.
    assert_eq!(dstar::addr(), crate::dstar::remote_addr());
}

#[tokio::test]
async fn dstar_dplus_targets_and_a_call_that_panics() {
    // With DPlus on, REF reflectors are targets too.
    let dplus = Bed::new(
        "links-dstar-dplus",
        &format!("{EXAMPLE}\n[dstar]\nenabled = true\ndplus = true\n"),
    )
    .await;
    let list = dplus.list().await;
    assert_eq!(
        provider(&list, "dstar")["capabilities"]["targets"]["prefixes"],
        json!(["XRF", "DCS", "XLX", "REF"])
    );

    // A call that panics is a plain failure, not a dropped request.
    let response = run_call(
        &dplus.state,
        &dstar::Dstar,
        &LinkRequest {
            action: Action::Unlink,
            target: None,
            slot: None,
            confirm: false,
            preview: false,
        },
        "unlink".into(),
        Box::new(|| panic!("the gateway call broke")),
        None,
    )
    .await;
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
}

/// Seven bytes with the last character across byte 6 used to panic the
/// whole server while the space went in (#566); now it is refused.
#[tokio::test]
async fn dstar_refuses_a_seven_byte_target_with_a_wide_character() {
    let bed = Bed::new(
        "links-dstar-wide",
        &format!("{EXAMPLE}\n[dstar]\nenabled = true\n"),
    )
    .await;
    for target in ["XRF75é", "xrf75é"] {
        let (status, body) = bed
            .post("dstar", json!({ "action": "link", "target": target }))
            .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{target}: {body}");
        assert_eq!(
            body["error"],
            "XRF75é isn't a D-Star reflector module. Write it like XRF757 C, DCS001 C or XLX020 A."
        );
    }
    // The server still answers.
    let list = bed.list().await;
    assert_eq!(provider(&list, "dstar")["capabilities"]["how"], "live");
}

/// A target is text from a request: whatever it holds, every provider
/// refuses it with a 422 and never panics (#566). Each target carries a
/// character outside ASCII, so none of them is valid.
#[tokio::test]
async fn arbitrary_unicode_targets_are_refused_without_a_panic() {
    // ASCII that looks like targets, plus two-, three- and four-byte characters.
    const CHARS: &[char] = &[
        'X', 'R', 'F', 'D', 'C', 'S', 'M', '1', '7', '0', '5', '-', ' ', 'a', 'é', 'ß', 'Ω', '€',
        '中', '😀',
    ];
    const WIDE: &[char] = &['é', 'ß', 'Ω', '€', '中', '😀'];
    // Deterministic LCG, so a failure reproduces.
    let mut state: u32 = 0x0566;
    let mut next = move |n: usize| {
        state = state.wrapping_mul(1_103_515_245).wrapping_add(12_345);
        usize::from(state.to_be_bytes()[1]) % n
    };
    let mut targets: Vec<String> = Vec::new();
    for _ in 0..150 {
        let mut t: Vec<char> = (0..=next(10)).map(|_| CHARS[next(CHARS.len())]).collect();
        let at = next(t.len() + 1);
        t.insert(at, WIDE[next(WIDE.len())]);
        targets.push(t.into_iter().collect());
    }
    // Every 7-byte split of a two-byte character after five or six ASCII ones.
    for wide in WIDE {
        for head in ["XRF75", "XRF757", "DCS00", "M17-M", "FCS00"] {
            targets.push(format!("{head}{wide}"));
            targets.push(format!("{head}{wide} C"));
        }
    }

    let dmr = format!(
        "{}{}",
        EXAMPLE.replace("duplex = false", "duplex = true"),
        BM.replace(
            "pass_all_pc = [2]\n",
            "tg_dyn_rewrite = [[2, 1, 4000, 5000, 8, 3999, 9]]\npass_all_pc = [2]\n"
        )
    );
    let dstar = format!("{EXAMPLE}\n[dstar]\nenabled = true\ndplus = true\n");
    let m17 = Bed::new("links-any-m17", &sx1255_linked()).await;
    std::fs::write(m17.t.paths.hostfiles_dir.join("M17Hosts.txt"), M17_HOSTS).unwrap();
    let beds = [
        ("ysf", Bed::new("links-any-ysf", EXAMPLE).await),
        ("dmr", Bed::new("links-any-dmr", &dmr).await),
        ("dstar", Bed::new("links-any-dstar", &dstar).await),
        ("m17", m17),
    ];
    for (mode, bed) in &beds {
        let list = bed.list().await;
        let how = &provider(&list, mode)["capabilities"]["how"];
        assert_ne!(how, "unavailable", "{mode} must read the target");
        for target in &targets {
            let (status, body) = bed
                .post(
                    mode,
                    json!({ "action": "link", "slot": 2, "target": target }),
                )
                .await;
            assert_eq!(
                status,
                StatusCode::UNPROCESSABLE_ENTITY,
                "{mode} {target:?}: {body}"
            );
            assert!(body["error"].is_string(), "{mode} {target:?}: {body}");
        }
    }
}

const SX1255: &str = include_str!("../../../../examples/sx1255.toml");

/// The SX1255 example is receive-only (#502); these tests start linked.
fn sx1255_linked() -> String {
    let linked = SX1255.replace(
        "announce_links = false\n",
        "reflector = \"M17-M17\"\nmodule = \"C\"\nannounce_links = false\n",
    );
    assert_ne!(linked, SX1255, "the example's [m17] section moved");
    linked
}
const M17_HOSTS: &str = "# M17Hosts.txt\nM17-M17 192.0.2.10 17000\nM17-XOR 192.0.2.11 17000\n";

#[tokio::test]
async fn m17_links_and_unlinks_through_the_config_when_idle() {
    let bed = Bed::new("links-m17", &sx1255_linked()).await;
    std::fs::write(bed.t.paths.hostfiles_dir.join("M17Hosts.txt"), M17_HOSTS).unwrap();
    let list = bed.list().await;
    let m17 = provider(&list, "m17");
    assert_eq!(m17["call_mode"], "M17");
    assert_eq!(m17["capabilities"]["how"], "restart");
    assert_eq!(
        m17["capabilities"]["targets"]["reflectors"],
        json!(["M17-M17", "M17-XOR"])
    );
    assert_eq!(m17["capabilities"]["targets"]["own"], json!([]));
    assert_eq!(
        m17["capabilities"]["targets"]["current"],
        json!({"reflector": "M17-M17", "module": "C"})
    );
    assert_eq!(m17["capabilities"]["parrot"]["destination"], "ECHO");
    // No M17 feed state yet.
    assert_eq!(m17["state"], json!({ "linked": null }));
    // YSF and DMR are off on this radio.
    assert_eq!(provider(&list, "ysf")["capabilities"]["how"], "unavailable");

    let (status, body) = bed
        .post("m17", json!({"action": "link", "target": "m17-xor a"}))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["applied"], true);
    let config =
        ferrospot_config::load_toml(&std::fs::read_to_string(&bed.t.paths.config).unwrap())
            .unwrap();
    assert_eq!(config.m17.reflector.as_deref(), Some("M17-XOR"));
    assert_eq!(config.m17.module.as_deref(), Some("A"));
    let ini = std::fs::read_to_string(bed.t.paths.rendered_dir.join("m17-gateway.ini")).unwrap();
    assert!(
        ini.contains("[Reflector]\nName=M17-XOR\nModule=A\n"),
        "{ini}"
    );

    let (status, body) = bed.post("m17", json!({"action": "unlink"})).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let config =
        ferrospot_config::load_toml(&std::fs::read_to_string(&bed.t.paths.config).unwrap())
            .unwrap();
    assert_eq!((config.m17.reflector, config.m17.module), (None, None));
}

#[tokio::test]
async fn m17_refuses_targets_it_does_not_know() {
    let bed = Bed::new("links-m17-bad", SX1255).await;
    // No reflector list yet.
    let (status, body) = bed
        .post("m17", json!({"action": "link", "target": "M17-M17 C"}))
        .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{body}");
    assert_eq!(
        provider(&bed.list().await, "m17")["capabilities"]["targets"]["reflectors"],
        json!([])
    );
    std::fs::write(bed.t.paths.hostfiles_dir.join("M17Hosts.txt"), M17_HOSTS).unwrap();
    for (target, says) in [
        ("M17-M17", "a reflector and a module"),
        ("M17-M17 C D", "a reflector and a module"),
        ("M17-M17 7", "one letter"),
        ("M17-NOPE C", "isn't in the M17 reflector list"),
    ] {
        let (status, body) = bed
            .post("m17", json!({"action": "link", "target": target}))
            .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{target}: {body}");
        assert!(
            body["error"].as_str().unwrap().contains(says),
            "{target}: {body}"
        );
    }
    let (status, _) = bed.post("m17", json!({"action": "link"})).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    // An MMDVM hotspot has M17 off.
    let other = Bed::new("links-m17-off", EXAMPLE).await;
    let (status, _) = other.post("m17", json!({"action": "unlink"})).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(
        provider(&other.list().await, "m17")["capabilities"]["how"],
        "unavailable"
    );
}

/// A module the reflector doesn't list is refused before anything is sent
/// (#819: m17-gateway would drop the link and stay unlinked); a reflector
/// with no module list, or one of your own, isn't checked.
#[tokio::test]
async fn m17_refuses_a_module_the_reflector_does_not_list() {
    let own = sx1255_linked() + "\n[hostfiles.own]\nm17 = [\"M17-OWN 192.0.2.30 17000\"]\n";
    let bed = Bed::new("links-m17-module", &own).await;
    let dir = &bed.t.paths.hostfiles_dir;
    std::fs::write(
        dir.join("M17Hosts.txt"),
        format!("{M17_HOSTS}M17-OWN 192.0.2.12 17000\n"),
    )
    .unwrap();
    std::fs::write(
        dir.join("reflectors.json"),
        r#"{"lists": {"m17": {"entries": [
            {"designator": "XOR", "modules": [{"module": "A"}, {"module": "C"}]},
            {"designator": "M17"},
            {"designator": "OWN", "modules": [{"module": "A"}]}]}}}"#,
    )
    .unwrap();
    let (status, body) = bed
        .post("m17", json!({"action": "link", "target": "M17-XOR B"}))
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert_eq!(
        body["error"],
        "M17-XOR has no module B; it lists A, C. Nothing was changed: choose one of its modules."
    );
    let config =
        ferrospot_config::load_toml(&std::fs::read_to_string(&bed.t.paths.config).unwrap())
            .unwrap();
    assert_eq!(
        config.m17.reflector.as_deref(),
        Some("M17-M17"),
        "the link stays"
    );
    for target in ["M17-XOR C", "M17-M17 Q", "M17-OWN Z"] {
        let (status, body) = bed
            .post("m17", json!({"action": "link", "target": target}))
            .await;
        assert_eq!(status, StatusCode::OK, "{target}: {body}");
    }
}

/// A module the list marks encrypted is refused in words of its own, and
/// a reflector whose modules are all encrypted is refused, never read as
/// one with no module list (#971). Only the clear modules are offered.
#[tokio::test]
async fn m17_refuses_encrypted_modules() {
    let bed = Bed::new("links-m17-encrypted", &sx1255_linked()).await;
    let dir = &bed.t.paths.hostfiles_dir;
    std::fs::write(
        dir.join("M17Hosts.txt"),
        format!("{M17_HOSTS}M17-SEC 192.0.2.13 17000\nM17-ENC 192.0.2.14 17000\n"),
    )
    .unwrap();
    std::fs::write(
        dir.join("reflectors.json"),
        r#"{"lists": {"m17": {"entries": [
            {"designator": "SEC", "modules": [{"module": "C"}, {"module": "E", "encrypted": true}, {"module": "K", "encrypted": false}]},
            {"designator": "ENC", "modules": [{"module": "A", "encrypted": true}, {"module": "B", "encrypted": true}]}]}}}"#,
    )
    .unwrap();
    for (target, says) in [
        (
            "M17-SEC E",
            "M17-SEC's module E is encrypted, which the hotspot can't use; it lists C, K. Nothing was changed: choose one of its modules.",
        ),
        (
            "M17-SEC B",
            "M17-SEC has no module B; it lists C, K. Nothing was changed: choose one of its modules.",
        ),
        (
            "M17-ENC A",
            "M17-ENC's modules are all encrypted, which the hotspot can't use. Nothing was changed: choose another reflector.",
        ),
        (
            "M17-ENC Z",
            "M17-ENC's modules are all encrypted, which the hotspot can't use. Nothing was changed: choose another reflector.",
        ),
    ] {
        let (status, body) = bed
            .post("m17", json!({"action": "link", "target": target}))
            .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{target}: {body}");
        assert_eq!(body["error"], says, "{target}");
    }
    let config =
        ferrospot_config::load_toml(&std::fs::read_to_string(&bed.t.paths.config).unwrap())
            .unwrap();
    assert_eq!(
        config.m17.reflector.as_deref(),
        Some("M17-M17"),
        "the link stays"
    );
    for target in ["M17-SEC C", "M17-SEC K"] {
        let (status, body) = bed
            .post("m17", json!({"action": "link", "target": target}))
            .await;
        assert_eq!(status, StatusCode::OK, "{target}: {body}");
    }
}

/// The M17 feed's link (#275) is what M17 link control reports.
#[test]
fn m17_state_is_m17_gateways_link_from_the_feed() {
    let mut snapshot = Snapshot::default();
    snapshot.apply(
        "m17-gateway",
        br#"{"link":{"timestamp":"t","action":"linking","reason":"established","reflector":"M17-M17","module":"C","protocol":"m17"}}"#,
        "now",
    );
    assert_eq!(
        m17::M17.state(&snapshot),
        json!({ "gateway": { "action": "linking", "reason": "established", "reflector": "M17-M17", "module": "C", "since": "t" } })
    );
}

#[test]
fn m17_state_reads_the_feeds_link_when_there_is_one() {
    let snapshot = Snapshot::default();
    assert_eq!(m17::M17.state(&snapshot), json!({ "linked": null }));
    let ctx_text = "not toml [";
    let paths = crate::apply::tests::TempLayout::new("m17-plan")
        .paths
        .clone();
    let config = ferrospot_config::load_toml(SX1255).unwrap();
    let ctx = Context {
        config: &config,
        config_text: ctx_text,
        paths: &paths,
        profile: None,
        api_key: None,
        viewer: false,
    };
    let request = LinkRequest {
        action: Action::Unlink,
        target: None,
        slot: None,
        confirm: false,
        preview: false,
    };
    let refusal = m17::M17.plan(&ctx, &request).err().unwrap();
    assert_eq!(refusal.status, StatusCode::CONFLICT);
}

/// The web panel's *Stop waiting* (#704): a link request held while an M17
/// call is on air is dropped with its connection, and then nothing is
/// written, also once the call has ended.
#[tokio::test]
async fn an_m17_request_dropped_while_it_waits_for_a_call_changes_nothing() {
    let linked = sx1255_linked();
    let bed = Bed::new("links-m17-drop", &linked).await;
    std::fs::write(bed.t.paths.hostfiles_dir.join("M17Hosts.txt"), M17_HOSTS).unwrap();
    // The bed's own state has no live shutdown channel, which ends a wait.
    let (_running, shutdown) = watch::channel(false);
    let services = Arc::new(Recorder::default());
    let state = Arc::new(crate::app::State::with_shutdown(
        bed.t.paths.clone(),
        services.clone(),
        shutdown,
        Arc::clone(&bed.auth),
    ));
    let feed = Arc::clone(&state.feed);
    feed.apply(
        "m17-gateway",
        br#"{"M17":{"timestamp":"t1","src_callsign":"N0CALL","dst_callsign":"M17-M17 C","source":"rf","action":"start","traffic_type":"audio","can":0}}"#,
        "t1",
    );
    let held = tokio::spawn(async move {
        let request = LinkRequest {
            action: Action::Link,
            target: Some("M17-XOR A".into()),
            slot: None,
            confirm: false,
            preview: false,
        };
        run(&state, &m17::M17, &request).await
    });
    // It waits for the call: listed as a wait, nothing written.
    for _ in 0..400 {
        if !feed.waits().list().is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    assert_eq!(feed.waits().list().len(), 1, "the request waits");
    let config = || std::fs::read_to_string(&bed.t.paths.config).unwrap();
    assert_eq!(config(), linked);
    // The browser gives up: the server drops the request's future.
    held.abort();
    assert!(held.await.unwrap_err().is_cancelled());
    assert!(feed.waits().list().is_empty(), "the wait went with it");
    feed.apply(
        "m17-gateway",
        br#"{"M17":{"timestamp":"t2","source":"rf","action":"end","duration":1.0,"ber":0.0}}"#,
        "t2",
    );
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    assert_eq!(config(), linked, "nothing applied after the call ended");
    assert!(!bed.t.paths.rendered_dir.join("m17-gateway.ini").exists());
    assert!(services.restarted.lock().unwrap().is_empty());
}

/// A reflector of your own (#740) links like a listed one: with no
/// downloaded list at all, and in place of a listed entry of the same name.
#[tokio::test]
async fn m17_links_to_a_reflector_of_your_own() {
    let own = "\n[hostfiles.own]\nm17 = [\"URF999 urf.example.org 17000\", \"M17-SEC 44.6.128.98 17000\", \"M17-XOR 198.51.100.5 17010\"]\n";
    let bed = Bed::new("links-m17-own", &format!("{SX1255}{own}")).await;
    let targets = |list: &Value| provider(list, "m17")["capabilities"]["targets"].clone();
    // The picker is told which are yours (the *Yours* tag), in name order.
    let listed = targets(&bed.list().await);
    assert_eq!(
        listed["reflectors"],
        json!(["M17-SEC", "M17-XOR", "URF999"])
    );
    assert_eq!(
        listed["own"],
        json!([
            {"name": "M17-SEC", "address": "44.6.128.98", "replaces": false},
            {"name": "M17-XOR", "address": "198.51.100.5", "replaces": false},
            {"name": "URF999", "address": "urf.example.org", "replaces": false},
        ])
    );
    let (status, body) = bed
        .post("m17", json!({"action": "link", "target": "M17-SEC A"}))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let rendered = &bed.t.paths.rendered_dir;
    let ini = std::fs::read_to_string(rendered.join("m17-gateway.ini")).unwrap();
    assert!(
        ini.contains("[Reflector]\nName=M17-SEC\nModule=A\n"),
        "{ini}"
    );
    let hosts = std::fs::read_to_string(rendered.join("M17Hosts-own.txt")).unwrap();
    assert!(hosts.contains("M17-SEC 44.6.128.98 17000\n"), "{hosts}");
    // Linking rewrote the config: your entries are still in it.
    let config =
        ferrospot_config::load_toml(&std::fs::read_to_string(&bed.t.paths.config).unwrap())
            .unwrap();
    assert_eq!(config.hostfiles.own.m17.len(), 3);

    // With the downloaded list: it keeps its order, one M17-XOR (yours, in
    // the downloaded one's place), and a reflector only you have goes where
    // its name sorts, not in a group at the top.
    std::fs::write(bed.t.paths.hostfiles_dir.join("M17Hosts.txt"), M17_HOSTS).unwrap();
    let listed = targets(&bed.list().await);
    assert_eq!(
        listed["reflectors"],
        json!(["M17-M17", "M17-SEC", "M17-XOR", "URF999"])
    );
    let replaces: Vec<&Value> = listed["own"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| &o["replaces"])
        .collect();
    assert_eq!(replaces, [&json!(false), &json!(true), &json!(false)]);
}

/// The files rendered from the config on disk, as at start, with
/// m17-gateway's control service on the layout's own socket; that socket.
fn m17_control_ini(bed: &Bed) -> std::path::PathBuf {
    crate::apply::reconcile(&bed.t.paths, &Recorder::default()).unwrap();
    let socket = bed.t.paths.m17_control_socket.clone();
    let ini = std::fs::read_to_string(bed.t.paths.rendered_dir.join("m17-gateway.ini")).unwrap();
    assert!(
        ini.contains(&format!("Socket={}\n", socket.display())),
        "{ini}"
    );
    let _ = std::fs::remove_file(&socket);
    socket
}

/// The startup link: the config's `[m17]` link, and what the rendered INI
/// names.
fn m17_startup(bed: &Bed) -> (Option<String>, Option<String>, String) {
    let config =
        ferrospot_config::load_toml(&std::fs::read_to_string(&bed.t.paths.config).unwrap())
            .unwrap();
    let ini = std::fs::read_to_string(bed.t.paths.rendered_dir.join("m17-gateway.ini")).unwrap();
    let reflector = ini
        .split("[Reflector]\n")
        .nth(1)
        .unwrap()
        .lines()
        .take(2)
        .collect::<Vec<_>>()
        .join(" ");
    (config.m17.reflector, config.m17.module, reflector)
}

/// m17-gateway reports `action` with `reason` for `target`
/// (`<reflector> <module>`) on its feed (#275).
fn m17_said(bed: &Bed, ts: &str, action: &str, reason: &str, target: &str) {
    let (reflector, module) = target.split_once(' ').unwrap();
    let msg = json!({"link": {"timestamp": ts, "action": action, "reason": reason,
        "reflector": reflector, "module": module, "protocol": "m17"}});
    bed.feed
        .apply("m17-gateway", &serde_json::to_vec(&msg).unwrap(), ts);
}

/// Wait (at most 5 s) for the background save (#930) to make `want` the
/// startup link: `[m17]` and the rendered INI.
async fn m17_saved(bed: &Bed, want: Option<(&str, &str)>) {
    let ini = want.map_or_else(
        || "Name= Module=".to_owned(),
        |(r, m)| format!("Name={r} Module={m}"),
    );
    let want = (
        want.map(|(r, _)| r.to_owned()),
        want.map(|(_, m)| m.to_owned()),
        ini,
    );
    for _ in 0..500 {
        if m17_startup(bed) == want {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert_eq!(m17_startup(bed), want, "not saved");
}

/// The config file, byte for byte.
fn m17_config(bed: &Bed) -> String {
    std::fs::read_to_string(&bed.t.paths.config).unwrap()
}

/// Long enough for a background save that would happen to have happened.
async fn m17_a_moment() {
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
}

/// While the control service answers (#819), M17 is live: a change goes to
/// it, held by m17-gateway until the channel is clear, and once m17-gateway
/// reports it made (#930) it is saved as the startup link too, so it is
/// kept after a restart, without restarting m17-gateway.
#[tokio::test]
async fn m17_links_and_unlinks_live_through_the_control_service() {
    let linked = sx1255_linked();
    let bed = Bed::new("links-m17-live", &linked).await;
    std::fs::write(bed.t.paths.hostfiles_dir.join("M17Hosts.txt"), M17_HOSTS).unwrap();
    let socket = m17_control_ini(&bed);
    // The INI names it, but nothing answers yet: the restart path.
    assert_eq!(
        provider(&bed.list().await, "m17")["capabilities"]["how"],
        "restart"
    );
    let fake = m17::control::fake::serve(&socket, 202, "{}");
    let m17 = provider(&bed.list().await, "m17").clone();
    assert_eq!(m17["capabilities"]["how"], "live");
    // An anonymous viewer's answer never holds the socket.
    assert!(!m17.to_string().contains(socket.to_str().unwrap()));

    // A call on air needs no confirm: m17-gateway waits for it to end.
    bed.feed.apply(
        "m17-gateway",
        br#"{"M17":{"timestamp":"t1","src_callsign":"N0CALL","dst_callsign":"M17-M17 C","source":"rf","action":"start","traffic_type":"audio","can":0}}"#,
        "t1",
    );
    let (status, body) = bed
        .post("m17", json!({"action": "link", "target": "m17-xor a"}))
        .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    assert_eq!(body["how"], "live");
    assert_eq!(body["kept"], "pending", "{body}");
    // Taken, switching, still linking: nothing saved yet.
    m17_said(&bed, "t1a", "unlinked", "remote", "M17-M17 C");
    m17_said(&bed, "t1b", "linking", "remote", "M17-XOR A");
    m17_a_moment().await;
    assert_eq!(m17_config(&bed), linked);
    // Established: saved as the startup link, in the config and the
    // rendered INI, and m17-gateway (which already has it) isn't restarted.
    m17_said(&bed, "t1c", "linking", "established", "M17-XOR A");
    m17_saved(&bed, Some(("M17-XOR", "A"))).await;
    assert!(
        bed.services.restarted.lock().unwrap().is_empty(),
        "{:?}",
        bed.services.restarted
    );
    // A restart renders the same files, so it comes back on the new link.
    let again = crate::apply::reconcile(&bed.t.paths, &Recorder::default())
        .unwrap()
        .unwrap();
    assert!(again.changed.is_empty(), "{:?}", again.changed);
    assert_eq!(m17_startup(&bed).2, "Name=M17-XOR Module=A");

    // A refused link reports the link that was up as the way back (#847);
    // after an unlink the user asked for, there is none.
    let gateway = |list: &Value| provider(list, "m17")["state"]["gateway"].clone();
    m17_said(&bed, "t3", "failed", "rejected", "M17-M17 C");
    let refused = gateway(&bed.list().await);
    assert_eq!(
        (refused["action"].clone(), refused["reflector"].clone()),
        (json!("failed"), json!("M17-M17"))
    );
    assert_eq!(
        refused["previous"],
        json!({ "reflector": "M17-XOR", "module": "A" })
    );

    // Nothing is linked any more, so the unlink is saved at once.
    let (status, body) = bed.post("m17", json!({"action": "unlink"})).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    assert_eq!(body["kept"], "pending", "{body}");
    m17_saved(&bed, None).await;
    m17_said(&bed, "t4", "failed", "rejected", "M17-XOR C");
    let after = gateway(&bed.list().await);
    assert_eq!(after["since"], "t4");
    assert!(after.get("previous").is_none(), "{after}");
    assert!(bed.services.restarted.lock().unwrap().is_empty());
    let got = fake.got.lock().unwrap().clone();
    assert_eq!(got.len(), 2, "{got:?}");
    let put: Value = serde_json::from_str(got[0].strip_prefix("PUT /v1/link ").unwrap()).unwrap();
    assert_eq!(
        put,
        json!({ "reflector": "M17-XOR", "module": "A", "when": "idle" })
    );
    assert_eq!(got[1], "DELETE /v1/link ");
    // FerroSpot still checks the target first: nothing is sent for one
    // that isn't listed.
    let (status, _) = bed
        .post("m17", json!({"action": "link", "target": "M17-NOPE C"}))
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(fake.got.lock().unwrap().len(), 2);
}

/// Saving a live link restarts m17-gateway after all when its file differs
/// in more than the startup link (it was rendered from something else), so
/// what runs always matches what is on disk.
#[tokio::test]
async fn m17_live_link_restarts_when_more_than_the_link_differs() {
    let bed = Bed::new("links-m17-live-drift", &sx1255_linked()).await;
    std::fs::write(bed.t.paths.hostfiles_dir.join("M17Hosts.txt"), M17_HOSTS).unwrap();
    let socket = m17_control_ini(&bed);
    let path = bed.t.paths.rendered_dir.join("m17-gateway.ini");
    let ini = std::fs::read_to_string(&path).unwrap();
    std::fs::write(&path, ini.replacen("Keepalive=60", "Keepalive=30", 1)).unwrap();
    let _fake = m17::control::fake::serve(&socket, 202, "{}");
    let (status, body) = bed
        .post("m17", json!({"action": "link", "target": "M17-XOR A"}))
        .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    m17_said(&bed, "t1", "linking", "established", "M17-XOR A");
    m17_saved(&bed, Some(("M17-XOR", "A"))).await;
    assert_eq!(*bed.services.restarted.lock().unwrap(), ["m17-gateway"]);
}

/// An M17 call on m17-gateway's feed.
fn m17_call(bed: &Bed, action: &str, ts: &str) {
    let msg = format!(
        r#"{{"M17":{{"timestamp":"{ts}","src_callsign":"N0CALL","dst_callsign":"M17-M17 C","source":"rf","action":"{action}","traffic_type":"audio","can":0}}}}"#
    );
    bed.feed.apply("m17-gateway", msg.as_bytes(), ts);
}

/// The drift case with a short wait for idle: a call on air, and m17-gateway's
/// file differing in more than the link.
async fn m17_drift_bed(tag: &str, bound: std::time::Duration) -> (Bed, m17::control::fake::Fake) {
    let idle = crate::apply::idle::Policy {
        hang: std::time::Duration::from_millis(50),
        bound,
        poll: std::time::Duration::from_millis(10),
    };
    let bed = Bed::with_idle(tag, &sx1255_linked(), idle).await;
    std::fs::write(bed.t.paths.hostfiles_dir.join("M17Hosts.txt"), M17_HOSTS).unwrap();
    let socket = m17_control_ini(&bed);
    let path = bed.t.paths.rendered_dir.join("m17-gateway.ini");
    let ini = std::fs::read_to_string(&path).unwrap();
    std::fs::write(&path, ini.replacen("Keepalive=60", "Keepalive=30", 1)).unwrap();
    let fake = m17::control::fake::serve(&socket, 202, "{}");
    m17_call(&bed, "start", "t1");
    (bed, fake)
}

/// A save that restarts m17-gateway waits for the call on air (#179): the
/// live change goes out at once, but nothing is saved or restarted until
/// the call has ended.
#[tokio::test]
async fn m17_live_link_save_waits_for_the_call_before_restarting() {
    let (bed, fake) =
        m17_drift_bed("links-m17-live-busy", std::time::Duration::from_secs(30)).await;
    m17_live_link(&bed, "M17-XOR A").await;
    m17_said(&bed, "t1b", "linking", "established", "M17-XOR A");
    m17_a_moment().await;
    assert_eq!(fake.got.lock().unwrap().len(), 1);
    assert!(bed.services.restarted.lock().unwrap().is_empty());
    assert_eq!(m17_startup(&bed).2, "Name=M17-M17 Module=C");
    // `GET /api/v1/services` lists the wait.
    let waits = bed.feed.waits().list();
    assert_eq!(waits.len(), 1, "{waits:?}");
    assert_eq!(
        (waits[0].job, waits[0].modes.as_slice()),
        ("link", ["M17".to_owned()].as_slice())
    );

    m17_call(&bed, "end", "t2");
    m17_saved(&bed, Some(("M17-XOR", "A"))).await;
    assert_eq!(*bed.services.restarted.lock().unwrap(), ["m17-gateway"]);
}

/// Link `target` live: the answer leaves the save pending (#930).
async fn m17_live_link(bed: &Bed, target: &str) {
    let (status, body) = bed
        .post("m17", json!({"action": "link", "target": target}))
        .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    assert_eq!(body["kept"], "pending", "{body}");
}

/// Still on air when the wait gives up: the live change stands, but it
/// isn't saved, and nothing is restarted.
#[tokio::test]
async fn m17_live_link_still_busy_is_not_saved() {
    let (bed, fake) = m17_drift_bed(
        "links-m17-live-busy2",
        std::time::Duration::from_millis(100),
    )
    .await;
    m17_live_link(&bed, "M17-XOR A").await;
    m17_said(&bed, "t1b", "linking", "established", "M17-XOR A");
    m17_a_moment().await;
    assert_eq!(fake.got.lock().unwrap().len(), 1);
    assert_eq!(m17_startup(&bed).2, "Name=M17-M17 Module=C");
    assert!(bed.services.restarted.lock().unwrap().is_empty());
}

/// With as many changes waiting for a call as the hotspot allows, the save
/// doesn't wait in line: not saved, nothing restarted.
#[tokio::test]
async fn m17_live_link_save_with_the_waits_full_is_not_saved() {
    let (bed, _fake) =
        m17_drift_bed("links-m17-live-full", std::time::Duration::from_secs(30)).await;
    let all = u32::try_from(bed.idle_waits.available_permits()).unwrap();
    let _held = bed.idle_waits.try_acquire_many(all).unwrap();
    m17_live_link(&bed, "M17-XOR A").await;
    m17_said(&bed, "t1b", "linking", "established", "M17-XOR A");
    m17_a_moment().await;
    assert_eq!(m17_startup(&bed).2, "Name=M17-M17 Module=C");
    assert!(bed.services.restarted.lock().unwrap().is_empty());
}

/// A config saved between the request and the save is kept: the startup
/// link is put into the config on disk then, not the one read before.
#[tokio::test]
async fn m17_live_link_save_keeps_a_config_saved_meanwhile() {
    let (bed, _fake) =
        m17_drift_bed("links-m17-live-reread", std::time::Duration::from_secs(30)).await;
    m17_live_link(&bed, "M17-XOR A").await;
    m17_said(&bed, "t1b", "linking", "established", "M17-XOR A");
    m17_a_moment().await;
    let text = std::fs::read_to_string(&bed.t.paths.config).unwrap();
    std::fs::write(&bed.t.paths.config, format!("# saved meanwhile\n{text}")).unwrap();
    m17_call(&bed, "end", "t2");
    m17_saved(&bed, Some(("M17-XOR", "A"))).await;
    let text = std::fs::read_to_string(&bed.t.paths.config).unwrap();
    assert!(text.starts_with("# saved meanwhile\n"), "{text}");
    assert_eq!(m17_startup(&bed).0.as_deref(), Some("M17-XOR"));
}

/// A live change whose save fails still stands: nothing is written or
/// restarted.
#[tokio::test]
async fn a_failed_save_of_the_live_link_changes_nothing() {
    let bed = Bed::new("links-m17-live-nosave", &sx1255_linked()).await;
    std::fs::write(bed.t.paths.hostfiles_dir.join("M17Hosts.txt"), M17_HOSTS).unwrap();
    let socket = m17_control_ini(&bed);
    // m17-gateway's broker password is gone, so rendering refuses.
    std::fs::remove_file(bed.t.paths.mqtt_m17_pass()).unwrap();
    let fake = m17::control::fake::serve(&socket, 202, "{}");
    m17_live_link(&bed, "M17-XOR A").await;
    m17_said(&bed, "t1", "linking", "established", "M17-XOR A");
    m17_a_moment().await;
    assert_eq!(fake.got.lock().unwrap().len(), 1);
    assert_eq!(
        m17_startup(&bed),
        (
            Some("M17-M17".into()),
            Some("C".into()),
            "Name=M17-M17 Module=C".into()
        )
    );
    assert!(bed.services.restarted.lock().unwrap().is_empty());
}

mod m17_saves;

/// m17-gateway's own refusal (its list changed since FerroSpot read it) is
/// the user's to fix, and changes nothing.
#[tokio::test]
async fn m17_live_refusals_are_the_users_to_fix() {
    let bed = Bed::new("links-m17-live-no", &sx1255_linked()).await;
    std::fs::write(bed.t.paths.hostfiles_dir.join("M17Hosts.txt"), M17_HOSTS).unwrap();
    let socket = m17_control_ini(&bed);
    let _fake = m17::control::fake::serve(
        &socket,
        404,
        r#"{"error":{"code":"unknown_reflector","message":"reflector M17-XOR not found"}}"#,
    );
    let (status, body) = bed
        .post("m17", json!({"action": "link", "target": "M17-XOR A"}))
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert!(
        body["error"]
            .as_str()
            .unwrap()
            .contains("nothing was changed"),
        "{body}"
    );
    // Nothing saved either.
    assert_eq!(m17_startup(&bed).2, "Name=M17-M17 Module=C");
}
