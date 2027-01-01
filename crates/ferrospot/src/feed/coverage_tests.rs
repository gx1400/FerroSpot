//! Feed cases the first coverage report showed untested (issue #72): edge
//! cases of folding untrusted MQTT JSON into the snapshot, and the broker
//! loop in [`run`] against a minimal in-process MQTT 3.1.1 broker.

use std::sync::Arc;
use std::time::Duration;

use ferrospot_config::model::Mqtt;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, watch};

use super::*;
use crate::test_ports::free_port;

const NOW: &str = "2026-12-17T00:00:00Z";

fn applied(s: &mut Snapshot, service: &str, payload: &str) -> bool {
    s.apply(service, payload.as_bytes(), NOW)
}

#[test]
fn rejects_unknown_services_and_non_objects() {
    let mut s = Snapshot::default();
    assert!(!applied(&mut s, "evil", r#"{"MMDVM":{"mode":"DMR"}}"#));
    assert!(!applied(&mut s, "mmdvm-host", "[1,2]"));
    assert!(!applied(&mut s, "mmdvm-host", "not json"));
    assert!(!applied(&mut s, "mmdvm-host", "{}"));
    assert_eq!(s, Snapshot::default());
}

#[test]
fn missing_timestamp_falls_back_to_now_and_is_sanitised() {
    let mut s = Snapshot::default();
    assert!(s.apply("mmdvm-host", br#"{"MMDVM":{"mode":"idle"}}"#, "t\u{7}1"));
    assert_eq!(s.services["mmdvm-host"], "t1");
    // Same timestamp and nothing new: no change.
    assert!(!s.apply("mmdvm-host", br#"{"MMDVM":{"mode":"idle"}}"#, "t1"));
}

#[test]
fn messages_from_the_wrong_service_are_ignored() {
    let mut s = Snapshot::default();
    let ts = r#""timestamp":"x""#;
    applied(
        &mut s,
        "ysf-gateway",
        &format!(r#"{{"MMDVM":{{{ts},"mode":"DMR"}}}}"#),
    );
    applied(
        &mut s,
        "dmr-gateway",
        &format!(r#"{{"Modem":{{{ts},"open":true}}}}"#),
    );
    applied(
        &mut s,
        "mmdvm-host",
        r#"{"link":{"action":"linking","reflector":"X"}}"#,
    );
    assert_eq!(s.mode, None);
    assert_eq!(s.modem_open, None);
    assert_eq!(s.ysf_link, None);
}

#[test]
fn modem_state_changes_only_when_different() {
    let mut s = Snapshot::default();
    let msg = r#"{"Modem":{"timestamp":"a","open":false,"problem":"no reply"}}"#;
    assert!(applied(&mut s, "mmdvm-host", msg));
    assert_eq!(s.modem_problem.as_deref(), Some("no reply"));
    let again = r#"{"Modem":{"timestamp":"a","open":false,"problem":"no reply"}}"#;
    assert!(!applied(&mut s, "mmdvm-host", again));
    // `open` missing or not a bool: ignored.
    assert!(!applied(
        &mut s,
        "mmdvm-host",
        r#"{"Modem":{"timestamp":"a","open":"yes"}}"#
    ));
}

#[test]
fn calls_without_a_known_action_change_nothing() {
    let mut s = Snapshot::default();
    for body in [
        r#"{"DMR":{"timestamp":"a","slot":1}}"#,
        r#"{"DMR":{"timestamp":"a","action":"bogus"}}"#,
        r#"{"YSF":{"timestamp":"a"}}"#,
        r#"{"YSF":{"timestamp":"a","action":"bogus"}}"#,
        // An end without a matching start.
        r#"{"DMR":{"timestamp":"a","action":"end","slot":2}}"#,
        r#"{"YSF":{"timestamp":"a","action":"lost"}}"#,
    ] {
        applied(&mut s, "mmdvm-host", body);
        assert!(s.last_heard.is_empty(), "{body}");
    }
}

#[test]
fn a_new_start_supersedes_the_active_call_on_that_slot() {
    let mut s = Snapshot::default();
    let start = |id: u64| {
        format!(
            r#"{{"DMR":{{"timestamp":"{id}","action":"start","slot":1,"src_id":{id},"dst_id":9}}}}"#
        )
    };
    applied(&mut s, "mmdvm-host", &start(1));
    applied(&mut s, "mmdvm-host", &start(2));
    assert_eq!(s.last_heard[0].from, "2");
    assert_eq!(s.last_heard[0].to, "9", "private call target");
    assert_eq!(s.last_heard[1].state, "superseded");
}

#[test]
fn ysf_call_without_reflector_shows_dg_id_and_ends() {
    let mut s = Snapshot::default();
    let start = r#"{"YSF":{"timestamp":"a","action":"start","source":"rf","src_callsign":"  N0CALL  ","dg-id":5,"reflector":"   "}}"#;
    assert!(applied(&mut s, "mmdvm-host", start));
    assert_eq!(s.last_heard[0].to, "DG-ID 5");
    assert_eq!(s.last_heard[0].from, "N0CALL");
    let end = r#"{"YSF":{"timestamp":"b","action":"timeout","duration":3.5}}"#;
    assert!(applied(&mut s, "mmdvm-host", end));
    assert_eq!(s.last_heard[0].state, "timeout");
    assert_eq!(s.last_heard[0].duration_s, Some(3.5));
}

#[test]
fn dstar_calls_show_mycall_with_suffix_and_urcall_or_reflector() {
    let mut s = Snapshot::default();
    let rf = r#"{"D-Star":{"timestamp":"a","action":"start","source":"rf","src_callsign":"N0CALL  ","src_ext":"ID51","dst_callsign":"CQCQCQ  ","reflector":""}}"#;
    assert!(applied(&mut s, "mmdvm-host", rf));
    let c = &s.last_heard[0];
    assert_eq!(
        (c.mode.as_str(), c.from.as_str(), c.to.as_str()),
        ("D-Star", "N0CALL/ID51", "CQCQCQ")
    );
    assert_eq!(c.source, "rf");
    let end = r#"{"D-Star":{"timestamp":"b","action":"end","duration":2.5,"ber":0.1}}"#;
    assert!(applied(&mut s, "mmdvm-host", end));
    assert_eq!(s.last_heard[0].state, "end");
    // From the network to everyone: the reflector it came from.
    let net = r#"{"D-Star":{"timestamp":"c","action":"start","source":"network","src_callsign":"N1ABC","src_ext":"    ","dst_callsign":"CQCQCQ","reflector":"XRF757 C"}}"#;
    assert!(applied(&mut s, "mmdvm-host", net));
    assert_eq!(
        (s.last_heard[0].from.as_str(), s.last_heard[0].to.as_str()),
        ("N1ABC", "XRF757 C")
    );
    // A link command as URCALL stays the target; a late entry is marked.
    let cmd = r#"{"D-Star":{"timestamp":"d","action":"late_entry","source":"rf","src_callsign":"N0CALL","dst_callsign":"XRF757CL","reflector":"XRF001 A"}}"#;
    assert!(applied(&mut s, "mmdvm-host", cmd));
    assert_eq!(s.last_heard[0].to, "XRF757CL");
    assert!(s.last_heard[0].late_entry);
    // Other D-Star messages change no call.
    assert!(!s.dstar(&serde_json::json!({ "action": "rssi" }), NOW, None));
    assert!(!s.dstar(&serde_json::json!({}), NOW, None));
    let rssi = r#"{"D-Star":{"timestamp":"d","action":"rssi"}}"#;
    assert!(!applied(&mut s, "mmdvm-host", rssi));
    assert_eq!(s.last_heard.len(), 3);
}

#[test]
fn ysf_link_changes_only_when_different() {
    let mut s = Snapshot::default();
    let link = |action: &str| {
        format!(r#"{{"link":{{"timestamp":"t","action":"{action}","reflector":"FCS00120"}}}}"#)
    };
    assert!(applied(&mut s, "ysf-gateway", &link("linking")));
    assert_eq!(s.ysf_link.as_deref(), Some("FCS00120"));
    // Relinking to the same reflector keeps `ysf_link`; only the gateway's
    // latest link message (#37) changes, and a repeat changes nothing.
    assert!(applied(&mut s, "ysf-gateway", &link("relinking")));
    assert_eq!(s.ysf_link.as_deref(), Some("FCS00120"));
    assert_eq!(s.ysf_gateway.as_ref().unwrap().action, "relinking");
    assert!(!applied(&mut s, "ysf-gateway", &link("relinking")));
    assert!(applied(&mut s, "ysf-gateway", &link("failed")));
    assert_eq!(s.ysf_link, None);
    // Unlinked while not linked, or an unknown action: `ysf_link` stays
    // unset; the gateway's state still records the message once.
    assert!(applied(&mut s, "ysf-gateway", &link("unlinked")));
    assert!(!applied(&mut s, "ysf-gateway", &link("unlinked")));
    assert!(applied(&mut s, "ysf-gateway", &link("linked")));
    assert_eq!(s.ysf_link, None);
    assert_eq!(s.ysf_gateway.as_ref().unwrap().action, "linked");
}

#[test]
fn feed_update_notifies_only_on_change() {
    let feed = Feed::default();
    let mut rx = feed.subscribe();
    feed.update(|_| false);
    assert!(rx.try_recv().is_err());
    feed.update(|s| {
        s.connected = true;
        true
    });
    assert!(rx.try_recv().is_ok());
    assert!(feed.snapshot().connected);
}

#[test]
fn external_target_uses_prefix_and_credentials() {
    let mqtt = Mqtt::External {
        host: "broker.lan".into(),
        port: 8883,
        username: Some("u".into()),
        password: Some("secret-pw".into()),
        topic_prefix: Some("fsp/N0CALL".into()),
        tls: false,
        tls_port: None,
        ca_file: None,
    };
    let t = BrokerTarget::from_config(&mqtt, 1883, Some("ignored".into()));
    assert_eq!(t.prefix, "fsp/N0CALL/");
    assert_eq!(
        t.service_of("fsp/N0CALL/mmdvm-host/json"),
        Some("mmdvm-host")
    );
    assert_eq!(t.service_of("mmdvm-host/json"), None);
    assert_eq!(t.response_topic(), "fsp/N0CALL/mmdvm-host/response");
    assert!(!t.remote_commands);
    assert!(!format!("{t:?}").contains("secret-pw"));
    assert!(t.tls.is_none());
    let opts = mqtt_options(&t, None);
    assert_eq!(opts.broker_address(), ("broker.lan".to_owned(), 8883));
    assert!(client_id().starts_with("ferrospot-feed-"));
    assert_ne!(client_id(), client_id());
}

// --- Minimal MQTT 3.1.1 broker -------------------------------------------

/// What the broker saw from the client.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Seen {
    Connect(Vec<u8>),
    Subscribe(String),
    Publish(String, Vec<u8>),
}

/// An in-process broker that accepts one client at a time, acknowledges
/// CONNECT/SUBSCRIBE/PINGREQ, reports what it receives and forwards
/// [`FakeBroker::publish`] messages to the connected client.
pub(crate) struct FakeBroker {
    pub port: u16,
    seen: mpsc::UnboundedReceiver<Seen>,
    out: mpsc::UnboundedSender<Vec<u8>>,
}

fn encode_len(mut n: usize, buf: &mut Vec<u8>) {
    loop {
        let mut byte = u8::try_from(n % 128).unwrap();
        n /= 128;
        if n > 0 {
            byte |= 0x80;
        }
        buf.push(byte);
        if n == 0 {
            break;
        }
    }
}

fn mqtt_str(b: &[u8]) -> (String, &[u8]) {
    let len = usize::from(u16::from_be_bytes([b[0], b[1]]));
    (
        String::from_utf8_lossy(&b[2..2 + len]).into_owned(),
        &b[2 + len..],
    )
}

impl FakeBroker {
    pub(crate) async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (seen_tx, seen) = mpsc::unbounded_channel();
        let (out, mut out_rx) = mpsc::unbounded_channel::<Vec<u8>>();
        tokio::spawn(async move {
            let (sock, _) = listener.accept().await.unwrap();
            let (mut rd, mut wr) = sock.into_split();
            let (ack_tx, mut ack_rx) = mpsc::unbounded_channel::<Vec<u8>>();
            tokio::spawn(async move {
                loop {
                    let frame = tokio::select! {
                        Some(f) = ack_rx.recv() => f,
                        Some(f) = out_rx.recv() => f,
                        else => break,
                    };
                    if wr.write_all(&frame).await.is_err() {
                        break;
                    }
                }
            });
            while let Ok(kind) = rd.read_u8().await {
                let (mut len, mut shift) = (0usize, 0);
                loop {
                    let b = rd.read_u8().await.unwrap();
                    len += usize::from(b & 0x7f) << shift;
                    shift += 7;
                    if b & 0x80 == 0 {
                        break;
                    }
                }
                let mut body = vec![0; len];
                rd.read_exact(&mut body).await.unwrap();
                let seen = match kind >> 4 {
                    1 => {
                        let _ = ack_tx.send(vec![0x20, 2, 0, 0]);
                        Some(Seen::Connect(body))
                    }
                    3 => {
                        let (topic, payload) = mqtt_str(&body);
                        Some(Seen::Publish(topic, payload.to_vec()))
                    }
                    8 => {
                        let _ = ack_tx.send(vec![0x90, 3, body[0], body[1], 0]);
                        Some(Seen::Subscribe(mqtt_str(&body[2..]).0))
                    }
                    12 => {
                        let _ = ack_tx.send(vec![0xd0, 0]);
                        None
                    }
                    14 => break,
                    _ => None,
                };
                if let Some(s) = seen {
                    let _ = seen_tx.send(s);
                }
            }
        });
        Self { port, seen, out }
    }

    /// Send a `QoS` 0 `PUBLISH` to the client.
    pub(crate) fn publish(&self, topic: &str, payload: &[u8]) {
        let mut body = Vec::new();
        body.extend_from_slice(&u16::try_from(topic.len()).unwrap().to_be_bytes());
        body.extend_from_slice(topic.as_bytes());
        body.extend_from_slice(payload);
        let mut frame = vec![0x30];
        encode_len(body.len(), &mut frame);
        frame.extend_from_slice(&body);
        self.out.send(frame).unwrap();
    }

    /// Wait (at most 10 s) for the client to send something matching `want`.
    pub(crate) async fn expect(&mut self, want: impl Fn(&Seen) -> bool) -> Seen {
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let s = self.seen.recv().await.unwrap();
                if want(&s) {
                    return s;
                }
            }
        })
        .await
        .unwrap()
    }
}

/// Wait (at most 10 s) until the snapshot satisfies `cond`.
pub(crate) async fn wait_for(feed: &Feed, cond: impl Fn(&Snapshot) -> bool) {
    tokio::time::timeout(Duration::from_secs(10), async {
        while !cond(&feed.snapshot()) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("timed out; snapshot: {:?}", feed.snapshot()));
}

#[tokio::test]
async fn run_connects_asks_for_modem_info_and_follows_events() {
    let mut broker = FakeBroker::start().await;
    let feed = Arc::new(Feed::default());
    let target = BrokerTarget::from_config(&Mqtt::Embedded, broker.port, Some("pw-1".into()));
    let (tx, rx) = watch::channel(Some(target));
    let task = tokio::spawn(run(Arc::clone(&feed), rx));

    let Seen::Connect(connect) = broker.expect(|s| matches!(s, Seen::Connect(_))).await else {
        unreachable!()
    };
    let has = |needle: &[u8]| connect.windows(needle.len()).any(|w| w == needle);
    assert!(has(b"fsp-internal") && has(b"pw-1"), "credentials sent");
    broker
        .expect(|s| *s == Seen::Subscribe("+/json".into()))
        .await;
    broker
        .expect(|s| *s == Seen::Subscribe("mmdvm-host/response".into()))
        .await;
    broker
        .expect(|s| *s == Seen::Publish("mmdvm-host/command".into(), b"modem".to_vec()))
        .await;
    broker
        .expect(|s| *s == Seen::Subscribe("+/log".into()))
        .await;
    broker
        .expect(|s| *s == Seen::Subscribe("$SYS/broker/log/+".into()))
        .await;
    wait_for(&feed, |s| s.connected).await;

    // Log lines go to the log store, not into the snapshot (#28).
    let mut logs = crate::stream::log::subscribe();
    broker.publish(
        "dmr-gateway/log",
        b"W: 2026-12-19 16:40:00.000 run-log-g4klx",
    );
    broker.publish("$SYS/broker/log/N", b"1766160000: run-log-broker");
    let mut seen = String::new();
    tokio::time::timeout(Duration::from_secs(10), async {
        while !(seen.contains("run-log-g4klx") && seen.contains("run-log-broker")) {
            if let Ok(line) = logs.recv().await {
                seen.push_str(&line);
            }
        }
    })
    .await
    .unwrap();
    assert!(seen.contains(r#""service":"dmr-gateway""#), "{seen}");
    assert!(seen.contains(r#""service":"mosquitto""#), "{seen}");

    broker.publish("mmdvm-host/response", b"OK");
    broker.publish(
        "mmdvm-host/response",
        br#"{"timestamp":"t","open":true,"description":"MMDVM_HS_Hat"}"#,
    );
    broker.publish("intruder/json", br#"{"MMDVM":{"mode":"DMR"}}"#);
    broker.publish("mmdvm-host/status", br#"{"MMDVM":{"mode":"DMR"}}"#);
    broker.publish(
        "mmdvm-host/json",
        br#"{"DMR":{"timestamp":"t2","action":"start","slot":2,"src_id":7,"dst_id":91,"group":"yes"}}"#,
    );
    wait_for(&feed, |s| {
        s.modem_open == Some(true) && s.last_heard.len() == 1
    })
    .await;
    let snap = feed.snapshot();
    assert_eq!(snap.mode, None, "only <service>/json topics are folded in");
    assert_eq!(snap.last_heard[0].to, "TG 91");

    // No config: the feed disconnects and shows it.
    tx.send(None).unwrap();
    wait_for(&feed, |s| !s.connected).await;
    drop(tx);
    tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn run_keeps_retrying_an_unreachable_broker_until_the_target_changes() {
    let feed = Arc::new(Feed::default());
    let target = |port| BrokerTarget::from_config(&Mqtt::Embedded, port, None);
    let (tx, rx) = watch::channel(Some(target(free_port())));
    let task = tokio::spawn(run(Arc::clone(&feed), rx));
    // Past the first 1 s backoff, so a second error is logged quietly.
    tokio::time::sleep(Duration::from_millis(1300)).await;
    assert!(!feed.snapshot().connected);
    // A new target while backing off switches to it at once.
    tx.send(Some(target(free_port()))).unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    // Dropping the sender while backing off ends the loop.
    drop(tx);
    tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .unwrap()
        .unwrap();
    assert!(!feed.snapshot().connected);
}

/// Change the snapshot's mode the way an MQTT message would, announcing the
/// change to SSE subscribers (#104: tests of the status stream in `app`).
pub(crate) fn set_mode(feed: &Feed, mode: &str) {
    feed.update(|s| {
        s.mode = Some(mode.to_owned());
        true
    });
}
