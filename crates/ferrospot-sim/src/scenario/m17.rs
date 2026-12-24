//! m17-gateway's traffic for [`Variant::M17`](super::Variant::M17): an
//! M17-only radio (decision 51), with calls, SMS and data packets and GNSS
//! positions on `m17-gateway/json`.
//!
//! Shapes follow m17-gateway's `mqttstatus` package (jancona/m17 v0.11.7,
//! `mqttstatus/messages.go`, `cmd/m17-gateway/mqttreporter.go`): every
//! message is one object keyed by its type, end messages carry no
//! callsigns, BER only for RF, and there is no RSSI.

use serde_json::{Value, json};

use super::{STATIONS, Scenario, TS, round1};

/// m17-gateway's MQTT topic.
pub const M17GW: &str = "m17-gateway/json";
/// The reflector and module the simulated gateway links to.
const REFLECTOR: &str = "M17-M17";
const MODULE: &str = "C";
/// Destinations: broadcast, the linked reflector module, a room.
const DESTINATIONS: &[&str] = &["ALL", "M17-M17 C", "#ROOM"];
/// Placeholder positions near the middle of the US (latitude, longitude).
const POSITIONS: &[(f64, f64)] = &[(39.5, -98.35), (39.62, -98.1), (39.41, -98.77)];
/// M17 packet type of an SMS.
const SMS: u8 = 5;

/// The simulated radio, as in m17-gateway's `Modem` message.
fn m17_modem_info() -> Value {
    json!({"timestamp": TS, "open": true, "description": "SX1255 (simulated)",
        "modes": ["M17"], "connection": "spi", "port": "/dev/spidev0.0"})
}

fn link(action: &str, reason: &str) -> Value {
    json!({"link": {"timestamp": TS, "action": action, "reason": reason,
        "reflector": REFLECTOR, "module": MODULE, "protocol": "m17"}})
}

impl Scenario {
    fn m17(&mut self, t: f64, payload: Value) {
        self.push(t, M17GW, payload);
    }

    /// m17-gateway starting: lifecycle messages, the radio, idle, and the
    /// reflector link (asked for, then accepted).
    pub(super) fn m17_startup(&mut self) {
        let starting = "m17-gateway is starting";
        self.m17(
            0.0,
            json!({"MMDVM": {"timestamp": TS, "message": starting}}),
        );
        self.m17(
            0.01,
            json!({"status": {"timestamp": TS, "message": starting}}),
        );
        self.m17(0.1, json!({ "Modem": m17_modem_info() }));
        self.m17(0.2, json!({"MMDVM": {"timestamp": TS, "mode": "idle"}}));
        self.m17(0.3, link("linking", "startup"));
        self.m17(1.0, link("linking", "established"));
        self.t = 2.0;
    }

    /// Queue one M17 call (and the idle gap after it).
    pub(super) fn m17_call(&mut self) {
        self.fault_due();
        let start = self.t;
        let rf = self.rng.chance(0.4);
        let source = if rf { "rf" } else { "network" };
        let (call, _) = *self.rng.pick(STATIONS);
        let dst = *self.rng.pick(DESTINATIONS);
        let dur = round1(self.rng.range(1.5, 14.0));
        let end = start + dur;
        let lost = rf && self.rng.chance(0.08);
        // m17-gateway joins only network streams late.
        let late = !rf && self.rng.chance(0.1);
        let ber = round1(self.rng.range(0.0, 3.5));
        let traffic = if self.rng.chance(0.2) {
            "audio_data"
        } else {
            "audio"
        };

        self.m17(start, json!({"MMDVM": {"timestamp": TS, "mode": "M17"}}));
        self.m17(
            start + 0.05,
            json!({"M17": {"timestamp": TS, "src_callsign": call, "dst_callsign": dst,
                "source": source, "action": if late { "late_entry" } else { "start" },
                "traffic_type": traffic, "can": 0}}),
        );
        // Radios with a GNSS receiver send their position in the stream.
        if rf && self.rng.chance(0.3) {
            let (lat, lon) = *self.rng.pick(POSITIONS);
            let altitude = self.rng.range(150.0, 400.0).round();
            self.m17(
                start + 1.0,
                json!({"M17GNSS": {"timestamp": TS, "source": source, "src_callsign": call,
                    "data_source": 1, "station_type": 2, "latitude": lat, "longitude": lon,
                    "altitude": altitude}}),
            );
        }
        let mut end_body = json!({"timestamp": TS, "source": source,
            "action": if lost { "lost" } else { "end" }, "duration": dur});
        if rf {
            end_body["ber"] = json!(ber);
        }
        self.m17(end, json!({ "M17": end_body }));

        // Now and then an SMS or a data packet after the call.
        if self.rng.chance(0.15) {
            let mut packet = json!({"timestamp": TS, "source": source, "src_callsign": call,
                "dst_callsign": dst, "can": 0});
            if self.rng.chance(0.7) {
                let text = format!("73 de {call}");
                packet["protocol"] = json!(SMS);
                packet["length"] = json!(text.len() + 1);
                packet["text"] = json!(text);
            } else {
                packet["protocol"] = json!(0x81);
                packet["length"] = json!(3);
                packet["data"] = json!("81DEAD");
            }
            if rf {
                packet["ber"] = json!(ber);
            }
            self.m17(end + 0.5, json!({ "M17Packet": packet }));
        }

        // Mode hang: RF 10 s, network 3 s, as m17-gateway does.
        let hang = if rf { 10.0 } else { 3.0 };
        let gap = self.rng.range(2.0, 15.0);
        if gap > hang {
            self.m17(
                end + hang,
                json!({"MMDVM": {"timestamp": TS, "mode": "idle"}}),
            );
        }
        self.t = end + gap;
    }
}

#[cfg(test)]
mod tests {
    use super::super::{Variant, generate_variant};
    use super::*;

    fn payloads(seed: u64, seconds: f64) -> Vec<(f64, String, Value)> {
        generate_variant(seed, Variant::M17, seconds)
            .into_iter()
            .map(|r| {
                let (topic, payload) = r.event.into_mqtt().unwrap();
                (r.t, topic, payload)
            })
            .collect()
    }

    fn of<'a>(recs: &'a [(f64, String, Value)], kind: &str) -> Vec<&'a Value> {
        recs.iter().filter_map(|(_, _, p)| p.get(kind)).collect()
    }

    #[test]
    fn only_m17_gateway_publishes_and_in_time_order() {
        let recs = payloads(4, 3600.0);
        assert!(recs.windows(2).all(|w| w[0].0 <= w[1].0), "time order");
        assert!(recs.iter().all(|(_, topic, _)| topic == M17GW));
        let first = &recs[0].2;
        assert_eq!(first["MMDVM"]["message"], "m17-gateway is starting");
        let modem = of(&recs, "Modem");
        assert_eq!(modem.len(), 1);
        assert_eq!(modem[0]["modes"], json!(["M17"]));
        let links = of(&recs, "link");
        assert_eq!(links[1]["reason"], "established");
    }

    #[test]
    fn calls_packets_and_positions_look_like_m17_gateways() {
        let recs = payloads(42, 3600.0);
        let calls = of(&recs, "M17");
        let starts: Vec<_> = calls
            .iter()
            .filter(|c| c["action"] == "start" || c["action"] == "late_entry")
            .collect();
        let ends: Vec<_> = calls
            .iter()
            .filter(|c| c["action"] == "end" || c["action"] == "lost")
            .collect();
        assert!(starts.len() > 100, "an hour has plenty of calls");
        assert!(starts.len() - ends.len() <= 1);
        for c in &starts {
            assert!(c["src_callsign"].as_str().unwrap().len() <= 9);
            assert!(c["dst_callsign"].as_str().unwrap().len() <= 9);
            // Only network streams are joined late.
            if c["action"] == "late_entry" {
                assert_eq!(c["source"], "network");
            }
        }
        for c in &ends {
            assert!(c.get("src_callsign").is_none(), "an end names no one");
            assert!(c.get("rssi").is_none(), "m17-gateway reports no RSSI");
            assert_eq!(c.get("ber").is_some(), c["source"] == "rf", "{c}");
        }
        assert!(calls.iter().any(|c| c["action"] == "late_entry"));
        assert!(calls.iter().any(|c| c["action"] == "lost"));
        let packets = of(&recs, "M17Packet");
        assert!(
            packets
                .iter()
                .any(|p| p["protocol"] == SMS && p["text"].is_string())
        );
        assert!(packets.iter().any(|p| p["data"] == "81DEAD"));
        let gnss = of(&recs, "M17GNSS");
        assert!(gnss.len() > 5, "positions now and then ({})", gnss.len());
        assert!(
            gnss.iter()
                .all(|g| g["source"] == "rf" && g["latitude"].is_f64())
        );
    }
}
