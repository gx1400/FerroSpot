//! Don't restart services mid-call (#179). Whether the modes a restart would
//! interrupt are busy, from the feed's calls, and a bounded wait for them to
//! go idle.
//!
//! A mode is busy while a call on it is on air (its start was heard, its end
//! not yet) and for [`HANG_TIME`] after the last one ended, so a reply isn't
//! cut off. A call that has been "on air" for longer than [`STUCK_CALL`]
//! counts as stuck (its end was lost, for example while the broker
//! restarted) and no longer makes its mode busy, so a lost message can't
//! hold back every restart forever.
//!
//! Time is passed in ([`Activity`]) or read from `tokio::time`
//! ([`restart_when_idle`]),
//! so the tests run on a paused clock.

use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;

use tokio::sync::watch;
use tokio::time::Instant;

use crate::feed::Feed;

/// How long a mode stays busy after its last call ended.
pub const HANG_TIME: Duration = Duration::from_secs(5);
/// A call on air for longer than this is taken to have lost its end.
/// MMDVM-Host ends a transmission after `[General] Timeout` (180 s by
/// default), so a real call never gets near it.
pub const STUCK_CALL: Duration = Duration::from_mins(15);
/// Longest wait of an apply "when idle" before it gives up.
pub const APPLY_WAIT: Duration = Duration::from_mins(10);
/// How often a wait looks at the feed again.
pub const POLL: Duration = Duration::from_millis(500);

/// When each mode last had a call on air, as the feed saw it.
#[derive(Debug, Default)]
pub struct Activity {
    modes: BTreeMap<String, Seen>,
}

#[derive(Debug, Default, Clone, Copy)]
struct Seen {
    /// On air since then (`None`: no call on air).
    since: Option<Instant>,
    /// When the last call ended.
    ended: Option<Instant>,
}

impl Activity {
    /// The feed changed at `now`: `was` are the modes with a call on air
    /// before the change, `is` those after it.
    pub fn observe(&mut self, was: &BTreeSet<&str>, is: &BTreeSet<&str>, now: Instant) {
        for mode in is {
            self.seen(mode).since.get_or_insert(now);
        }
        for mode in was.difference(is) {
            let seen = self.seen(mode);
            seen.since = None;
            seen.ended = Some(now);
        }
    }

    fn seen(&mut self, mode: &str) -> &mut Seen {
        self.modes.entry(mode.to_owned()).or_default()
    }

    /// The modes busy at `now`, with `hang` after each call.
    pub fn busy(&self, now: Instant, hang: Duration) -> BTreeSet<String> {
        let within = |t: Option<Instant>, d: Duration| {
            t.is_some_and(|t| now.saturating_duration_since(t) < d)
        };
        self.modes
            .iter()
            .filter(|(_, s)| within(s.since, STUCK_CALL) || within(s.ended, hang))
            .map(|(mode, _)| mode.clone())
            .collect()
    }
}

/// Whether restarting `service` interrupts a call on `mode`. MMDVM-Host
/// carries every mode, and the broker carries the feed and the remote
/// commands of all of them; a gateway only its own mode; the display none.
/// A service not listed here is taken to affect every mode.
pub fn affects(service: &str, mode: &str) -> bool {
    match service {
        "dmrgateway" => mode == "DMR",
        "ysfgateway" => mode == "YSF",
        "dstargateway" => mode == "D-Star",
        "mmdvm-display" => false,
        _ => true,
    }
}

/// The modes in `busy` that restarting `services` would interrupt.
pub fn affected<S: AsRef<str>>(busy: BTreeSet<String>, services: &[S]) -> Vec<String> {
    busy.into_iter()
        .filter(|mode| services.iter().any(|s| affects(s.as_ref(), mode)))
        .collect()
}

/// How long to wait and how often to look.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Policy {
    pub hang: Duration,
    /// Give up after this long.
    pub bound: Duration,
    pub poll: Duration,
}

impl Default for Policy {
    fn default() -> Self {
        Self {
            hang: HANG_TIME,
            bound: APPLY_WAIT,
            poll: POLL,
        }
    }
}

/// How a wait for idle ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// Nothing the restarts affect is busy; `waited` when it was at first.
    Idle { waited: bool },
    /// Still busy after the bound: these modes.
    Busy(Vec<String>),
    /// The server is shutting down.
    ShuttingDown,
}

/// A restart waiting for a call to end, as `GET /api/v1/services` and the
/// stream's `services` payload list it (`waiting`).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Wait {
    /// Who asks for the restart: `apply` (a config apply "when idle"),
    /// `dmr_ids` (the DMR ID database, data flow 4) or `restart` (one
    /// service restarted "when idle", #126).
    pub job: &'static str,
    /// The services it would restart.
    pub services: Vec<String>,
    /// The busy modes it waits for, as of the last look.
    pub modes: Vec<String>,
    /// Unix seconds: when the wait started, and when it gives up.
    pub since: u64,
    pub until: u64,
}

/// The restarts waiting for idle right now. One per [`Feed`], so every
/// page that reads the feed can show them.
#[derive(Debug, Default)]
pub struct Waits {
    list: std::sync::Mutex<Vec<(u64, Wait)>>,
    next: std::sync::atomic::AtomicU64,
}

impl Waits {
    /// The waits in progress, oldest first.
    pub fn list(&self) -> Vec<Wait> {
        self.locked().iter().map(|(_, w)| w.clone()).collect()
    }

    /// The list, also after a panic elsewhere held the lock: entries are
    /// whole values, so none can be half written.
    fn locked(&self) -> std::sync::MutexGuard<'_, Vec<(u64, Wait)>> {
        self.list
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn add(&self, wait: Wait) -> WaitEntry<'_> {
        let id = self.next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.locked().push((id, wait));
        WaitEntry { waits: self, id }
    }
}

/// Removes its wait from the list when dropped, also when the waiting
/// future is (a client that gives up on an apply "when idle").
struct WaitEntry<'a> {
    waits: &'a Waits,
    id: u64,
}

impl WaitEntry<'_> {
    fn set_modes(&self, modes: &[String]) {
        // One entry, there for as long as `self` lives.
        for (_, w) in self
            .waits
            .locked()
            .iter_mut()
            .filter(|(id, _)| *id == self.id)
        {
            w.modes = modes.to_vec();
        }
    }
}

impl Drop for WaitEntry<'_> {
    fn drop(&mut self) {
        self.waits.locked().retain(|(id, _)| *id != self.id);
    }
}

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// The one gate every restart FerroSpot starts by itself goes through
/// (#179): wait until no mode that restarting `services` would interrupt is
/// busy, at most `policy.bound`, looking every `policy.poll`. Returns at
/// once, without a log line, when nothing is busy. Otherwise it logs when it
/// starts waiting and how the wait ended, and lists itself in the feed's
/// [`Waits`] meanwhile. `job` names the caller in both.
pub async fn restart_when_idle<S: AsRef<str>>(
    feed: &Feed,
    job: &'static str,
    services: &[S],
    policy: Policy,
    shutdown: &mut watch::Receiver<bool>,
) -> Outcome {
    let mut busy = affected(feed.busy_modes(policy.hang), services);
    if busy.is_empty() {
        return Outcome::Idle { waited: false };
    }
    let start = Instant::now();
    let deadline = start + policy.bound;
    let names: Vec<String> = services.iter().map(|s| s.as_ref().to_owned()).collect();
    let msg = format!(
        "{job}: a call is in progress on {}; restarting {} when it ends (at most {} s)",
        busy.join(" and "),
        names.join(", "),
        policy.bound.as_secs()
    );
    tracing::info!("{msg}");
    let since = unix_now();
    let entry = feed.waits().add(Wait {
        job,
        services: names,
        modes: busy.clone(),
        since,
        until: since + policy.bound.as_secs(),
    });
    loop {
        let now = Instant::now();
        if now >= deadline {
            let msg = format!(
                "{job}: still busy on {} after {} s; not restarting now",
                busy.join(" and "),
                policy.bound.as_secs()
            );
            tracing::info!("{msg}");
            return Outcome::Busy(busy);
        }
        tokio::select! {
            () = tokio::time::sleep(policy.poll.min(deadline - now)) => {}
            // A closed channel means the server is going away too.
            _ = shutdown.wait_for(|stop| *stop) => return Outcome::ShuttingDown,
        }
        let next = affected(feed.busy_modes(policy.hang), services);
        if next.is_empty() {
            let msg = format!(
                "{job}: the call ended; restarting after {} s",
                start.elapsed().as_secs()
            );
            tracing::info!("{msg}");
            drop(entry);
            return Outcome::Idle { waited: true };
        }
        if next != busy {
            entry.set_modes(&next);
            busy = next;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DMR_START: &[u8] = br#"{"DMR":{"timestamp":"t1","source":"rf","action":"start","slot":2,"src_id":1000003,"dst_id":91,"group":"yes"}}"#;
    const DMR_END: &[u8] = br#"{"DMR":{"timestamp":"t2","source":"rf","action":"end","slot":2,"duration":1.0,"loss":0.0,"ber":0.0}}"#;

    fn set(modes: &[&'static str]) -> BTreeSet<&'static str> {
        modes.iter().copied().collect()
    }

    fn names(modes: &[&str]) -> BTreeSet<String> {
        modes.iter().map(|m| (*m).to_owned()).collect()
    }

    #[test]
    fn a_mode_is_busy_during_a_call_and_for_the_hang_time_after_it() {
        let t0 = Instant::now();
        let hang = Duration::from_secs(5);
        let mut a = Activity::default();
        assert!(a.busy(t0, hang).is_empty(), "nothing heard yet");
        a.observe(&set(&[]), &set(&["DMR"]), t0);
        assert_eq!(a.busy(t0 + Duration::from_secs(120), hang), names(&["DMR"]));
        // Another change with the call still on air keeps its start time.
        a.observe(
            &set(&["DMR"]),
            &set(&["DMR", "YSF"]),
            t0 + Duration::from_secs(1),
        );
        let end = t0 + Duration::from_secs(130);
        a.observe(&set(&["DMR", "YSF"]), &set(&["YSF"]), end);
        assert_eq!(
            a.busy(end + Duration::from_secs(4), hang),
            names(&["DMR", "YSF"])
        );
        assert_eq!(a.busy(end + hang, hang), names(&["YSF"]), "hang time over");
        a.observe(&set(&["YSF"]), &set(&[]), end + hang);
        assert!(a.busy(end + hang * 2, hang).is_empty());
        // A clock read before an event counts as no time passed.
        assert_eq!(a.busy(t0, hang), names(&["DMR", "YSF"]));
    }

    #[test]
    fn a_call_that_never_ends_stops_counting_after_the_stuck_limit() {
        let t0 = Instant::now();
        let mut a = Activity::default();
        a.observe(&set(&[]), &set(&["DMR"]), t0);
        let hang = Duration::ZERO;
        assert_eq!(
            a.busy(t0 + STUCK_CALL - Duration::from_secs(1), hang),
            names(&["DMR"])
        );
        assert!(a.busy(t0 + STUCK_CALL, hang).is_empty());
        // A new call after it ends counts again.
        let later = t0 + STUCK_CALL * 2;
        a.observe(&set(&["DMR"]), &set(&[]), later);
        a.observe(&set(&[]), &set(&["DMR"]), later);
        assert_eq!(a.busy(later, hang), names(&["DMR"]));
    }

    #[test]
    fn services_map_to_the_modes_they_carry() {
        for all in ["mosquitto", "mmdvm-host", "something-new"] {
            assert!(affects(all, "DMR") && affects(all, "YSF"), "{all}");
        }
        assert!(affects("dmrgateway", "DMR") && !affects("dmrgateway", "YSF"));
        assert!(affects("ysfgateway", "YSF") && !affects("ysfgateway", "DMR"));
        assert!(affects("dstargateway", "D-Star") && !affects("dstargateway", "DMR"));
        assert!(!affects("mmdvm-display", "DMR") && !affects("mmdvm-display", "YSF"));
        let busy = || names(&["DMR", "YSF"]);
        assert_eq!(affected(busy(), &["ysfgateway"]), ["YSF"]);
        assert_eq!(affected(busy(), &["dmrgateway", "mmdvm-display"]), ["DMR"]);
        assert_eq!(affected(busy(), &["mmdvm-host"]), ["DMR", "YSF"]);
        assert_eq!(affected(busy(), &["mmdvm-display"]), Vec::<String>::new());
        assert_eq!(affected(busy(), &[] as &[&str]), Vec::<String>::new());
        assert_eq!(
            affected(names(&["YSF"]), &["dmrgateway"]),
            Vec::<String>::new()
        );
    }

    #[test]
    fn the_default_policy_uses_the_documented_bounds() {
        let p = Policy::default();
        assert_eq!((p.hang, p.bound, p.poll), (HANG_TIME, APPLY_WAIT, POLL));
        assert_eq!(HANG_TIME, Duration::from_secs(5));
        assert_eq!(APPLY_WAIT, Duration::from_mins(10));
    }

    fn policy() -> Policy {
        Policy {
            hang: Duration::from_secs(5),
            bound: Duration::from_mins(10),
            poll: Duration::from_millis(500),
        }
    }

    #[tokio::test(start_paused = true)]
    async fn an_idle_feed_needs_no_wait() {
        let feed = Feed::default();
        let (_tx, mut rx) = watch::channel(false);
        let start = Instant::now();
        let out = restart_when_idle(&feed, "test", &["mmdvm-host"], policy(), &mut rx).await;
        assert_eq!(out, Outcome::Idle { waited: false });
        assert_eq!(Instant::now(), start);
        // A busy mode the restarts don't touch doesn't wait either.
        feed.apply("mmdvm-host", DMR_START, "t1");
        let out = restart_when_idle(&feed, "test", &["ysfgateway"], policy(), &mut rx).await;
        assert_eq!(out, Outcome::Idle { waited: false });
    }

    #[tokio::test(start_paused = true)]
    async fn the_wait_ends_a_hang_time_after_the_call() {
        let feed = std::sync::Arc::new(Feed::default());
        let (_tx, mut rx) = watch::channel(false);
        feed.apply("mmdvm-host", DMR_START, "t1");
        let start = Instant::now();
        let ender = {
            let feed = std::sync::Arc::clone(&feed);
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_secs(60)).await;
                feed.apply("mmdvm-host", DMR_END, "t2");
            })
        };
        let out = restart_when_idle(&feed, "test", &["dmrgateway"], policy(), &mut rx).await;
        assert_eq!(out, Outcome::Idle { waited: true });
        let took = Instant::now() - start;
        assert!(
            took >= Duration::from_secs(65) && took <= Duration::from_secs(66),
            "{took:?}"
        );
        ender.await.unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn the_wait_gives_up_after_its_bound() {
        let feed = Feed::default();
        let (_tx, mut rx) = watch::channel(false);
        feed.apply("mmdvm-host", DMR_START, "t1");
        let start = Instant::now();
        let out = restart_when_idle(&feed, "test", &["mosquitto"], policy(), &mut rx).await;
        assert_eq!(out, Outcome::Busy(vec!["DMR".to_owned()]));
        assert_eq!(Instant::now() - start, Duration::from_mins(10));
    }

    #[tokio::test(start_paused = true)]
    async fn shutdown_ends_the_wait() {
        let feed = Feed::default();
        let (tx, mut rx) = watch::channel(false);
        feed.apply("mmdvm-host", DMR_START, "t1");
        let stopper = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(3)).await;
            tx.send_replace(true);
        });
        let out = restart_when_idle(&feed, "test", &["mmdvm-host"], policy(), &mut rx).await;
        assert_eq!(out, Outcome::ShuttingDown);
        stopper.await.unwrap();
        // A closed channel ends it too.
        let (tx, mut rx) = watch::channel(false);
        drop(tx);
        let out = restart_when_idle(&feed, "test", &["mmdvm-host"], policy(), &mut rx).await;
        assert_eq!(out, Outcome::ShuttingDown);
    }

    #[tokio::test(start_paused = true)]
    async fn a_wait_lists_itself_until_it_ends() {
        let feed = std::sync::Arc::new(Feed::default());
        let (_tx, mut rx) = watch::channel(false);
        feed.apply("mmdvm-host", DMR_START, "t1");
        let watcher = {
            let feed = std::sync::Arc::clone(&feed);
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_secs(2)).await;
                let list = feed.waits().list();
                assert_eq!(list.len(), 1, "{list:?}");
                let w = &list[0];
                assert_eq!(
                    (w.job, w.services.as_slice(), w.modes.as_slice()),
                    (
                        "test",
                        ["dmrgateway".to_owned()].as_slice(),
                        ["DMR".to_owned()].as_slice()
                    )
                );
                assert_eq!(w.until - w.since, 600);
                assert_eq!(
                    serde_json::to_value(w).unwrap()["job"],
                    serde_json::json!("test")
                );
                feed.apply("mmdvm-host", DMR_END, "t2");
            })
        };
        let out = restart_when_idle(&feed, "test", &["dmrgateway"], policy(), &mut rx).await;
        assert_eq!(out, Outcome::Idle { waited: true });
        watcher.await.unwrap();
        assert_eq!(feed.waits().list(), Vec::new());
        // Nothing to wait for: never listed.
        let out = restart_when_idle(&feed, "test", &["ysfgateway"], policy(), &mut rx).await;
        assert_eq!(out, Outcome::Idle { waited: false });
        assert_eq!(feed.waits().list(), Vec::new());
    }

    #[tokio::test(start_paused = true)]
    async fn the_listed_modes_follow_the_feed_and_a_dropped_wait_leaves_the_list() {
        const YSF_START: &[u8] = br#"{"YSF":{"timestamp":"t3","source":"rf","action":"start","src_callsign":"K1AB","dg-id":0}}"#;
        let feed = std::sync::Arc::new(Feed::default());
        let (_tx, mut rx) = watch::channel(false);
        feed.apply("mmdvm-host", DMR_START, "t1");
        let checker = {
            let feed = std::sync::Arc::clone(&feed);
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_secs(1)).await;
                feed.apply("mmdvm-host", YSF_START, "t3");
                tokio::time::sleep(Duration::from_secs(1)).await;
                assert_eq!(feed.waits().list()[0].modes, ["DMR", "YSF"]);
            })
        };
        // The client gives up after 3 s: the wait goes away with it.
        let wait = restart_when_idle(&feed, "test", &["mmdvm-host"], policy(), &mut rx);
        assert!(
            tokio::time::timeout(Duration::from_secs(3), wait)
                .await
                .is_err()
        );
        checker.await.unwrap();
        assert_eq!(feed.waits().list(), Vec::new());
    }

    /// The simulator's traffic (crate `ferrospot-sim`), played into a feed in
    /// (paused) real time.
    fn play(feed: &std::sync::Arc<Feed>, seconds: f64) -> (Vec<f64>, tokio::task::JoinHandle<()>) {
        let records = ferrospot_sim::scenario::generate(7, seconds);
        let starts = records
            .iter()
            .filter(|r| {
                let (topic, payload) = r.event.as_mqtt().unwrap();
                topic == "mmdvm-host/json"
                    && ["DMR", "YSF"]
                        .iter()
                        .any(|m| payload[m]["action"] == "start")
            })
            .map(|r| r.t)
            .collect();
        let feed = std::sync::Arc::clone(feed);
        let player = tokio::spawn(async move {
            let t0 = Instant::now();
            for rec in records {
                tokio::time::sleep_until(t0 + Duration::from_secs_f64(rec.t)).await;
                let (topic, payload) = rec.event.into_mqtt().unwrap();
                let service = topic.strip_suffix("/json").unwrap_or(&topic).to_owned();
                feed.apply(&service, &serde_json::to_vec(&payload).unwrap(), "now");
            }
        });
        (starts, player)
    }

    #[tokio::test(start_paused = true)]
    async fn simulated_calls_hold_a_restart_until_the_feed_is_idle() {
        let feed = std::sync::Arc::new(Feed::default());
        let (_tx, mut rx) = watch::channel(false);
        let (starts, player) = play(&feed, 300.0);
        let first = *starts.first().expect("the simulator makes calls");
        let t0 = Instant::now();
        tokio::time::sleep_until(t0 + Duration::from_secs_f64(first + 0.01)).await;
        assert!(!feed.busy_modes(HANG_TIME).is_empty(), "a call is on air");
        // Sample the feed as the gate does, to know when it last saw a call.
        let last_busy = std::sync::Arc::new(std::sync::Mutex::new(Instant::now()));
        let sampler = {
            let (feed, last_busy) = (
                std::sync::Arc::clone(&feed),
                std::sync::Arc::clone(&last_busy),
            );
            tokio::spawn(async move {
                loop {
                    if !feed.busy_modes(HANG_TIME).is_empty() {
                        *last_busy.lock().unwrap() = Instant::now();
                    }
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
            })
        };
        let start = Instant::now();
        let out =
            restart_when_idle(&feed, "test", &["mmdvm-host"], Policy::default(), &mut rx).await;
        let done = Instant::now();
        sampler.abort();
        assert_eq!(out, Outcome::Idle { waited: true });
        assert!(
            feed.busy_modes(HANG_TIME).is_empty(),
            "idle when it returns"
        );
        assert!(done - start >= HANG_TIME, "at least the hang time");
        let since_busy = done - *last_busy.lock().unwrap();
        assert!(
            since_busy <= POLL + Duration::from_millis(100),
            "within a poll of going idle: {since_busy:?}"
        );
        // Idle: a restart goes ahead at once, no wait.
        let out =
            restart_when_idle(&feed, "test", &["mmdvm-host"], Policy::default(), &mut rx).await;
        assert_eq!(
            (out, Instant::now()),
            (Outcome::Idle { waited: false }, done)
        );
        player.await.unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn the_maximum_wait_applies_to_simulated_calls() {
        let feed = std::sync::Arc::new(Feed::default());
        let (_tx, mut rx) = watch::channel(false);
        let (starts, player) = play(&feed, 300.0);
        let t0 = Instant::now();
        tokio::time::sleep_until(t0 + Duration::from_secs_f64(starts[0] + 0.01)).await;
        let bound = Duration::from_millis(1500);
        let policy = Policy {
            bound,
            ..Policy::default()
        };
        let start = Instant::now();
        let out = restart_when_idle(&feed, "test", &["mmdvm-host"], policy, &mut rx).await;
        assert!(
            matches!(&out, Outcome::Busy(modes) if !modes.is_empty()),
            "{out:?}"
        );
        assert_eq!(Instant::now() - start, bound);
        assert_eq!(feed.waits().list(), Vec::new());
        player.await.unwrap();
    }
}
