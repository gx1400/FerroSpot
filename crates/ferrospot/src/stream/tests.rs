//! Tests for the typed stream (#146): events from feed changes, the replay
//! buffer, rate limiting, the history caps and the HTTP endpoint.

use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use tokio::sync::watch;
use tower::ServiceExt as _;

use super::*;
use crate::app::{State, router};
use crate::apply::tests::{EXAMPLE, Recorder, TempLayout};
use crate::feed::Feed;

const DMR_START: &[u8] = br#"{"DMR":{"timestamp":"2026-12-19T10:00:00.000Z","source":"rf","action":"start","slot":2,"src_id":1234567,"dst_id":91,"group":"yes","src_info":"N0CALL"}}"#;
const DMR_START_2: &[u8] = br#"{"DMR":{"timestamp":"2026-12-19T10:00:09.000Z","source":"network","action":"start","slot":2,"src_id":7654321,"dst_id":91,"group":"yes","src_info":"N1CALL"}}"#;
const DMR_END: &[u8] = br#"{"DMR":{"timestamp":"2026-12-19T10:00:05.000Z","action":"end","slot":2,"duration":5.0,"ber":0.4,"rssi":{"min":-60,"max":-50,"ave":-55}}}"#;
const RSSI: &[u8] = br#"{"RSSI":{"timestamp":"t","mode":"DMR","slot":2,"value":-61}}"#;
const BER: &[u8] = br#"{"BER":{"timestamp":"t","mode":"DMR","slot":2,"value":1.5}}"#;
const MODE_DMR: &[u8] = br#"{"MMDVM":{"mode":"DMR","timestamp":"t1"}}"#;
const YSF_LINK: &[u8] = br#"{"link":{"action":"linking","reflector":"FCS00120","timestamp":"t3"}}"#;

/// Every event published on `hub` since `rx` subscribed.
fn drain(rx: &mut broadcast::Receiver<Arc<Event>>) -> Vec<(Kind, Value)> {
    let mut out = Vec::new();
    while let Ok(e) = rx.try_recv() {
        out.push((e.kind, serde_json::from_str(&e.data).unwrap()));
    }
    out
}

#[test]
fn topics_default_to_everything_but_log_and_history() {
    let all = Topics::parse(None).unwrap();
    assert_eq!(all, Topics::DEFAULT);
    assert_eq!(Topics::parse(Some(" ")).unwrap(), Topics::DEFAULT);
    assert!(!all.history());
    for kind in Kind::ALL {
        assert_eq!(all.has(kind), kind != Kind::Log, "{kind:?}");
        let one = Topics::parse(Some(kind.topic())).unwrap();
        assert!(one.has(kind) && !one.history());
        assert_eq!(Kind::ALL.iter().filter(|k| one.has(**k)).count(), 1);
    }
    // `history` is no event type: alone, it asks for no events.
    let history = Topics::parse(Some("history")).unwrap();
    assert!(history.history());
    assert!(!Kind::ALL.iter().any(|k| history.has(*k)));
    let both = Topics::parse(Some("calls,history")).unwrap();
    assert!(both.history() && both.has(Kind::Call) && !both.has(Kind::Modem));
    let some = Topics::parse(Some("calls, modem,,log")).unwrap();
    assert!(some.has(Kind::Call) && some.has(Kind::Modem) && some.has(Kind::Log));
    assert!(!some.has(Kind::Config));
    let err = Topics::parse(Some("calls,bogus")).unwrap_err();
    assert!(
        err.starts_with("Unknown topic \"bogus\". Use any of: calls, modem"),
        "{err}"
    );
    assert!(err.ends_with(", log, gps, history."), "{err}");
}

#[test]
fn event_names_are_distinct() {
    let names: std::collections::HashSet<_> = Kind::ALL.iter().map(|k| k.name()).collect();
    assert_eq!(names.len(), Kind::ALL.len());
    assert_eq!(Kind::Link.name(), "link");
    assert_eq!(Kind::Service.topic(), "services");
}

#[test]
fn feed_changes_become_typed_events() {
    let feed = Feed::default();
    let mut rx = feed.hub().subscribe();
    feed.apply("mmdvm-host", MODE_DMR, "now");
    feed.apply("mmdvm-host", DMR_START, "now");
    feed.apply("ysf-gateway", YSF_LINK, "now");
    feed.apply("mmdvm-host", DMR_END, "now");
    let events = drain(&mut rx);
    let kinds: Vec<_> = events.iter().map(|(k, _)| *k).collect();
    assert_eq!(
        kinds,
        [Kind::Modem, Kind::Call, Kind::Link, Kind::Call],
        "{events:?}"
    );
    assert_eq!(events[0].1["mode"], "DMR");
    assert_eq!(events[1].1["action"], "start");
    assert_eq!(events[1].1["call"]["from"], "N0CALL");
    assert_eq!(events[2].1["ysf_link"], "FCS00120");
    assert_eq!(events[3].1["action"], "end");
    assert_eq!(events[3].1["call"]["duration_s"], 5.0);
    // The same message again changes nothing and sends nothing.
    feed.apply("mmdvm-host", MODE_DMR, "now");
    assert_eq!(drain(&mut rx).len(), 0);
}

/// #245: the names ride on the `call` and `link` events, and are left out
/// where nothing is known.
#[test]
fn call_and_link_events_carry_the_names() {
    use crate::feed::names::tests::{Fake, station};
    const NAMED: &[u8] = br#"{"DMR":{"timestamp":"2026-12-19T10:00:00.000Z","source":"network","action":"start","slot":2,"src_id":1234567,"dst_id":3100,"group":"yes","src_info":"N0CALL"}}"#;
    let feed = Feed::default();
    feed.set_names(Some(Arc::new(Fake::new())));
    feed.set_config(Some(&station(&[(
        "3104.master.brandmeister.network",
        true,
    )])));
    let mut rx = feed.hub().subscribe();
    feed.apply("mmdvm-host", NAMED, "now");
    feed.set_dmr_selected(2, Some(3100));
    feed.set_dmr_selected(2, Some(3100));
    feed.set_dmr_selected(1, Some(4321));
    feed.set_dmr_selected(2, None);
    let events = drain(&mut rx);
    let kinds: Vec<_> = events.iter().map(|(k, _)| *k).collect();
    assert_eq!(
        kinds,
        [Kind::Call, Kind::Link, Kind::Link, Kind::Link],
        "{events:?}"
    );
    assert_eq!(events[0].1["call"]["to"], "TG 3100");
    assert_eq!(events[0].1["call"]["to_name"], "USA Nationwide");
    assert_eq!(events[1].1["dmr_selected_tg"], json!({"2": 3100}));
    assert_eq!(
        events[1].1["dmr_selected_tg_names"],
        json!({"2": "USA Nationwide"})
    );
    // A talkgroup without a name is selected all the same.
    assert_eq!(
        events[2].1["dmr_selected_tg"],
        json!({"1": 4321, "2": 3100})
    );
    assert_eq!(
        events[2].1["dmr_selected_tg_names"],
        json!({"2": "USA Nationwide"})
    );
    assert_eq!(events[3].1["dmr_selected_tg"], json!({"1": 4321}));
    assert_eq!(events[3].1["dmr_selected_tg_names"], json!({}));
    // The status and the history carry them too.
    let status = serde_json::to_value(feed.snapshot()).unwrap();
    assert_eq!(status["last_heard"][0]["to_name"], "USA Nationwide");
    assert!(status.get("dmr_selected_tg_names").is_none(), "{status}");
    let (_, snapshot) = feed.snapshot_event(Topics::parse(Some("calls,history")).unwrap());
    let snapshot: Value = serde_json::from_str(&snapshot).unwrap();
    assert_eq!(snapshot["history"]["calls"][0]["to_name"], "USA Nationwide");

    // Without names nothing is added to a call.
    let plain = Feed::default();
    let mut rx = plain.hub().subscribe();
    plain.apply("mmdvm-host", NAMED, "now");
    plain.set_dmr_selected(2, Some(3100));
    let events = drain(&mut rx);
    assert!(events[0].1["call"].get("to_name").is_none(), "{events:?}");
    assert_eq!(events[1].1["dmr_selected_tg_names"], json!({}));
}

/// m17-gateway's messages (#275), as v0.11.7 publishes them
/// (<https://github.com/jancona/m17/blob/v0.11.7/mqttstatus/messages.go>).
const M17_MODEM: &[u8] = br#"{"Modem":{"timestamp":"2026-12-19T10:00:00.000Z","open":true,"description":"SX1255","modes":["M17"],"connection":"spi"}}"#;
const M17_LINK: &[u8] = br#"{"link":{"timestamp":"2026-12-19T10:00:01.000Z","action":"linking","reason":"established","reflector":"M17-M17","module":"C","protocol":"m17"}}"#;
const M17_START: &[u8] = br#"{"M17":{"timestamp":"2026-12-19T10:00:02.000Z","src_callsign":"N0CALL","dst_callsign":"M17-M17 C","source":"rf","action":"start","traffic_type":"audio","can":0}}"#;
const M17_END: &[u8] = br#"{"M17":{"timestamp":"2026-12-19T10:00:06.000Z","source":"rf","action":"end","duration":4.0,"ber":0.8}}"#;

#[test]
fn m17_calls_links_and_the_radio_become_the_same_typed_events() {
    let feed = Feed::default();
    let mut rx = feed.hub().subscribe();
    feed.apply("m17-gateway", M17_MODEM, "now");
    feed.apply("m17-gateway", M17_LINK, "now");
    feed.apply("m17-gateway", M17_START, "now");
    feed.apply("m17-gateway", M17_END, "now");
    let events = drain(&mut rx);
    let kinds: Vec<_> = events.iter().map(|(k, _)| *k).collect();
    assert_eq!(
        kinds,
        [Kind::Modem, Kind::Link, Kind::Call, Kind::Call],
        "{events:?}"
    );
    assert_eq!(events[0].1["modem"]["connection"], "spi");
    assert_eq!(events[1].1["m17_gateway"]["reflector"], "M17-M17");
    assert_eq!(events[1].1["m17_gateway"]["module"], "C");
    let (start, end) = (&events[2].1, &events[3].1);
    assert_eq!(start["action"], "start");
    assert_eq!(start["call"]["mode"], "M17");
    assert_eq!(start["call"]["from"], "N0CALL");
    assert_eq!(start["call"]["to"], "M17-M17 C");
    assert_eq!(end["action"], "end");
    assert_eq!(end["call"]["duration_s"], 4.0);
    assert_eq!(end["call"]["ber_pct"], 0.8);
    // m17-gateway reports no RSSI: the field is absent, never 0.
    for e in [start, end] {
        assert!(e["call"].get("rssi_dbm").is_none(), "{e}");
    }
    // The history counts the call under its mode.
    let (_, data) = feed.snapshot_event(Topics::DEFAULT);
    let snap: Value = serde_json::from_str(&data).unwrap();
    assert_eq!(snap["history"]["calls"][0]["mode"], "M17");
    assert_eq!(snap["history"]["minutes"][0]["modes"]["M17"], 1);
    assert_eq!(
        snap["history"]["samples"],
        json!([]),
        "no RSSI or BER samples"
    );
}

#[test]
fn a_superseded_call_ends_and_the_new_one_starts() {
    let feed = Feed::default();
    feed.apply("mmdvm-host", DMR_START, "now");
    let mut rx = feed.hub().subscribe();
    feed.apply("mmdvm-host", DMR_START_2, "now");
    let events = drain(&mut rx);
    assert_eq!(events.len(), 2, "{events:?}");
    assert_eq!(events[0].1["action"], "end");
    assert_eq!(events[0].1["call"]["state"], "superseded");
    assert_eq!(events[1].1["action"], "start");
    assert_eq!(events[1].1["call"]["from"], "N1CALL");
}

#[test]
fn calls_that_appear_ended_or_change_later_are_sent_too() {
    let hub = Hub::default();
    let mut rx = hub.subscribe();
    let before = Snapshot::default();
    let mut after = Snapshot::default();
    let mut call = crate::feed::Call {
        mode: "YSF".into(),
        source: "rf".into(),
        slot: None,
        from: "N0CALL".into(),
        from_id: None,
        name: None,
        location: None,
        lookup: None,
        to: "DG-ID 0".into(),
        started: "t".into(),
        duration_s: Some(1.0),
        ber_pct: None,
        loss_pct: None,
        rssi_dbm: None,
        state: "end".into(),
        late_entry: false,
        position: None,
        to_name: None,
    };
    after.last_heard.push_front(call.clone());
    hub.changed(&before, &after);
    let before = after.clone();
    call.ber_pct = Some(2.0);
    after.last_heard[0] = call;
    hub.changed(&before, &after);
    let events = drain(&mut rx);
    assert_eq!(events[0].1["action"], "end");
    assert_eq!(events[1].1["action"], "update");
    assert_eq!(events[1].1["call"]["ber_pct"], 2.0);
}

#[test]
fn broker_connection_is_a_health_event() {
    let hub = Hub::default();
    let mut rx = hub.subscribe();
    let before = Snapshot::default();
    let after = Snapshot {
        connected: true,
        ..Snapshot::default()
    };
    hub.changed(&before, &after);
    let events = drain(&mut rx);
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].0, Kind::Health);
    assert_eq!(
        events[0].1,
        json!({ "status": "ok", "version": env!("CARGO_PKG_VERSION"), "broker_connected": true })
    );
}

/// The supply's state (#443) is a `health` event of its own, only when it
/// changes, carrying the broker state of the last change.
#[test]
fn under_voltage_is_a_health_event() {
    use crate::power::Power;
    let hub = Hub::default();
    let mut rx = hub.subscribe();
    hub.set_power(Power::Unknown);
    assert!(drain(&mut rx).is_empty(), "unknown is the start");
    let connected = Snapshot {
        connected: true,
        ..Snapshot::default()
    };
    hub.changed(&Snapshot::default(), &connected);
    hub.set_power(Power::Ok);
    hub.set_power(Power::Ok);
    hub.set_power(Power::Seen);
    let events = drain(&mut rx);
    let health: Vec<&Value> = events.iter().map(|(_, v)| v).collect();
    assert_eq!(health.len(), 3, "{health:?}");
    assert!(health[0].get("under_voltage").is_none());
    assert_eq!(health[1]["under_voltage"], "ok");
    assert_eq!(health[2]["under_voltage"], "seen");
    assert_eq!(health[2]["broker_connected"], true);
    assert_eq!(hub.power(), Power::Seen);
    // A broker change keeps it.
    hub.changed(&connected, &Snapshot::default());
    let events = drain(&mut rx);
    assert_eq!(events[0].1["under_voltage"], "seen");
    assert_eq!(events[0].1["broker_connected"], false);
    // And the snapshot carries it.
    let (_, data) = hub.snapshot(
        &Snapshot::default(),
        Topics::parse(None).expect("default topics"),
    );
    let data: Value = serde_json::from_str(&data).expect("snapshot is JSON");
    assert_eq!(data["health"]["under_voltage"], "seen");
}

#[test]
fn rssi_and_ber_updates_are_limited_to_four_a_second_per_call() {
    let feed = Feed::default();
    // Before any call: only the history gets the sample.
    let mut rx = feed.hub().subscribe();
    feed.apply("mmdvm-host", RSSI, "now");
    assert_eq!(drain(&mut rx).len(), 0);
    feed.apply("mmdvm-host", DMR_START, "now");
    drain(&mut rx);
    feed.apply("mmdvm-host", RSSI, "now");
    feed.apply("mmdvm-host", BER, "now");
    let events = drain(&mut rx);
    assert_eq!(events.len(), 1, "the BER sample came too soon: {events:?}");
    assert_eq!(events[0].1["action"], "update");
    assert_eq!(events[0].1["call"]["rssi_dbm"], -61);
    std::thread::sleep(UPDATE_INTERVAL + Duration::from_millis(20));
    feed.apply("mmdvm-host", BER, "now");
    let events = drain(&mut rx);
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].1["call"]["rssi_dbm"], -61, "keeps the last RSSI");
    assert_eq!(events[0].1["call"]["ber_pct"], 1.5);
    // The ending call starts the next one's live values afresh.
    feed.apply("mmdvm-host", DMR_END, "now");
    let (_, data) = feed.snapshot_event(Topics::parse(Some("history")).unwrap());
    let data: Value = serde_json::from_str(&data).unwrap();
    assert_eq!(data["history"]["samples"].as_array().unwrap().len(), 4);
    assert_eq!(data["history"]["calls"][0]["state"], "end");
    assert_eq!(data["history"]["minutes"][0]["calls"], 1);
}

#[test]
fn samples_are_parsed_from_rssi_and_ber_messages_only() {
    let s = parse_sample(RSSI, 7).unwrap();
    assert_eq!(
        (s.kind, s.mode.as_str(), s.slot, s.value, s.t),
        ("rssi", "DMR", Some(2), -61.0, 7)
    );
    let s = parse_sample(br#"{"BER":{"mode":"YSF","value":0.5}}"#, 1).unwrap();
    assert_eq!((s.kind, s.slot), ("ber", None));
    let s = parse_sample(br#"{"RSSI":{"mode":"D\u001bMR<x>","value":1}}"#, 1).unwrap();
    assert_eq!(s.mode, "DMRx");
    for bad in [
        &b"nope"[..],
        br"[1]",
        br#"{"DMR":{"mode":"DMR","value":1}}"#,
        br#"{"RSSI":{"mode":"DMR"}}"#,
        br#"{"RSSI":{"mode":"DMR","value":"x"}}"#,
        br#"{"RSSI":{"value":1}}"#,
        br#"{"RSSI":{"mode":3,"value":1}}"#,
    ] {
        assert!(
            parse_sample(bad, 0).is_none(),
            "{}",
            String::from_utf8_lossy(bad)
        );
    }
}

#[test]
fn config_and_services_events_only_on_change() {
    let hub = Hub::default();
    let mut rx = hub.subscribe();
    hub.config(json!({ "present": false }));
    hub.config(json!({ "present": false }));
    hub.services(json!({ "run": [] }));
    hub.services(json!({ "run": [] }));
    hub.config(json!({ "present": true }));
    let kinds: Vec<_> = drain(&mut rx).into_iter().map(|(k, _)| k).collect();
    assert_eq!(kinds, [Kind::Config, Kind::Service, Kind::Config]);
}

#[test]
fn replay_needs_this_boot_and_an_id_still_in_the_ring() {
    let hub = Hub::default();
    let snap = Snapshot::default();
    for i in 0..3 {
        hub.apply(&json!({ "n": i }));
    }
    let is_snapshot = |s: Start| matches!(s, Start::Snapshot { .. });
    let replay = |s: Start| match s {
        Start::Replay(events) => events.iter().map(|e| e.seq).collect::<Vec<_>>(),
        Start::Snapshot { .. } => panic!("expected a replay"),
    };
    assert_eq!(
        replay(hub.start(&snap, Some(&hub.id(1)), Topics::DEFAULT)),
        [2, 3]
    );
    assert_eq!(
        replay(hub.start(&snap, Some(&hub.id(0)), Topics::DEFAULT)),
        [1, 2, 3]
    );
    assert_eq!(
        replay(hub.start(&snap, Some(&hub.id(3)), Topics::DEFAULT)),
        [0u64; 0]
    );
    assert!(is_snapshot(hub.start(&snap, None, Topics::DEFAULT)));
    assert!(
        is_snapshot(hub.start(&snap, Some(&hub.id(4)), Topics::DEFAULT)),
        "from the future"
    );
    assert!(
        is_snapshot(hub.start(&snap, Some("00000000-1"), Topics::DEFAULT)),
        "another boot"
    );
    assert!(is_snapshot(hub.start(
        &snap,
        Some("garbage"),
        Topics::DEFAULT
    )));
    assert!(is_snapshot(hub.start(&snap, Some("x-y"), Topics::DEFAULT)));
    // Once the ring has dropped events, older ids get a snapshot.
    for i in 0..RING_MAX {
        hub.apply(&json!({ "n": i }));
    }
    assert!(is_snapshot(hub.start(
        &snap,
        Some(&hub.id(1)),
        Topics::DEFAULT
    )));
    // 3 + RING_MAX events: the ring starts at 4, so id 3 is the oldest it serves.
    assert_eq!(
        replay(hub.start(&snap, Some(&hub.id(3)), Topics::DEFAULT)).len(),
        RING_MAX
    );
    // An empty hub replays nothing for its current id.
    let empty = Hub::default();
    assert_eq!(
        replay(empty.start(&snap, Some(&empty.id(0)), Topics::DEFAULT)),
        [0u64; 0]
    );
}

#[test]
fn the_ring_is_capped_by_bytes_too() {
    let hub = Hub::default();
    let big = "x".repeat(4096);
    for i in 0..200 {
        hub.apply(&json!({ "n": i, "pad": big }));
    }
    let inner = hub.lock();
    assert!(inner.ring_bytes <= RING_BYTES_MAX, "{}", inner.ring_bytes);
    assert!(inner.ring.len() < 200);
    assert_eq!(
        inner.ring.iter().map(|e| e.data.len()).sum::<usize>(),
        inner.ring_bytes
    );
}

/// The memory the stream can hold at its caps, for the decision 22 budget.
/// Prints the numbers the PR reports.
/// A call with every text field at the decoders' 128-character cap.
fn long_call(i: usize) -> crate::feed::Call {
    let long = "X".repeat(128);
    crate::feed::Call {
        mode: "DMR".into(),
        source: "network".into(),
        slot: Some(2),
        from: format!("{i}{long}"),
        from_id: Some(1),
        name: Some(long.clone()),
        location: Some(long.clone()),
        lookup: None,
        to: long.clone(),
        started: format!("2026-12-19T10:00:00.{i:03}Z"),
        duration_s: Some(9.9),
        ber_pct: Some(1.0),
        loss_pct: Some(1.0),
        rssi_dbm: Some(-50),
        state: "end".into(),
        late_entry: false,
        position: None,
        to_name: None,
    }
}

/// Fill `hub`'s history to its caps with long calls and samples.
fn fill_history(hub: &Hub) {
    {
        let mut inner = hub.lock();
        for i in 0..history::CALLS_MAX {
            let call = long_call(i);
            inner
                .history
                .call(CallAction::Start, &call, 3_600 + i as u64 / 40);
        }
        for i in 0..history::SAMPLES_MAX as u64 {
            inner.history.sample(Sample {
                t: 3_700_000 + i,
                mode: "DMR".into(),
                slot: Some(2),
                kind: "rssi",
                value: -60.0,
            });
        }
    }
}

#[test]
fn memory_at_the_caps_stays_within_budget() {
    let hub = Hub::default();
    fill_history(&hub);
    for i in 0..RING_MAX {
        hub.apply(&json!({ "n": i, "pad": "y".repeat(1024) }));
    }
    let bytes = hub.approx_bytes();
    let history = Topics::parse(Some("history")).unwrap();
    let (_, snapshot) = hub.snapshot(&Snapshot::default(), history);
    println!(
        "stream memory at the caps: {bytes} bytes held, snapshot event {} bytes",
        snapshot.len()
    );
    assert!(bytes < 2 * 1024 * 1024, "{bytes}");
    assert!(snapshot.len() < 1024 * 1024, "{}", snapshot.len());
}

/// The most bytes the default `snapshot` may take with the history at its
/// caps and a full last-heard list of 128-character fields: what the
/// dashboard's first paint waits for on decision 23's phone (#234). It was
/// 42234 bytes when set (599723 with the `history` topic); raise it only
/// with a reason in the PR.
const DEFAULT_SNAPSHOT_MAX: usize = 48 * 1024;

#[test]
fn the_default_snapshot_stays_small_with_a_full_history() {
    let hub = Hub::default();
    fill_history(&hub);
    let history = Topics::parse(Some("history")).unwrap();
    let id = crate::radio::RadioId::from_bytes([0xff; 16]);
    hub.set_radio_id(id.as_str());
    let mut status = Snapshot {
        radio_id: Some(id.to_string()),
        radio_name: Some("W".repeat(64)),
        ..Snapshot::default()
    };
    let (_, full) = hub.snapshot(&status, history);
    let (_, small) = hub.snapshot(&status, Topics::DEFAULT);
    let full_v: Value = serde_json::from_str(&full).unwrap();
    let small_v: Value = serde_json::from_str(&small).unwrap();
    let len = |v: &Value, k: &str| v["history"][k].as_array().unwrap().len();
    assert!(len(&full_v, "calls") > history::DASHBOARD_CALLS);
    assert_eq!(len(&small_v, "calls"), history::DASHBOARD_CALLS);
    assert_eq!(
        small_v["history"]["calls"][0],
        full_v["history"]["calls"][0]
    );
    assert_eq!(len(&small_v, "minutes"), len(&full_v, "minutes"));
    assert_eq!(len(&small_v, "samples"), 0);
    assert_eq!(len(&full_v, "samples"), history::SAMPLES_MAX);
    // With the status's own last-heard list full as well.
    status.last_heard = (0..crate::feed::LAST_HEARD_MAX).map(long_call).collect();
    let (_, small) = hub.snapshot(&status, Topics::DEFAULT);
    let (_, full) = hub.snapshot(&status, history);
    println!(
        "snapshot at the caps: {} bytes by default, {} bytes with the history topic",
        small.len(),
        full.len()
    );
    assert!(small.len() <= DEFAULT_SNAPSHOT_MAX, "{}", small.len());
}

// --- The endpoint ----------------------------------------------------------

/// One parsed SSE frame.
#[derive(Debug)]
struct Frame {
    id: Option<String>,
    event: String,
    data: Value,
}

async fn next(body: &mut Body) -> Option<Frame> {
    let frame = tokio::time::timeout(Duration::from_secs(2), body.frame())
        .await
        .expect("a frame within two seconds")?
        .unwrap();
    let text = String::from_utf8(frame.into_data().unwrap().to_vec()).unwrap();
    let mut out = Frame {
        id: None,
        event: String::new(),
        data: Value::Null,
    };
    for line in text.lines() {
        if let Some(v) = line.strip_prefix("id: ") {
            out.id = Some(v.to_owned());
        } else if let Some(v) = line.strip_prefix("event: ") {
            v.clone_into(&mut out.event);
        } else if let Some(v) = line.strip_prefix("data: ") {
            out.data = serde_json::from_str(v).unwrap_or_else(|_| Value::String(v.into()));
        }
    }
    Some(out)
}

/// Frames until one of `event`, which is returned.
async fn until(body: &mut Body, event: &str) -> Frame {
    loop {
        let f = next(body).await.expect("the stream is still open");
        if f.event == event {
            return f;
        }
    }
}

fn get(uri: &str) -> Request<Body> {
    Request::get(uri).body(Body::empty()).unwrap()
}

fn state(t: &TempLayout) -> State {
    let mut state = State::new(t.paths.clone(), Arc::new(Recorder::default()));
    state.heartbeat = Duration::from_secs(60);
    state.stream_check = Duration::from_millis(20);
    state
}

async fn open(app: &Router, req: Request<Body>) -> Body {
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(res.headers()[header::CONTENT_TYPE], "text/event-stream");
    assert_eq!(
        res.headers()[header::CACHE_CONTROL],
        "no-cache, no-transform"
    );
    res.into_body()
}

#[tokio::test]
async fn the_stream_starts_with_a_snapshot_of_everything() {
    let t = TempLayout::new("stream-snap");
    let st = state(&t);
    let feed = Arc::clone(&st.feed);
    feed.apply("mmdvm-host", DMR_START, "now");
    let app = router(st);
    let mut body = open(&app, get(PATH)).await;
    let f = next(&mut body).await.unwrap();
    assert_eq!(f.event, "snapshot");
    // The call, then the config and services the first stream fills in.
    let id = f.id.unwrap();
    assert!(id.ends_with("-3"), "{id}");
    assert_eq!(f.data["status"]["last_heard"][0]["from"], "N0CALL");
    assert_eq!(f.data["history"]["calls"][0]["from"], "N0CALL");
    assert_eq!(f.data["health"]["broker_connected"], false);
    assert_eq!(f.data["config"]["present"], false);
    let run = f.data["services"]["run"].as_array().unwrap();
    assert!(run.iter().all(|s| s["state"] == "unknown"), "{run:?}");
    assert!(f.data.get("logs").is_none());
    // The radio's id (#181), from the data directory, in the status and the
    // history; its name is the host name.
    let radio_id = std::fs::read_to_string(&t.paths.radio_id).expect("the id is saved");
    assert_eq!(f.data["status"]["radio_id"], radio_id.trim());
    assert_eq!(f.data["history"]["radio_id"], radio_id.trim());
    assert_eq!(f.data["status"]["radio_name"], f.data["status"]["host"]);
    // Then live events, with the next ids and the radio's id on calls.
    feed.apply("mmdvm-host", DMR_END, "now");
    let f = until(&mut body, "call").await;
    assert_eq!(f.data["action"], "end");
    assert_eq!(f.data["radio_id"], radio_id.trim());
    assert!(f.id.unwrap().ends_with("-4"));
}

#[test]
fn the_radio_id_is_on_calls_and_the_history_once_set() {
    let feed = Feed::default();
    let mut rx = feed.hub().subscribe();
    feed.apply("mmdvm-host", DMR_START, "now");
    let (_, snapshot) = feed.hub().snapshot(&feed.snapshot(), Topics::DEFAULT);
    let snapshot: Value = serde_json::from_str(&snapshot).unwrap();
    assert!(snapshot["history"].get("radio_id").is_none(), "{snapshot}");
    assert!(snapshot["status"].get("radio_id").is_none(), "{snapshot}");
    let id = crate::radio::RadioId::from_bytes([7; 16]);
    feed.set_radio_id(&id);
    feed.set_radio_id(&id);
    feed.apply("mmdvm-host", DMR_END, "now");
    let events = drain(&mut rx);
    assert_eq!(events.len(), 2, "{events:?}");
    assert!(events[0].1.get("radio_id").is_none());
    assert_eq!(events[1].1["radio_id"], id.as_str());
    let (_, snapshot) = feed.hub().snapshot(&feed.snapshot(), Topics::DEFAULT);
    let snapshot: Value = serde_json::from_str(&snapshot).unwrap();
    assert_eq!(snapshot["history"]["radio_id"], id.as_str());
    assert_eq!(snapshot["status"]["radio_id"], id.as_str());
}

#[tokio::test]
async fn the_whole_history_only_with_the_history_topic() {
    let t = TempLayout::new("stream-history");
    let st = state(&t);
    fill_history(st.feed.hub());
    let app = router(st);
    let calls = |f: &Frame| f.data["history"]["calls"].as_array().unwrap().len();
    let samples = |f: &Frame| f.data["history"]["samples"].as_array().unwrap().len();

    let mut body = open(&app, get(PATH)).await;
    let f = next(&mut body).await.unwrap();
    assert_eq!((calls(&f), samples(&f)), (history::DASHBOARD_CALLS, 0));
    assert_ne!(f.data["history"]["minutes"].as_array().unwrap().len(), 0);
    drop(body);

    let mut body = open(&app, get(&format!("{PATH}?topics=calls,history"))).await;
    let f = next(&mut body).await.unwrap();
    assert!(calls(&f) > history::DASHBOARD_CALLS);
    assert_eq!(samples(&f), history::SAMPLES_MAX);
    drop(body);

    // A fresh snapshot after a reconnect follows the same topics.
    for (topics, whole) in [("", false), ("?topics=calls,history", true)] {
        let req = Request::get(format!("{PATH}{topics}"))
            .header("last-event-id", "00000000-2")
            .body(Body::empty())
            .unwrap();
        let mut body = open(&app, req).await;
        let f = next(&mut body).await.unwrap();
        assert_eq!(f.event, "snapshot");
        assert_eq!(calls(&f) > history::DASHBOARD_CALLS, whole, "{topics}");
    }
}

#[tokio::test]
async fn an_unknown_topic_is_a_bad_request() {
    let t = TempLayout::new("stream-400");
    let res = router(state(&t))
        .oneshot(get("/api/v1/stream?topics=calls,weather"))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    let body = res.into_body().collect().await.unwrap().to_bytes();
    let body: Value = serde_json::from_slice(&body).unwrap();
    assert!(body["error"].as_str().unwrap().contains("\"weather\""));
}

#[tokio::test]
async fn a_reconnect_gets_what_it_missed_for_its_topics() {
    let t = TempLayout::new("stream-replay");
    let st = state(&t);
    let feed = Arc::clone(&st.feed);
    let app = router(st);
    let mut body = open(&app, get(PATH)).await;
    let id = next(&mut body).await.unwrap().id.unwrap();
    // Let the first stream fill in config and services, then drop it.
    drop(body);
    feed.apply("mmdvm-host", MODE_DMR, "now");
    feed.apply("mmdvm-host", DMR_START, "now");
    feed.apply("ysf-gateway", YSF_LINK, "now");

    let req = Request::get(format!("{PATH}?topics=calls,links"))
        .header("last-event-id", &id)
        .body(Body::empty())
        .unwrap();
    let mut body = open(&app, req).await;
    let call = next(&mut body).await.unwrap();
    assert_eq!(call.event, "call", "no snapshot, and no modem event");
    assert_eq!(call.data["action"], "start");
    let link = next(&mut body).await.unwrap();
    assert_eq!(link.event, "link");
    // Live events after the replay keep to the topics too.
    feed.apply(
        "mmdvm-host",
        br#"{"MMDVM":{"mode":"idle","timestamp":"t9"}}"#,
        "now",
    );
    feed.apply("mmdvm-host", DMR_END, "now");
    let f = next(&mut body).await.unwrap();
    assert_eq!(
        (f.event.as_str(), &f.data["action"]),
        ("call", &json!("end"))
    );

    // Nothing missed: carries on without a snapshot.
    let last = f.id.unwrap();
    let req = Request::get(PATH)
        .header("last-event-id", &last)
        .body(Body::empty())
        .unwrap();
    let mut body = open(&app, req).await;
    feed.apply(
        "ysf-gateway",
        br#"{"link":{"action":"unlinked","timestamp":"t4"}}"#,
        "now",
    );
    assert_eq!(next(&mut body).await.unwrap().event, "link");

    // An id from another boot gets a snapshot.
    let req = Request::get(PATH)
        .header("last-event-id", "00000000-2")
        .body(Body::empty())
        .unwrap();
    let mut body = open(&app, req).await;
    assert_eq!(next(&mut body).await.unwrap().event, "snapshot");
}

#[tokio::test]
async fn a_client_that_falls_behind_gets_a_fresh_snapshot() {
    let t = TempLayout::new("stream-lag");
    let st = state(&t);
    let feed = Arc::clone(&st.feed);
    fill_history(feed.hub());
    let app = router(st);
    let mut body = open(&app, get(&format!("{PATH}?topics=apply,history"))).await;
    assert_eq!(next(&mut body).await.unwrap().event, "snapshot");
    for i in 0..CHANNEL_CAPACITY + 10 {
        feed.hub().apply(&json!({ "n": i }));
    }
    let f = next(&mut body).await.unwrap();
    assert_eq!(f.event, "snapshot");
    // With the client's topics: the whole history.
    let calls = f.data["history"]["calls"].as_array().unwrap().len();
    assert!(calls > history::DASHBOARD_CALLS, "{calls}");
    let seq = seq_of(&f.id.unwrap()).unwrap();
    // Events already in that snapshot aren't sent again: the next one is new.
    feed.hub().apply(&json!({ "n": "after" }));
    let f = next(&mut body).await.unwrap();
    assert_eq!((f.event.as_str(), &f.data["n"]), ("apply", &json!("after")));
    assert_eq!(seq_of(&f.id.unwrap()), Some(seq + 1));
}

#[tokio::test]
async fn heartbeats_have_no_id() {
    let t = TempLayout::new("stream-beat");
    let mut st = state(&t);
    st.heartbeat = Duration::from_millis(30);
    let app = router(st);
    let mut body = open(&app, get(PATH)).await;
    next(&mut body).await.unwrap();
    let f = until(&mut body, "heartbeat").await;
    assert_eq!(f.id, None);
    assert_eq!(f.data["interval_ms"], 30);
}

#[tokio::test]
async fn logs_only_when_asked_for() {
    let t = TempLayout::new("stream-log");
    let app = router(state(&t));
    // Other tests log into the same sink at the same time, so check only
    // what holds whatever they do.
    log::publish(
        log::FERROSPOT,
        log::Severity::Warning,
        "before the stream",
        None,
    );
    let mut body = open(&app, get("/api/v1/stream?topics=log")).await;
    let snap = next(&mut body).await.unwrap();
    assert_ne!(snap.data["logs"].as_array().unwrap().len(), 0);
    log::g4klx(
        "ysf-gateway",
        b"E: 2026-12-19 16:40:00.000 during the stream",
    );
    let f = until(&mut body, "log").await;
    assert_eq!(f.id, None);
    assert!(
        f.data["level"].is_string() && f.data["service"].is_string(),
        "{f:?}"
    );
}

#[tokio::test]
async fn applies_and_config_changes_are_events() {
    let t = TempLayout::new("stream-apply");
    let app = router(state(&t));
    let mut body = open(&app, get("/api/v1/stream?topics=apply,config")).await;
    next(&mut body).await.unwrap();
    let put = |text: String| {
        Request::put("/api/v1/config")
            .header(header::CONTENT_TYPE, "application/toml")
            .body(Body::from(text))
            .unwrap()
    };
    let res = app.clone().oneshot(put(EXAMPLE.into())).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    // The server's own check may see the new file before the apply event
    // goes out, so the two can come in either order.
    let (mut apply, mut config) = (None, None);
    while apply.is_none() || config.is_none() {
        let f = next(&mut body).await.unwrap();
        match f.event.as_str() {
            "apply" => apply = Some(f.data),
            "config" => config = Some(f.data),
            _ => {}
        }
    }
    let (apply, config) = (apply.unwrap(), config.unwrap());
    assert_eq!(apply["applied"], true);
    assert_eq!(apply["restarted"][0], "mosquitto");
    assert_eq!(
        (&config["present"], &config["valid"]),
        (&json!(true), &json!(true))
    );

    let res = app
        .clone()
        .oneshot(put(EXAMPLE.replace("N0CALL", "nocall")))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let f = until(&mut body, "apply").await;
    assert_eq!(f.data, json!({ "applied": false, "reason": "invalid" }));

    // A hand edit of the file is noticed by the server's own check.
    std::fs::write(&t.paths.config, "not = [valid").unwrap();
    let f = until(&mut body, "config").await;
    assert_eq!(f.data["valid"], false);
}

/// The REF host warning (#634) comes from the gateway, not the file, so the
/// config status goes out again when the count turns zero and back.
#[tokio::test]
async fn the_ref_host_warning_follows_the_gateway() {
    use crate::dstar::gatewaylog::GatewayStatus;
    let t = TempLayout::new("stream-ref-hosts");
    std::fs::create_dir_all(t.paths.config.parent().unwrap()).unwrap();
    let toml = format!("{EXAMPLE}\n[dstar]\nenabled = true\ndplus = true\n");
    std::fs::write(&t.paths.config, toml).unwrap();
    let st = state(&t);
    let feed = Arc::clone(&st.feed);
    let app = router(st);
    let mut body = open(&app, get("/api/v1/stream?topics=config")).await;
    next(&mut body).await.unwrap();
    // Still valid: a warning, not a refusal.
    let has_warning = |data: &serde_json::Value| {
        data["valid"] == true
            && data["warnings"].as_array().is_some_and(|w| {
                w.iter().any(|w| {
                    w["path"] == "dstar.dplus" && w["message"] == crate::dstar::REF_HOSTS_WARNING
                })
            })
    };
    let hosts = |n| {
        Some(GatewayStatus {
            ref_hosts: Some(n),
            ..Default::default()
        })
    };
    feed.set_dstar_gateway(hosts(0));
    loop {
        if has_warning(&until(&mut body, "config").await.data) {
            break;
        }
    }
    feed.set_dstar_gateway(hosts(2));
    let f = until(&mut body, "config").await;
    assert!(!has_warning(&f.data), "{:?}", f.data);
}

#[test]
fn other_apply_failures_are_errors() {
    let t = TempLayout::new("stream-apply-err");
    let st = state(&t);
    let mut rx = st.feed.hub().subscribe();
    apply_failed(&st, StatusCode::INTERNAL_SERVER_ERROR);
    let events = drain(&mut rx);
    assert_eq!(events[0].1, json!({ "applied": false, "reason": "error" }));
}

#[tokio::test]
async fn the_stream_obeys_shutdown_permits_and_sessions() {
    let t = TempLayout::new("stream-limits");
    // Shutdown: a new stream is refused, an open one ends.
    let (tx, rx) = watch::channel(false);
    let mut st = State::with_shutdown(
        t.paths.clone(),
        Arc::new(Recorder::default()),
        rx,
        crate::auth::Auth::for_tests(),
    );
    st.stream_check = Duration::from_millis(20);
    let feed = Arc::clone(&st.feed);
    let app = router(st);
    let mut body = open(&app, get(PATH)).await;
    next(&mut body).await.unwrap();
    // A change that isn't a shutdown changes nothing.
    tx.send(false).unwrap();
    feed.hub().apply(&json!({ "n": 1 }));
    assert_eq!(until(&mut body, "apply").await.data["n"], 1);
    tx.send(true).unwrap();
    assert!(next(&mut body).await.is_none());
    let res = app.clone().oneshot(get(PATH)).await.unwrap();
    assert_eq!(res.status(), StatusCode::SERVICE_UNAVAILABLE);
    // Give the background check a tick to see the shutdown and end.
    tokio::time::sleep(Duration::from_millis(60)).await;

    // No permits left.
    let mut st = state(&t);
    st.sse_permits = Arc::new(tokio::sync::Semaphore::new(0));
    let res = router(st).oneshot(get(PATH)).await.unwrap();
    assert_eq!(res.status(), StatusCode::SERVICE_UNAVAILABLE);

    // A session that has ended ends the stream at its next event.
    let mut st = state(&t);
    st.heartbeat = Duration::from_millis(20);
    let app = router(st);
    let req = Request::get(PATH)
        .header(header::COOKIE, format!("fsp_session={}", "ab".repeat(32)))
        .body(Body::empty())
        .unwrap();
    let mut body = open(&app, req).await;
    assert_eq!(next(&mut body).await.unwrap().event, "snapshot");
    assert!(next(&mut body).await.is_none());
}

#[tokio::test]
async fn a_dropped_shutdown_sender_ends_the_stream() {
    let t = TempLayout::new("stream-dropped");
    let (tx, rx) = watch::channel(false);
    let mut st = State::with_shutdown(
        t.paths.clone(),
        Arc::new(Recorder::default()),
        rx,
        crate::auth::Auth::for_tests(),
    );
    st.stream_check = Duration::from_millis(20);
    let app = router(st);
    let mut body = open(&app, get(PATH)).await;
    next(&mut body).await.unwrap();
    drop(tx);
    assert!(next(&mut body).await.is_none());
}

#[tokio::test]
async fn a_log_reader_that_falls_behind_skips_ahead() {
    let t = TempLayout::new("stream-log-lag");
    let app = router(state(&t));
    let mut body = open(&app, get("/api/v1/stream?topics=log")).await;
    next(&mut body).await.unwrap();
    for i in 0..100 {
        log::publish(
            log::MOSQUITTO,
            log::Severity::Warning,
            &format!("flood {i}"),
            None,
        );
    }
    let f = until(&mut body, "log").await;
    assert!(f.data["message"].as_str().is_some(), "{f:?}");
}

#[tokio::test]
async fn the_background_check_idles_without_subscribers_and_ends_with_the_server() {
    let t = TempLayout::new("stream-check");
    let st = state(&t);
    let feed = Arc::clone(&st.feed);
    let app = router(st);
    let mut body = open(&app, get(PATH)).await;
    next(&mut body).await.unwrap();
    drop(body);
    // No subscriber: the check skips its work.
    tokio::time::sleep(Duration::from_millis(60)).await;
    assert_eq!(feed.hub().tx.receiver_count(), 0);
    // Without the server state, it ends.
    drop(app);
    tokio::time::sleep(Duration::from_millis(60)).await;
    assert_eq!(Arc::strong_count(&feed), 1, "nothing else holds the feed");
}

#[test]
fn missed_events_are_counted_from_the_lag() {
    assert_eq!(missed(&broadcast::error::RecvError::Lagged(5)), 5);
    assert_eq!(missed(&broadcast::error::RecvError::Closed), 0);
}
