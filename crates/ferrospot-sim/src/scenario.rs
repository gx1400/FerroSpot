//! Synthetic hotspot traffic: an endless, deterministic (seeded) stream of
//! the JSON events MMDVM-Host and YSFGateway publish on MQTT, or with
//! [`Variant::M17`] those of m17-gateway (`m17.rs`).
//!
//! Message shapes follow the pinned upstream sources and their `schema.json`
//! files (checked by the conformance test). Callsigns and IDs are the usual
//! placeholders (`N0CALL`, `1234567`), never real stations.
//!
//! A [`Variant`] adds faults to the traffic so the dashboard can show them
//! without hardware: a DMR network refusing the password, or a modem that
//! reports overflows and stops answering for a while.

use serde_json::{Value, json};

use crate::capture::{Event, Record};

mod m17;

const MMDVM: &str = "mmdvm-host/json";
const YSFGW: &str = "ysf-gateway/json";
const DMRGW: &str = "dmr-gateway/json";
/// DMR network name used in `DMRGateway`'s messages.
const DMR_NETWORK: &str = "BrandMeister";
/// Placeholder for the real time; the publisher rewrites it.
pub const TS: &str = "1970-01-01T00:00:00.000Z";

/// Placeholder stations: (callsign, DMR ID).
const STATIONS: &[(&str, u32)] = &[
    ("N0CALL", 1_234_567),
    ("N1CALL", 1_234_568),
    ("N2CALL", 1_234_569),
    ("N3CALL", 1_234_570),
    ("N4CALL", 1_234_571),
    ("N5CALL", 1_234_572),
    ("N6CALL", 1_234_573),
    ("N7CALL", 1_234_574),
];
const TALKGROUPS: &[u32] = &[91, 93, 3100, 3120, 31_665, 9];
const YSF_REFLECTORS: &[&str] = &["FCS00290", "FCS00120", "AMERICALNK"];

/// What can go wrong in a scenario.
#[derive(Debug, Clone, Copy, PartialEq, Eq, clap::ValueEnum)]
pub enum Variant {
    /// Everything works.
    Normal,
    /// The DMR network refuses the login (wrong password): `DMRGateway`
    /// reports `failed` with reason `auth` and retries; no DMR network calls.
    NetworkAuthFailure,
    /// Every few minutes the modem reports overflows, then stops answering
    /// for 20 s (`Modem` `open` false, then true again).
    ModemFault,
    /// An M17-only radio (the SX1255 shield, decision 51): m17-gateway owns
    /// it, so every call is an M17 call, with packets and positions.
    M17,
}

/// Seconds between `DMRGateway`'s failed login reports.
const LOGIN_RETRY_S: f64 = 60.0;
/// Seconds from one modem fault to the next, and to the first.
const MODEM_FAULT_EVERY_S: f64 = 180.0;
const MODEM_FIRST_FAULT_S: f64 = 30.0;
/// How long the modem stays silent in a fault.
const MODEM_DOWN_S: f64 = 20.0;

/// The simulated modem, as in MMDVM-Host's `Modem` message and its reply to
/// the `modem` remote command.
#[must_use]
pub fn modem_info() -> Value {
    json!({"timestamp": TS, "open": true, "protocol": 2,
        "description": "MMDVM_HS_Hat (simulated)", "connection": "null",
        "modes": ["DMR", "YSF"]})
}

/// SplitMix64: small, deterministic, good enough for traffic shapes.
#[derive(Debug, Clone)]
struct Rng(u64);

impl Rng {
    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    /// Uniform in `[0, 1)`.
    #[allow(clippy::cast_precision_loss)]
    fn unit(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1_u64 << 53) as f64
    }
    fn range(&mut self, lo: f64, hi: f64) -> f64 {
        lo + (hi - lo) * self.unit()
    }
    fn chance(&mut self, p: f64) -> bool {
        self.unit() < p
    }
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        clippy::cast_precision_loss
    )]
    fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        &items[(self.unit() * items.len() as f64) as usize % items.len()]
    }
}

fn round1(x: f64) -> f64 {
    (x * 10.0).round() / 10.0
}

/// Endless traffic generator. Iterate it for records in time order.
#[derive(Debug, Clone)]
pub struct Scenario {
    rng: Rng,
    t: f64,
    pending: std::collections::VecDeque<Record>,
    started: bool,
    /// Reflector `YSFGateway` is linked to; network YSF calls come from it.
    ysf_link: &'static str,
    variant: Variant,
    /// When the next fault (failed login report, modem fault) is due.
    next_fault: f64,
}

impl Scenario {
    #[must_use]
    pub fn new(seed: u64) -> Self {
        Self::with_variant(seed, Variant::Normal)
    }

    /// A scenario with faults. [`Variant::Normal`] is the same traffic as
    /// [`Scenario::new`].
    #[must_use]
    pub fn with_variant(seed: u64, variant: Variant) -> Self {
        Self {
            rng: Rng(seed),
            t: 0.0,
            pending: std::collections::VecDeque::new(),
            started: false,
            ysf_link: YSF_REFLECTORS[0],
            variant,
            next_fault: match variant {
                Variant::ModemFault => MODEM_FIRST_FAULT_S,
                _ => LOGIN_RETRY_S,
            },
        }
    }

    /// `DMRGateway`'s report of a login the master refused for the password.
    fn login_failed(&mut self, t: f64) {
        self.push(
            t,
            DMRGW,
            json!({"status": {"timestamp": TS, "message": format!("Failed login into DMR Network: {DMR_NETWORK}")}}),
        );
        self.push(
            t + 0.01,
            DMRGW,
            json!({"link": {"timestamp": TS, "action": "failed", "reason": "auth", "network": DMR_NETWORK}}),
        );
    }

    /// Overflows, then a modem that stops answering and comes back.
    fn modem_fault(&mut self) {
        let t = self.t;
        self.push(
            t,
            MMDVM,
            json!({"Modem": {"timestamp": TS, "open": true,
                "overflows": {"adc": 4, "dac": 0, "rx": 2, "tx": 0}, "polls": 40}}),
        );
        self.push(
            t + 1.0,
            MMDVM,
            json!({"Modem": {"timestamp": TS, "open": false}}),
        );
        self.push(
            t + 1.0 + MODEM_DOWN_S,
            MMDVM,
            json!({"Modem": {"timestamp": TS, "open": true}}),
        );
        self.t = t + 2.0 + MODEM_DOWN_S;
        self.next_fault = t + MODEM_FAULT_EVERY_S;
    }

    fn push(&mut self, t: f64, topic: &str, payload: Value) {
        self.pending.push_back(Record {
            t: (t * 1000.0).round() / 1000.0,
            event: Event::Mqtt {
                topic: topic.to_owned(),
                payload,
            },
        });
    }

    fn startup(&mut self) {
        if self.variant == Variant::M17 {
            self.m17_startup();
            return;
        }
        self.push(0.0, MMDVM, json!({ "Modem": modem_info() }));
        self.push(
            0.1,
            MMDVM,
            json!({"MMDVM": {"timestamp": TS, "mode": "idle"}}),
        );
        let mut dmrgw = vec![
            (
                0.2,
                json!({"status": {"timestamp": TS, "message": "DMRGateway is starting"}}),
            ),
            (
                0.3,
                json!({"status": {"timestamp": TS, "message": format!("Opening DMR Network: {DMR_NETWORK}")}}),
            ),
        ];
        if self.variant != Variant::NetworkAuthFailure {
            dmrgw.extend([
                (
                    0.4,
                    json!({"link": {"timestamp": TS, "action": "linking", "network": DMR_NETWORK}}),
                ),
                (
                    1.2,
                    json!({"status": {"timestamp": TS, "message": format!("Logged into DMR Network: {DMR_NETWORK}")}}),
                ),
            ]);
        }
        for (t, body) in dmrgw {
            self.push(t, DMRGW, body);
        }
        if self.variant == Variant::NetworkAuthFailure {
            self.login_failed(1.2);
        }
        let refl = *self.rng.pick(YSF_REFLECTORS);
        self.ysf_link = refl;
        let protocol = if refl.starts_with("FCS") {
            "fcs"
        } else {
            "ysf"
        };
        self.push(
            1.5,
            YSFGW,
            json!({"link": {"timestamp": TS, "action": "linking", "reason": "startup",
                "reflector": refl, "protocol": protocol}}),
        );
        // The pinned YSFGateway reports the link again once the reflector
        // answers (`established`); until then it is only asked for.
        self.push(
            1.9,
            YSFGW,
            json!({"link": {"timestamp": TS, "action": "linking", "reason": "established",
                "reflector": refl, "protocol": protocol}}),
        );
        self.t = 2.0;
    }

    /// Queue the variant's fault before the next call, when one is due.
    fn fault_due(&mut self) {
        if self.t < self.next_fault {
            return;
        }
        match self.variant {
            Variant::Normal | Variant::M17 => {}
            Variant::NetworkAuthFailure => {
                self.login_failed(self.t);
                self.t += 0.1;
                self.next_fault = self.t + LOGIN_RETRY_S;
            }
            Variant::ModemFault => self.modem_fault(),
        }
    }

    /// Queue one call (and the idle gap after it).
    fn call(&mut self) {
        self.fault_due();
        let start = self.t;
        let rf = self.rng.chance(0.4);
        let source = if rf { "rf" } else { "network" };
        let (call, id) = *self.rng.pick(STATIONS);
        let dur = round1(self.rng.range(1.5, 14.0));
        let end = start + dur;
        let lost = rf && self.rng.chance(0.08);
        let ber = round1(if rf {
            self.rng.range(0.0, 3.5)
        } else {
            self.rng.range(0.0, 0.8)
        });
        #[allow(clippy::cast_possible_truncation)]
        let rssi_ave = self.rng.range(-95.0, -45.0).round() as i64;

        // Without a DMR network login, network calls can only be YSF.
        let dmr = self.rng.chance(0.65) && (rf || self.variant != Variant::NetworkAuthFailure);
        let mode = if dmr { "DMR" } else { "YSF" };
        self.push(
            start,
            MMDVM,
            json!({"MMDVM": {"timestamp": TS, "mode": mode}}),
        );

        let slot: u8 = if self.rng.chance(0.75) { 2 } else { 1 };
        let start_body = if dmr {
            let private = self.rng.chance(0.1);
            let dst = if private {
                self.rng.pick(STATIONS).1
            } else {
                *self.rng.pick(TALKGROUPS)
            };
            json!({"DMR": {"timestamp": TS, "slot": slot, "source": source, "action": "start",
                "src_id": id, "src_info": call, "dst_id": dst,
                "group": if private { "no" } else { "yes" }}})
        } else {
            // MMDVM-Host's `reflector` is the network packet's gateway field:
            // the station that sent it (`WA4IRU` for WA4IRU's own gateway),
            // not the linked reflector, as on the rigs (#554).
            let reflector = if rf { String::new() } else { call.to_owned() };
            let ysf_mode = if self.rng.chance(0.7) {
                "voice_dn"
            } else {
                "voice_vw"
            };
            json!({"YSF": {"timestamp": TS, "source": source, "action": "start",
                "src_callsign": call, "mode": ysf_mode, "dg-id": 0, "reflector": reflector}})
        };
        self.push(start + 0.05, MMDVM, start_body);

        // Live RSSI/BER once a second while a radio transmission is heard.
        if rf {
            let mut s = start + 1.0;
            while s < end {
                #[allow(clippy::cast_possible_truncation)]
                let rssi = rssi_ave + self.rng.range(-4.0, 4.0).round() as i64;
                let ber_now = round1((ber + self.rng.range(-0.5, 0.5)).max(0.0));
                let mut r = json!({"timestamp": TS, "mode": mode, "value": rssi});
                let mut b = json!({"timestamp": TS, "mode": mode, "value": ber_now});
                if dmr {
                    r["slot"] = json!(slot);
                    b["slot"] = json!(slot);
                }
                self.push(s, MMDVM, json!({"RSSI": r}));
                self.push(s + 0.01, MMDVM, json!({"BER": b}));
                s += 1.0;
            }
        }

        let mut end_body = json!({"timestamp": TS, "source": source,
            "action": if lost { "lost" } else { "end" }, "duration": dur, "ber": ber});
        if rf {
            end_body["rssi"] = json!({"min": rssi_ave - 6, "max": rssi_ave + 5, "ave": rssi_ave});
        } else {
            end_body["loss"] = json!(round1(self.rng.range(0.0, 1.5)));
        }
        if dmr {
            end_body["slot"] = json!(slot);
            self.push(end, MMDVM, json!({"DMR": end_body}));
        } else {
            self.push(end, MMDVM, json!({"YSF": end_body}));
        }

        // Mode hang: RF 10 s, network 3 s (the rendered RF/NetModeHang).
        let hang = if rf { 10.0 } else { 3.0 };
        let gap = self.rng.range(2.0, 15.0);
        if gap > hang {
            self.push(
                end + hang,
                MMDVM,
                json!({"MMDVM": {"timestamp": TS, "mode": "idle"}}),
            );
        }
        self.t = end + gap;
    }
}

impl Iterator for Scenario {
    type Item = Record;

    fn next(&mut self) -> Option<Record> {
        if !self.started {
            self.started = true;
            self.startup();
        }
        if self.pending.is_empty() {
            if self.variant == Variant::M17 {
                self.m17_call();
            } else {
                self.call();
            }
        }
        self.pending.pop_front()
    }
}

/// The records of the first `seconds` of a scenario.
#[must_use]
pub fn generate(seed: u64, seconds: f64) -> Vec<Record> {
    generate_variant(seed, Variant::Normal, seconds)
}

/// The records of the first `seconds` of a scenario with faults.
#[must_use]
pub fn generate_variant(seed: u64, variant: Variant, seconds: f64) -> Vec<Record> {
    Scenario::with_variant(seed, variant)
        .take_while(|r| r.t <= seconds)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_is_the_normal_variant() {
        let a: Vec<Record> = Scenario::new(5).take(200).collect();
        let b: Vec<Record> = Scenario::with_variant(5, Variant::Normal)
            .take(200)
            .collect();
        assert_eq!(a, b);
    }

    #[test]
    fn deterministic_and_ordered() {
        let a = generate(7, 300.0);
        assert_eq!(a, generate(7, 300.0));
        assert_ne!(a, generate(8, 300.0));
        assert!(a.windows(2).all(|w| w[0].t <= w[1].t));
        assert!(a.last().unwrap().t <= 300.0);
    }

    #[test]
    fn starts_with_modem_and_has_calls_soon() {
        let recs = generate(1, 60.0);
        let (_, payload) = recs[0].event.as_mqtt().unwrap();
        assert_eq!(payload["Modem"]["open"], true);
        let first_call = recs.iter().find(|r| {
            let (_, payload) = r.event.as_mqtt().unwrap();
            ["DMR", "YSF"]
                .iter()
                .any(|m| payload.get(*m).is_some_and(|b| b["action"] == "start"))
        });
        assert!(
            first_call.is_some_and(|r| r.t <= 3.0),
            "first call within 3 s"
        );
    }

    #[test]
    fn network_ysf_calls_carry_the_sending_gateway_not_the_reflector() {
        for seed in [1, 2, 3] {
            let recs = generate(seed, 1800.0);
            let link = recs
                .iter()
                .find_map(|r| {
                    let (_, payload) = r.event.as_mqtt().unwrap();
                    payload
                        .get("link")
                        .and_then(|l| l.get("reflector"))
                        .cloned()
                })
                .unwrap();
            for r in &recs {
                let (_, payload) = r.event.as_mqtt().unwrap();
                if let Some(y) = payload.get("YSF")
                    && y["action"] == "start"
                    && y["source"] == "network"
                {
                    assert_eq!(y["reflector"], y["src_callsign"], "seed {seed}");
                    assert_ne!(y["reflector"], link, "seed {seed}");
                }
            }
        }
    }

    fn payloads(variant: Variant, seconds: f64) -> Vec<(f64, String, Value)> {
        generate_variant(3, variant, seconds)
            .into_iter()
            .map(|r| {
                let (topic, payload) = r.event.into_mqtt().unwrap();
                (r.t, topic, payload)
            })
            .collect()
    }

    #[test]
    fn normal_variant_is_the_default_traffic() {
        assert_eq!(
            generate(5, 600.0),
            generate_variant(5, Variant::Normal, 600.0)
        );
    }

    #[test]
    fn network_auth_failure_never_logs_in_and_retries() {
        let recs = payloads(Variant::NetworkAuthFailure, 3600.0);
        assert!(recs.windows(2).all(|w| w[0].0 <= w[1].0), "time order");
        let links: Vec<&Value> = recs
            .iter()
            .filter(|(_, topic, _)| topic == DMRGW)
            .filter_map(|(_, _, p)| p.get("link"))
            .collect();
        assert!(
            links.len() >= 50,
            "a failed login about every minute ({})",
            links.len()
        );
        for l in &links {
            assert_eq!(l["action"], "failed");
            assert_eq!(l["reason"], "auth");
            assert_eq!(l["network"], DMR_NETWORK);
        }
        let first = recs
            .iter()
            .find(|(_, _, p)| p.get("link").is_some_and(|l| l.get("network").is_some()));
        assert!(first.is_some_and(|(t, _, _)| *t <= 2.0), "fails at startup");
        assert!(
            !recs.iter().any(|(_, _, p)| p
                .get("status")
                .is_some_and(|s| s["message"].as_str().unwrap().starts_with("Logged into"))),
            "never logged in"
        );
        let dmr_network_calls = recs
            .iter()
            .filter(|(_, _, p)| p.get("DMR").is_some_and(|d| d["source"] == "network"))
            .count();
        assert_eq!(dmr_network_calls, 0);
        let dmr_rf_calls = recs
            .iter()
            .filter(|(_, _, p)| p.get("DMR").is_some_and(|d| d["source"] == "rf"))
            .count();
        assert!(dmr_rf_calls > 0, "RF DMR still works");
    }

    #[test]
    fn modem_fault_overflows_then_drops_and_recovers() {
        let recs = payloads(Variant::ModemFault, 3600.0);
        assert!(recs.windows(2).all(|w| w[0].0 <= w[1].0), "time order");
        let modem: Vec<(f64, &Value)> = recs
            .iter()
            .filter_map(|(t, _, p)| p.get("Modem").map(|m| (*t, m)))
            .collect();
        // Startup report, then per fault: overflows, closed, open.
        assert_eq!(modem[0].1["description"], "MMDVM_HS_Hat (simulated)");
        let faults = &modem[1..];
        assert!(
            faults.len() >= 3 * 15,
            "a fault every 3 minutes ({})",
            faults.len()
        );
        for f in faults.chunks(3) {
            assert!(f[0].1["overflows"]["adc"].as_u64().unwrap() > 0);
            assert_eq!(f[1].1["open"], false);
            assert_eq!(f[2].1["open"], true);
            assert!((f[2].0 - f[1].0 - MODEM_DOWN_S).abs() < 1e-6);
            // MMDVM-Host publishes nothing while it waits for the modem.
            let silent = recs
                .iter()
                .filter(|(t, topic, _)| topic == MMDVM && *t > f[1].0 && *t < f[2].0)
                .count();
            assert_eq!(silent, 0);
        }
        assert!(faults[0].0 >= MODEM_FIRST_FAULT_S);
    }

    #[test]
    fn every_start_has_an_end() {
        let recs = generate(42, 3600.0);
        let count = |action: &[&str]| {
            recs.iter()
                .filter(|r| {
                    let (_, payload) = r.event.as_mqtt().unwrap();
                    ["DMR", "YSF"].iter().any(|m| {
                        payload
                            .get(*m)
                            .is_some_and(|b| action.iter().any(|a| b["action"] == *a))
                    })
                })
                .count()
        };
        let starts = count(&["start"]);
        let ends = count(&["end", "lost"]);
        assert!(starts > 100, "an hour has plenty of calls ({starts})");
        // The last call may still be in progress at the cut-off.
        assert!(starts - ends <= 1, "starts {starts}, ends {ends}");
    }
}
