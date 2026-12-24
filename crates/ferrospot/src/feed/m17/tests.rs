//! m17-gateway messages folded into the snapshot (#275).
//!
//! The fixtures are written by hand from m17-gateway v0.11.7's
//! `mqttstatus` package (<https://github.com/jancona/m17/blob/v0.11.7/mqttstatus/messages.go>
//! and <https://github.com/jancona/m17/blob/v0.11.7/cmd/m17-gateway/mqttreporter.go>),
//! and each is checked against the hand-written shapes in
//! `crates/ferrospot-sim/tests/fixtures/m17-gateway.schema.json`.

use std::path::PathBuf;
use std::sync::Arc;

use ferrospot_config::model::Mqtt;
use ferrospot_sim::schema::Schema;
use serde_json::{Value, json};
use tokio::sync::watch;

use super::super::coverage_tests::{FakeBroker, Seen, wait_for};
use super::super::{BrokerTarget, Feed, MAX_FIELD_LEN, run};
use super::*;

const GW: &str = "m17-gateway";

fn schema() -> Schema {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../ferrospot-sim/tests/fixtures/m17-gateway.schema.json");
    Schema::parse(&std::fs::read_to_string(path).unwrap()).unwrap()
}

/// Apply a message after checking it against m17-gateway's shapes.
fn apply(s: &mut Snapshot, msg: &Value) -> bool {
    let errs = schema().check(msg);
    assert!(
        errs.is_empty(),
        "{msg} is not an m17-gateway shape: {errs:?}"
    );
    s.apply(GW, &serde_json::to_vec(msg).unwrap(), "now")
}

fn rf_start() -> Value {
    json!({"M17": {"timestamp": "2026-12-19T10:00:00.000Z", "src_callsign": "N0CALL",
        "dst_callsign": "M17-M17 C", "source": "rf", "action": "start",
        "traffic_type": "audio", "can": 0}})
}

fn rf_end() -> Value {
    json!({"M17": {"timestamp": "2026-12-19T10:00:04.200Z", "source": "rf",
        "action": "end", "duration": 4.2, "ber": 1.3}})
}

#[test]
fn an_rf_call_starts_and_ends_with_duration_and_ber_but_no_rssi() {
    let mut s = Snapshot::default();
    assert!(apply(&mut s, &rf_start()));
    let c = &s.last_heard[0];
    assert_eq!(
        (c.mode.as_str(), c.source.as_str(), c.state.as_str()),
        ("M17", "rf", "start")
    );
    assert_eq!((c.from.as_str(), c.to.as_str()), ("N0CALL", "M17-M17 C"));
    assert_eq!((c.slot, c.from_id, c.late_entry), (None, None, false));
    assert_eq!(c.started, "2026-12-19T10:00:00.000Z");
    assert!(apply(&mut s, &rf_end()));
    let c = &s.last_heard[0];
    assert_eq!(c.state, "end");
    assert_eq!((c.duration_s, c.ber_pct), (Some(4.2), Some(1.3)));
    assert_eq!((c.rssi_dbm, c.loss_pct), (None, None));
    let json = serde_json::to_value(c).unwrap();
    assert!(json.get("rssi_dbm").is_none(), "absent, not 0: {json}");
    assert_eq!(s.services[GW], "2026-12-19T10:00:04.200Z");
    // An end with no call in progress changes nothing but the last-seen time.
    assert!(!s.m17_call(&rf_end()["M17"], "t", None));
}

#[test]
fn network_calls_join_late_and_can_be_lost() {
    let mut s = Snapshot::default();
    apply(
        &mut s,
        &json!({"M17": {"timestamp": "t1", "src_callsign": "N1CALL", "dst_callsign": "ALL",
            "source": "network", "action": "late_entry", "traffic_type": "audio", "can": 0}}),
    );
    assert!(s.last_heard[0].late_entry);
    assert_eq!(s.last_heard[0].source, "network");
    apply(
        &mut s,
        &json!({"M17": {"timestamp": "t2", "source": "network", "action": "lost",
            "duration": 2.0}}),
    );
    let c = &s.last_heard[0];
    assert_eq!(
        (c.state.as_str(), c.duration_s, c.ber_pct),
        ("lost", Some(2.0), None)
    );
    // A new start ends a call still marked active.
    apply(&mut s, &rf_start());
    apply(&mut s, &rf_start());
    assert_eq!(s.last_heard[1].state, "superseded");
}

#[test]
fn malformed_and_unknown_m17_messages_change_no_call() {
    let mut s = Snapshot::default();
    for body in [
        json!({"timestamp": "t", "source": "rf"}),
        json!({"timestamp": "t", "source": "rf", "action": "rejected"}),
        json!({"timestamp": "t", "source": "rf", "action": "start"}),
        json!({"timestamp": "t", "source": "rf", "action": "start", "src_callsign": " \u{7} "}),
        json!({"timestamp": "t", "source": "rf", "action": "start", "src_callsign": 7}),
    ] {
        assert!(!s.m17_call(&body, "t", None), "{body}");
    }
    assert!(s.last_heard.is_empty());
    // Types the call model has no place for yet.
    for kind in ["M17Packet", "M17GNSS", "status", "Bogus"] {
        assert!(!s.m17_gateway(kind, &json!({"timestamp": "t"}), "t", None));
    }
    assert!(!s.apply(GW, b"not json", "now"));
    assert!(!s.apply(GW, b"[]", "now"));
    assert!(s.services.is_empty());
}

#[test]
fn packets_positions_and_status_only_count_as_seen() {
    let mut s = Snapshot::default();
    apply(&mut s, &rf_start());
    let before = s.last_heard.clone();
    for msg in [
        json!({"M17Packet": {"timestamp": "t2", "source": "rf", "src_callsign": "N0CALL",
            "dst_callsign": "N1CALL", "protocol": 5, "length": 6, "text": "Hello",
            "can": 0, "ber": 0.5}}),
        json!({"M17Packet": {"timestamp": "t3", "source": "network", "src_callsign": "N0CALL",
            "dst_callsign": "ALL", "protocol": 129, "length": 3, "data": "81DEAD", "can": 0}}),
        json!({"M17GNSS": {"timestamp": "t4", "source": "rf", "src_callsign": "N0CALL",
            "data_source": 1, "station_type": 2, "latitude": 39.5, "longitude": -98.35,
            "altitude": 39, "speed": 62, "bearing": 35}}),
        json!({"status": {"timestamp": "t5", "message": "m17-gateway is stopping"}}),
    ] {
        assert!(apply(&mut s, &msg), "a new last-seen time");
        assert_eq!(s.last_heard, before);
    }
    assert_eq!(s.services[GW], "t5");
}

#[test]
fn the_radio_and_its_mode_come_from_m17_gateway() {
    let mut s = Snapshot::default();
    apply(
        &mut s,
        &json!({"MMDVM": {"timestamp": "t0", "message": "m17-gateway is starting"}}),
    );
    assert_eq!(s.mode, None, "a lifecycle message is no mode");
    let open = json!({"Modem": {"timestamp": "t1", "open": true,
        "description": "SX1255 (simulated)", "modes": ["M17"], "connection": "spi",
        "port": "/dev/spidev0.0"}});
    assert!(apply(&mut s, &open));
    assert_eq!(s.modem_open, Some(true));
    let m = s.modem.clone().unwrap();
    assert_eq!(m.firmware.as_deref(), Some("SX1255 (simulated)"));
    assert_eq!(m.connection.as_deref(), Some("spi"));
    assert_eq!(m.modes, Some(vec!["M17".to_owned()]));
    assert_eq!(
        (m.protocol, m.port.as_deref()),
        (None, Some("/dev/spidev0.0"))
    );
    apply(
        &mut s,
        &json!({"MMDVM": {"timestamp": "t2", "mode": "M17"}}),
    );
    assert_eq!(s.mode.as_deref(), Some("M17"));
    apply(
        &mut s,
        &json!({"MMDVM": {"timestamp": "t3", "mode": "idle"}}),
    );
    assert_eq!(s.mode.as_deref(), Some("idle"));
    apply(
        &mut s,
        &json!({"Modem": {"timestamp": "t4", "open": false}}),
    );
    assert_eq!(s.modem_open, Some(false));
    assert!(s.modem.unwrap().firmware.is_some(), "the last report stays");
}

#[test]
fn the_reflector_link_follows_m17_gateways_link_messages() {
    let mut s = Snapshot::default();
    let link = |ts: &str, action: &str, reason: Option<&str>, reflector: bool| {
        let mut l = json!({"timestamp": ts, "action": action, "protocol": "m17"});
        if let Some(r) = reason {
            l["reason"] = json!(r);
        }
        if reflector {
            l["reflector"] = json!("M17-M17");
            l["module"] = json!("C");
        }
        json!({ "link": l })
    };
    assert!(apply(&mut s, &link("t1", "linking", Some("startup"), true)));
    assert!(apply(
        &mut s,
        &link("t2", "linking", Some("established"), true)
    ));
    let l = s.m17_gateway.clone().unwrap();
    assert_eq!(
        (
            l.action.as_str(),
            l.reason.as_deref(),
            l.reflector.as_deref(),
            l.module.as_deref()
        ),
        ("linking", Some("established"), Some("M17-M17"), Some("C"))
    );
    assert_eq!(l.since, "t2");
    // A retained copy of the same message changes nothing.
    assert!(!apply(
        &mut s,
        &link("t2", "linking", Some("established"), true)
    ));
    apply(&mut s, &link("t3", "relinking", None, true));
    assert_eq!(s.m17_gateway.as_ref().unwrap().reason, None);
    apply(&mut s, &link("t4", "unlinked", Some("startup"), false));
    let l = s.m17_gateway.clone().unwrap();
    assert_eq!(
        (l.action.as_str(), l.reflector, l.module),
        ("unlinked", None, None)
    );
    // No action: dropped.
    assert!(!s.m17_link(&json!({"timestamp": "t5", "protocol": "m17"}), "t5"));
    // Other services' link messages are not m17-gateway's.
    let mut other = Snapshot::default();
    let msg = serde_json::to_vec(&link("t1", "linking", Some("startup"), true)).unwrap();
    other.apply("mmdvm-host", &msg, "now");
    assert_eq!(other.m17_gateway, None);
    assert_eq!(other.ysf_gateway, None);
}

#[test]
fn m17_gateway_cannot_speak_for_the_other_services() {
    let mut s = Snapshot::default();
    s.apply(
        GW,
        br#"{"DMR":{"timestamp":"t","source":"rf","action":"start","slot":2,"src_id":1,"dst_id":91}}"#,
        "now",
    );
    s.apply(
        GW,
        br#"{"YSF":{"timestamp":"t","src_callsign":"N0CALL","source":"rf","action":"start"}}"#,
        "now",
    );
    assert!(s.last_heard.is_empty());
    // Nor the others for it.
    s.apply(
        "mmdvm-host",
        &serde_json::to_vec(&rf_start()).unwrap(),
        "now",
    );
    s.apply(
        "dmr-gateway",
        &serde_json::to_vec(&rf_start()).unwrap(),
        "now",
    );
    assert!(s.last_heard.is_empty());
}

#[test]
fn text_fields_are_sanitised_and_capped() {
    let long = format!("\u{1b}[31m{}", "M".repeat(500));
    let mut s = Snapshot::default();
    let start = json!({"M17": {"timestamp": long, "src_callsign": format!("  {long}  "),
        "dst_callsign": long, "source": long, "action": "start"}});
    assert!(s.apply(GW, &serde_json::to_vec(&start).unwrap(), "now"));
    let link = json!({"link": {"timestamp": "t", "action": long, "reason": long,
        "reflector": long, "module": long, "protocol": "m17"}});
    assert!(s.apply(GW, &serde_json::to_vec(&link).unwrap(), "now"));
    let c = &s.last_heard[0];
    let l = s.m17_gateway.as_ref().unwrap();
    for v in [
        &c.from,
        &c.to,
        &c.source,
        &c.started,
        &l.action,
        l.reason.as_ref().unwrap(),
        l.reflector.as_ref().unwrap(),
        l.module.as_ref().unwrap(),
    ] {
        assert!(v.chars().count() <= MAX_FIELD_LEN, "{v}");
        assert!(!v.chars().any(char::is_control), "{v}");
    }
}

#[test]
fn the_simulated_m17_radio_shows_in_the_snapshot() {
    use ferrospot_sim::scenario::{Variant, generate_variant};
    let mut s = Snapshot::default();
    let schema = schema();
    for rec in generate_variant(9, Variant::M17, 600.0) {
        let (topic, payload) = rec.event.into_mqtt().expect("MQTT record");
        assert!(schema.check(&payload).is_empty(), "{payload}");
        let service = topic.strip_suffix("/json").unwrap();
        s.apply(service, &serde_json::to_vec(&payload).unwrap(), "now");
    }
    assert!(s.last_heard.len() > 10);
    assert!(
        s.last_heard
            .iter()
            .all(|c| c.mode == "M17" && c.rssi_dbm.is_none())
    );
    assert!(s.last_heard.iter().skip(1).all(|c| c.duration_s.is_some()));
    assert_eq!(
        s.m17_gateway.unwrap().reason.as_deref(),
        Some("established")
    );
    assert_eq!(s.modem.unwrap().connection.as_deref(), Some("spi"));
    assert_eq!(s.modem_open, Some(true));
}

#[test]
fn retained_state_topics_are_m17_gateways() {
    let t = BrokerTarget::from_config(&Mqtt::Embedded, 1883, None);
    assert_eq!(t.m17_state_topic(), "m17-gateway/state/+");
    for kind in ["Modem", "MMDVM", "link", "status"] {
        assert_eq!(t.service_of(&format!("m17-gateway/state/{kind}")), Some(GW));
    }
    assert_eq!(t.service_of("m17-gateway/state/M17"), None);
    assert_eq!(t.service_of("mmdvm-host/state/Modem"), None);
    assert_eq!(t.service_of("m17-gateway/log"), None);
    let ext: Mqtt = serde_json::from_str(
        r#"{"mode":"external","host":"b","port":1883,"topic_prefix":"fsp/N0CALL"}"#,
    )
    .unwrap();
    let t = BrokerTarget::from_config(&ext, 1883, None);
    assert_eq!(t.m17_state_topic(), "fsp/N0CALL/m17-gateway/state/+");
    assert_eq!(t.service_of("fsp/N0CALL/m17-gateway/state/link"), Some(GW));
    assert_eq!(t.service_of("m17-gateway/state/link"), None);
}

#[tokio::test]
async fn a_restarted_feed_reads_the_retained_state() {
    let mut broker = FakeBroker::start().await;
    let feed = Arc::new(Feed::default());
    let target = BrokerTarget::from_config(&Mqtt::Embedded, broker.port, None);
    let (tx, rx) = watch::channel(Some(target));
    let task = tokio::spawn(run(Arc::clone(&feed), rx));
    broker
        .expect(|s| *s == Seen::Subscribe("m17-gateway/state/+".into()))
        .await;
    wait_for(&feed, |s| s.connected).await;
    // What the broker hands a new subscriber: the retained state.
    broker.publish(
        "m17-gateway/state/link",
        br#"{"link":{"timestamp":"t1","action":"linking","reason":"established","reflector":"M17-M17","module":"C","protocol":"m17"}}"#,
    );
    broker.publish(
        "m17-gateway/state/Modem",
        br#"{"Modem":{"timestamp":"t1","open":true,"description":"SX1255","modes":["M17"],"connection":"spi"}}"#,
    );
    broker.publish(
        "m17-gateway/state/MMDVM",
        br#"{"MMDVM":{"timestamp":"t1","mode":"idle"}}"#,
    );
    wait_for(&feed, |s| {
        s.m17_gateway.is_some() && s.modem_open == Some(true) && s.mode.is_some()
    })
    .await;
    assert_eq!(feed.snapshot().services[GW], "t1");
    tx.send(None).unwrap();
    drop(tx);
    tokio::time::timeout(std::time::Duration::from_secs(5), task)
        .await
        .unwrap()
        .unwrap();
}

fn station(modem: &str) -> super::super::StationSettings {
    super::super::StationSettings {
        dmr_id: 3_137_136,
        modem: modem.to_owned(),
        modem_port: None,
        dmr: None,
        dstar: None,
        lookup: ferrospot_config::model::LookupSite::Qrz,
        radioid: None,
        check_as: None,
    }
}

/// A retained m17-gateway state left from an earlier SX1255 setup can't take
/// over the MMDVM radio the config now names (Hermes's #287 review).
#[test]
fn retained_m17_gateway_state_changes_nothing_on_a_serial_radio() {
    let mut s = Snapshot {
        station: Some(station("serial")),
        ..Snapshot::default()
    };
    s.apply(
        "mmdvm-host",
        br#"{"Modem":{"timestamp":"t0","open":true,"description":"MMDVM_HS"}}"#,
        "now",
    );
    s.apply(
        "mmdvm-host",
        br#"{"MMDVM":{"timestamp":"t0","mode":"idle"}}"#,
        "now",
    );
    let before = (s.mode.clone(), s.modem_open, s.modem.clone());
    apply(
        &mut s,
        &json!({"Modem": {"timestamp": "t1", "open": false,
            "description": "SX1255", "connection": "spi", "port": "/dev/spidev0.0"}}),
    );
    apply(
        &mut s,
        &json!({"MMDVM": {"timestamp": "t1", "mode": "M17"}}),
    );
    apply(
        &mut s,
        &json!({"link": {"timestamp": "t1", "action": "linking", "reason": "established",
            "protocol": "m17", "reflector": "M17-M17", "module": "C"}}),
    );
    apply(&mut s, &rf_start());
    assert_eq!((s.mode.clone(), s.modem_open, s.modem.clone()), before);
    assert_eq!(s.m17_gateway, None);
    assert!(s.last_heard.is_empty());
    // On an SX1255 radio it is m17-gateway's, and MMDVM-Host's reports aren't.
    let mut sx = Snapshot {
        station: Some(station("sx1255")),
        ..Snapshot::default()
    };
    sx.apply(
        "mmdvm-host",
        br#"{"MMDVM":{"timestamp":"t0","mode":"DMR"}}"#,
        "now",
    );
    assert_eq!(sx.mode, None);
    apply(
        &mut sx,
        &json!({"MMDVM": {"timestamp": "t1", "mode": "M17"}}),
    );
    assert_eq!(sx.mode.as_deref(), Some("M17"));
    apply(&mut sx, &rf_start());
    assert_eq!(sx.last_heard[0].mode, "M17");
}

/// #402's restart gate reads an M17 call as a busy "M17" mode.
#[tokio::test(start_paused = true)]
async fn an_m17_call_keeps_m17_busy_until_the_hang_time_has_passed() {
    let hang = std::time::Duration::from_secs(3);
    let feed = Feed::default();
    feed.apply(GW, &serde_json::to_vec(&rf_start()).unwrap(), "now");
    assert_eq!(feed.busy_modes(hang), ["M17".to_owned()].into());
    feed.apply(GW, &serde_json::to_vec(&rf_end()).unwrap(), "now");
    assert_eq!(
        feed.busy_modes(hang),
        ["M17".to_owned()].into(),
        "in the hang time"
    );
    tokio::time::advance(hang + std::time::Duration::from_millis(10)).await;
    assert!(feed.busy_modes(hang).is_empty());
}
