//! When the reflector lists are downloaded (#741 part 1c-3b, decision 87):
//! the task `main.rs` starts, which follows `[hostfiles.reflectors]` and is
//! idle while `enabled = false`.
//!
//! - Every six hours, at a second of the six hours drawn once per hotspot
//!   and kept in the status file, so hotspots spread over the period and
//!   each keeps its slot across restarts.
//! - A hotspot whose copy isn't from the source (the image's snapshot, or
//!   another URL's) downloads 10 to 60 s after it starts or after the
//!   source changes.
//! - **Never the same URL more often than hourly**, whatever asks: a retry,
//!   a restart (the status file keeps when the last request went out and
//!   where to) or a source set back and forth.
//! - A failure is retried after an hour, doubling up to six, each delay
//!   ±20 % so failed hotspots don't retry in lockstep. `Retry-After` is
//!   honoured when it asks for longer, also across a restart.
//!
//! The clock of a board without a real-time clock jumps at its first time
//! sync, so the hourly rule is also kept on the monotonic clock, and the
//! schedule is worked out again every few minutes.

use std::path::PathBuf;
use std::time::Duration;

use tokio::sync::watch;
use tokio::time::Instant;

use super::{Downloader, Source, Status, read_status, write_status};
use crate::talkgroups::{between, random, unix_now};

#[cfg(test)]
mod tests;

/// Delays, shortened by the tests.
#[derive(Debug, Clone, Copy)]
pub struct Timing {
    /// Range of the random delay before the first download.
    pub first: (Duration, Duration),
    /// Seconds between scheduled downloads.
    pub period: u64,
    /// Least time between two requests to one URL.
    pub gap: Duration,
    /// First retry after a failure; doubles up to `retry_max`.
    pub retry: Duration,
    pub retry_max: Duration,
    /// Longest `Retry-After` taken from a status file.
    pub asked_max: Duration,
    /// Longest sleep before the schedule is worked out again.
    pub wake: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            first: (Duration::from_secs(10), Duration::from_secs(60)),
            period: 6 * 3600,
            gap: Duration::from_hours(1),
            retry: Duration::from_hours(1),
            retry_max: Duration::from_hours(6),
            asked_max: Duration::from_hours(24),
            wake: Duration::from_mins(5),
        }
    }
}

/// The first scheduled download after `checked` (Unix seconds): the next
/// time that is `slot` seconds into a period.
pub fn next_slot(checked: u64, slot: u64, period: u64) -> u64 {
    let at = checked - checked % period + slot % period;
    if at > checked { at } else { at + period }
}

/// What the task knows between attempts.
#[derive(Debug)]
struct State {
    started: Instant,
    /// This hotspot's slot: the status file's, or drawn at the start.
    slot: u64,
    /// When to try next, if not at the slot: a first download or a retry.
    next: Option<Instant>,
    failures: u32,
    /// When each URL was last asked by this process, within `gap`.
    asked: Vec<(String, Instant)>,
}

/// The background task.
#[derive(Debug)]
pub struct Updater {
    dir: PathBuf,
    downloader: Downloader,
    timing: Timing,
}

impl Updater {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            downloader: Downloader::new(dir.clone()),
            dir,
            timing: Timing::default(),
        }
    }

    #[cfg(test)]
    pub fn with(mut self, timing: Timing, downloader: Downloader) -> Self {
        self.timing = timing;
        self.downloader = downloader;
        self
    }

    /// The status on disk, as the next download will see it, with this
    /// hotspot's slot. A status without one gets it written, once.
    fn status(&self, state: &mut State) -> Status {
        let mut status = read_status(&self.dir).unwrap_or_default();
        if let Some(slot) = status.slot {
            state.slot = slot % self.timing.period;
        } else {
            status.slot = Some(state.slot);
            // Not fatal: the slot is kept in memory until it can be written.
            let _ = write_status(&self.dir, &status);
        }
        status.forget_a_replaced_copy(&self.dir);
        status
    }

    /// Schedule a download soon when the copy on disk isn't from `src`'s
    /// URL.
    fn first_soon(&self, src: &Source, state: &mut State) {
        state.failures = 0;
        state.next = None;
        if !self.status(state).current_for(&self.dir, &src.url) {
            state.next = Some(Instant::now() + between(self.timing.first));
        }
    }

    /// How long until `src` may and should be downloaded; zero when due.
    fn due_in(&self, src: &Source, status: &Status, state: &State) -> Duration {
        let (now, mono) = (unix_now(), Instant::now());
        let secs = |until: u64| Duration::from_secs(until.saturating_sub(now));
        let scheduled = state.next.map_or_else(
            || secs(next_slot(status.checked, state.slot, self.timing.period)),
            |at| at.saturating_duration_since(mono),
        );
        // The hourly rule in this process, on the monotonic clock.
        let asked = (state.asked.iter())
            .filter(|(url, _)| *url == src.url)
            .map(|(_, at)| (*at + self.timing.gap).saturating_duration_since(mono))
            .max()
            .unwrap_or_default();
        // And from before it started, by the status file.
        let mut before = Duration::ZERO;
        if status.tried_url == src.url {
            before = if status.tried > now {
                // The clock is behind the last request's: not set yet.
                // An hour from the start is the most that can be owed.
                (state.started + self.timing.gap).saturating_duration_since(mono)
            } else {
                secs(status.tried.saturating_add(self.timing.gap.as_secs()))
            };
            if let Some(at) = status.rejected.as_ref().and_then(|r| r.retry_at) {
                before = before.max(secs(at).min(self.timing.asked_max));
            }
        }
        scheduled.max(asked).max(before)
    }

    /// The retry delay after `failures` failures in a row.
    fn backoff(&self, failures: u32) -> Duration {
        let base = (self.timing.retry)
            .saturating_mul(2u32.saturating_pow(failures.min(16)))
            .min(self.timing.retry_max);
        between((base.saturating_sub(base / 5), base + base / 5))
    }

    /// Run until the config channel closes.
    pub async fn run(self, mut source: watch::Receiver<Option<Source>>) {
        let mut state = State {
            started: Instant::now(),
            slot: random() % self.timing.period,
            next: None,
            failures: 0,
            asked: Vec::new(),
        };
        let mut last = source.borrow_and_update().clone().filter(|s| s.enabled);
        if let Some(src) = &last {
            self.first_soon(src, &mut state);
        }
        loop {
            let wait = last.as_ref().map_or(self.timing.wake, |src| {
                let due = self.due_in(src, &self.status(&mut state), &state);
                due.min(self.timing.wake)
            });
            tokio::select! {
                changed = source.changed() => {
                    if changed.is_err() {
                        return;
                    }
                    let next = source.borrow_and_update().clone().filter(|s| s.enabled);
                    if let Some(src) = next.as_ref().filter(|n| last.as_ref() != Some(n)) {
                        self.first_soon(src, &mut state);
                    }
                    last = next;
                    continue;
                }
                () = tokio::time::sleep(wait) => {}
            }
            let Some(src) = &last else {
                continue;
            };
            if self.due_in(src, &self.status(&mut state), &state).is_zero() {
                self.attempt(src, &mut state).await;
            }
        }
    }

    /// One download, with its follow-up schedule.
    async fn attempt(&self, src: &Source, state: &mut State) {
        let now = Instant::now();
        let gap = self.timing.gap;
        state.asked.retain(|(_, at)| *at + gap > now);
        state.asked.push((src.url.clone(), now));
        match self.downloader.download(src).await {
            Ok(_) => {
                state.failures = 0;
                state.next = None;
            }
            Err(why) => {
                let asked = why.retry_at.map_or(Duration::ZERO, |at| {
                    Duration::from_secs(at.saturating_sub(unix_now()))
                });
                let delay = self.backoff(state.failures).max(asked);
                state.failures = state.failures.saturating_add(1);
                state.next = Some(Instant::now() + delay);
                let retry_in_s = delay.max(gap).as_secs();
                tracing::info!(retry_in_s, "reflector lists: next try");
            }
        }
    }
}
