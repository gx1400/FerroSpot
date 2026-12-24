//! In-memory history for the typed stream (#146): the last hour of calls,
//! per-minute counters for the heartbeat bar and a few minutes of RSSI/BER
//! samples. Nothing is written to disk (SD-card budget, #93), and every part
//! has a hard cap on entries; the calls also have a cap on bytes.

use std::collections::{BTreeMap, VecDeque};

use serde::Serialize;

use crate::feed::Call;

/// How far back the call history and the minute counters go.
pub const HISTORY_SECS: u64 = 60 * 60;
/// Most calls kept, whatever their age: a busy network sends a call every
/// couple of seconds, so an hour fits.
pub const CALLS_MAX: usize = 2_000;
/// Most bytes of calls kept, as their JSON size.
pub const CALLS_BYTES_MAX: usize = 512 * 1024;
/// Minute counters kept: one hour.
pub const MINUTES_MAX: usize = 60;
/// How far back the RSSI/BER samples go.
pub const SAMPLES_SECS: u64 = 5 * 60;
/// Most samples kept. MMDVM-Host sends one RSSI and one BER sample a second
/// per RF transmission, so five minutes of one call fit.
pub const SAMPLES_MAX: usize = 600;
/// Calls in the default `snapshot`: as many as the dashboard's Activity
/// card shows (#234). The whole history needs the `history` topic.
pub const DASHBOARD_CALLS: usize = 8;

/// What a call event did to a call.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CallAction {
    Start,
    Update,
    End,
}

/// One per-minute counter: calls started in that minute, by mode and source,
/// and seconds on the air from calls that ended in it.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Minute {
    /// Unix time of the minute's start, in seconds.
    pub t: u64,
    pub calls: u32,
    pub rf: u32,
    pub network: u32,
    /// Mode → calls started.
    pub modes: BTreeMap<String, u32>,
    pub on_air_s: f64,
}

/// An RSSI or BER sample during an RF call.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Sample {
    /// Unix time in milliseconds.
    pub t: u64,
    pub mode: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slot: Option<u8>,
    /// `rssi` (dBm) or `ber` (percent).
    pub kind: &'static str,
    pub value: f64,
}

/// What a call is known by while it changes: mode, slot, start and caller.
pub fn same_call(a: &Call, b: &Call) -> bool {
    a.mode == b.mode && a.slot == b.slot && a.started == b.started && a.from == b.from
}

#[derive(Debug, Default)]
pub struct History {
    /// Newest first, with when each was added (Unix seconds) and its size.
    calls: VecDeque<(u64, usize, Call)>,
    calls_bytes: usize,
    minutes: VecDeque<Minute>,
    samples: VecDeque<Sample>,
}

/// The history as the `snapshot` event sends it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct HistoryView {
    /// Newest first.
    pub calls: Vec<Call>,
    /// Oldest first.
    pub minutes: Vec<Minute>,
    /// Oldest first.
    pub samples: Vec<Sample>,
}

fn json_len(call: &Call) -> usize {
    serde_json::to_vec(call).map_or(0, |v| v.len())
}

impl History {
    /// Record a call event at `now` (Unix seconds).
    pub fn call(&mut self, action: CallAction, call: &Call, now: u64) {
        if let Some((_, size, c)) = self.calls.iter_mut().find(|(_, _, c)| same_call(c, call)) {
            let new = json_len(call);
            self.calls_bytes = self.calls_bytes - *size + new;
            *size = new;
            c.clone_from(call);
        } else {
            let size = json_len(call);
            self.calls_bytes += size;
            self.calls.push_front((now, size, call.clone()));
        }
        match action {
            CallAction::Start => {
                let m = self.minute(now);
                m.calls += 1;
                if call.source == "rf" {
                    m.rf += 1;
                } else {
                    m.network += 1;
                }
                *m.modes.entry(call.mode.clone()).or_default() += 1;
            }
            CallAction::End => {
                if let Some(d) = call.duration_s.filter(|d| d.is_finite() && *d > 0.0) {
                    self.minute(now).on_air_s += d;
                }
            }
            CallAction::Update => {}
        }
        self.trim(now);
    }

    /// Record an RSSI or BER sample.
    pub fn sample(&mut self, sample: Sample) {
        let now_s = sample.t / 1000;
        self.samples.push_back(sample);
        while self.samples.len() > SAMPLES_MAX {
            self.samples.pop_front();
        }
        self.trim(now_s);
    }

    fn minute(&mut self, now: u64) -> &mut Minute {
        let t = now - now % 60;
        if self.minutes.back().is_none_or(|m| m.t < t) {
            self.minutes.push_back(Minute {
                t,
                ..Minute::default()
            });
            while self.minutes.len() > MINUTES_MAX {
                self.minutes.pop_front();
            }
        }
        // A clock that went back counts into the newest minute.
        let newest = self.minutes.len() - 1;
        &mut self.minutes[newest]
    }

    /// Drop what is too old or over a cap.
    fn trim(&mut self, now: u64) {
        let oldest = now.saturating_sub(HISTORY_SECS);
        while let Some((at, size, _)) = self.calls.back() {
            if *at >= oldest && self.calls.len() <= CALLS_MAX && self.calls_bytes <= CALLS_BYTES_MAX
            {
                break;
            }
            self.calls_bytes -= size;
            self.calls.pop_back();
        }
        while self.minutes.front().is_some_and(|m| m.t + 60 <= oldest) {
            self.minutes.pop_front();
        }
        let oldest_ms = now.saturating_sub(SAMPLES_SECS) * 1000;
        while self.samples.front().is_some_and(|s| s.t < oldest_ms) {
            self.samples.pop_front();
        }
    }

    /// What the dashboard draws: the per-minute counters and the latest
    /// [`DASHBOARD_CALLS`] calls, no samples.
    pub fn dashboard_view(&self) -> HistoryView {
        HistoryView {
            calls: self
                .calls
                .iter()
                .take(DASHBOARD_CALLS)
                .map(|(_, _, c)| c.clone())
                .collect(),
            minutes: self.minutes.iter().cloned().collect(),
            samples: Vec::new(),
        }
    }

    pub fn view(&self) -> HistoryView {
        HistoryView {
            calls: self.calls.iter().map(|(_, _, c)| c.clone()).collect(),
            minutes: self.minutes.iter().cloned().collect(),
            samples: self.samples.iter().cloned().collect(),
        }
    }

    /// Bytes the history holds, roughly: what its parts take in memory,
    /// plus the strings inside them. For the memory budget (decision 22).
    #[cfg(test)]
    pub fn approx_bytes(&self) -> usize {
        let call_heap = |c: &Call| {
            c.mode.capacity()
                + c.source.capacity()
                + c.name.as_ref().map_or(0, String::capacity)
                + c.location.as_ref().map_or(0, String::capacity)
                + c.from.capacity()
                + c.to.capacity()
                + c.to_name.as_ref().map_or(0, String::capacity)
                + c.started.capacity()
                + c.state.capacity()
        };
        let calls: usize = self
            .calls
            .iter()
            .map(|(_, _, c)| std::mem::size_of::<(u64, usize, Call)>() + call_heap(c))
            .sum();
        let minutes: usize = self
            .minutes
            .iter()
            .map(|m| {
                std::mem::size_of::<Minute>()
                    + m.modes
                        .keys()
                        .map(|k| k.capacity() + 3 * std::mem::size_of::<usize>() + 4)
                        .sum::<usize>()
            })
            .sum();
        let samples: usize = self
            .samples
            .iter()
            .map(|s| std::mem::size_of::<Sample>() + s.mode.capacity())
            .sum();
        calls + minutes + samples
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(from: &str, started: &str, source: &str) -> Call {
        Call {
            mode: "DMR".into(),
            source: source.into(),
            slot: Some(2),
            from: from.into(),
            from_id: None,
            name: None,
            location: None,
            lookup: None,
            to: "TG 91".into(),
            started: started.into(),
            duration_s: None,
            ber_pct: None,
            loss_pct: None,
            rssi_dbm: None,
            state: "start".into(),
            late_entry: false,
            to_name: None,
            position: None,
        }
    }

    #[test]
    fn a_call_is_counted_once_and_updated_in_place() {
        let mut h = History::default();
        let mut c = call("N0CALL", "t1", "rf");
        h.call(CallAction::Start, &c, 120);
        c.state = "end".into();
        c.duration_s = Some(4.5);
        h.call(CallAction::End, &c, 125);
        h.call(CallAction::Update, &c, 125);
        h.call(CallAction::Start, &call("N1CALL", "t2", "network"), 130);
        let v = h.view();
        assert_eq!(v.calls.len(), 2);
        assert_eq!(v.calls[0].from, "N1CALL", "newest first");
        assert_eq!(v.calls[1].state, "end");
        assert_eq!(v.minutes.len(), 1);
        let m = &v.minutes[0];
        assert_eq!((m.t, m.calls, m.rf, m.network), (120, 2, 1, 1));
        assert_eq!(m.modes["DMR"], 2);
        assert!((m.on_air_s - 4.5).abs() < f64::EPSILON);
    }

    #[test]
    fn odd_durations_add_no_air_time() {
        let mut h = History::default();
        for d in [None, Some(-1.0), Some(f64::NAN), Some(0.0)] {
            let mut c = call("N0CALL", "t", "rf");
            c.duration_s = d;
            h.call(CallAction::End, &c, 60);
        }
        assert_eq!(h.view().minutes.len(), 0, "no minute made for nothing");
    }

    #[test]
    fn a_clock_that_goes_back_counts_into_the_newest_minute() {
        let mut h = History::default();
        h.call(CallAction::Start, &call("A", "t1", "rf"), 600);
        h.call(CallAction::Start, &call("B", "t2", "rf"), 30);
        let v = h.view();
        assert_eq!(v.minutes.len(), 1);
        assert_eq!(v.minutes[0].calls, 2);
    }

    #[test]
    fn calls_and_minutes_older_than_an_hour_are_dropped() {
        let mut h = History::default();
        h.call(CallAction::Start, &call("OLD", "t1", "rf"), 0);
        h.call(
            CallAction::Start,
            &call("NEW", "t2", "rf"),
            HISTORY_SECS + 120,
        );
        let v = h.view();
        assert_eq!(v.calls.len(), 1);
        assert_eq!(v.calls[0].from, "NEW");
        assert_eq!(v.minutes.len(), 1);
    }

    #[test]
    fn calls_are_capped_by_count_and_bytes() {
        let mut h = History::default();
        for i in 0..CALLS_MAX + 10 {
            h.call(CallAction::Start, &call(&i.to_string(), "t", "rf"), 10);
        }
        assert_eq!(h.view().calls.len(), CALLS_MAX);
        let mut h = History::default();
        let big = "X".repeat(128);
        for i in 0..CALLS_MAX {
            let mut c = call(&format!("{i}{big}"), &big, "rf");
            c.to.clone_from(&big);
            h.call(CallAction::Start, &c, 10);
        }
        assert!(h.calls_bytes <= CALLS_BYTES_MAX);
        assert!(h.view().calls.len() < CALLS_MAX);
    }

    #[test]
    fn minutes_are_capped() {
        let mut h = History::default();
        for i in 0..(MINUTES_MAX as u64 + 5) {
            h.minute(i * 60).calls += 1;
        }
        assert_eq!(h.minutes.len(), MINUTES_MAX);
    }

    #[test]
    fn samples_are_capped_by_count_and_age() {
        let mut h = History::default();
        for i in 0..(SAMPLES_MAX as u64 + 5) {
            h.sample(Sample {
                t: 1_000_000 + i,
                mode: "DMR".into(),
                slot: Some(1),
                kind: "rssi",
                value: -60.0,
            });
        }
        assert_eq!(h.samples.len(), SAMPLES_MAX);
        h.sample(Sample {
            t: 1_000_000 + (SAMPLES_SECS + 10) * 1000,
            mode: "YSF".into(),
            slot: None,
            kind: "ber",
            value: 0.5,
        });
        let v = h.view();
        assert_eq!(v.samples.len(), 1);
        assert_eq!(v.samples[0].kind, "ber");
    }

    /// The web tells a snapshot cut short at the server's caps from a whole
    /// one by the same numbers (`web/src/decode.ts`, #383).
    #[test]
    fn the_web_knows_the_call_caps() {
        let path =
            std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../web/src/decode.ts");
        let ts = std::fs::read_to_string(path).expect("web/src/decode.ts is readable");
        let web = |name: &str| -> usize {
            let line = format!("export const {name} = ");
            let at = ts
                .find(&line)
                .expect("each cap is `export const NAME = <number>` in web/src/decode.ts");
            let rest = &ts[at + line.len()..];
            rest.lines()
                .next()
                .unwrap_or_default()
                .trim()
                .parse()
                .expect("each cap in web/src/decode.ts is a plain number")
        };
        assert_eq!(web("MAX_CALLS"), crate::feed::LAST_HEARD_MAX);
        assert_eq!(web("DASHBOARD_HISTORY_CALLS"), DASHBOARD_CALLS);
    }
}
