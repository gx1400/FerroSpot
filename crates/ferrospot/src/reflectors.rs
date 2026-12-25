//! One download of the reflector lists (#741 part 1c-2, the core of the
//! host-file updater #11, decisions 87 and 122): `reflectors.json` from
//! `[hostfiles.reflectors] url`, checked before it replaces the copy in use.
//!
//! - Through the downloader of `dmrid/fetch.rs` with the source's address
//!   policy (`Reach::of_reflectors`): a source of the operator's own is
//!   fetched from public addresses only unless `allow_local = true`, for
//!   the URL and for every redirect. At most [`MAX_BODY`] bytes, within the
//!   time limits of [`timeouts`], conditional on the last `ETag` /
//!   `Last-Modified` from the same URL.
//! - The answer is checked ([`check`]): JSON, a `format` this build reads,
//!   still CC BY 4.0, at least one reflector, and no list more than
//!   [`MAX_DROP_PERCENT`] % shorter than in the last copy accepted from the
//!   same URL. Only then is it written next to the file and renamed into
//!   place.
//! - Anything else leaves the file alone: the last good copy stays, and
//!   why the download wasn't used is kept in [`STATUS_FILE`] for the status
//!   API (part 1d).
//!
//! - The gateway files are rendered from it ([`render`], part 1c-3a) before
//!   anything is replaced: a file that can't be rendered is refused like
//!   one that fails the check, and the files in use stay.
//!
//! - The time of each request is written to the status file before it
//!   goes out, with a `Retry-After` the server sent, so that the schedule
//!   keeps to one request an hour for a URL across restarts.
//! - When it runs is [`schedule`]: every six hours, and never the same
//!   URL more often than hourly.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use ferrospot_config::Config;
use ferrospot_config::dstar_hosts::REFLECTORS_FILE;
use ferrospot_config::source_policy::Reach;
use ferrospot_config::source_url::HttpUrl;
use serde::de::IgnoredAny;
use serde::{Deserialize, Serialize};

use crate::dmrid::fetch::{self, FetchError, Outcome, Timeouts};
use crate::talkgroups::{Collect, unix_now, write_file};

pub mod render;
pub mod schedule;
#[cfg(test)]
mod tests;

/// What the last download returned and, if it wasn't used, why.
pub const STATUS_FILE: &str = "reflectors-status.json";

/// Far above `reflectors.json` (2.0 MB in 2026).
pub const MAX_BODY: u64 = 16 * 1024 * 1024;
/// The `format` this build reads (dvHostFileGeneration's `FORMAT`).
const FORMAT: u64 = 1;
/// The licence the data must still carry (SPDX).
const LICENSE: &str = "CC-BY-4.0";
/// A list may have at most this much fewer entries than in the last copy
/// from the same URL: the generator's own limit (decision 87).
const MAX_DROP_PERCENT: usize = 25;
/// Most entries a file may have, all lists together: six times the 3,400
/// of 2026. Rendering takes memory for each entry, not only for each byte
/// (measured in decision 124), so the size limit alone doesn't bound it.
const MAX_ENTRIES: usize = 20_000;
/// The lists whose gateways take reflectors from the file.
const REFLECTOR_LISTS: [&str; 5] = ["ysf", "p25", "nxdn", "m17", "urf"];
const DMR_NETWORKS: &str = "dmr_networks";

/// The time limits of the download: two minutes for the whole file.
pub fn timeouts() -> Timeouts {
    Timeouts {
        body: std::time::Duration::from_mins(2),
        ..Timeouts::default()
    }
}

/// What the config says about the download.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Source {
    pub enabled: bool,
    pub url: String,
    /// The station's callsign, sent in the `User-Agent`.
    pub callsign: String,
    /// Which addresses the download may go to (`allow_local`).
    pub addresses: fetch::AddressPolicy,
    /// A reflector in the lists may be on the operator's own network
    /// (`allow_local`); otherwise such an address is left out.
    pub own_network: bool,
}

impl Source {
    pub fn from_config(config: &Config) -> Self {
        let reflectors = &config.hostfiles.reflectors;
        Self {
            enabled: reflectors.enabled,
            url: reflectors.url.clone(),
            callsign: config.station.callsign.clone(),
            addresses: Reach::of_reflectors(reflectors).into(),
            own_network: reflectors.allow_local,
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

/// The kind of reason a download wasn't used, for the UI's wording.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Why {
    /// The address policy admits none of the host's addresses.
    Address,
    TooLarge,
    Timeout,
    /// The server answered, but not with the file (HTTP 404, 429, ...).
    Status,
    /// No answer: DNS, connection, TLS, redirects.
    Network,
    /// The file failed [`check`], or can't be rendered.
    Format,
    /// The file or its status couldn't be written.
    Storage,
}

/// Why the last download wasn't used. `reason` is a sentence for the
/// operator; it never quotes the response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rejected {
    /// When (Unix seconds).
    pub at: u64,
    pub why: Why,
    pub reason: String,
    /// The server's `Retry-After`, as the time (Unix seconds) before which
    /// it isn't asked again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_at: Option<u64>,
}

/// `reflectors-status.json`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Status {
    /// The URL the copy in use was downloaded from; empty for the copy
    /// that came with the image.
    pub url: String,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    /// Entries per list in that copy.
    pub counts: BTreeMap<String, usize>,
    /// Its `generated_at`.
    pub generated_at: Option<String>,
    /// When it was downloaded and last confirmed current (Unix seconds).
    pub fetched: u64,
    pub checked: u64,
    /// The last attempt, if it failed; `None` once one succeeds.
    pub rejected: Option<Rejected>,
    /// This hotspot's second of the six hours for the download, drawn once
    /// ([`schedule`]).
    pub slot: Option<u64>,
    /// The last request: when it went out (Unix seconds) and where to.
    /// Written before the request, so that a restart doesn't ask the same
    /// URL again within the hour.
    pub tried: u64,
    pub tried_url: String,
}

impl Status {
    /// Forget the copy this describes when the files on disk aren't its:
    /// `GENERATED_AT` says another time (`seed-hostfiles` put a newer
    /// image's snapshot over a downloaded copy, or the gateway files were
    /// written and this status then wasn't). What is there is then treated
    /// as the copy that came with the image: the next download sends no
    /// validators and compares no counts. `true` when it forgot one.
    pub fn forget_a_replaced_copy(&mut self, dir: &Path) -> bool {
        if self.url.is_empty() {
            return false;
        }
        let on_disk = std::fs::read_to_string(dir.join(render::GENERATED_AT_FILE)).ok();
        if on_disk.as_deref().map(str::trim) == self.generated_at.as_deref() {
            return false;
        }
        *self = Self {
            rejected: self.rejected.take(),
            slot: self.slot,
            tried: self.tried,
            tried_url: std::mem::take(&mut self.tried_url),
            ..Self::default()
        };
        true
    }

    /// The copy in `dir` was downloaded from `url`.
    pub fn current_for(&self, dir: &Path, url: &str) -> bool {
        self.url == url && dir.join(REFLECTORS_FILE).is_file()
    }
}

/// A file that passed [`check`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Accepted {
    pub counts: BTreeMap<String, usize>,
    pub generated_at: Option<String>,
}

#[derive(Deserialize)]
struct Head {
    format: u64,
}

#[derive(Deserialize)]
struct Doc {
    #[serde(default)]
    generated_at: Option<String>,
    source: DocSource,
    lists: Lists,
}

#[derive(Deserialize)]
struct DocSource {
    license: String,
}

/// Only the lists this build counts: serde skips any other member,
/// whatever its shape, and refuses a known list given twice.
#[derive(Deserialize)]
struct Lists {
    ysf: Option<List>,
    p25: Option<List>,
    nxdn: Option<List>,
    m17: Option<List>,
    urf: Option<List>,
    dmr_networks: Option<List>,
}

impl Lists {
    /// Each list by its name, in the order of [`REFLECTOR_LISTS`], then
    /// the DMR networks.
    fn named(&self) -> [(&'static str, Option<&List>); 6] {
        [
            ("ysf", self.ysf.as_ref()),
            ("p25", self.p25.as_ref()),
            ("nxdn", self.nxdn.as_ref()),
            ("m17", self.m17.as_ref()),
            ("urf", self.urf.as_ref()),
            (DMR_NETWORKS, self.dmr_networks.as_ref()),
        ]
    }
}

#[derive(Deserialize)]
struct List {
    entries: Vec<IgnoredAny>,
}

/// Check a downloaded `reflectors.json`. `last` is the entries per list of
/// the copy in use when that came from the same URL. The error is a
/// sentence for the operator that never quotes the file.
pub fn check(body: &[u8], last: Option<&BTreeMap<String, usize>>) -> Result<Accepted, String> {
    const NOT_OURS: &str = "the file is not a reflectors.json as dvHostFileGeneration writes it";
    serde_json::from_slice::<IgnoredAny>(body).map_err(|_| "the file is not JSON".to_owned())?;
    let head: Head = serde_json::from_slice(body).map_err(|_| NOT_OURS.to_owned())?;
    if head.format != FORMAT {
        return Err(format!(
            "the file has format {}, and this version reads format {FORMAT}",
            head.format
        ));
    }
    let doc: Doc = serde_json::from_slice(body).map_err(|_| NOT_OURS.to_owned())?;
    if doc.source.license != LICENSE {
        return Err("the file's licence is not CC BY 4.0".to_owned());
    }
    let counts: BTreeMap<String, usize> = doc
        .lists
        .named()
        .into_iter()
        .filter_map(|(name, list)| Some((name.to_owned(), list?.entries.len())))
        .collect();
    if !REFLECTOR_LISTS
        .iter()
        .any(|name| counts.get(*name).is_some_and(|n| *n > 0))
    {
        return Err("the file lists no reflectors".to_owned());
    }
    if counts.values().sum::<usize>() > MAX_ENTRIES {
        return Err(format!("the file has more than {MAX_ENTRIES} entries"));
    }
    // Walk the lists this build counts, not the names in `last`: a name it
    // doesn't know (a newer build's status file, a damaged one) is ignored,
    // and no name from a file ends up in the reason.
    for name in REFLECTOR_LISTS.iter().chain([&DMR_NETWORKS]) {
        let Some(&was) = last.and_then(|last| last.get(*name)) else {
            continue;
        };
        let now = counts.get(*name).copied().unwrap_or(0);
        // In u128: `was` is read from disk, and a usize product overflows
        // on the 32-bit image, where a panic aborts the server.
        if now as u128 * 100 < was as u128 * (100 - MAX_DROP_PERCENT as u128) {
            return Err(format!(
                "the new {name} list has {now} entries, the last one {was}: more than {MAX_DROP_PERCENT} % fewer, so it is not used"
            ));
        }
    }
    Ok(Accepted {
        counts,
        generated_at: doc.generated_at.filter(|at| at.len() <= 64),
    })
}

/// How one download ended well.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Download {
    /// A new file is in place.
    Updated(Accepted),
    /// 304: the copy in use is the source's current one.
    Current,
}

fn rejected(why: Why, reason: impl std::fmt::Display) -> Rejected {
    Rejected {
        at: unix_now(),
        why,
        reason: reason.to_string(),
        retry_at: None,
    }
}

impl From<FetchError> for Rejected {
    fn from(e: FetchError) -> Self {
        let mut wait = None;
        let why = match &e {
            FetchError::Address { .. } => Why::Address,
            FetchError::TooLarge(_) => Why::TooLarge,
            FetchError::Timeout => Why::Timeout,
            FetchError::RateLimited { retry_after, .. } => {
                wait = *retry_after;
                Why::Status
            }
            FetchError::Status(_) => Why::Status,
            _ => Why::Network,
        };
        let mut rejected = rejected(why, e);
        rejected.retry_at = wait.map(|wait| rejected.at.saturating_add(wait.as_secs()));
        rejected
    }
}

/// The status on disk; `None` when there is none or it can't be read.
pub fn read_status(dir: &Path) -> Option<Status> {
    serde_json::from_slice(&std::fs::read(dir.join(STATUS_FILE)).ok()?).ok()
}

fn write_status(dir: &Path, status: &Status) -> Result<(), Rejected> {
    serde_json::to_vec_pretty(status)
        .map_err(std::io::Error::from)
        .and_then(|bytes| write_file(dir, STATUS_FILE, &bytes))
        .map_err(|e| rejected(Why::Storage, format!("writing {STATUS_FILE}: {e}")))
}

/// Downloads into the host-file directory.
#[derive(Debug)]
pub struct Downloader {
    dir: PathBuf,
    timeouts: Timeouts,
    max_body: u64,
}

impl Downloader {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            timeouts: timeouts(),
            max_body: MAX_BODY,
        }
    }

    #[cfg(test)]
    pub fn with_limits(mut self, timeouts: Timeouts, max_body: u64) -> Self {
        self.timeouts = timeouts;
        self.max_body = max_body;
        self
    }

    /// Download `src` once. A file that arrives whole, passes [`check`] and
    /// can be rendered replaces `reflectors.json`, and the gateway files
    /// are written from it; otherwise the files are left as they are and
    /// the reason is returned and kept in the status file.
    pub async fn download(&self, src: &Source) -> Result<Download, Rejected> {
        let mut status = read_status(&self.dir).unwrap_or_default();
        if status.forget_a_replaced_copy(&self.dir) {
            tracing::info!("reflector lists: the copy in use isn't the last download");
        }
        let result = self.attempt(src, &mut status).await;
        let host = HttpUrl::parse(&src.url).map_or_else(|_| String::new(), |u| u.host);
        match &result {
            Ok(Download::Updated(accepted)) => {
                let lists = accepted.counts.len();
                tracing::info!(%host, lists, "reflector lists updated");
            }
            Ok(Download::Current) => tracing::info!(%host, "reflector lists are current"),
            Err(why) => {
                status.rejected = Some(why.clone());
                if let Err(e) = write_status(&self.dir, &status) {
                    tracing::warn!(error = %e.reason, "reflector lists: cannot save why the download failed");
                }
                tracing::warn!(%host, error = %why.reason, "reflector lists: download not used; keeping the last good copy");
            }
        }
        result
    }

    async fn attempt(&self, src: &Source, status: &mut Status) -> Result<Download, Rejected> {
        let url =
            HttpUrl::parse(&src.url).map_err(|e| rejected(Why::Network, format!("the URL {e}")))?;
        // Before any traffic: a /data the server can't write makes every
        // download useless.
        std::fs::create_dir_all(&self.dir)
            .map_err(|e| rejected(Why::Storage, format!("{}: {e}", self.dir.display())))?;
        let current = status.current_for(&self.dir, &src.url);
        // Before the request, so that a restart can't ask the same URL again
        // within the hour; without it nothing is asked.
        status.tried = unix_now();
        status.tried_url.clone_from(&src.url);
        write_status(&self.dir, status)?;
        let request = fetch::Request {
            url,
            user_agent: src.user_agent(),
            accept: "application/json",
            etag: status.etag.clone().filter(|_| current),
            last_modified: status.last_modified.clone().filter(|_| current),
            ca_file: None,
            timeouts: self.timeouts,
            max_body: self.max_body,
            addresses: src.addresses,
        };
        let conditional = request.etag.is_some() || request.last_modified.is_some();
        let outcome = fetch::fetch(&request, || Ok(Collect::default())).await?;
        let now = unix_now();
        let Outcome::Fetched(fetched) = outcome else {
            // Without validators a 304 says nothing about the copy in use:
            // also when that copy is from this URL and its validators were
            // dropped after a failed write.
            if !conditional {
                let reason = "the server answered HTTP 304 to a request without validators";
                return Err(rejected(Why::Status, reason));
            }
            status.checked = now;
            status.rejected = None;
            write_status(&self.dir, status)?;
            return Ok(Download::Current);
        };
        let dir = self.dir.clone();
        let last = current.then(|| status.counts.clone());
        let own_network = src.own_network;
        // On a blocking thread: the file is megabytes of JSON. The flag
        // says whether `reflectors.json` was replaced before it failed.
        let accepted = tokio::task::spawn_blocking(move || {
            let accepted = check(&fetched.value, last.as_ref())
                .map_err(|reason| (rejected(Why::Format, reason), false))?;
            // In memory first: nothing is replaced by a file that can't
            // become the gateway files.
            let files = render::render(&fetched.value, own_network)
                .map_err(|reason| (rejected(Why::Format, reason), false))?;
            write_file(&dir, REFLECTORS_FILE, &fetched.value).map_err(|e| {
                let reason = format!("writing {REFLECTORS_FILE}: {e}");
                (rejected(Why::Storage, reason), false)
            })?;
            files
                .install(&dir)
                .map_err(|e| (rejected(Why::Storage, format!("writing {e}")), true))?;
            Ok::<_, (Rejected, bool)>(accepted)
        })
        .await
        .map_err(|e| rejected(Why::Storage, e))? // coverage: ignore the check and the write don't panic
        .map_err(|(why, replaced)| {
            // The validators were the old file's: kept, a 304 to them would
            // leave the gateway files half old. Without them the next
            // download asks for the whole file and writes them all.
            if replaced {
                status.etag = None;
                status.last_modified = None;
            }
            why
        })?;
        *status = Status {
            url: src.url.clone(),
            etag: fetched.etag,
            last_modified: fetched.last_modified,
            counts: accepted.counts.clone(),
            generated_at: accepted.generated_at.clone(),
            fetched: now,
            checked: now,
            rejected: None,
            slot: status.slot,
            tried: status.tried,
            tried_url: std::mem::take(&mut status.tried_url),
        };
        write_status(&self.dir, status)?;
        Ok(Download::Updated(accepted))
    }
}
