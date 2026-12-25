//! Prometheus metrics at `GET /metrics` (#299 part A1, decision 61).
//!
//! **Off by default** (`[metrics] enabled = false`: 404). Never anonymous,
//! whatever the anonymous view says: a signed-in session, or a source
//! address in `[metrics] allow`, until API keys with `metrics:read` (#183).
//! [`gate`] applies that, from the route's [`Access::Scrape`] row
//! (`auth::policy::ROUTES`).
//!
//! What is counted lives in [`Metrics`], one per process ([`global`]): the
//! feed, the live stream, the HTTP layer, sign-in and the host-file
//! updaters add to it as things happen, with atomics or a short lock, so the
//! cost while nobody scrapes is a few nanoseconds per event. Gauges (process,
//! services, modem, links) are read when a scrape comes. Labels are fixed
//! sets (mode, source, service, route class, reason) or a configured DMR
//! network's name: never a callsign, a DMR ID, a talkgroup of a caller or an
//! address (privacy and cardinality).
//!
//! [`Access::Scrape`]: crate::auth::policy::Access::Scrape

use std::collections::BTreeMap;
use std::net::IpAddr;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, RwLock, Weak};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axum::Json;
use axum::extract::{Request, State as AxState};
use axum::http::{HeaderValue, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use ferrospot_config::cidr::Cidr;
use serde_json::json;

use crate::app::State;
use crate::feed::{Call, Snapshot};
use crate::supervise::{RunState, Status};

pub mod process;
#[cfg(test)]
mod tests;
pub mod text;

use text::{
    AIRTIME, BUILD_INFO, CALL_ENDS, CALLS, CALLS_ACTIVE, CPU, DMR_FAILURES, DMR_LOGGED_IN,
    DMR_LOGINS, FDS, FEED_CONNECTED, FEED_CONNECTS, FEED_MESSAGES, HOSTFILE_CHECKED,
    HOSTFILE_ENTRIES, HOSTFILE_FETCHES, HOSTFILE_OK, HOSTFILE_UPDATED, HTTP_DURATION,
    HTTP_REQUESTS, LAST_BER, LAST_CALL, LAST_RSSI, LOGIN_FAILURES, MODE_ENABLED, MODE_FAULT,
    MODEM_CONNECTED, MODEM_MODE, MODEM_RX, MODEM_TX, RSS, SERVICE_EXIT, SERVICE_RESTARTS,
    SERVICE_STATE, SERVICE_STATE_SECONDS, SERVICE_UP, SSE_CLIENTS, SSE_DROPPED, SSE_MAX,
    SSE_REJECTED, START, STREAM_EVENTS, UPTIME, Writer, YSF_FAILURES, YSF_LINKED, YSF_LINKS,
};

/// The scrape path.
pub const PATH: &str = "/metrics";

/// How often the services are looked at for restarts, while someone scrapes.
pub const SAMPLE_INTERVAL: Duration = Duration::from_secs(5);

/// Most DMR networks counted by name; more fall under `other` (the config
/// allows 16).
const MAX_NETWORKS: usize = 32;

/// Upper bounds of the HTTP latency buckets, in seconds.
const BUCKETS: [f64; 6] = [0.005, 0.025, 0.1, 0.5, 2.5, 10.0];

/// The services whose messages the feed reads.
const FEED_SERVICES: [&str; 3] = ["mmdvm-host", "dmr-gateway", "ysf-gateway"];

/// Why a sign-in failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoginFailure {
    Password,
    SetupCode,
    RateLimited,
}

impl LoginFailure {
    const ALL: [Self; 3] = [Self::Password, Self::SetupCode, Self::RateLimited];

    const fn label(self) -> &'static str {
        match self {
            Self::Password => "password",
            Self::SetupCode => "setup_code",
            Self::RateLimited => "rate_limited",
        }
    }
}

/// A list the hotspot downloads.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum HostFile {
    DmrIds,
    Talkgroups,
}

impl HostFile {
    const fn label(self) -> &'static str {
        match self {
            Self::DmrIds => "dmr_ids",
            Self::Talkgroups => "talkgroups",
        }
    }
}

/// How a download attempt went.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Fetch {
    Updated,
    NotModified,
    Failed,
}

impl Fetch {
    const fn label(self) -> &'static str {
        match self {
            Self::Updated => "updated",
            Self::NotModified => "not_modified",
            Self::Failed => "failed",
        }
    }
}

/// What a host file's metadata says about the copy in use.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct CopyInUse {
    /// Unix seconds; 0 when unknown.
    pub fetched: u64,
    pub checked: u64,
    pub entries: usize,
}

#[derive(Debug, Default)]
struct HostFileStats {
    copy: Option<CopyInUse>,
    fetches: BTreeMap<Fetch, u64>,
    last_ok: Option<bool>,
}

#[derive(Debug, Default, Clone)]
struct CallStats {
    started: u64,
    ends: BTreeMap<&'static str, u64>,
    seconds: f64,
    last_end: Option<f64>,
    ber: Option<f64>,
    rssi: Option<i64>,
}

#[derive(Debug, Default)]
struct Link {
    logins: u64,
    failures: u64,
}

#[derive(Debug, Default, Clone, Copy)]
struct Histogram {
    buckets: [u64; BUCKETS.len()],
    sum: f64,
    count: u64,
}

impl Histogram {
    fn observe(&mut self, seconds: f64) {
        for (bound, n) in BUCKETS.iter().zip(&mut self.buckets) {
            if seconds <= *bound {
                *n += 1;
            }
        }
        self.sum += seconds;
        self.count += 1;
    }
}

#[derive(Debug, Default)]
struct Http {
    requests: BTreeMap<(&'static str, &'static str), u64>,
    latency: BTreeMap<&'static str, Histogram>,
}

/// A service's last process, for counting restarts.
#[derive(Debug, Default, Clone, Copy)]
struct Seen {
    pid: Option<u64>,
    restarts: u64,
}

/// What the server counts (see the module docs).
#[derive(Debug, Default)]
pub struct Metrics {
    feed_connects: AtomicU64,
    feed_messages: [AtomicU64; FEED_SERVICES.len()],
    calls: Mutex<BTreeMap<(&'static str, &'static str), CallStats>>,
    dmr: Mutex<BTreeMap<String, Link>>,
    ysf_links: AtomicU64,
    ysf_failures: AtomicU64,
    stream_events: AtomicU64,
    sse_rejected: AtomicU64,
    sse_dropped: AtomicU64,
    http: Mutex<Http>,
    login_failures: [AtomicU64; LoginFailure::ALL.len()],
    hostfiles: Mutex<BTreeMap<HostFile, HostFileStats>>,
    services: Mutex<BTreeMap<&'static str, Seen>>,
    /// The restart sampler runs.
    sampling: AtomicBool,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

static GLOBAL: LazyLock<Metrics> = LazyLock::new(Metrics::default);

/// When the process started, as Unix time and as an instant.
static STARTED: LazyLock<(f64, Instant)> = LazyLock::new(|| (unix_now(), Instant::now()));

/// The process's metrics.
pub fn global() -> &'static Metrics {
    &GLOBAL
}

/// Note the start time (called once at startup).
pub fn mark_start() {
    LazyLock::force(&STARTED);
}

/// Seconds since the server started.
pub fn uptime_secs() -> f64 {
    STARTED.1.elapsed().as_secs_f64()
}

fn unix_now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |d| d.as_secs_f64())
}

/// A mode as a label: MMDVM-Host's names, or `other`.
fn mode_label(mode: &str) -> &'static str {
    const MODES: [&str; 11] = [
        "idle", "lockout", "error", "D-Star", "DMR", "YSF", "P25", "NXDN", "POCSAG", "FM", "M17",
    ];
    MODES
        .iter()
        .find(|m| **m == mode)
        .copied()
        .unwrap_or("other")
}

fn source_label(source: &str) -> &'static str {
    match source {
        "rf" => "rf",
        "network" | "net" => "net",
        _ => "other",
    }
}

fn reason_label(state: &str) -> &'static str {
    const REASONS: [&str; 5] = ["end", "lost", "timeout", "rejected", "superseded"];
    REASONS
        .iter()
        .find(|r| **r == state)
        .copied()
        .unwrap_or("other")
}

/// Whether `call` was on air (not ended).
fn on_air(call: &Call) -> bool {
    call.state == "start"
}

impl Metrics {
    /// The feed folded a message from `service`.
    pub fn feed_message(&self, service: &str) {
        if let Some(i) = FEED_SERVICES.iter().position(|s| *s == service) {
            self.feed_messages[i].fetch_add(1, Ordering::Relaxed);
        }
    }

    /// Count what changed between two snapshots: calls that started or
    /// ended, logins and links, broker connections.
    pub fn observe(&self, before: &Snapshot, after: &Snapshot) {
        if after.connected && !before.connected {
            self.feed_connects.fetch_add(1, Ordering::Relaxed);
        }
        if before.last_heard != after.last_heard {
            self.observe_calls(before, after);
        }
        if before.dmr_networks != after.dmr_networks {
            let mut dmr = lock(&self.dmr);
            for (name, link) in &after.dmr_networks {
                let was = before.dmr_networks.get(name).map(|l| l.state.as_str());
                if was == Some(link.state.as_str()) {
                    continue;
                }
                let key = if dmr.contains_key(name) || dmr.len() < MAX_NETWORKS {
                    name.clone()
                } else {
                    "other".to_owned()
                };
                let entry = dmr.entry(key).or_default();
                match link.state.as_str() {
                    "logged_in" => entry.logins += 1,
                    "failed" => entry.failures += 1,
                    _ => {}
                }
            }
        }
        if let Some(link) = &after.ysf_gateway
            && before.ysf_gateway.as_ref() != Some(link)
        {
            match link.action.as_str() {
                "linking" | "relinking" => {
                    self.ysf_links.fetch_add(1, Ordering::Relaxed);
                }
                "failed" => {
                    self.ysf_failures.fetch_add(1, Ordering::Relaxed);
                }
                _ => {}
            }
        }
    }

    /// The same reading of the call list as the typed stream's
    /// (`stream::Hub::changed`).
    fn observe_calls(&self, before: &Snapshot, after: &Snapshot) {
        let mut calls = lock(&self.calls);
        let now = unix_now();
        for call in &after.last_heard {
            let old = before
                .last_heard
                .iter()
                .find(|c| crate::stream::history::same_call(c, call));
            let (started, ended) = match old {
                None => (true, !on_air(call)),
                Some(old) => (false, on_air(old) && !on_air(call)),
            };
            if !started && !ended {
                continue;
            }
            let stats = calls
                .entry((mode_label(&call.mode), source_label(&call.source)))
                .or_default();
            if started {
                stats.started += 1;
            }
            if ended {
                *stats.ends.entry(reason_label(&call.state)).or_default() += 1;
                stats.seconds += call.duration_s.unwrap_or_default().max(0.0);
                stats.last_end = Some(now);
                if call.ber_pct.is_some() {
                    stats.ber = call.ber_pct;
                }
                if call.rssi_dbm.is_some() {
                    stats.rssi = call.rssi_dbm;
                }
            }
        }
    }

    /// The live stream published an event.
    pub fn stream_event(&self) {
        self.stream_events.fetch_add(1, Ordering::Relaxed);
    }

    /// A live stream client was turned away: too many.
    pub fn sse_rejected(&self) {
        self.sse_rejected.fetch_add(1, Ordering::Relaxed);
    }

    /// A slow live stream client missed `n` events.
    pub fn sse_dropped(&self, n: u64) {
        self.sse_dropped.fetch_add(n, Ordering::Relaxed);
    }

    pub fn login_failed(&self, why: LoginFailure) {
        let i = LoginFailure::ALL
            .iter()
            .position(|w| *w == why)
            .unwrap_or_default();
        self.login_failures[i].fetch_add(1, Ordering::Relaxed);
    }

    /// The copy of a host file in use (loaded or replaced).
    pub fn hostfile_copy(&self, file: HostFile, copy: CopyInUse) {
        lock(&self.hostfiles).entry(file).or_default().copy = Some(copy);
    }

    /// A download attempt of a host file ended.
    pub fn hostfile_fetch(&self, file: HostFile, result: Fetch) {
        let mut files = lock(&self.hostfiles);
        let stats = files.entry(file).or_default();
        *stats.fetches.entry(result).or_default() += 1;
        stats.last_ok = Some(result != Fetch::Failed);
    }

    fn http(&self, route: &'static str, status: StatusCode, seconds: f64) {
        let code = match status.as_u16() {
            100..=199 => "1xx",
            200..=299 => "2xx",
            300..=399 => "3xx",
            400..=499 => "4xx",
            _ => "5xx",
        };
        let mut http = lock(&self.http);
        *http.requests.entry((route, code)).or_default() += 1;
        http.latency.entry(route).or_default().observe(seconds);
    }

    /// Restarts seen per service since the server started.
    pub fn restarts(&self) -> BTreeMap<&'static str, u64> {
        lock(&self.services)
            .iter()
            .map(|(&name, seen)| (name, seen.restarts))
            .collect()
    }

    /// Whether the last download of `file` worked; `None` before the first.
    pub fn hostfile_last_ok(&self, file: HostFile) -> Option<bool> {
        lock(&self.hostfiles).get(&file).and_then(|s| s.last_ok)
    }

    /// Compare the services with the last look: a running process other
    /// than the last one seen is a restart. A service seen down keeps its
    /// last process, so a crash between two looks counts once.
    pub fn sample_services(&self, now: &[(&'static str, Option<Status>)]) {
        let mut seen = lock(&self.services);
        for &(name, status) in now {
            let entry = seen.entry(name).or_default();
            let Some(pid) = status.map(|s| s.pid).filter(|p| *p != 0) else {
                continue;
            };
            if entry.pid.is_some_and(|old| old != pid) {
                entry.restarts += 1;
            }
            entry.pid = Some(pid);
        }
    }
}

/// `[metrics]` of the applied config, read at startup and after each apply.
#[derive(Debug, Default)]
pub struct Settings {
    current: RwLock<(bool, Vec<Cidr>)>,
}

impl Settings {
    /// Use `config` from now on. Entries that don't parse (validation
    /// refuses them) are left out.
    pub fn set(&self, config: &ferrospot_config::model::Metrics) {
        let allow = config
            .allow
            .iter()
            .filter_map(|a| Cidr::parse(a).ok())
            .collect();
        *self
            .current
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = (config.enabled, allow);
    }

    pub fn enabled(&self) -> bool {
        self.current
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .0
    }

    /// Whether `addr` may scrape without signing in.
    pub fn allows(&self, addr: Option<IpAddr>) -> bool {
        let Some(addr) = addr else { return false };
        self.current
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .1
            .iter()
            .any(|c| c.contains(addr))
    }
}

/// Who may read `/metrics`: a live session, or a source address in
/// `[metrics] allow`. Never the anonymous view, and never test-open auth.
pub async fn gate(state: &Arc<State>, mut req: Request, next: Next) -> Response {
    if crate::auth::http::current_session(&state.auth, req.headers()).is_some() {
        req.extensions_mut().insert(crate::auth::Principal::User);
        return next.run(req).await;
    }
    // Behind a trusted reverse proxy, the forwarded client (#205).
    let addr = crate::proxy::Resolved::of(req.extensions()).client;
    if state.metrics.allows(addr) {
        return next.run(req).await;
    }
    (
        StatusCode::UNAUTHORIZED,
        Json(json!({
            "error": "Sign in, or scrape from an address in [metrics] allow.",
            "login_required": true,
        })),
    )
        .into_response()
}

/// Route class of a request path, for the HTTP counters: a fixed set, so no
/// path with a name or number in it becomes a label.
pub fn route_class(path: &str) -> &'static str {
    let api = |p: &str| path == p || path.starts_with(&format!("{p}/"));
    if path == PATH {
        "metrics"
    } else if path == "/api/v1/health" {
        "health"
    } else if path == "/api/v1/status/stream" || path == crate::stream::PATH {
        "stream"
    } else if api("/api/v1/auth") {
        "auth"
    } else if api("/api/v1/config") {
        "config"
    } else if api("/api/v1/status") || api("/api/v1/services") || api("/api/v1/about") {
        "status"
    } else if api("/api") {
        "api_other"
    } else {
        "web"
    }
}

/// Count each request by route class and status, with its time to the
/// response headers.
pub async fn count_requests(req: Request, next: Next) -> Response {
    let route = route_class(req.uri().path());
    let start = Instant::now();
    let res = next.run(req).await;
    global().http(route, res.status(), start.elapsed().as_secs_f64());
    res
}

/// What a scrape reads besides the counters.
#[derive(Debug)]
pub struct View<'a> {
    pub build: &'a crate::about::Build,
    pub process: process::Process,
    pub started_unix: f64,
    pub uptime: f64,
    pub services: Vec<crate::supervise::Service>,
    pub statuses: Vec<(&'static str, Option<Status>)>,
    pub snapshot: &'a Snapshot,
    pub sse_clients: usize,
    pub sse_max: usize,
}

fn state_label(state: RunState) -> &'static str {
    match state {
        RunState::Running => "running",
        RunState::Starting => "starting",
        RunState::WaitingForConfig => "waiting_for_config",
        RunState::Off => "off",
        RunState::WaitingForNetwork => "waiting_for_network",
        RunState::BackingOff => "backing_off",
        RunState::WaitingForReflector => "waiting_for_reflector",
        RunState::Restarting => "restarting",
        RunState::Stopping => "stopping",
        RunState::Stopped => "stopped",
        RunState::Unknown => "unknown",
    }
}

/// Exit code from a wait status; 128 + N for signal N.
fn exit_code(wstat: u16) -> u16 {
    let signal = wstat & 0x7f;
    if signal == 0 {
        (wstat >> 8) & 0xff
    } else {
        128 + signal
    }
}

fn flag(b: bool) -> f64 {
    if b { 1.0 } else { 0.0 }
}

#[allow(clippy::cast_precision_loss)]
fn n(v: u64) -> f64 {
    v as f64
}

impl Metrics {
    /// The exposition for one scrape.
    #[allow(clippy::too_many_lines)]
    pub fn render(&self, v: &View<'_>) -> String {
        let mut w = Writer::default();
        let s = v.snapshot;

        w.family(&BUILD_INFO);
        let revision = v.build.commit.as_deref().unwrap_or("unknown");
        w.sample(&BUILD_INFO, &[v.build.version, revision, v.build.arch], 1.0);
        for (family, value) in [
            (&CPU, v.process.cpu_seconds),
            (&RSS, v.process.rss_bytes),
            (&FDS, v.process.open_fds),
            (&START, Some(v.started_unix)),
            (&UPTIME, Some(v.uptime)),
        ] {
            w.family(family);
            if let Some(value) = value {
                w.sample(family, &[], value);
            }
        }

        // Services.
        w.family(&SERVICE_UP);
        for &(name, status) in &v.statuses {
            if let Some(st) = status {
                w.sample(&SERVICE_UP, &[name], flag(st.pid != 0 && !st.finishing));
            }
        }
        w.family(&SERVICE_STATE);
        for svc in &v.services {
            w.sample(&SERVICE_STATE, &[svc.name, state_label(svc.state)], 1.0);
        }
        w.family(&SERVICE_STATE_SECONDS);
        for svc in &v.services {
            if let Some(secs) = svc.for_secs {
                w.sample(&SERVICE_STATE_SECONDS, &[svc.name], n(secs));
            }
        }
        w.family(&SERVICE_RESTARTS);
        for (&name, seen) in lock(&self.services).iter() {
            w.sample(&SERVICE_RESTARTS, &[name], n(seen.restarts));
        }
        w.family(&SERVICE_EXIT);
        for &(name, status) in &v.statuses {
            if let Some(st) = status {
                w.sample(&SERVICE_EXIT, &[name], f64::from(exit_code(st.wstat)));
            }
        }

        // Feed and modem.
        w.family(&FEED_CONNECTED);
        w.sample(&FEED_CONNECTED, &[], flag(s.connected));
        w.family(&FEED_CONNECTS);
        w.sample(
            &FEED_CONNECTS,
            &[],
            n(self.feed_connects.load(Ordering::Relaxed)),
        );
        w.family(&FEED_MESSAGES);
        for (&name, count) in FEED_SERVICES.iter().zip(&self.feed_messages) {
            w.sample(&FEED_MESSAGES, &[name], n(count.load(Ordering::Relaxed)));
        }
        w.family(&MODEM_CONNECTED);
        if let Some(open) = s.modem_open {
            w.sample(
                &MODEM_CONNECTED,
                &[],
                flag(open && s.modem_problem.is_none()),
            );
        }
        w.family(&MODEM_MODE);
        if let Some(mode) = &s.mode {
            w.sample(&MODEM_MODE, &[mode_label(mode)], 1.0);
        }
        let active = |source: &str| {
            s.last_heard
                .iter()
                .any(|c| on_air(c) && source_label(&c.source) == source)
        };
        let duplex = s.radio.as_ref().is_some_and(|r| r.duplex);
        w.family(&MODEM_TX);
        w.sample(
            &MODEM_TX,
            &[],
            flag(active("net") || (duplex && active("rf"))),
        );
        w.family(&MODEM_RX);
        w.sample(&MODEM_RX, &[], flag(active("rf")));
        w.family(&MODE_ENABLED);
        for (mode, state) in &s.modes {
            w.sample(&MODE_ENABLED, &[mode_label(mode)], flag(state.enabled));
        }
        w.family(&MODE_FAULT);
        for (mode, state) in &s.modes {
            w.sample(
                &MODE_FAULT,
                &[mode_label(mode)],
                flag(state.fault.is_some()),
            );
        }

        // Calls.
        let calls = lock(&self.calls).clone();
        w.family(&CALLS);
        for (&(mode, source), c) in &calls {
            w.sample(&CALLS, &[mode, source], n(c.started));
        }
        w.family(&CALL_ENDS);
        for (&(mode, source), c) in &calls {
            for (&reason, count) in &c.ends {
                w.sample(&CALL_ENDS, &[mode, source, reason], n(*count));
            }
        }
        w.family(&AIRTIME);
        for (&(mode, source), c) in &calls {
            w.sample(&AIRTIME, &[mode, source], c.seconds);
        }
        let mut on: BTreeMap<(&str, &str), u64> = BTreeMap::new();
        for c in s.last_heard.iter().filter(|c| on_air(c)) {
            *on.entry((mode_label(&c.mode), source_label(&c.source)))
                .or_default() += 1;
        }
        w.family(&CALLS_ACTIVE);
        for (&(mode, source), count) in &on {
            w.sample(&CALLS_ACTIVE, &[mode, source], n(*count));
        }
        w.family(&LAST_CALL);
        for (&(mode, source), c) in &calls {
            if let Some(t) = c.last_end {
                w.sample(&LAST_CALL, &[mode, source], t);
            }
        }
        w.family(&LAST_BER);
        for (&(mode, source), c) in &calls {
            if let Some(ber) = c.ber {
                w.sample(&LAST_BER, &[mode, source], ber);
            }
        }
        w.family(&LAST_RSSI);
        for (&(mode, source), c) in &calls {
            if let (Some(rssi), "rf") = (c.rssi, source) {
                #[allow(clippy::cast_precision_loss)]
                w.sample(&LAST_RSSI, &[mode], rssi as f64);
            }
        }

        // Networks.
        w.family(&DMR_LOGGED_IN);
        for (name, link) in &s.dmr_networks {
            w.sample(
                &DMR_LOGGED_IN,
                &[name.as_str()],
                flag(link.state == "logged_in"),
            );
        }
        {
            let dmr = lock(&self.dmr);
            w.family(&DMR_LOGINS);
            for (name, link) in dmr.iter() {
                w.sample(&DMR_LOGINS, &[name.as_str()], n(link.logins));
            }
            w.family(&DMR_FAILURES);
            for (name, link) in dmr.iter() {
                w.sample(&DMR_FAILURES, &[name.as_str()], n(link.failures));
            }
        }
        w.family(&YSF_LINKED);
        if s.ysf_gateway.is_some() || s.ysf_link.is_some() {
            w.sample(&YSF_LINKED, &[], flag(s.ysf_link.is_some()));
        }
        for (family, counter) in [
            (&YSF_LINKS, &self.ysf_links),
            (&YSF_FAILURES, &self.ysf_failures),
            (&STREAM_EVENTS, &self.stream_events),
        ] {
            w.family(family);
            w.sample(family, &[], n(counter.load(Ordering::Relaxed)));
        }

        // Live stream and HTTP.
        w.family(&SSE_CLIENTS);
        w.sample(&SSE_CLIENTS, &[], n(v.sse_clients as u64));
        w.family(&SSE_MAX);
        w.sample(&SSE_MAX, &[], n(v.sse_max as u64));
        for (family, counter) in [
            (&SSE_REJECTED, &self.sse_rejected),
            (&SSE_DROPPED, &self.sse_dropped),
        ] {
            w.family(family);
            w.sample(family, &[], n(counter.load(Ordering::Relaxed)));
        }
        {
            let http = lock(&self.http);
            w.family(&HTTP_REQUESTS);
            for (&(route, code), count) in &http.requests {
                w.sample(&HTTP_REQUESTS, &[route, code], n(*count));
            }
            w.family(&HTTP_DURATION);
            for (&route, h) in &http.latency {
                let buckets: Vec<(f64, u64)> = BUCKETS.iter().copied().zip(h.buckets).collect();
                w.histogram(&HTTP_DURATION, &[route], &buckets, h.sum, h.count);
            }
        }
        w.family(&LOGIN_FAILURES);
        for (why, count) in LoginFailure::ALL.iter().zip(&self.login_failures) {
            w.sample(
                &LOGIN_FAILURES,
                &[why.label()],
                n(count.load(Ordering::Relaxed)),
            );
        }

        // Host files.
        let files = lock(&self.hostfiles);
        w.family(&HOSTFILE_UPDATED);
        let copies = || {
            files
                .iter()
                .filter_map(|(f, s)| s.copy.map(|c| (f.label(), c)))
        };
        for (file, c) in copies().filter(|(_, c)| c.fetched > 0) {
            w.sample(&HOSTFILE_UPDATED, &[file], n(c.fetched));
        }
        w.family(&HOSTFILE_CHECKED);
        for (file, c) in copies().filter(|(_, c)| c.checked > 0) {
            w.sample(&HOSTFILE_CHECKED, &[file], n(c.checked));
        }
        w.family(&HOSTFILE_ENTRIES);
        for (file, c) in copies() {
            w.sample(&HOSTFILE_ENTRIES, &[file], n(c.entries as u64));
        }
        w.family(&HOSTFILE_FETCHES);
        for (file, stats) in files.iter() {
            for (result, count) in &stats.fetches {
                w.sample(
                    &HOSTFILE_FETCHES,
                    &[file.label(), result.label()],
                    n(*count),
                );
            }
        }
        w.family(&HOSTFILE_OK);
        for (file, stats) in files.iter() {
            if let Some(ok) = stats.last_ok {
                w.sample(&HOSTFILE_OK, &[file.label()], flag(ok));
            }
        }
        w.finish()
    }
}

/// Every managed service's status file, `None` where it can't be read.
pub(crate) fn statuses(scan_dir: Option<&Path>) -> Vec<(&'static str, Option<Status>)> {
    crate::apply::MANAGED
        .iter()
        .map(|&(_, name)| {
            let status = scan_dir.and_then(|d| crate::supervise::read_status(&d.join(name)));
            (name, status)
        })
        .collect()
}

/// Look at the services every `every` while the metrics are on and the
/// server runs; stops (and the next scrape starts it again) otherwise.
async fn sample(state: Weak<State>, every: Duration) {
    loop {
        let Some(state) = state.upgrade() else { return };
        if !state.metrics.enabled() {
            global().sampling.store(false, Ordering::SeqCst);
            return;
        }
        let scan_dir = state.services.scan_dir().map(Path::to_path_buf);
        drop(state);
        // Nothing to compare if the read panicked.
        let now = tokio::task::spawn_blocking(move || statuses(scan_dir.as_deref()))
            .await
            .unwrap_or_default();
        global().sample_services(&now);
        tokio::time::sleep(every).await;
    }
}

/// `GET /metrics`: 404 while `[metrics] enabled` is off; [`gate`] has
/// checked who asks.
pub async fn handler(AxState(state): AxState<Arc<State>>) -> Response {
    if !state.metrics.enabled() {
        return (
            StatusCode::NOT_FOUND,
            Json(
                json!({ "error": "Metrics are off. Set [metrics] enabled = true to serve them." }),
            ),
        )
            .into_response();
    }
    if !global().sampling.swap(true, Ordering::SeqCst) {
        tokio::spawn(sample(Arc::downgrade(&state), state.metrics_sample));
    }
    let scan_dir = state.services.scan_dir().map(Path::to_path_buf);
    let rendered_dir = state.paths.rendered_dir.clone();
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    let (services, statuses, process) = tokio::task::spawn_blocking(move || {
        let services = crate::supervise::read_all(scan_dir.as_deref(), &rendered_dir, now);
        let statuses = statuses(scan_dir.as_deref());
        (services, statuses, process::read(Path::new("/proc/self")))
    })
    .await
    .unwrap_or_default();
    global().sample_services(&statuses);
    let snapshot = state.feed.snapshot();
    let (started_unix, started) = *STARTED;
    let max = crate::app::MAX_SSE_SUBSCRIBERS;
    let body = global().render(&View {
        build: &state.about.build,
        process,
        started_unix,
        uptime: started.elapsed().as_secs_f64(),
        services,
        statuses,
        snapshot: &snapshot,
        sse_clients: max.saturating_sub(state.sse_permits.available_permits()),
        sse_max: max,
    });
    (
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/plain; version=0.0.4; charset=utf-8"),
            ),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        ],
        body,
    )
        .into_response()
}
