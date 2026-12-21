//! `BrandMeister` static talkgroups for the DMR link control (#413): which
//! talkgroups the network keeps on each slot of this hotspot whatever the
//! radio does. Read only, from `BrandMeister`'s public API
//! (`[dmr] brandmeister_api` + `/device/<id>/talkgroup`, no key), fetched
//! directly by the hotspot (AGENTS.md: no vendor proxy). The device ID is
//! the network's `id` (the DMR ID plus the ESSID), else `station.dmr_id`.
//!
//! - Asked for by `GET /api/v1/links` and kept [`FRESH`] (5 minutes); each
//!   fetch has [`TIMEOUT`] in all, so the list never waits longer.
//! - A failure (offline, an error status, an answer that isn't the list)
//!   shows nothing: no statics in the answer, a debug log line, and the next
//!   try after a back-off from [`FIRST_BACKOFF`] doubling up to
//!   [`MAX_BACKOFF`]. Never an error in the UI: the slot then just says the
//!   radio picks its talkgroup.
//! - Names come from the talkgroup host file (`groups.txt`,
//!   `talkgroups.rs`) when the hotspot has one.
//! - Changing statics (with an API key) is #352: [`Statics::editable`] is
//!   the hook it sets; nothing here writes.

use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::LazyLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ferrospot_config::model::{Config, DmrNetwork};
use ferrospot_config::source_url::HttpUrl;
use serde::Serialize;
use tokio::sync::Mutex;
use tokio::time::Instant;

use crate::dmrid::fetch::{self, Consumer, Outcome, Timeouts};

/// How long a fetched list is used before it is asked for again.
pub const FRESH: Duration = Duration::from_mins(5);
/// Longest wait for one fetch, everything included.
pub const TIMEOUT: Duration = Duration::from_secs(4);
pub const FIRST_BACKOFF: Duration = Duration::from_secs(30);
pub const MAX_BACKOFF: Duration = Duration::from_mins(30);
/// Far above any device's list (a few dozen bytes per talkgroup).
const MAX_BODY: u64 = 64 * 1024;
/// Most statics kept per device.
const MAX_STATICS: usize = 64;

/// One static talkgroup.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Static {
    /// 1 or 2; 0 is `BrandMeister`'s simplex hotspot (no slot).
    pub slot: u8,
    pub talkgroup: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// A device's statics, as `GET /api/v1/links` shows them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Statics {
    /// The network's name in the config (`BM`).
    pub network: String,
    /// Where they come from: `brandmeister_api`.
    pub source: &'static str,
    /// When they were fetched, in seconds since 1970 (UTC).
    pub fetched_at: u64,
    /// Whether they can be changed from here: always `false` until #352.
    pub editable: bool,
    pub talkgroups: Vec<Static>,
}

/// The back-off after `failures` failures in a row.
pub fn backoff(failures: u32) -> Duration {
    FIRST_BACKOFF
        .saturating_mul(1 << failures.saturating_sub(1).min(16))
        .min(MAX_BACKOFF)
}

/// The device URL for `network`, or `None` if it isn't `BrandMeister`.
pub fn device_url(config: &Config, network: &DmrNetwork) -> Option<String> {
    if !network.is_brandmeister() {
        return None;
    }
    let id = network.id.unwrap_or(config.station.dmr_id);
    let api = config.dmr.brandmeister_api.trim_end_matches('/');
    Some(format!("{api}/device/{id}/talkgroup"))
}

/// `[{"talkgroup": "313136", "slot": "2", …}]`, numbers or strings; entries
/// that aren't a talkgroup on slot 0, 1 or 2 are skipped.
pub fn parse(body: &[u8]) -> Result<Vec<(u8, u32)>, String> {
    let value: serde_json::Value =
        serde_json::from_slice(body).map_err(|_| "the answer is not JSON".to_owned())?;
    let list = value
        .as_array()
        .ok_or_else(|| "the answer is not a list of talkgroups".to_owned())?;
    let number = |v: &serde_json::Value| -> Option<u64> {
        v.as_u64().or_else(|| v.as_str()?.trim().parse().ok())
    };
    let mut out: Vec<(u8, u32)> = list
        .iter()
        .filter_map(|e| {
            let tg = u32::try_from(number(e.get("talkgroup")?)?)
                .ok()
                .filter(|tg| (1..=0x00FF_FFFF).contains(tg))?;
            let slot = u8::try_from(number(e.get("slot")?)?)
                .ok()
                .filter(|s| *s <= 2)?;
            Some((slot, tg))
        })
        .collect();
    out.sort_unstable();
    out.dedup();
    out.truncate(MAX_STATICS);
    Ok(out)
}

#[derive(Default)]
struct Collect(Vec<u8>);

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

/// A fetched list: when (monotonic and wall clock, Unix seconds) and what.
type Got = (Instant, u64, Vec<(u8, u32)>);

/// One device's cache entry.
#[derive(Default)]
struct Entry {
    got: Option<Got>,
    failures: u32,
    retry_at: Option<Instant>,
}

/// Per device URL. Held across a fetch, so concurrent lists fetch once.
static CACHE: LazyLock<Mutex<HashMap<String, Entry>>> = LazyLock::new(Mutex::default);

async fn download(url: &str, callsign: &str) -> Result<Vec<(u8, u32)>, String> {
    let url = HttpUrl::parse(url).map_err(str::to_owned)?;
    let request = fetch::Request {
        url,
        user_agent: format!(
            "FerroSpot/{} (+https://github.com/gx1400/FerroSpot; {callsign})",
            env!("CARGO_PKG_VERSION")
        ),
        accept: "application/json",
        etag: None,
        last_modified: None,
        ca_file: None,
        // The whole fetch is held to `TIMEOUT` below; these only bound
        // each step.
        timeouts: Timeouts {
            connect: TIMEOUT * 2,
            response: TIMEOUT * 2,
            idle: TIMEOUT * 2,
            body: TIMEOUT * 2,
        },
        max_body: MAX_BODY,
    };
    let outcome = tokio::time::timeout(TIMEOUT, fetch::fetch(&request, || Ok(Collect::default())))
        .await
        .map_err(|_| "timed out".to_owned())?
        .map_err(|e| e.to_string())?;
    match outcome {
        Outcome::Fetched(f) => parse(&f.value),
        // Never asked conditionally, so a 304 is a confused server.
        Outcome::NotModified => Err("the server answered HTTP 304".to_owned()),
    }
}

/// The list for `url`: cached, fetched, or `None` (failed, or backing off).
async fn cached(url: &str, callsign: &str) -> Option<(u64, Vec<(u8, u32)>)> {
    let mut cache = CACHE.lock().await;
    let entry = cache.entry(url.to_owned()).or_default();
    let now = Instant::now();
    if let Some((at, wall, list)) = &entry.got
        && now.duration_since(*at) < FRESH
    {
        return Some((*wall, list.clone()));
    }
    if entry.retry_at.is_some_and(|r| now < r) {
        return None;
    }
    match download(url, callsign).await {
        Ok(list) => {
            let wall = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |d| d.as_secs());
            *entry = Entry {
                got: Some((Instant::now(), wall, list.clone())),
                ..Entry::default()
            };
            Some((wall, list))
        }
        Err(e) => {
            entry.failures = entry.failures.saturating_add(1);
            let wait = backoff(entry.failures);
            entry.got = None;
            entry.retry_at = Some(Instant::now() + wait);
            let msg = format!(
                "BrandMeister static talkgroups from {url}: {e}; next try in {} s",
                wait.as_secs()
            );
            tracing::debug!("{msg}");
            None
        }
    }
}

/// Talkgroup names from the host file, if the hotspot has it.
fn names(hostfiles: &Path) -> BTreeMap<u32, String> {
    std::fs::read(hostfiles.join(crate::talkgroups::GROUPS_FILE))
        .ok()
        .and_then(|b| crate::talkgroups::parse(&b).ok())
        .map_or_else(BTreeMap::new, |g| g.into_iter().collect())
}

/// The statics of the first enabled `BrandMeister` network, or `None`
/// (none, or they couldn't be read).
pub async fn read(config: &Config, hostfiles: &Path) -> Option<Statics> {
    let (network, url) = config
        .dmr
        .networks
        .iter()
        .filter(|n| n.enabled)
        .find_map(|n| Some((n, device_url(config, n)?)))?;
    let (fetched_at, list) = cached(&url, &config.station.callsign).await?;
    let names = names(hostfiles);
    Some(Statics {
        network: network.name.clone(),
        source: "brandmeister_api",
        fetched_at,
        editable: false,
        talkgroups: list
            .into_iter()
            .map(|(slot, talkgroup)| Static {
                slot,
                talkgroup,
                name: names.get(&talkgroup).cloned(),
            })
            .collect(),
    })
}
