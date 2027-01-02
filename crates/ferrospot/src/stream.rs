//! The typed live stream, `GET /api/v1/stream` (#146, decision 44).
//!
//! One SSE connection carries typed events instead of the whole snapshot on
//! every change (`/api/v1/status/stream`, kept unchanged until the web UI has
//! moved over):
//!
//! - `snapshot` first: the status, the per-minute counters and latest calls
//!   of the in-memory history (all of it with the `history` topic), health,
//!   config status and service states, so a new page draws at once;
//! - then `call` (`start`, `update`, `end`), `modem`, `link`, `service`,
//!   `health`, `config` and `apply` as they happen, and `log` only when asked
//!   for;
//! - a `heartbeat` every few seconds (#187).
//!
//! Every event but `heartbeat` and `log` has an id, `<boot>-<seq>`. A client
//! that reconnects sends it back as `Last-Event-ID` and gets the events it
//! missed from a bounded ring buffer, or a fresh `snapshot` when they are no
//! longer there (or the server restarted: `boot` changes). `?topics=` picks
//! the events a client wants. Nothing here is written to disk.
//!
//! The radio's id (#181) is in the status (`radio_id`), the history and on
//! each `call` event, so a fleet hub (#45) can merge streams as they are.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use axum::Json;
use axum::extract::{Query, State as AxState};
use axum::http::{HeaderMap, StatusCode};
use axum::response::sse::Event as SseEvent;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::broadcast;

use crate::app::State;
use crate::clock::Clock;
use crate::feed::{Call, Snapshot};
use crate::power::Power;

pub mod history;
pub mod log;
pub mod slots;
#[cfg(test)]
mod tests;

use history::{CallAction, History, Sample};

/// The route.
pub const PATH: &str = "/api/v1/stream";

/// Events kept for `Last-Event-ID` replay.
pub const RING_MAX: usize = 512;
/// Bytes of event data kept for replay.
pub const RING_BYTES_MAX: usize = 256 * 1024;
/// Events a slow subscriber may fall behind before it gets a fresh snapshot.
const CHANNEL_CAPACITY: usize = 256;
/// Fastest rate of RSSI/BER `call` updates per call: 4 a second.
pub const UPDATE_INTERVAL: Duration = Duration::from_millis(250);
/// How often the server checks what has no change notification of its own:
/// the services' run state and the config file on disk.
pub const CHECK_INTERVAL: Duration = Duration::from_secs(5);
/// A `service` event only for new last-seen times comes at most this often.
const LAST_SEEN_INTERVAL: Duration = Duration::from_secs(10);

/// An event's type. Each belongs to one topic.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Kind {
    Call,
    Modem,
    Link,
    Service,
    Health,
    Config,
    Apply,
    Log,
    /// GPS from gpsd (#284).
    Gps,
}

impl Kind {
    pub const fn name(self) -> &'static str {
        match self {
            Self::Call => "call",
            Self::Modem => "modem",
            Self::Link => "link",
            Self::Service => "service",
            Self::Health => "health",
            Self::Config => "config",
            Self::Apply => "apply",
            Self::Log => "log",
            Self::Gps => "gps",
        }
    }

    /// The `?topics=` name that selects this event.
    pub const fn topic(self) -> &'static str {
        match self {
            Self::Call => "calls",
            Self::Modem => "modem",
            Self::Link => "links",
            Self::Service => "services",
            Self::Health => "health",
            Self::Config => "config",
            Self::Apply => "apply",
            Self::Log => "log",
            Self::Gps => "gps",
        }
    }

    /// Every event type. A new one also goes in `HISTORY_STREAM_URL`'s topic
    /// list (web/src/feed.ts), or the Activity page's stream won't get it.
    const ALL: [Self; 9] = [
        Self::Call,
        Self::Modem,
        Self::Link,
        Self::Service,
        Self::Health,
        Self::Config,
        Self::Apply,
        Self::Log,
        Self::Gps,
    ];

    const fn bit(self) -> u16 {
        1 << (self as u16)
    }
}

/// The topic that asks for the whole history in the `snapshot`, not an
/// event type (decision 44, #234).
pub const HISTORY_TOPIC: &str = "history";
const HISTORY_BIT: u16 = 1 << Kind::ALL.len();

/// The topics a client asked for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Topics(u16);

impl Topics {
    /// Every event except `log`, and the `snapshot` without the whole
    /// history: both have to be asked for.
    pub const DEFAULT: Self = Self((HISTORY_BIT - 1) & !Kind::Log.bit());

    /// Parse `calls,modem,…`. An empty or missing list means [`Self::DEFAULT`].
    pub fn parse(list: Option<&str>) -> Result<Self, String> {
        let Some(list) = list.filter(|l| !l.trim().is_empty()) else {
            return Ok(Self::DEFAULT);
        };
        let mut bits = 0;
        for name in list.split(',').map(str::trim).filter(|n| !n.is_empty()) {
            if name == HISTORY_TOPIC {
                bits |= HISTORY_BIT;
                continue;
            }
            let kind = Kind::ALL
                .into_iter()
                .find(|k| k.topic() == name)
                .ok_or_else(|| {
                    let mut known: Vec<_> = Kind::ALL.iter().map(|k| k.topic()).collect();
                    known.push(HISTORY_TOPIC);
                    format!(
                        "Unknown topic \"{}\". Use any of: {}.",
                        name.chars().take(32).collect::<String>(),
                        known.join(", ")
                    )
                })?;
            bits |= kind.bit();
        }
        Ok(Self(bits))
    }

    pub const fn has(self, kind: Kind) -> bool {
        self.0 & kind.bit() != 0
    }

    /// The `snapshot` carries the whole history, not only what the
    /// dashboard shows.
    pub const fn history(self) -> bool {
        self.0 & HISTORY_BIT != 0
    }
}

/// One event in the ring buffer.
#[derive(Debug)]
pub struct Event {
    pub seq: u64,
    pub kind: Kind,
    /// The JSON data, ready to send.
    pub data: Arc<str>,
}

/// What a stream starts with.
#[derive(Debug)]
pub enum Start {
    /// A full snapshot as of `seq`.
    Snapshot { seq: u64, data: String },
    /// The events after the client's `Last-Event-ID`.
    Replay(Vec<Arc<Event>>),
}

/// Live values of the call in progress on a mode and slot.
#[derive(Debug, Default)]
struct Live {
    rssi_dbm: Option<i64>,
    ber_pct: Option<f64>,
    sent: Option<Instant>,
}

#[derive(Debug, Default)]
struct Inner {
    seq: u64,
    ring: VecDeque<Arc<Event>>,
    ring_bytes: usize,
    history: History,
    live: HashMap<(String, Option<u8>), Live>,
    /// The last `config`, `service` and `gps` data, for the snapshot.
    config: Option<Value>,
    services: Option<Value>,
    gps: Option<Value>,
    /// The broker connection, as of the last [`Hub::changed`], for a
    /// `health` event that isn't about it.
    connected: bool,
    /// Under-voltage on a Raspberry Pi (#443).
    power: Power,
    /// Whether the host's clock is synchronised (#442).
    clock: Clock,
    /// A configured default layout file that isn't used (#426 part B6b):
    /// `{"problem", "path"}`.
    default_layout: Option<Value>,
    /// The radio's id (#181), on each `call` event and the history.
    radio_id: Option<String>,
}

/// The stream's state, owned by the feed: sequence numbers, the replay
/// buffer, the history and the subscribers' channel.
#[derive(Debug)]
pub struct Hub {
    boot: String,
    inner: Mutex<Inner>,
    tx: broadcast::Sender<Arc<Event>>,
    checker: AtomicBool,
}

impl Default for Hub {
    fn default() -> Self {
        use std::hash::{BuildHasher as _, Hasher as _, RandomState};
        let boot = RandomState::new().build_hasher().finish();
        Self {
            boot: format!("{:08x}", boot & 0xffff_ffff),
            inner: Mutex::new(Inner::default()),
            tx: broadcast::channel(CHANNEL_CAPACITY).0,
            checker: AtomicBool::new(false),
        }
    }
}

fn unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// The `health` data for a feed connection state, the supply (#443:
/// `under_voltage`, `ok` or `seen`) and the clock (#442: `clock_synced`),
/// each absent where it can't be read, and a default layout file that
/// isn't used (#426 part B6b).
fn health(connected: bool, power: Power, clock: Clock, default_layout: Option<&Value>) -> Value {
    let mut v = json!({
        "status": "ok",
        "version": crate::about::current().version,
        "revision": crate::about::current().commit,
        "broker_connected": connected,
    });
    if let Some(p) = power.wire() {
        v["under_voltage"] = json!(p);
    }
    if let Some(synced) = clock.wire() {
        v["clock_synced"] = json!(synced);
    }
    if let Some(d) = default_layout {
        v["default_layout"] = d.clone();
    }
    v
}

fn modem_state(s: &Snapshot) -> Value {
    json!({
        "mode": s.mode,
        "modem_open": s.modem_open,
        "modem_problem": s.modem_problem,
        "modem": s.modem,
        "radio": s.radio,
        "modes": s.modes,
        "capabilities": s.capabilities,
        "station": s.station,
        "dstar_ignored": s.dstar_ignored,
        "id_holdoff": s.id_holdoff,
        "id_cut": s.id_cut,
        // The host's addresses (#972): here so `/simple` follows a change.
        "addresses": s.addresses,
    })
}

fn link_state(s: &Snapshot) -> Value {
    json!({
        "ysf_link": s.ysf_link,
        "dmr_networks": s.dmr_networks,
        "ysf_gateway": s.ysf_gateway,
        "m17_gateway": s.m17_gateway,
        "dmr_selected_tg": s.dmr_selected_tg,
        "dmr_selected_tg_names": s.dmr_selected_tg_names,
        "dstar_links": s.dstar_links,
        "dstar_gateway": s.dstar_gateway,
    })
}

impl Inner {
    fn push(&mut self, tx: &broadcast::Sender<Arc<Event>>, kind: Kind, data: &Value) {
        self.seq += 1;
        crate::metrics::global().stream_event();
        let event = Arc::new(Event {
            seq: self.seq,
            kind,
            data: data.to_string().into(),
        });
        self.ring_bytes += event.data.len();
        self.ring.push_back(Arc::clone(&event));
        while self.ring.len() > RING_MAX || self.ring_bytes > RING_BYTES_MAX {
            // Never empty here: the bytes are the sum of what the ring holds.
            self.ring_bytes -= self.ring.pop_front().map_or(0, |old| old.data.len());
        }
        // No subscriber is not an error.
        let _ = tx.send(event);
    }

    fn call(&mut self, tx: &broadcast::Sender<Arc<Event>>, action: CallAction, call: &Call) {
        if action != CallAction::Update {
            self.live.remove(&(call.mode.clone(), call.slot));
        }
        self.history.call(action, call, unix_ms() / 1000);
        let mut data = json!({ "action": action, "call": call });
        if let Some(id) = &self.radio_id {
            data["radio_id"] = json!(id);
        }
        self.push(tx, Kind::Call, &data);
    }
}

impl Hub {
    /// The id the client sees for `seq`.
    pub fn id(&self, seq: u64) -> String {
        format!("{}-{seq}", self.boot)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Arc<Event>> {
        self.tx.subscribe()
    }

    /// Publish the events for a change of the snapshot. Called by the feed
    /// with its snapshot locked, so a stream that starts reads a snapshot
    /// and a sequence number that match.
    pub fn changed(&self, before: &Snapshot, after: &Snapshot) {
        let mut inner = self.lock();
        for call in after.last_heard.iter().rev() {
            let old = before
                .last_heard
                .iter()
                .find(|c| history::same_call(c, call));
            let action = match old {
                None if call.state == "start" => CallAction::Start,
                None => CallAction::End,
                Some(old) if old == call => continue,
                Some(old) if old.state == "start" && call.state != "start" => CallAction::End,
                Some(_) => CallAction::Update,
            };
            inner.call(&self.tx, action, call);
        }
        let modem = modem_state(after);
        if modem_state(before) != modem {
            inner.push(&self.tx, Kind::Modem, &modem);
        }
        let link = link_state(after);
        if link_state(before) != link {
            inner.push(&self.tx, Kind::Link, &link);
        }
        inner.connected = after.connected;
        if before.connected != after.connected {
            let data = health(
                after.connected,
                inner.power,
                inner.clock,
                inner.default_layout.as_ref(),
            );
            inner.push(&self.tx, Kind::Health, &data);
        }
    }

    /// The radio's id (#181), set once at start.
    pub fn set_radio_id(&self, id: &str) {
        self.lock().radio_id = Some(id.to_owned());
    }

    /// The supply's state (#443); a `health` event when it changed.
    pub fn set_power(&self, power: Power) {
        let mut inner = self.lock();
        if inner.power != power {
            inner.power = power;
            let data = health(
                inner.connected,
                power,
                inner.clock,
                inner.default_layout.as_ref(),
            );
            inner.push(&self.tx, Kind::Health, &data);
        }
    }

    /// The configured default layout file's problem and path (#426 part
    /// B6b), `None` while it is used or unset; a `health` event when it
    /// changed.
    pub fn set_default_layout(&self, default_layout: Option<Value>) {
        let mut inner = self.lock();
        if inner.default_layout != default_layout {
            inner.default_layout = default_layout;
            let data = health(
                inner.connected,
                inner.power,
                inner.clock,
                inner.default_layout.as_ref(),
            );
            inner.push(&self.tx, Kind::Health, &data);
        }
    }

    /// The supply's state, as last set.
    pub fn power(&self) -> Power {
        self.lock().power
    }

    /// Whether the host's clock is synchronised (#442); a `health` event
    /// when it changed.
    pub fn set_clock(&self, clock: Clock) {
        let mut inner = self.lock();
        if inner.clock != clock {
            inner.clock = clock;
            let data = health(
                inner.connected,
                inner.power,
                clock,
                inner.default_layout.as_ref(),
            );
            inner.push(&self.tx, Kind::Health, &data);
        }
    }

    /// The clock's state, as last set.
    pub fn clock(&self) -> Clock {
        self.lock().clock
    }

    /// An RSSI or BER sample from MMDVM-Host. `active` is the call in
    /// progress on its mode and slot, if any. Sends a `call` update at most
    /// every [`UPDATE_INTERVAL`] per call; the sample goes into the history
    /// either way.
    pub fn sample(&self, sample: Sample, active: Option<&Call>) {
        let mut inner = self.lock();
        let key = (sample.mode.clone(), sample.slot);
        let value = sample.value;
        let kind = sample.kind;
        inner.history.sample(sample);
        let Some(call) = active else { return };
        let live = inner.live.entry(key).or_default();
        if kind == "rssi" {
            // MMDVM-Host sends whole dBm.
            #[allow(clippy::cast_possible_truncation)]
            {
                live.rssi_dbm = Some(value.round() as i64);
            }
        } else {
            live.ber_pct = Some(value);
        }
        if live.sent.is_some_and(|t| t.elapsed() < UPDATE_INTERVAL) {
            return;
        }
        live.sent = Some(Instant::now());
        let mut call = call.clone();
        call.rssi_dbm = live.rssi_dbm.or(call.rssi_dbm);
        call.ber_pct = live.ber_pct.or(call.ber_pct);
        inner.call(&self.tx, CallAction::Update, &call);
    }

    /// Publish a `config` event with the config file's status, if it changed.
    pub fn config(&self, status: Value) {
        let mut inner = self.lock();
        if inner.config.as_ref() != Some(&status) {
            inner.push(&self.tx, Kind::Config, &status);
            inner.config = Some(status);
        }
    }

    /// Publish a `service` event, if the data changed.
    pub fn services(&self, data: Value) {
        let mut inner = self.lock();
        if inner.services.as_ref() != Some(&data) {
            inner.push(&self.tx, Kind::Service, &data);
            inner.services = Some(data);
        }
    }

    /// Publish a `gps` event (#284), if the data changed. The tracker
    /// already limits how often it calls this.
    pub fn gps(&self, data: Value) {
        let mut inner = self.lock();
        if inner.gps.as_ref() != Some(&data) {
            inner.push(&self.tx, Kind::Gps, &data);
            inner.gps = Some(data);
        }
    }

    /// Publish an `apply` event.
    pub fn apply(&self, data: &Value) {
        self.lock().push(&self.tx, Kind::Apply, data);
    }

    /// How a stream starts after `last_id`. Called with the feed's snapshot
    /// locked; see [`Hub::changed`].
    pub fn start(&self, snapshot: &Snapshot, last_id: Option<&str>, topics: Topics) -> Start {
        let inner = self.lock();
        if let Some(seq) = last_id.and_then(|id| self.replayable(&inner, id)) {
            return Start::Replay(inner.ring.iter().filter(|e| e.seq > seq).cloned().collect());
        }
        let (seq, data) = Self::snapshot_of(&inner, snapshot, topics);
        Start::Snapshot { seq, data }
    }

    /// A fresh `snapshot` event: its sequence number and data. Called with
    /// the feed's snapshot locked; see [`Hub::changed`].
    pub fn snapshot(&self, snapshot: &Snapshot, topics: Topics) -> (u64, String) {
        Self::snapshot_of(&self.lock(), snapshot, topics)
    }

    /// The `snapshot` event's data for `topics`. Without the `history`
    /// topic it carries only what the dashboard draws from the history (the
    /// per-minute counters and the latest calls), which keeps the first
    /// paint fast on decision 23's phone (#234).
    fn snapshot_of(inner: &Inner, snapshot: &Snapshot, topics: Topics) -> (u64, String) {
        let history = if topics.history() {
            inner.history.view()
        } else {
            inner.history.dashboard_view()
        };
        let mut data = json!({
            "status": snapshot,
            "history": history,
            "health": health(
                snapshot.connected,
                inner.power,
                inner.clock,
                inner.default_layout.as_ref(),
            ),
            "config": inner.config,
            "services": inner.services,
            "gps": inner.gps,
        });
        if let Some(id) = &inner.radio_id {
            data["history"]["radio_id"] = json!(id);
        }
        if topics.has(Kind::Log) {
            data["logs"] = log::recent();
        }
        (inner.seq, data.to_string())
    }

    /// The sequence number after which the ring still has every event.
    fn replayable(&self, inner: &Inner, id: &str) -> Option<u64> {
        let (boot, seq) = id.trim().split_once('-')?;
        let seq: u64 = seq.parse().ok()?;
        let oldest = inner.ring.front().map_or(inner.seq + 1, |e| e.seq);
        (boot == self.boot && seq <= inner.seq && seq + 1 >= oldest).then_some(seq)
    }

    /// Bytes the hub holds, roughly, for the memory budget (decision 22).
    #[cfg(test)]
    pub fn approx_bytes(&self) -> usize {
        let inner = self.lock();
        let ring: usize = inner
            .ring
            .iter()
            .map(|e| std::mem::size_of::<Event>() + 2 * std::mem::size_of::<usize>() + e.data.len())
            .sum();
        ring + inner.history.approx_bytes()
    }
}

/// MMDVM-Host's `RSSI` and `BER` messages: `{"RSSI":{"mode":"DMR","slot":2,
/// "value":-55,…}}`, about once a second each during an RF transmission.
pub fn parse_sample(payload: &[u8], now_ms: u64) -> Option<Sample> {
    let Ok(Value::Object(top)) = serde_json::from_slice::<Value>(payload) else {
        return None;
    };
    let (kind, body) = top.iter().find_map(|(k, v)| match k.as_str() {
        "RSSI" => Some(("rssi", v)),
        "BER" => Some(("ber", v)),
        _ => None,
    })?;
    let value = body.get("value")?.as_f64().filter(|v| v.is_finite())?;
    let mode: String = body
        .get("mode")?
        .as_str()?
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .take(8)
        .collect();
    let slot = body
        .get("slot")
        .and_then(Value::as_u64)
        .and_then(|s| u8::try_from(s).ok());
    Some(Sample {
        t: now_ms,
        mode,
        slot,
        kind,
        value,
    })
}

/// Check what has no change notification of its own, for as long as the
/// server runs: the services' run state and the config file. Only while
/// someone is subscribed, every [`CHECK_INTERVAL`].
async fn check(state: Weak<State>) {
    let mut config_file = None;
    let mut last_seen_sent: Option<Instant> = None;
    let mut last_run = None;
    loop {
        let Some(st) = state.upgrade() else { return };
        if *st.shutdown.borrow() {
            return;
        }
        let hub = st.feed.hub();
        if hub.tx.receiver_count() > 0 {
            // The config file: re-read only when its size or time changed,
            // or when the gateway's REF host count turns zero or back
            // (its warning, #634).
            let meta = tokio::fs::metadata(&st.config_path)
                .await
                .ok()
                .map(|m| (m.len(), m.modified().ok()));
            let meta = (meta, st.feed.dstar_no_ref_hosts());
            if config_file.as_ref() != Some(&meta) {
                refresh_config(&st).await;
                config_file = Some(meta);
            }
            let run = services_now(&st).await;
            let seen = Instant::now();
            let new_run = last_run.as_ref() != Some(&run);
            if new_run || last_seen_sent.is_none_or(|t| t.elapsed() >= LAST_SEEN_INTERVAL) {
                hub.services(services_payload(&st, &run));
                last_seen_sent = Some(seen);
                last_run = Some(run);
            }
        }
        let interval = st.stream_check;
        let mut shutdown = st.shutdown.clone();
        drop(st);
        tokio::select! {
            () = tokio::time::sleep(interval) => {}
            _ = shutdown.changed() => {}
        }
    }
}

/// The `services` payload: the run state, the last-seen times and the
/// restarts waiting for a call to end (#179).
fn services_payload(state: &State, run: &Value) -> Value {
    json!({
        "run": run["run"],
        "last_seen": state.feed.snapshot().services,
        "waiting": run["waiting"],
    })
}

/// One service in `services.run`.
#[derive(serde::Serialize)]
struct RunEntry<'a> {
    name: &'a str,
    state: &'a crate::supervise::RunState,
    since: Option<u64>,
    /// Why it's paused (#742), only the fields that apply, as in
    /// `/api/v1/services`.
    #[serde(flatten)]
    pause: &'a crate::supervise::Pause,
}

/// The services' run state, without the seconds in that state (they change
/// every second; the page counts them itself from `since`), and the
/// restarts waiting for idle, so a change in either is a new event.
async fn services_now(state: &Arc<State>) -> Value {
    let report = crate::supervise::get(AxState(Arc::clone(state))).await.0;
    let now = unix_ms() / 1000;
    let run: Vec<Value> = report
        .services
        .iter()
        .map(|s| {
            json!(RunEntry {
                name: s.name,
                state: &s.state,
                since: s.for_secs.map(|f| now.saturating_sub(f) / 10 * 10),
                pause: &s.pause,
            })
        })
        .collect();
    json!({ "run": run, "waiting": report.waiting })
}

/// Read the config file's status and publish it if it changed.
pub async fn refresh_config(state: &Arc<State>) {
    let status = crate::app::config_status(AxState(Arc::clone(state)))
        .await
        .0;
    state.feed.hub().config(status);
}

/// After a config `PUT`: an `apply` event, then the new config status.
pub fn applied(state: &Arc<State>, report: &crate::apply::Report) {
    state.feed.hub().apply(&json!({
        "applied": true,
        "config_changed": report.config_changed,
        "changed": report.changed,
        "restarted": report.restarted,
        "restart_errors": report.restart_errors.len(),
    }));
    let st = Arc::clone(state);
    tokio::spawn(async move { refresh_config(&st).await });
}

/// After a config `PUT` that changed nothing.
pub fn apply_failed(state: &State, status: StatusCode) {
    let reason = if status == StatusCode::UNPROCESSABLE_ENTITY {
        "invalid"
    } else {
        "error"
    };
    state
        .feed
        .hub()
        .apply(&json!({ "applied": false, "reason": reason }));
}

#[derive(Debug, Deserialize)]
pub struct Params {
    topics: Option<String>,
}

/// What the stream sends next.
enum Next {
    Event(Arc<Event>),
    Log(Arc<str>),
    Lagged,
    Heartbeat,
}

fn bad_request(message: &str) -> Response {
    (StatusCode::BAD_REQUEST, Json(json!({ "error": message }))).into_response()
}

fn unavailable(message: &str) -> Response {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(json!({ "error": message })),
    )
        .into_response()
}

fn frame(hub: &Hub, event: &Event) -> SseEvent {
    SseEvent::default()
        .id(hub.id(event.seq))
        .event(event.kind.name())
        .data(&*event.data)
}

/// [`frame`] for a client: an anonymous viewer gets fewer events and less
/// in them (decision 53, [`crate::auth::viewer`]); `None` when it gets none.
fn frame_for(hub: &Hub, event: &Event, viewer: bool, local: bool) -> Option<SseEvent> {
    if !viewer {
        return Some(frame(hub, event));
    }
    let data = crate::auth::viewer::event_data(event.kind, &event.data, local)?;
    Some(
        SseEvent::default()
            .id(hub.id(event.seq))
            .event(event.kind.name())
            .data(data),
    )
}

/// A `snapshot` event's data for a client.
fn snapshot_for(data: String, viewer: bool, local: bool) -> String {
    if viewer {
        crate::auth::viewer::snapshot_data(&data, local)
    } else {
        data
    }
}

/// The next log line, or never when the client didn't ask for logs. A
/// subscriber that fell behind skips the lines it missed.
async fn next_log(rx: &mut Option<broadcast::Receiver<Arc<str>>>) -> Arc<str> {
    let Some(rx) = rx else {
        return std::future::pending().await;
    };
    // The sink is a static that never closes, so the only error is falling
    // behind, and then the next line is the one to send.
    loop {
        if let Ok(line) = rx.recv().await {
            return line;
        }
    }
}

/// How many events a receive error says were missed (`/metrics`).
fn missed(e: &broadcast::error::RecvError) -> u64 {
    match e {
        broadcast::error::RecvError::Lagged(n) => *n,
        broadcast::error::RecvError::Closed => 0,
    }
}

/// One client's stream.
struct Client {
    state: Arc<State>,
    topics: Topics,
    rx: broadcast::Receiver<Arc<Event>>,
    log_rx: Option<broadcast::Receiver<Arc<str>>>,
    shutdown: tokio::sync::watch::Receiver<bool>,
    beat: tokio::time::Interval,
    session: Option<String>,
    /// An anonymous viewer (decision 53): its stream ends when the
    /// anonymous view goes off.
    viewer: bool,
    /// The hotspot's own kiosk (decision 145): a viewer that keeps the
    /// host's addresses.
    local: bool,
    /// Frames to send before anything new: the snapshot or the replay.
    queued: VecDeque<SseEvent>,
    /// The last sequence number sent, so nothing goes out twice.
    sent: u64,
    _slot: slots::Slot,
}

impl Client {
    /// The next frame, or `None` when the stream ends.
    async fn next(&mut self) -> Option<SseEvent> {
        if let Some(frame) = self.queued.pop_front() {
            return Some(frame);
        }
        loop {
            if *self.shutdown.borrow() {
                return None;
            }
            let next = tokio::select! {
                biased;
                res = self.shutdown.changed() => {
                    if res.is_err() {
                        return None;
                    }
                    continue;
                }
                // The sender lives in the feed, which this client keeps
                // alive, so the only error is falling behind.
                recv = self.rx.recv() => recv.map_or_else(|e| {
                    crate::metrics::global().sse_dropped(missed(&e));
                    Next::Lagged
                }, Next::Event),
                line = next_log(&mut self.log_rx) => Next::Log(line),
                _ = self.beat.tick() => Next::Heartbeat,
            };
            // The stream ends when its session does (logout or expiry), and
            // a viewer's when the anonymous view goes off.
            if self
                .session
                .as_deref()
                .is_some_and(|id| !self.state.auth.sessions.is_live(id))
                || (self.viewer && !self.state.auth.anonymous_reads())
            {
                return None;
            }
            let hub = self.state.feed.hub();
            return Some(match next {
                Next::Event(e) if e.seq <= self.sent || !self.topics.has(e.kind) => continue,
                Next::Event(e) => {
                    self.sent = e.seq;
                    let Some(frame) = frame_for(hub, &e, self.viewer, self.local) else {
                        continue;
                    };
                    frame
                }
                Next::Log(line) => SseEvent::default().event("log").data(&*line),
                Next::Lagged => {
                    // Fell behind: start over from a fresh snapshot, and skip
                    // the backlog the snapshot already covers.
                    self.rx = self.rx.resubscribe();
                    let (seq, data) = self.state.feed.snapshot_event(self.topics);
                    self.sent = seq;
                    SseEvent::default()
                        .id(hub.id(seq))
                        .event("snapshot")
                        .data(snapshot_for(data, self.viewer, self.local))
                }
                Next::Heartbeat => SseEvent::default()
                    .event("heartbeat")
                    .data(crate::app::heartbeat_data(self.state.heartbeat)),
            });
        }
    }
}

/// The sequence number in a `Last-Event-ID`, whatever its boot.
fn seq_of(id: &str) -> Option<u64> {
    id.trim().rsplit_once('-')?.1.parse().ok()
}

/// `GET /api/v1/stream`.
pub async fn handler(
    AxState(state): AxState<Arc<State>>,
    Query(params): Query<Params>,
    principal: Option<axum::Extension<crate::auth::Principal>>,
    client: crate::auth::http::Client,
    crate::auth::viewer::Local(local): crate::auth::viewer::Local,
    headers: HeaderMap,
) -> Response {
    use axum::response::sse::Sse;
    use tokio::time::MissedTickBehavior;

    let topics = match Topics::parse(params.topics.as_deref()) {
        Ok(t) => t,
        Err(message) => return bad_request(&message),
    };
    let viewer = crate::auth::viewer::is_viewer(principal.as_ref());
    if viewer && topics.has(Kind::Log) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Sign in to read the logs.", "login_required": true })),
        )
            .into_response();
    }
    let mut shutdown = state.shutdown.clone();
    if *shutdown.borrow_and_update() {
        return unavailable("server is shutting down");
    }
    let Some(slot) = slots::take(&state, viewer, &client) else {
        return unavailable("too many status stream subscribers");
    };
    let hub = state.feed.hub();
    if !hub.checker.swap(true, Ordering::SeqCst) {
        // The first stream fills in the config and services before it starts.
        refresh_config(&state).await;
        let run = services_now(&state).await;
        hub.services(services_payload(&state, &run));
        tokio::spawn(check(Arc::downgrade(&state)));
    }
    let last_id = headers
        .get("last-event-id")
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let logs = topics.has(Kind::Log);
    // Subscribe before the start is read, so no event falls in between.
    let rx = hub.subscribe();
    let log_rx = logs.then(log::subscribe);
    let (queued, sent) = match state.feed.start_stream(last_id.as_deref(), topics) {
        Start::Snapshot { seq, data } => (
            VecDeque::from([SseEvent::default()
                .id(hub.id(seq))
                .event("snapshot")
                .data(snapshot_for(data, viewer, local))]),
            seq,
        ),
        Start::Replay(events) => {
            let sent = events
                .last()
                .map(|e| e.seq)
                .or_else(|| last_id.as_deref().and_then(seq_of))
                .unwrap_or_default();
            let frames = events
                .iter()
                .filter(|e| topics.has(e.kind))
                .filter_map(|e| frame_for(hub, e, viewer, local))
                .collect();
            (frames, sent)
        }
    };
    let interval = state.heartbeat;
    let mut beat = tokio::time::interval_at(tokio::time::Instant::now() + interval, interval);
    beat.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let client = Client {
        session: if viewer {
            None
        } else {
            crate::auth::http::session_id(&headers).map(str::to_owned)
        },
        viewer,
        local,
        state,
        topics,
        rx,
        log_rx,
        shutdown,
        beat,
        queued,
        sent,
        _slot: slot,
    };
    let stream = futures_util::stream::unfold(client, |mut client| async move {
        let frame = client.next().await?;
        Some((Ok::<_, std::convert::Infallible>(frame), client))
    });
    Sse::new(stream).into_response()
}
