//! Keeps the DMR ID database current: downloads `RadioID.net`'s `user.csv`
//! once a day, builds the index and `DMRIds.dat` from it, checks the
//! result, swaps both in atomically and hands the new index to the feed.
//!
//! `RadioID.net`'s integration guide (docs/hostfiles.md) sets the schedule: the
//! export starts at 05:00 UTC, so download around 06:00 UTC with a random
//! delay of up to 15 minutes, send the saved `ETag` so an unchanged file
//! costs nothing, keep the last good copy when anything fails, and back off
//! instead of retrying in a loop. A hotspot with no copy yet downloads within
//! a minute of starting.
//!
//! MMDVM-Host reads `DMRIds.dat` at start and every 24 hours (`[DMR Id
//! Lookup] Time`), so a daily update reaches it within a day. The first
//! file, though, would wait a day: when `DMRIds.dat` is new, the updater
//! restarts MMDVM-Host once, between calls.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use ferrospot_config::Config;
use ferrospot_config::source_policy::Reach;
use ferrospot_config::source_url::HttpUrl;
use serde::{Deserialize, Serialize};
use tokio::sync::watch;
use tokio::time::Instant;

use super::fetch::{self, Consumer, FetchError, Outcome, Timeouts};
use super::index::{BuildError, Builder, Built, Index, TempFile};
use super::{DAT_FILE, INDEX_FILE, Lookup, META_FILE};
use crate::apply::Services;
use crate::feed::Feed;
use crate::metrics::{CopyInUse, Fetch, HostFile};

/// What the config says about the download.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Source {
    pub enabled: bool,
    pub url: String,
    /// The station's callsign, sent in the `User-Agent`.
    pub callsign: String,
    /// DMR is on, so MMDVM-Host uses `DMRIds.dat`.
    pub dmr: bool,
    /// Which addresses the download may go to (`allow_local`, #741).
    pub addresses: fetch::AddressPolicy,
}

impl Source {
    pub fn from_config(config: &Config) -> Self {
        Self {
            enabled: config.hostfiles.dmr_ids.enabled,
            url: config.hostfiles.dmr_ids.url.clone(),
            callsign: config.station.callsign.clone(),
            dmr: config.dmr.enabled,
            addresses: Reach::of_dmr_ids(&config.hostfiles.dmr_ids).into(),
        }
    }

    fn user_agent(&self) -> String {
        format!(
            "FerroSpot/{} (+https://github.com/gx1400/FerroSpot; {})",
            env!("CARGO_PKG_VERSION"),
            self.callsign
        )
    }
}

/// What the last download returned, kept in `dmrids.json`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Meta {
    /// The URL the copy on disk came from.
    pub url: String,
    #[serde(default)]
    pub etag: Option<String>,
    #[serde(default)]
    pub last_modified: Option<String>,
    /// IDs in the copy on disk.
    pub entries: usize,
    /// When it was downloaded and when it was last confirmed current (Unix
    /// seconds).
    pub fetched: u64,
    pub checked: u64,
}

/// Delays, shortened by the tests.
#[derive(Debug, Clone, Copy)]
pub struct Timing {
    /// Range of the random delay before the first download.
    pub first: (Duration, Duration),
    /// First retry after a failure; doubles up to `retry_max`.
    pub retry: Duration,
    pub retry_max: Duration,
    /// How soon a pending MMDVM-Host restart tries again after a wait for
    /// idle gave up.
    pub poll: Duration,
    /// The wait for idle before that restart (`apply::idle`: 5 s hang time,
    /// at most 10 minutes).
    pub idle: crate::apply::idle::Policy,
    /// Longest sleep before the schedule is worked out again (the clock of
    /// a board without a real-time clock jumps at its first time sync).
    pub wake: Duration,
    pub fetch: Timeouts,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            first: (Duration::from_secs(10), Duration::from_secs(60)),
            retry: Duration::from_mins(10),
            retry_max: Duration::from_hours(6),
            poll: Duration::from_secs(30),
            idle: crate::apply::idle::Policy::default(),
            wake: Duration::from_secs(3600),
            fetch: Timeouts::default(),
        }
    }
}

/// Seconds after midnight UTC of the daily download, before the jitter.
const DAILY_AT: u64 = 6 * 3600;
const DAY: u64 = 86_400;
/// Up to 15 minutes, as `RadioID.net` asks.
const MAX_JITTER: u64 = 15 * 60;
/// A new copy from the same URL may have at most this much fewer IDs.
const MAX_DROP_PERCENT: usize = 10;

/// The first daily download time after `checked` (Unix seconds).
pub fn next_daily(checked: u64, jitter: u64) -> u64 {
    let at = checked - checked % DAY + DAILY_AT + jitter % MAX_JITTER;
    if at > checked { at } else { at + DAY }
}

fn random() -> u64 {
    use std::hash::{BuildHasher as _, Hasher as _, RandomState};
    RandomState::new().build_hasher().finish()
}

fn between(range: (Duration, Duration)) -> Duration {
    let (lo, hi) = range;
    let span = hi.saturating_sub(lo).as_millis().max(1);
    lo + Duration::from_millis(u64::try_from(u128::from(random()) % span).unwrap_or(0))
}

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

impl Consumer for Builder {
    type Output = Built;
    type Error = BuildError;

    fn push(&mut self, chunk: &[u8]) -> Result<(), BuildError> {
        Self::push(self, chunk)
    }

    fn finish(self) -> Result<Built, BuildError> {
        Self::finish(self)
    }
}

/// The comment on `DMRIds.dat`'s first line.
fn banner(host: &str) -> String {
    format!(
        "DMR IDs from RadioID.net (https://radioid.net/), downloaded from {host} and reformatted by FerroSpot"
    )
}

fn read_meta(dir: &Path) -> Option<Meta> {
    let text = std::fs::read(dir.join(META_FILE)).ok()?;
    serde_json::from_slice(&text).ok()
}

fn write_meta(dir: &Path, meta: &Meta) -> io::Result<()> {
    let (tmp, mut file) = TempFile::create(dir, META_FILE)?;
    io::Write::write_all(&mut file, &serde_json::to_vec_pretty(meta)?)?;
    file.sync_all()?;
    tmp.install(&dir.join(META_FILE))
}

/// Write `DMRIds.dat` again from the index (it went missing).
fn write_dat(dir: &Path, index: &Index, host: &str) -> io::Result<()> {
    let (tmp, file) = TempFile::create(dir, DAT_FILE)?;
    let mut out = io::BufWriter::new(file);
    index.write_dat(&mut out, &banner(host))?;
    // coverage: ignore-start flushing and fsync fail only on I/O errors a test can't cause in-process
    out.into_inner()
        .map_err(io::IntoInnerError::into_error)?
        .sync_all()?;
    // coverage: ignore-end
    tmp.install(&dir.join(DAT_FILE))
}

/// Tell `/metrics` about the copy `meta` describes.
fn copy_in_use(meta: &Meta) {
    crate::metrics::global().hostfile_copy(
        HostFile::DmrIds,
        CopyInUse {
            fetched: meta.fetched,
            checked: meta.checked,
            entries: meta.entries,
        },
    );
}

/// What the updater knows between attempts.
#[derive(Debug, Default)]
struct State {
    meta: Option<Meta>,
    /// A valid index is installed.
    index: bool,
    /// `DMRIds.dat` is new: restart MMDVM-Host once, between calls.
    restart: bool,
    /// When to try next, if not at the daily time.
    retry_at: Option<Instant>,
    failures: u32,
}

impl State {
    /// The copy on disk came from `url`.
    fn current_for(&self, url: &str) -> bool {
        self.index && self.meta.as_ref().is_some_and(|m| m.url == url)
    }
}

/// The background task.
#[derive(Debug)]
pub struct Updater {
    dir: PathBuf,
    feed: Arc<Feed>,
    services: Arc<dyn Services>,
    ca_file: Option<PathBuf>,
    timing: Timing,
    /// The server's shutdown signal, which ends a wait for idle.
    shutdown: Option<watch::Receiver<bool>>,
    /// Seconds added to 06:00 UTC, fixed per process.
    jitter: u64,
}

impl Updater {
    pub fn new(dir: PathBuf, feed: Arc<Feed>, services: Arc<dyn Services>) -> Self {
        Self {
            dir,
            feed,
            services,
            ca_file: None,
            timing: Timing::default(),
            shutdown: None,
            jitter: random() % MAX_JITTER,
        }
    }

    /// End a wait for idle when the server shuts down.
    pub fn with_shutdown(mut self, shutdown: watch::Receiver<bool>) -> Self {
        self.shutdown = Some(shutdown);
        self
    }

    #[cfg(test)]
    pub fn with_timing(mut self, timing: Timing, ca_file: Option<PathBuf>) -> Self {
        self.timing = timing;
        self.ca_file = ca_file;
        self
    }

    /// Open the copy on disk, hand it to the feed, and write `DMRIds.dat`
    /// again if it is missing.
    async fn load(&self) -> State {
        let dir = self.dir.clone();
        let loaded = tokio::task::spawn_blocking(move || {
            let meta = read_meta(&dir);
            let index = match Index::open(&dir.join(INDEX_FILE)) {
                Ok(index) => index,
                Err(e) if e.kind() == io::ErrorKind::NotFound => return (meta, None, false),
                Err(e) => {
                    tracing::warn!(error = %e, "DMR ID database: the copy on disk is damaged; downloading a new one");
                    return (None, None, false);
                }
            };
            let mut restart = false;
            if !dir.join(DAT_FILE).is_file() {
                let host = meta
                    .as_ref()
                    .and_then(|m| HttpUrl::parse(&m.url).ok())
                    .map_or_else(|| "RadioID.net".to_owned(), |u| u.host);
                match write_dat(&dir, &index, &host) {
                    Ok(()) => {
                        tracing::info!("DMR ID database: wrote {DAT_FILE} again from the index");
                        restart = true;
                    }
                    Err(e) => tracing::warn!(error = %e, "DMR ID database: cannot write {DAT_FILE}"),
                }
            }
            (meta, Some(index), restart)
        })
        .await
        .unwrap_or_default();
        let (meta, index, restart) = loaded;
        let have = index.is_some();
        if let Some(m) = meta.as_ref().filter(|_| have) {
            copy_in_use(m);
        }
        if let Some(index) = index {
            tracing::info!(ids = index.len(), "DMR ID database loaded");
            self.feed
                .set_callers(Some(Arc::new(index) as Arc<dyn Lookup>));
        }
        State {
            meta,
            index: have,
            restart,
            retry_at: None,
            failures: 0,
        }
    }

    /// Run until the config channel closes.
    pub async fn run(self, mut source: watch::Receiver<Option<Source>>) {
        let mut state = self.load().await;
        let mut last = source.borrow_and_update().clone();
        if let Some(src) = last.as_ref().filter(|s| s.enabled)
            && (!state.current_for(&src.url) || self.daily_due(&state))
        {
            state.retry_at = Some(Instant::now() + between(self.timing.first));
        }
        loop {
            let src = last.clone();
            let wait = self.wait(src.as_ref(), &state);
            tokio::select! {
                changed = source.changed() => {
                    if changed.is_err() {
                        return;
                    }
                    let next = source.borrow_and_update().clone();
                    if let Some(n) = next.as_ref().filter(|n| n.enabled) {
                        let was = last.as_ref().filter(|l| l.enabled);
                        if was.is_none_or(|l| l.url != n.url) {
                            state.failures = 0;
                            state.retry_at = Some(Instant::now() + between(self.timing.first));
                        }
                    }
                    last = next;
                    continue;
                }
                () = tokio::time::sleep(wait) => {}
            }
            if state.restart {
                self.try_restart(src.as_ref(), &mut state).await;
            }
            let Some(src) = src.filter(|s| s.enabled) else {
                continue;
            };
            let due = match state.retry_at {
                Some(at) => at <= Instant::now(),
                None => self.daily_due(&state),
            };
            if due {
                self.attempt(&src, &mut state).await;
            }
        }
    }

    fn daily_due(&self, state: &State) -> bool {
        let checked = state.meta.as_ref().map_or(0, |m| m.checked);
        next_daily(checked, self.jitter) <= unix_now()
    }

    /// How long to sleep before looking again.
    fn wait(&self, src: Option<&Source>, state: &State) -> Duration {
        let mut wait = self.timing.wake;
        if state.restart {
            wait = wait.min(self.timing.poll);
        }
        if src.is_some_and(|s| s.enabled) {
            let until = state.retry_at.map_or_else(
                || {
                    let checked = state.meta.as_ref().map_or(0, |m| m.checked);
                    Duration::from_secs(next_daily(checked, self.jitter).saturating_sub(unix_now()))
                },
                |at| at.saturating_duration_since(Instant::now()),
            );
            wait = wait.min(until);
        }
        wait
    }

    /// Restart MMDVM-Host so it reads the new `DMRIds.dat`, through the
    /// restart-when-idle gate (#179): a call on air or one that ended less
    /// than the hang time ago holds it, at most `timing.idle.bound`; if the
    /// call goes on longer, the next poll tries again. Nothing forces it:
    /// MMDVM-Host rereads the file within a day anyway.
    async fn try_restart(&self, src: Option<&Source>, state: &mut State) {
        if !src.is_some_and(|s| s.dmr) {
            state.restart = false;
            return;
        }
        // Without a server shutdown channel (tests), one that never fires.
        let (_keep, never) = watch::channel(false);
        let mut shutdown = self.shutdown.clone().unwrap_or(never);
        let outcome = crate::apply::idle::restart_when_idle(
            &self.feed,
            "dmr_ids",
            &["mmdvm-host"],
            self.timing.idle,
            &mut shutdown,
        )
        .await;
        if !matches!(outcome, crate::apply::idle::Outcome::Idle { .. }) {
            return;
        }
        state.restart = false;
        let services = Arc::clone(&self.services);
        match tokio::task::spawn_blocking(move || services.restart("mmdvm-host")).await {
            Ok(Ok(())) => {
                tracing::info!("DMR ID database: restarted MMDVM-Host so it loads {DAT_FILE}");
            }
            Ok(Err(e)) => {
                tracing::warn!(error = %e, "DMR ID database: MMDVM-Host not restarted; it loads {DAT_FILE} within a day");
            }
            Err(e) => tracing::warn!(error = %e, "DMR ID database: restart task failed"), // coverage: ignore restart() doesn't panic
        }
    }

    /// One download, with its follow-up schedule.
    async fn attempt(&self, src: &Source, state: &mut State) {
        let host = HttpUrl::parse(&src.url).map_or_else(|_| String::new(), |u| u.host);
        match self.update(src, state).await {
            Ok(()) => {
                state.failures = 0;
                state.retry_at = None;
            }
            Err(e) => {
                crate::metrics::global().hostfile_fetch(HostFile::DmrIds, Fetch::Failed);
                let delay = if let FetchError::RateLimited {
                    retry_after: Some(d),
                    ..
                } = &e
                {
                    *d
                } else {
                    let factor = 2u32.saturating_pow(state.failures.min(16));
                    let base = self
                        .timing
                        .retry
                        .saturating_mul(factor)
                        .min(self.timing.retry_max);
                    between((base, base + base / 5))
                };
                state.failures = state.failures.saturating_add(1);
                state.retry_at = Some(Instant::now() + delay);
                let kept = if state.index {
                    "keeping the last good copy"
                } else {
                    "callers stay numeric until it works"
                };
                tracing::warn!(%host, error = %e, retry_in_s = delay.as_secs(), "DMR ID database: download failed; {kept}");
            }
        }
    }

    async fn update(&self, src: &Source, state: &mut State) -> Result<(), FetchError> {
        let url =
            HttpUrl::parse(&src.url).map_err(|e| FetchError::Network(format!("the URL {e}")))?;
        // Before any traffic: a /data the server can't write makes every
        // download useless.
        std::fs::create_dir_all(&self.dir)
            .map_err(|e| FetchError::Consumer(format!("{}: {e}", self.dir.display())))?;
        let current = state.current_for(&src.url);
        let meta = state.meta.clone().filter(|_| current).unwrap_or_default();
        let request = fetch::Request {
            url: url.clone(),
            user_agent: src.user_agent(),
            accept: fetch::ACCEPT_CSV,
            etag: meta.etag.clone(),
            last_modified: meta.last_modified.clone(),
            ca_file: self.ca_file.clone(),
            timeouts: self.timing.fetch,
            max_body: fetch::MAX_BODY_BYTES,
            addresses: src.addresses,
        };
        let dir = self.dir.clone();
        let expected = meta.entries;
        let banner = banner(&url.host);
        let outcome = fetch::fetch(&request, move || Builder::new(&dir, expected, &banner)).await?;
        let now = unix_now();
        let fetched = match outcome {
            Outcome::NotModified => {
                let meta = Meta {
                    checked: now,
                    ..meta
                };
                if let Err(e) = write_meta(&self.dir, &meta) {
                    tracing::warn!(error = %e, "DMR ID database: cannot save the check time");
                }
                copy_in_use(&meta);
                crate::metrics::global().hostfile_fetch(HostFile::DmrIds, Fetch::NotModified);
                state.meta = Some(meta);
                tracing::info!("DMR ID database is current");
                return Ok(());
            }
            Outcome::Fetched(f) => f,
        };
        let built = fetched.value;
        if current && built.entries * 100 < meta.entries * (100 - MAX_DROP_PERCENT) {
            return Err(FetchError::Consumer(format!(
                "the new list has {} IDs, the last one {}: more than {MAX_DROP_PERCENT} % fewer, so it is not used",
                built.entries, meta.entries
            )));
        }
        let new_meta = Meta {
            url: src.url.clone(),
            etag: fetched.etag,
            last_modified: fetched.last_modified,
            entries: built.entries,
            fetched: now,
            checked: now,
        };
        let (entries, skipped) = (built.entries, built.skipped);
        let dir = self.dir.clone();
        let m = new_meta.clone();
        let installed = tokio::task::spawn_blocking(move || -> io::Result<(Index, bool)> {
            let had_dat = dir.join(DAT_FILE).is_file();
            built.index.install(&dir.join(INDEX_FILE))?;
            built.dat.install(&dir.join(DAT_FILE))?;
            write_meta(&dir, &m)?;
            Ok((Index::open(&dir.join(INDEX_FILE))?, had_dat))
        })
        .await
        .map_err(|e| FetchError::Consumer(e.to_string()))? // coverage: ignore the install task doesn't panic
        .map_err(|e| FetchError::Consumer(format!("installing the new copy: {e}")))?;
        let (index, had_dat) = installed;
        self.feed
            .set_callers(Some(Arc::new(index) as Arc<dyn Lookup>));
        copy_in_use(&new_meta);
        crate::metrics::global().hostfile_fetch(HostFile::DmrIds, Fetch::Updated);
        state.meta = Some(new_meta);
        state.index = true;
        state.restart |= !had_dat;
        tracing::info!(ids = entries, skipped, "DMR ID database updated");
        Ok(())
    }
}
