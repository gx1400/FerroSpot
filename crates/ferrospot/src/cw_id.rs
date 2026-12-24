//! The CW ID timer (decision 92, #382): on a busy channel, MMDVM-Host's
//! own idle-only CW ID can be 20 to 40 minutes apart. When more than
//! `[station.cw_id] interval_min` has passed since the last CW ID, this asks
//! MMDVM-Host for one (`cw <callsign>`, its remote command, decision 11) at
//! the next gap between calls. That command switches MMDVM-Host to idle, so
//! it is never sent during a call or its hang time. How it decides:
//! `docs/architecture.md` ("CW ID timer").
//!
//! An ID counts only once it has had time to finish: neither MMDVM-Host nor
//! the modem holds a network call back while CW is keyed, so a call that
//! arrives mid-ID cuts it short (#485). Such an ID is tried again at the
//! next gap. A new timer (FerroSpot's start, or an apply that changes the
//! settings) reads when the last whole ID went out from the data directory
//! (`last`, #654), and takes the channel as busy since: its limit is that ID
//! plus the interval. With none stored within the interval it treats one as
//! due at the first gap a minute after it starts, and its limit is a lead
//! after that.
//!
//! On a channel with no gap at all (#485 part B), it holds new network calls
//! off within [`LEAD`] of the limit: MMDVM-Host's `disable <mode>` for each
//! mode on drops them, so the ID goes in the gap that leaves. A call still
//! on air [`CUT_LEAD`] before the limit is cut, so the ID keys up by it.
//! `enable <mode>` lets calls in again once the ID went out whole, and on
//! every start, in case a run that died left the hold-off on (the one on
//! shutdown is best effort: nothing may send it before the process ends).
//!
//! [`Timer`] is the pure state machine, with time passed in; `run` does
//! the I/O through the feed the dashboard already follows.

use std::future::Future;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ferrospot_config::model::{Config, Modem, Mqtt};
use ferrospot_config::render::RF_MODE_HANG_S;
use tokio::sync::watch;
use tokio::time::Instant;

use crate::apply::idle::STUCK_CALL;
use crate::feed::{CommandError, Feed};
use last::{Store, Stored};

pub mod last;
#[cfg(test)]
mod tests;

/// The topic of MMDVM-Host's remote commands on the embedded broker.
pub const COMMAND_TOPIC: &str = "mmdvm-host/command";
/// What MMDVM-Host's JSON `MMDVM` message says when it sends a CW ID.
const CW_ID_MESSAGE: &str = "Sending CW ID";
/// How long the timer waits after a call: MMDVM-Host's longer mode hang.
pub const HANG: Duration = Duration::from_secs(RF_MODE_HANG_S as u64);
/// How often the timer looks at the feed.
pub const TICK: Duration = Duration::from_secs(1);
/// How long MMDVM-Host has to report an ID the timer asked for.
pub const CONFIRM: Duration = Duration::from_secs(5);
/// After an ID that didn't go out, how long a quiet channel is left before
/// the next try.
pub const RETRY: Duration = Duration::from_secs(30);
/// How late MMDVM-Host's own ID may be on an idle hotspot before the timer
/// sends one.
pub const QUIET_GRACE: Duration = Duration::from_secs(15);
/// How long after it starts a timer sends its first ID: an ID may have gone
/// out just before, unseen, and a FerroSpot that restarts in a loop then
/// sends none (an ID storm would be worse than a late one).
pub const STARTUP: Duration = Duration::from_mins(1);
/// How long before the limit new network calls are held off (#485).
pub const LEAD: Duration = Duration::from_mins(1);
/// How long before the limit a call still on air is cut, so the ID keys up
/// by the limit (#485): the cut comes at the first tick from here on (up to
/// 1 s later), MMDVM-Host skips `cw` while the modem still sends a cut
/// network call (its 1.5 s network watchdog plus the 250 ms `hasTX` poll),
/// and the `cw` after that goes 2 s after the cut. That is 3 s, plus the
/// 0.13 s from the report to key-up, rounded up.
pub const CUT_LEAD: Duration = Duration::from_secs(4);
/// How long a write of the last ID's time may take before it is logged as
/// failing; the timer never waits for it.
pub const SAVE_TIMEOUT: Duration = Duration::from_secs(10);
/// Longest callsign the remote command carries (as `validate` allows).
const MAX_CALLSIGN: usize = 16;
/// One Morse unit (a dot) as the modem keys it: 24 WPM (1.2 s / WPM). The
/// speed is fixed in the firmware (MMDVM: 1200 samples at 24 kHz), and the
/// test beds' hats were decoded at 24 WPM (#382).
pub const DOT: Duration = Duration::from_millis(50);
/// The firmware's silence before the first and after the last character,
/// in units. The transmitter stays keyed through both.
const LEAD_UNITS: u32 = 8;
const TAIL_UNITS: u32 = 5;
/// Time after an ID's expected end in which a call still counts as cutting
/// it: one tick of the timer, the 0.13 s from the report to key-up, and the
/// feed's own delay, rounded up.
pub const MARGIN: Duration = Duration::from_secs(2);
/// Morse for `A`–`Z`, then `0`–`9`.
const LETTERS: [&str; 26] = [
    ".-", "-...", "-.-.", "-..", ".", "..-.", "--.", "....", "..", ".---", "-.-", ".-..", "--",
    "-.", "---", ".--.", "--.-", ".-.", "...", "-", "..-", "...-", ".--", "-..-", "-.--", "--..",
];
const DIGITS: [&str; 10] = [
    "-----", ".----", "..---", "...--", "....-", ".....", "-....", "--...", "---..", "----.",
];

/// How long the modem keys up for a CW ID of `text` (PARIS timing: dot 1
/// unit, dash 3, 1 between elements, 3 between characters), its leading
/// and trailing silence included. A character it can't know counts as the
/// longest one, to stay on the long side.
pub fn cw_length(text: &str) -> Duration {
    let units: u32 = text
        .bytes()
        .map(|b| {
            let code = match b {
                b'A'..=b'Z' => LETTERS[usize::from(b - b'A')],
                b'0'..=b'9' => DIGITS[usize::from(b - b'0')],
                b'/' => "-..-.",
                _ => "------",
            };
            // Each element and the gap after it (1 unit; the last one's is
            // part of the 3 between characters).
            code.bytes()
                .map(|e| if e == b'-' { 4 } else { 2 })
                .sum::<u32>()
                + 2
        })
        .sum();
    DOT * (LEAD_UNITS + units + TAIL_UNITS)
}

/// Whether `payload`, an `mmdvm-host/json` message, reports a CW ID.
pub fn is_cw_id(payload: &[u8]) -> bool {
    // Cheap test first: nearly every message is a call or a sample.
    if !payload
        .windows(CW_ID_MESSAGE.len())
        .any(|w| w == CW_ID_MESSAGE.as_bytes())
    {
        return false;
    }
    serde_json::from_slice::<serde_json::Value>(payload)
        .ok()
        .and_then(|v| v.get("MMDVM")?.get("message")?.as_str().map(str::to_owned))
        .is_some_and(|m| m == CW_ID_MESSAGE)
}

/// The timer's settings from the applied config; `None` while it is off.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Settings {
    callsign: String,
    interval: Duration,
    /// How long the ID keys up ([`cw_length`]).
    length: Duration,
    /// MMDVM-Host's modes that are on, as its remote control names them.
    modes: Vec<&'static str>,
}

impl Settings {
    /// `callsign` must be 1 to 16 upper-case letters, digits and `/` (what
    /// `validate` allows), so nothing else reaches the remote command.
    pub fn new(callsign: &str, interval: Duration) -> Option<Self> {
        let ok = (1..=MAX_CALLSIGN).contains(&callsign.len())
            && callsign
                .bytes()
                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'/');
        ok.then(|| Self {
            callsign: callsign.to_owned(),
            interval,
            length: cw_length(callsign),
            modes: Vec::new(),
        })
    }

    /// On with `[station.cw_id] enabled`, a serial modem (nothing else
    /// transmits through MMDVM-Host) and the embedded broker (MMDVM-Host
    /// takes remote commands only there, decision 11).
    pub fn from_config(config: &Config) -> Option<Self> {
        let cw = &config.station.cw_id;
        if !cw.enabled
            || !matches!(config.modem, Modem::Serial { .. })
            || !matches!(config.mqtt, Mqtt::Embedded)
        {
            return None;
        }
        let callsign = cw.callsign.as_deref().unwrap_or(&config.station.callsign);
        let modes = [
            (config.dmr.enabled, "dmr"),
            (config.ysf.enabled, "ysf"),
            (config.dstar.enabled, "dstar"),
        ];
        Self::new(
            callsign,
            Duration::from_secs(u64::from(cw.interval_min) * 60),
        )
        .map(|s| Self {
            modes: modes.iter().filter(|m| m.0).map(|m| m.1).collect(),
            ..s
        })
    }

    /// The remote command: `cw <callsign>`.
    pub fn command(&self) -> String {
        format!("cw {}", self.callsign)
    }
}

/// What the feed shows about the air right now.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Air {
    /// The feed is connected to the broker.
    pub connected: bool,
    /// A call is on air (its start heard, its end not yet).
    pub in_call: bool,
    /// MMDVM-Host's mode, if it reported one.
    pub mode: Option<String>,
}

/// The timer's timings besides the interval.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Pacing {
    pub tick: Duration,
    pub hang: Duration,
    pub confirm: Duration,
    pub retry: Duration,
    pub quiet_grace: Duration,
    pub startup: Duration,
    /// How long before the limit calls are held off; `None`: never, and the
    /// ID is never forced (part A's timer, for its tests).
    pub lead: Option<Duration>,
    /// How long before the limit a call still on air is cut ([`CUT_LEAD`]).
    pub cut_lead: Duration,
}

impl Default for Pacing {
    fn default() -> Self {
        Self {
            tick: TICK,
            hang: HANG,
            confirm: CONFIRM,
            retry: RETRY,
            quiet_grace: QUIET_GRACE,
            startup: STARTUP,
            lead: Some(LEAD),
            cut_lead: CUT_LEAD,
        }
    }
}

/// What the timer decided.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /// Nothing to do now.
    Wait,
    /// Send the CW ID now.
    Send,
    /// The ID asked for was not reported; the timer tries again later.
    Unconfirmed,
    /// A call cut the last ID short; the timer tries again at the next gap.
    Cut,
    /// The limit came with a call on air: send the ID now, cutting it.
    Force,
    /// Calls were held off too long with no ID: they are let in again.
    GaveUp,
}

/// A held-off retry after an ID that didn't go out.
#[derive(Debug, Clone, Copy)]
struct Hold {
    since: Instant,
    /// The channel was busy since: the next gap is a new one.
    busy_seen: bool,
}

/// A reported ID still keyed up, as far as the timer knows.
#[derive(Debug, Clone)]
struct Keyed {
    at: Instant,
    /// The mode reported before it: one still reported after it is stale.
    mode: Option<String>,
    /// Whether the channel was busy since the ID before it.
    busy: bool,
}

/// The CW ID timer's state machine. Time is passed in.
#[derive(Debug)]
pub struct Timer {
    interval: Duration,
    /// How long an ID keys up.
    length: Duration,
    pacing: Pacing,
    started: Instant,
    /// The last ID known to have finished (`None`: none since the start).
    last_id: Option<Instant>,
    /// A reported ID not yet finished.
    keyed: Option<Keyed>,
    /// A call cut the ID short since the last [`Timer::poll`].
    cut: bool,
    /// A call or a mode other than idle since the last ID, so MMDVM-Host's
    /// own timer started again from a quarter of the interval; also taken
    /// as so after a restart ([`Timer::resume`]).
    busy_since_id: bool,
    /// When a call or a mode other than idle was first seen since the start.
    busy_from: Option<Instant>,
    on_air_since: Option<Instant>,
    last_end: Option<Instant>,
    /// An ID went out whole since the last [`Timer::take_whole`].
    whole: Option<Instant>,
    /// The mode last reported, to see it change.
    mode: Option<String>,
    /// Whether MMDVM-Host is idle (`None`: not known).
    idle: Option<bool>,
    /// When the timer last asked for an ID not yet reported.
    sent: Option<Instant>,
    held: Option<Hold>,
    /// Since when new network calls are held off for the ID (#485).
    holdoff: Option<Instant>,
    /// A call was cut at the limit for the ID.
    id_cut: bool,
    /// After a hold-off let go with no ID, no new one before this.
    rest_until: Option<Instant>,
}

impl Timer {
    /// A timer for `s` started at `now`. An ID sent before can't be seen,
    /// so one is due at the first gap from [`Pacing::startup`] on, unless
    /// the last one stored is given ([`Timer::resume`]).
    pub fn new(s: &Settings, pacing: Pacing, now: Instant) -> Self {
        Self {
            interval: s.interval,
            length: s.length,
            pacing,
            started: now,
            last_id: None,
            keyed: None,
            cut: false,
            busy_since_id: false,
            busy_from: None,
            on_air_since: None,
            last_end: None,
            whole: None,
            mode: None,
            idle: None,
            sent: None,
            held: None,
            holdoff: None,
            id_cut: false,
            rest_until: None,
        }
    }

    /// The last whole ID went out `age` before the start, as stored before a
    /// restart (#654): the timer goes on as if it had seen it, the channel
    /// busy since, so the limit is that ID plus the interval. Whether a call
    /// came after it is not known, and MMDVM-Host's own ID timer started
    /// again with its process (a quarter of the interval after its start),
    /// so nothing else keeps that limit. On a channel quiet since the start
    /// the ID goes at the first gap in the lead window, with no calls held
    /// off; MMDVM-Host's own ID counts if it comes first.
    pub fn resume(&mut self, age: Duration) {
        self.last_id = self.started.checked_sub(age);
        self.busy_since_id = true;
    }

    /// Whether an ID was seen or stored: `false` while the limit is the one
    /// of a start with none known.
    pub fn id_known(&self) -> bool {
        self.last_id.is_some()
    }

    /// The time of an ID that went out whole since the last call, to store.
    pub fn take_whole(&mut self) -> Option<Instant> {
        self.whole.take()
    }

    /// Whether new network calls are held off now (`id_holdoff`).
    pub fn holdoff(&self) -> bool {
        self.holdoff.is_some()
    }

    /// Whether a call was cut at the limit for the ID (`id_cut`).
    pub fn id_cut(&self) -> bool {
        self.id_cut
    }

    fn release(&mut self) {
        self.holdoff = None;
        self.id_cut = false;
    }

    /// The feed shows `air` at `now`.
    pub fn observe(&mut self, now: Instant, air: &Air) {
        self.settle(now);
        // A feed that went away can't show whether the ID finished, nor
        // keep the hold-off up.
        let mut cut = !air.connected;
        if cut {
            self.release();
        }
        let mut busy = false;
        if air.in_call {
            if self.on_air_since.is_none() {
                self.on_air_since = Some(now);
                busy = true;
                cut = true;
            }
        } else if self.on_air_since.take().is_some() {
            // MMDVM-Host's own timer starts again when it goes idle after
            // this call, also when an ID was reported during it.
            self.last_end = Some(now);
            busy = true;
        }
        if air.mode != self.mode {
            self.mode.clone_from(&air.mode);
            self.idle = air.mode.as_deref().map(|m| m == "idle");
            busy |= self.idle == Some(false);
        }
        if busy {
            self.busy_since_id = true;
            self.busy_from.get_or_insert(now);
        }
        if let Some(id) = &self.keyed {
            // A mode other than idle, newly reported, took the transmitter.
            let taken = self.idle == Some(false) && air.mode != id.mode;
            if cut || taken {
                self.busy_since_id |= id.busy;
                self.keyed = None;
                self.cut = air.connected;
            }
        }
    }

    /// A reported ID with neither a call nor another mode in its length
    /// went out whole by `now`: it counts.
    fn settle(&mut self, now: Instant) {
        if let Some(id) = &self.keyed
            && now.saturating_duration_since(id.at) >= self.length + MARGIN
        {
            self.last_id = Some(id.at);
            self.whole = Some(id.at);
            self.keyed = None;
            self.release();
        }
    }

    /// MMDVM-Host reported a CW ID at `now`. It sends one only while idle.
    /// The ID counts once it had time to finish with no call starting.
    pub fn cw_id_seen(&mut self, now: Instant) {
        self.sent = None;
        self.held = None;
        self.idle = Some(true);
        // Read the next reported mode afresh: a stale non-idle one (its
        // `idle` lost) must hold the timer off again, never read as idle.
        self.keyed = Some(Keyed {
            at: now,
            mode: self.mode.take(),
            busy: std::mem::take(&mut self.busy_since_id),
        });
    }

    /// The ID asked for at `now` could not be sent.
    pub fn failed(&mut self, now: Instant) {
        self.sent = None;
        self.held = Some(Hold {
            since: now,
            busy_seen: false,
        });
    }

    /// A gap between calls: nothing on air (a call on air longer than
    /// [`STUCK_CALL`] lost its end), the hang time over and MMDVM-Host not
    /// in a mode other than idle.
    fn gap(&self, now: Instant) -> bool {
        let hanging = self
            .last_end
            .is_some_and(|t| now.saturating_duration_since(t) < self.pacing.hang);
        !self.calling(now) && !hanging && self.idle != Some(false)
    }

    /// A call is on air (one longer than [`STUCK_CALL`] lost its end).
    fn calling(&self, now: Instant) -> bool {
        self.on_air_since
            .is_some_and(|t| now.saturating_duration_since(t) < STUCK_CALL)
    }

    /// By when the ID must go out: the interval after the last ID, or with
    /// none known the lead after the first one is due ([`Pacing::startup`]),
    /// so a restart can't stretch a gap by an interval (#654). `None` with
    /// no lead, while resting after a hold-off let go, and on a channel
    /// quiet since the last ID (MMDVM-Host sends that one itself).
    fn limit(&self, now: Instant) -> Option<Instant> {
        let lead = self.pacing.lead?;
        if self.rest_until.is_some_and(|t| now < t) {
            return None;
        }
        match self.last_id {
            Some(t) if self.busy_since_id => Some(t + self.interval),
            Some(_) => None,
            None => Some(self.started + self.pacing.startup + lead),
        }
    }

    /// The ID is due at the next gap.
    fn due(&self, now: Instant) -> bool {
        let since = |t: Instant| now.saturating_duration_since(t);
        match self.last_id {
            Some(t) if self.busy_since_id => since(t) >= self.interval,
            Some(t) => since(t) >= self.interval + self.pacing.quiet_grace,
            None => since(self.started) >= self.pacing.startup,
        }
    }

    /// The time to cut a call still on air: [`Pacing::cut_lead`] before the
    /// limit, so the ID keys up by it.
    pub fn late(&self, now: Instant) -> bool {
        self.limit(now)
            .is_some_and(|l| now + self.pacing.cut_lead >= l)
    }

    /// The lead window and the limit (#485 part B); `None` leaves it to the
    /// gaps. Within the lead the hold-off starts at the first moment no
    /// call is on air, and the ID is due at the next gap; a call still on
    /// air at the limit is cut, [`Pacing::cut_lead`] early. Never over a
    /// lockout or an error.
    fn force(&mut self, now: Instant, gap: bool, step: Step) -> Option<Step> {
        let lead = self.pacing.lead?;
        let calling = self.calling(now);
        let late = self.late(now);
        if self.holdoff.is_none() {
            if now + lead < self.limit(now)? || (calling && !late) {
                return None;
            }
            // In a gap, with no calls held off: a new timer's first ID, due
            // in the lead window (a quiet start stays as it was), and any ID
            // on a channel quiet since the start, only taken as busy before
            // it ([`Timer::resume`]). One that didn't go out is held off for.
            let quiet = self.busy_from.is_none() || !late && self.due(now);
            if gap && quiet && step == Step::Wait && self.held.is_none() {
                self.sent = Some(now);
                return Some(Step::Send);
            }
            self.holdoff = Some(now);
        }
        if self
            .holdoff
            .is_some_and(|t| now.saturating_duration_since(t) >= 2 * lead)
        {
            // A stuck hold-off is worse than a late ID.
            self.release();
            self.rest_until = Some(now + self.interval);
            return Some(Step::GaveUp);
        }
        let blocked = matches!(self.mode.as_deref(), Some("lockout" | "error"));
        if step == Step::Unconfirmed || !(gap || late && !blocked) {
            return Some(step);
        }
        self.sent = Some(now);
        self.held = None;
        if calling && !std::mem::replace(&mut self.id_cut, true) {
            return Some(Step::Force);
        }
        Some(Step::Send)
    }

    /// What to do at `now`.
    pub fn poll(&mut self, now: Instant) -> Step {
        let since = |t: Instant| now.saturating_duration_since(t);
        if std::mem::take(&mut self.cut) {
            return Step::Cut;
        }
        self.settle(now);
        if self.keyed.is_some() {
            return Step::Wait;
        }
        let mut step = Step::Wait;
        if let Some(sent) = self.sent {
            // Held off at the limit, a `cw` MMDVM-Host skipped (the modem
            // still sending the call just cut) goes again a tick later.
            let confirm = if self.late(now) && self.holdoff.is_some() {
                self.pacing.tick
            } else {
                self.pacing.confirm
            };
            if since(sent) < confirm {
                return Step::Wait;
            }
            self.failed(now);
            step = Step::Unconfirmed;
        }
        let gap = self.gap(now);
        if let Some(step) = self.force(now, gap, step) {
            return step;
        }
        if let Some(hold) = &mut self.held {
            if !gap {
                hold.busy_seen = true;
            }
            if !gap || !(hold.busy_seen || since(hold.since) >= self.pacing.retry) {
                return step;
            }
        }
        if !gap || !self.due(now) {
            return step;
        }
        self.sent = Some(now);
        self.held = None;
        Step::Send
    }
}

/// Where the timer sends its remote command.
pub trait Remote: Send + Sync {
    fn send(&self, command: &str) -> Result<(), CommandError>;
}

impl Remote for Feed {
    fn send(&self, command: &str) -> Result<(), CommandError> {
        self.command(COMMAND_TOPIC, command)
    }
}

/// Start the timer for the server's config (idle while it is off), keeping
/// the last whole ID's time beside the radio id, in the data directory.
pub fn start(state: &crate::app::State) {
    let feed = Arc::clone(&state.feed);
    let store = Store::new(state.paths.radio_id.with_file_name(last::FILE));
    tokio::spawn(run(
        Arc::clone(&feed),
        feed,
        state.cw_id.subscribe(),
        Pacing::default(),
        store,
    ));
}

/// Run the timer for as long as `settings` has a sender: while they are
/// `Some`, started afresh on every change (a config apply), each run from
/// the last whole ID in `store`.
pub async fn run<R: Remote + ?Sized>(
    feed: Arc<Feed>,
    remote: Arc<R>,
    mut settings: watch::Receiver<Option<Settings>>,
    pacing: Pacing,
    store: Store,
) {
    loop {
        let current = settings.borrow_and_update().clone();
        if let Some(s) = current {
            // Biased, the settings first: an apply or shutdown due at the
            // same instant as a tick ends this run before it sends anything
            // more (an unbiased select picks at random).
            tokio::select! {
                biased;
                changed = settings.changed() => if changed.is_err() { return },
                () = drive(&feed, remote.as_ref(), &s, pacing, &store) => {}
            }
        } else if settings.changed().await.is_err() {
            return;
        }
    }
}

/// The log line for an ID the timer asks for.
fn sending_note(s: &Settings) -> String {
    format!(
        "cw_id: no CW ID for {} min; sending {} in this gap between calls",
        s.interval.as_secs() / 60,
        s.callsign
    )
}

/// The log line for an ID a call cut short.
const CUT_NOTE: &str = "cw_id: the CW ID was cut short by a call; trying again at the next gap";

/// The log line for an ID that didn't go out.
fn failed_note(why: &str) -> String {
    format!("cw_id: the CW ID did not go out ({why}); trying again at the next gap")
}

/// A time for the log: whole minutes as such, else seconds.
fn span(d: Duration) -> String {
    let secs = d.as_secs();
    if secs.is_multiple_of(60) {
        format!("{} min", secs / 60)
    } else {
        format!("{secs} s")
    }
}

/// The log line for a call cut at the limit: the interval after the last
/// CW ID, or with none `known` the start wait and the lead after the start.
fn cut_call_note(s: &Settings, pacing: Pacing, known: bool) -> String {
    let when = if known {
        format!("{} after the last CW ID", span(s.interval))
    } else {
        let limit = pacing.startup + pacing.lead.unwrap_or_default();
        format!("{} after the start with no CW ID known", span(limit))
    };
    format!(
        "cw_id: a call is still on air {when}; cutting it to send {}",
        s.callsign
    )
}

/// The log line for an ID sent at the limit: also each one after a `cw`
/// MMDVM-Host skipped there, so at debug level.
fn late_note(s: &Settings) -> String {
    format!(
        "cw_id: sending {} at the limit; again every 2 s until MMDVM-Host reports it",
        s.callsign
    )
}

/// The log line for a `cw` MMDVM-Host skipped at the limit, as expected
/// while the modem still sends a call just cut.
const SKIPPED_NOTE: &str =
    "cw_id: MMDVM-Host skipped the CW ID (the modem still transmitting); sending it again";

/// The log line for the hold-off starting.
const HOLD_NOTE: &str =
    "cw_id: the CW ID is due; new network calls are dropped until it has gone out";

/// The log line for the hold-off over.
const RELEASE_NOTE: &str = "cw_id: network calls are let in again";

/// The log line for a hold-off let go with no ID.
fn gave_up_note(pacing: Pacing) -> String {
    let held = pacing.lead.map_or(0, |l| 2 * l.as_secs());
    format!("cw_id: no CW ID went out in {held} s of holding network calls off; letting them in")
}

/// What MMDVM-Host was told about holding calls off (#485). Dropping it
/// (an apply, the timer turned off, shutdown) lets calls in again. On
/// shutdown that is best effort: the commands are only queued, and the
/// MQTT connection may close before they go; the next start lets them in.
struct HoldOff<'a, R: Remote + ?Sized> {
    feed: &'a Feed,
    remote: &'a R,
    modes: &'a [&'static str],
    /// `None`: not known; a run that died may have left a hold-off on.
    told: Option<bool>,
}

/// The feed's name for the mode MMDVM-Host's remote control calls `mode`.
fn shown_as(mode: &str) -> &'static str {
    match mode {
        "dmr" => "DMR",
        "ysf" => "YSF",
        _ => "D-Star",
    }
}

impl<R: Remote + ?Sized> HoldOff<'_, R> {
    /// Hold calls off (`disable <mode>`) or let them in (`enable <mode>`),
    /// unless MMDVM-Host was told so already; tried again while it fails.
    ///
    /// Holding off ends the calls on air in those modes in the feed: with a
    /// mode disabled MMDVM-Host passes none of its modem frames on (the
    /// lost-signal one included) and has no RF watchdog, so an RF call's
    /// end never comes (a network call's `lost` comes after its watchdog).
    ///
    /// After this hold-off no call can be on air in its modes, so letting
    /// them in waits for nothing. It starts with `mode lockout`: MMDVM-Host
    /// resets each mode's controller only when it leaves that mode for
    /// another (`setMode` calls `enable(false)` on them; `mode idle` does
    /// not), and a DMR slot or YSF controller an RF call was cut in stays in
    /// its RF audio state, which ignores network frames (`DMRSlot.cpp:1150`,
    /// `YSFControl.cpp:905`). With the modes still disabled the lockout cuts
    /// nothing. With nothing known (a new run) it waits until no call is on
    /// air (`quiet`) and sends no lockout. Either ends with `mode idle`,
    /// which turns on again the modes' controllers.
    fn set(&mut self, on: bool, quiet: bool) {
        let ours = self.told == Some(true);
        if self.told == Some(on) || !(on || quiet || ours) {
            return;
        }
        let verb = if on { "disable" } else { "enable" };
        let mut commands: Vec<String> = self.modes.iter().map(|m| format!("{verb} {m}")).collect();
        if !on && !commands.is_empty() {
            if ours {
                commands.insert(0, "mode lockout".into());
            }
            commands.push("mode idle".into());
        }
        if !commands.iter().all(|c| self.remote.send(c).is_ok()) {
            return;
        }
        match self.told.replace(on) {
            _ if on => {
                let shown: Vec<&str> = self.modes.iter().map(|m| shown_as(m)).collect();
                self.feed.end_calls(&shown);
                tracing::info!("{HOLD_NOTE}");
            }
            Some(true) => tracing::info!("{RELEASE_NOTE}"),
            _ => tracing::debug!("cw_id: any hold-off cleared"),
        }
    }
}

impl<R: Remote + ?Sized> Drop for HoldOff<'_, R> {
    fn drop(&mut self) {
        let quiet = !self.feed.air().in_call;
        self.set(false, quiet);
        self.feed.set_cw_id(false, false);
    }
}

/// The log line for what a new run found stored (#654).
fn stored_note(stored: Stored, s: &Settings, pacing: Pacing) -> String {
    let interval = span(s.interval);
    let why = match stored {
        Stored::Within(age) => {
            let ago = age.as_secs();
            return format!(
                "cw_id: the last CW ID went out {ago} s ago; the next goes by {interval} after it"
            );
        }
        Stored::Missing => "none stored yet".to_owned(),
        Stored::Stale => format!("the one stored is over {interval} old"),
        Stored::Unreadable => "the stored time can't be read".to_owned(),
        Stored::Future => "the stored time is in the future: the clock went back".to_owned(),
    };
    let by = pacing.lead.map_or_else(String::new, |l| {
        format!(", by {}", span(pacing.startup + l))
    });
    format!(
        "cw_id: no recent CW ID known ({why}); one is due at the first gap from {}{by}",
        span(pacing.startup)
    )
}

/// The log line for a failed write of the last ID's time.
fn save_note(why: &str) -> String {
    format!("cw_id: the CW ID time could not be stored ({why}); a restart may then send one early")
}

/// A new run's timer, from the last whole ID in `store`.
fn resume(s: &Settings, pacing: Pacing, store: &Store) -> Timer {
    let mut timer = Timer::new(s, pacing, Instant::now());
    let stored = store.load(s.interval);
    if let Stored::Within(age) = stored {
        timer.resume(age);
    }
    let msg = stored_note(stored, s, pacing);
    if matches!(stored, Stored::Unreadable | Stored::Future) {
        tracing::warn!("{msg}");
    } else {
        tracing::info!("{msg}");
    }
    timer
}

/// The log line for a write of the last ID's time that hangs.
fn stalled_note() -> String {
    save_note(&format!("no answer in {} s", SAVE_TIMEOUT.as_secs()))
}

/// Write each time sent on `times` with `write`, off the timer's loop, so a
/// write that hangs (a failing SD card) can't hold the timer up. One write
/// at a time; a time sent meanwhile replaces any other waiting (the latest
/// wins). A failure, or no answer within [`SAVE_TIMEOUT`], is a warning the
/// first time in a row. Ends with the sender, after any time it left.
async fn keep<W, F>(mut times: watch::Receiver<SystemTime>, write: W)
where
    W: Fn(SystemTime) -> F,
    F: Future<Output = Result<(), String>>,
{
    let mut failing = false;
    while times.changed().await.is_ok() {
        let at = *times.borrow_and_update();
        let mut saving = std::pin::pin!(write(at));
        let saved = if let Ok(saved) = tokio::time::timeout(SAVE_TIMEOUT, saving.as_mut()).await {
            saved
        } else {
            log_once(&mut failing, &stalled_note());
            saving.await
        };
        match saved {
            Ok(()) => failing = false,
            Err(e) => log_once(&mut failing, &save_note(&e)),
        }
    }
}

/// Write `at` to `store` on a blocking thread.
async fn save(store: Store, at: SystemTime) -> Result<(), String> {
    tokio::task::spawn_blocking(move || store.save(at))
        .await
        .map_err(|e| e.to_string()) // coverage: ignore only if the blocking task panics
        .and_then(|r| r)
}

/// Log a failure: a warning the first time in a row, then at debug level.
fn log_once(failing: &mut bool, msg: &str) {
    if std::mem::replace(failing, true) {
        tracing::debug!("{msg}");
    } else {
        tracing::warn!("{msg}");
    }
}

/// Log an ID that didn't go out: a warning the first time in a row, then
/// at debug level, so a stopped MMDVM-Host doesn't fill the log.
fn report(failing: &mut bool, why: &str) {
    log_once(failing, &failed_note(why));
}

/// One run of the timer with settings `s`; ends only when dropped.
async fn drive<R: Remote + ?Sized>(
    feed: &Feed,
    remote: &R,
    s: &Settings,
    pacing: Pacing,
    store: &Store,
) {
    let command = s.command();
    let mut ids = feed.cw_ids();
    ids.borrow_and_update();
    tracing::info!(callsign = %s.callsign, interval_s = s.interval.as_secs(), "cw_id: timer on");
    let mut timer = resume(s, pacing, store);
    let mut hold = HoldOff {
        feed,
        remote,
        modes: &s.modes,
        told: None,
    };
    let mut tick = tokio::time::interval(pacing.tick);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut failing = false;
    // The writer ends with this run, after the last time sent.
    let (whole, written) = watch::channel(UNIX_EPOCH);
    let to = store.clone();
    tokio::spawn(keep(written, move |at| save(to.clone(), at)));
    loop {
        let seen = tokio::select! {
            _ = tick.tick() => false,
            // The feed owns the sender, and it outlives this borrow.
            _ = ids.changed() => true,
        };
        let now = Instant::now();
        if seen {
            timer.cw_id_seen(now);
            failing = false;
        }
        let air = feed.air();
        timer.observe(now, &air);
        let step = if air.connected {
            timer.poll(now)
        } else {
            Step::Wait
        };
        // Before the ID: a call cut for it must not be followed by another.
        hold.set(timer.holdoff(), !timer.calling(now));
        feed.set_cw_id(timer.holdoff(), timer.id_cut());
        let late = timer.late(now) && timer.holdoff();
        match step {
            Step::Wait => {}
            Step::Send | Step::Force => match remote.send(&command) {
                Ok(()) if step == Step::Force => {
                    tracing::info!("{}", cut_call_note(s, pacing, timer.id_known()));
                }
                Ok(()) if late => tracing::debug!("{}", late_note(s)),
                Ok(()) => tracing::info!("{}", sending_note(s)),
                Err(e) => {
                    timer.failed(now);
                    report(&mut failing, &format!("{e:?}"));
                }
            },
            Step::Unconfirmed if late => tracing::debug!("{SKIPPED_NOTE}"),
            Step::Unconfirmed => report(&mut failing, "MMDVM-Host did not report sending it"),
            Step::Cut => tracing::info!("{CUT_NOTE}"),
            Step::GaveUp => tracing::warn!("{}", gave_up_note(pacing)),
        }
        if let Some(at) = timer.take_whole() {
            let ago = now.saturating_duration_since(at);
            whole.send_replace(store.now().checked_sub(ago).unwrap_or(UNIX_EPOCH));
        }
    }
}
