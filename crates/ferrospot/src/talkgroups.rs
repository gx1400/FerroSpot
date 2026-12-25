//! Talkgroup names (#219, part of the host-file updater #11): MMDVM-Display
//! shows a talkgroup's name next to its number on Nextion layout 3's DMR
//! page, from `[Nextion] GroupsFile` (`/data/hostfiles/groups.txt`), and the
//! web shows them in the DMR link control (`GET /api/v1/links`, and
//! `GET /api/v1/hostfiles/dmr-talkgroups` for the picker, #603). This keeps
//! that file current from `BrandMeister`'s public list of registered
//! talkgroups, fetched directly by the hotspot (NFR-3, docs/hostfiles.md).
//!
//! - Only while DMR is on with a layout-3 Nextion or an enabled
//!   `BrandMeister` network (decision 109), and `[hostfiles.talkgroups]
//!   enabled`.
//! - Once a week, at a second of the week drawn once per hotspot and kept in
//!   `talkgroups.json`, so hotspots spread over the whole week and each keeps
//!   its slot across restarts. A hotspot without a copy fetches 10 to 60 s
//!   after it starts. The names change rarely, and `BrandMeister` answers
//!   without `ETag` or `Last-Modified`, so every download is the whole list
//!   (45 KB in 2026); validators are still sent if a server provides them.
//! - Failures back off from 10 minutes, doubling up to 6 hours, each delay
//!   ±20 % so failed hotspots don't retry in lockstep; `Retry-After` wins.
//! - The answer is checked (a JSON object of talkgroup numbers to names) and
//!   written again as such, cleaned, next to `groups.txt` and renamed into
//!   place; the last good copy stays when anything fails. MMDVM-Display
//!   reads the file again when its time stamp changes: no restart.

use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use ferrospot_config::Config;
use ferrospot_config::model::Display;
use ferrospot_config::source_policy::Reach;
use ferrospot_config::source_url::HttpUrl;
use serde::{Deserialize, Serialize};
use tokio::sync::watch;
use tokio::time::Instant;

use crate::dmrid::fetch::{self, Consumer, FetchError, Outcome, Timeouts};
use crate::dmrid::index::TempFile;
use crate::metrics::{CopyInUse, Fetch, HostFile};

#[cfg(test)]
mod tests;

/// MMDVM-Display's `GroupsFile`, in the host-file directory.
pub const GROUPS_FILE: &str = ferrospot_config::render::NEXTION_GROUPS_FILE;
/// What the last download returned, and this hotspot's weekly slot.
pub const META_FILE: &str = "talkgroups.json";

/// Far above `BrandMeister`'s list (45 KB, 1852 talkgroups in 2026).
const MAX_BODY: u64 = 4 * 1024 * 1024;
/// Longest name kept; MMDVM-Display cuts at 40 for the screen.
const MAX_NAME_CHARS: usize = 64;
/// At most this share of a list may be unusable entries.
const MAX_BAD_PERCENT: usize = 10;
/// A new list from the same URL may have at most this much fewer names.
const MAX_DROP_PERCENT: usize = 50;
const WEEK: u64 = 7 * 86_400;

/// What the config says about the download.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Source {
    pub enabled: bool,
    pub url: String,
    /// The station's callsign, sent in the `User-Agent`.
    pub callsign: String,
    /// DMR is on, and a Nextion shows layout 3 (MMDVM-Display reads the
    /// file) or a network is `BrandMeister` (the web's talkgroup picker
    /// shows the names, decision 109).
    pub needed: bool,
    /// Which addresses the download may go to (`allow_local`, #741).
    pub addresses: fetch::AddressPolicy,
}

impl Source {
    pub fn from_config(config: &Config) -> Self {
        let nextion3 = matches!(
            config.display,
            Display::Nextion {
                screen_layout: 3,
                ..
            }
        );
        let brandmeister = config
            .dmr
            .networks
            .iter()
            .any(|n| n.enabled && n.is_brandmeister());
        Self {
            enabled: config.hostfiles.talkgroups.enabled,
            url: config.hostfiles.talkgroups.url.clone(),
            callsign: config.station.callsign.clone(),
            needed: config.dmr.enabled && (nextion3 || brandmeister),
            addresses: Reach::of_talkgroups(&config.hostfiles.talkgroups).into(),
        }
    }

    /// Download now and then.
    const fn active(&self) -> bool {
        self.enabled && self.needed
    }

    fn user_agent(&self) -> String {
        format!(
            "FerroSpot/{} (+https://github.com/gx1400/FerroSpot; {})",
            env!("CARGO_PKG_VERSION"),
            self.callsign
        )
    }
}

/// `talkgroups.json`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Meta {
    /// The URL the copy on disk came from.
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub etag: Option<String>,
    #[serde(default)]
    pub last_modified: Option<String>,
    /// Names in the copy on disk.
    #[serde(default)]
    pub entries: usize,
    /// When it was downloaded and last confirmed current (Unix seconds).
    #[serde(default)]
    pub fetched: u64,
    #[serde(default)]
    pub checked: u64,
    /// This hotspot's second of the week for the download, drawn once.
    pub slot: u64,
}

/// Delays, shortened by the tests.
#[derive(Debug, Clone, Copy)]
pub struct Timing {
    /// Range of the random delay before the first download.
    pub first: (Duration, Duration),
    /// First retry after a failure; doubles up to `retry_max`.
    pub retry: Duration,
    pub retry_max: Duration,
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
            wake: Duration::from_secs(3600),
            fetch: Timeouts {
                body: Duration::from_mins(2),
                ..Timeouts::default()
            },
        }
    }
}

/// The first weekly download time after `checked` (Unix seconds).
pub fn next_weekly(checked: u64, slot: u64) -> u64 {
    let at = checked - checked % WEEK + slot % WEEK;
    if at > checked { at } else { at + WEEK }
}

pub(crate) fn random() -> u64 {
    use std::hash::{BuildHasher as _, Hasher as _, RandomState};
    RandomState::new().build_hasher().finish()
}

pub(crate) fn between(range: (Duration, Duration)) -> Duration {
    let (lo, hi) = range;
    let span = hi.saturating_sub(lo).as_millis().max(1);
    lo + Duration::from_millis(u64::try_from(u128::from(random()) % span).unwrap_or(0))
}

/// The retry delay after `failures` failures in a row: doubling from
/// `retry` up to `retry_max`, then ±20 %.
fn backoff(timing: &Timing, failures: u32) -> Duration {
    let base = timing
        .retry
        .saturating_mul(2u32.saturating_pow(failures.min(16)))
        .min(timing.retry_max);
    between((base.saturating_sub(base / 5), base + base / 5))
}

pub(crate) fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// A name as the file keeps it: no control characters (`BrandMeister` has
/// names ending in `\r\n`), runs of white space as one space, at most
/// [`MAX_NAME_CHARS`].
fn clean_name(raw: &str) -> String {
    let words: Vec<&str> = raw.split_whitespace().collect();
    words
        .join(" ")
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_NAME_CHARS)
        .collect()
}

/// The talkgroups of a download, sorted by number. Refused unless it is a
/// JSON object of numbers (1 to 16,777,215) to names with at most
/// [`MAX_BAD_PERCENT`] % other entries.
pub fn parse(body: &[u8]) -> Result<Vec<(u32, String)>, String> {
    let value: serde_json::Value =
        serde_json::from_slice(body).map_err(|_| "the answer is not JSON".to_owned())?;
    let serde_json::Value::Object(map) = value else {
        return Err("the answer is not a JSON object of talkgroups".to_owned());
    };
    let mut groups = Vec::with_capacity(map.len());
    for (key, value) in &map {
        let id = key
            .parse::<u32>()
            .ok()
            .filter(|id| (1..=0x00FF_FFFF).contains(id));
        let name = value.as_str().map(clean_name).filter(|n| !n.is_empty());
        if let (Some(id), Some(name)) = (id, name) {
            groups.push((id, name));
        }
    }
    let bad = map.len() - groups.len();
    if groups.is_empty() || bad * 100 > map.len() * MAX_BAD_PERCENT {
        return Err(format!(
            "{bad} of {} entries are not a talkgroup number with a name",
            map.len()
        ));
    }
    // "91" and "091" are one talkgroup: stable, so the first key wins.
    groups.sort_by_key(|(id, _)| *id);
    groups.dedup_by_key(|(id, _)| *id);
    Ok(groups)
}

/// The talkgroups of a `groups.txt` on disk, sorted by number: the JSON this
/// module writes, or (a file the user put there with the download off,
/// docs/nextion.md) one `91 Worldwide` line each. In the line form, lines
/// that aren't a number and a name are skipped; `None` when no line is.
pub fn read_groups(body: &[u8]) -> Option<Vec<(u32, String)>> {
    if let Ok(groups) = parse(body) {
        return Some(groups);
    }
    let text = std::str::from_utf8(body).ok()?;
    let mut groups: Vec<(u32, String)> = text
        .lines()
        .filter_map(|line| {
            let (id, name) = line.trim().split_once(char::is_whitespace)?;
            let id = id
                .parse::<u32>()
                .ok()
                .filter(|id| (1..=0x00FF_FFFF).contains(id))?;
            let name = clean_name(name);
            (!name.is_empty()).then_some((id, name))
        })
        .collect();
    // Stable, so the first line for a number wins.
    groups.sort_by_key(|(id, _)| *id);
    groups.dedup_by_key(|(id, _)| *id);
    (!groups.is_empty()).then_some(groups)
}

/// `groups.txt`: a JSON object, one talkgroup a line, as MMDVM-Display reads
/// it.
pub fn render(groups: &[(u32, String)]) -> String {
    let lines: Vec<String> = groups
        .iter()
        .map(|(id, name)| format!("\"{id}\": {}", serde_json::Value::from(name.as_str())))
        .collect();
    format!("{{\n{}\n}}\n", lines.join(",\n"))
}

/// Collects the body in memory; the size limit is the download's.
#[derive(Default)]
pub(crate) struct Collect(Vec<u8>);

impl Consumer for Collect {
    type Output = Vec<u8>;
    type Error = String;

    fn push(&mut self, chunk: &[u8]) -> Result<(), String> {
        self.0.extend_from_slice(chunk);
        Ok(())
    }

    fn finish(self) -> Result<Vec<u8>, String> {
        Ok(self.0)
    }
}

pub(crate) fn read_meta(dir: &Path) -> Option<Meta> {
    let text = std::fs::read(dir.join(META_FILE)).ok()?;
    serde_json::from_slice(&text).ok()
}

/// Write `name` in `dir` through a temporary file renamed into place.
pub(crate) fn write_file(dir: &Path, name: &str, bytes: &[u8]) -> io::Result<()> {
    let (tmp, mut file) = TempFile::create(dir, name)?;
    io::Write::write_all(&mut file, bytes)?;
    file.sync_all()?;
    tmp.install(&dir.join(name))
}

fn write_meta(dir: &Path, meta: &Meta) -> io::Result<()> {
    write_file(dir, META_FILE, &serde_json::to_vec_pretty(meta)?)
}

/// Tell `/metrics` about the copy `meta` describes.
fn copy_in_use(meta: &Meta) {
    crate::metrics::global().hostfile_copy(
        HostFile::Talkgroups,
        CopyInUse {
            fetched: meta.fetched,
            checked: meta.checked,
            entries: meta.entries,
        },
    );
}

/// What the updater knows between attempts.
#[derive(Debug)]
struct State {
    meta: Meta,
    /// `groups.txt` is there.
    have: bool,
    /// When to try next, if not at the weekly time.
    retry_at: Option<Instant>,
    failures: u32,
}

impl State {
    /// The copy on disk came from `url`.
    fn current_for(&self, url: &str) -> bool {
        self.have && self.meta.url == url
    }

    fn weekly_due(&self) -> bool {
        next_weekly(self.meta.checked, self.meta.slot) <= unix_now()
    }
}

/// The background task.
#[derive(Debug)]
pub struct Updater {
    dir: PathBuf,
    ca_file: Option<PathBuf>,
    timing: Timing,
}

impl Updater {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            ca_file: None,
            timing: Timing::default(),
        }
    }

    #[cfg(test)]
    pub fn with_timing(mut self, timing: Timing, ca_file: Option<PathBuf>) -> Self {
        self.timing = timing;
        self.ca_file = ca_file;
        self
    }

    fn load(&self) -> State {
        let meta = read_meta(&self.dir).unwrap_or_else(|| Meta {
            slot: random() % WEEK,
            ..Meta::default()
        });
        let have = self.dir.join(GROUPS_FILE).is_file();
        if have {
            copy_in_use(&meta);
        }
        State {
            meta,
            have,
            retry_at: None,
            failures: 0,
        }
    }

    /// Schedule the first download soon when the copy on disk isn't from
    /// `src`'s URL.
    fn first_soon(&self, src: &Source, state: &mut State) {
        if !state.current_for(&src.url) {
            state.failures = 0;
            state.retry_at = Some(Instant::now() + between(self.timing.first));
        }
    }

    /// Run until the config channel closes.
    pub async fn run(self, mut source: watch::Receiver<Option<Source>>) {
        let mut state = self.load();
        let mut last = source.borrow_and_update().clone();
        if let Some(src) = last.as_ref().filter(|s| s.active()) {
            self.first_soon(src, &mut state);
        }
        loop {
            let wait = self.wait(last.as_ref(), &state);
            tokio::select! {
                changed = source.changed() => {
                    if changed.is_err() {
                        return;
                    }
                    let next = source.borrow_and_update().clone();
                    if let Some(n) = next.as_ref().filter(|n| n.active()) {
                        let was = last.as_ref().filter(|l| l.active());
                        if was.is_none_or(|l| l.url != n.url) {
                            self.first_soon(n, &mut state);
                        }
                    }
                    last = next;
                    continue;
                }
                () = tokio::time::sleep(wait) => {}
            }
            let Some(src) = last.clone().filter(Source::active) else {
                continue;
            };
            let due = state
                .retry_at
                .map_or_else(|| state.weekly_due(), |at| at <= Instant::now());
            if due {
                self.attempt(&src, &mut state).await;
            }
        }
    }

    /// How long to sleep before looking again.
    fn wait(&self, src: Option<&Source>, state: &State) -> Duration {
        if !src.is_some_and(Source::active) {
            return self.timing.wake;
        }
        let until = state.retry_at.map_or_else(
            || {
                let at = next_weekly(state.meta.checked, state.meta.slot);
                Duration::from_secs(at.saturating_sub(unix_now()))
            },
            |at| at.saturating_duration_since(Instant::now()),
        );
        self.timing.wake.min(until)
    }

    /// One download, with its follow-up schedule.
    async fn attempt(&self, src: &Source, state: &mut State) {
        match self.update(src, state).await {
            Ok(()) => {
                state.failures = 0;
                state.retry_at = None;
            }
            Err(e) => {
                crate::metrics::global().hostfile_fetch(HostFile::Talkgroups, Fetch::Failed);
                let delay = match &e {
                    FetchError::RateLimited {
                        retry_after: Some(d),
                        ..
                    } => *d,
                    _ => backoff(&self.timing, state.failures),
                };
                state.failures = state.failures.saturating_add(1);
                state.retry_at = Some(Instant::now() + delay);
                let host = HttpUrl::parse(&src.url).map_or_else(|_| String::new(), |u| u.host);
                let kept = if state.have {
                    "keeping the last good copy"
                } else {
                    "talkgroups show by number until it works"
                };
                let msg = format!("talkgroup names: download failed; {kept}");
                tracing::warn!(%host, error = %e, retry_in_s = delay.as_secs(), "{msg}");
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
        let request = fetch::Request {
            url,
            user_agent: src.user_agent(),
            accept: "application/json",
            etag: state.meta.etag.clone().filter(|_| current),
            last_modified: state.meta.last_modified.clone().filter(|_| current),
            ca_file: self.ca_file.clone(),
            timeouts: self.timing.fetch,
            max_body: MAX_BODY,
            addresses: src.addresses,
        };
        let outcome = fetch::fetch(&request, || Ok(Collect::default())).await?;
        let now = unix_now();
        let Outcome::Fetched(fetched) = outcome else {
            state.meta.checked = now;
            if let Err(e) = write_meta(&self.dir, &state.meta) {
                tracing::warn!(error = %e, "talkgroup names: cannot save the check time");
            }
            copy_in_use(&state.meta);
            crate::metrics::global().hostfile_fetch(HostFile::Talkgroups, Fetch::NotModified);
            tracing::info!("talkgroup names are current");
            return Ok(());
        };
        let groups = parse(&fetched.value).map_err(FetchError::Consumer)?;
        let last = state.meta.entries;
        if current && groups.len() * 100 < last * (100 - MAX_DROP_PERCENT) {
            return Err(FetchError::Consumer(format!(
                "the new list has {} names, the last one {last}: more than {MAX_DROP_PERCENT} % fewer, so it is not used",
                groups.len()
            )));
        }
        let meta = Meta {
            url: src.url.clone(),
            etag: fetched.etag,
            last_modified: fetched.last_modified,
            entries: groups.len(),
            fetched: now,
            checked: now,
            slot: state.meta.slot,
        };
        let dir = self.dir.clone();
        let m = meta.clone();
        let text = render(&groups);
        tokio::task::spawn_blocking(move || -> io::Result<()> {
            write_file(&dir, GROUPS_FILE, text.as_bytes())?;
            write_meta(&dir, &m)
        })
        .await
        .map_err(|e| FetchError::Consumer(e.to_string()))? // coverage: ignore the write task doesn't panic
        .map_err(|e| FetchError::Consumer(format!("writing {GROUPS_FILE}: {e}")))?;
        copy_in_use(&meta);
        crate::metrics::global().hostfile_fetch(HostFile::Talkgroups, Fetch::Updated);
        state.meta = meta;
        state.have = true;
        let msg = format!("talkgroup names updated: {} in {GROUPS_FILE}", groups.len());
        tracing::info!("{msg}");
        Ok(())
    }
}
