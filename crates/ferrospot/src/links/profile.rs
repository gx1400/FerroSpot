//! `BrandMeister`'s device profile for the DMR link control (#413, #509):
//! what the network has linked on each slot of this hotspot ([`Kind`]).
//! Read only, from `BrandMeister`'s public API (`[dmr] brandmeister_api` +
//! `/device/<id>/profile`, no key), fetched directly by the hotspot
//! (AGENTS.md: no vendor proxy). The device ID is the network's `id` (the
//! DMR ID plus the ESSID), else `station.dmr_id`.
//!
//! - Asked for by `GET /api/v1/links` and kept [`FRESH`] (5 minutes), or
//!   [`WATCHED`] (30 s) while a signed-in client has the DMR card open
//!   (`?watch=dmr`, #509); each fetch has [`TIMEOUT`] in all.
//! - A failure (offline, an error status, an answer that isn't a profile)
//!   shows nothing: no groups in the answer, a debug log line, and the next
//!   try after a back-off from [`FIRST_BACKOFF`] doubling up to
//!   [`MAX_BACKOFF`], or `Retry-After` when that is longer. After
//!   `x-ratelimit-remaining: 0` the watched refresh waits [`FRESH`] too.
//!   Never an error in the UI.
//! - Names come from the talkgroup host file (`groups.txt`,
//!   `talkgroups.rs`) when the hotspot has one.
//! - Changing statics (with an API key) is #352: [`Profile::editable`] is
//!   the hook it sets; nothing here writes.

use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::LazyLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ferrospot_config::model::{Config, DmrNetwork};
use ferrospot_config::source_url::HttpUrl;
use serde::Serialize;
use serde_json::Value;
use tokio::sync::Mutex;
use tokio::time::Instant;

use crate::dmrid::fetch::{self, Consumer, FetchError, Outcome, Timeouts};

/// How long a fetched profile is used before it is asked for again.
pub const FRESH: Duration = Duration::from_mins(5);
/// The same while a signed-in client watches the DMR card.
pub const WATCHED: Duration = Duration::from_secs(30);
/// Longest wait for one fetch, everything included.
pub const TIMEOUT: Duration = Duration::from_secs(4);
pub const FIRST_BACKOFF: Duration = Duration::from_secs(30);
pub const MAX_BACKOFF: Duration = Duration::from_mins(30);
/// Far above any device's profile (a few dozen bytes per group).
const MAX_BODY: u64 = 64 * 1024;
/// Most groups kept per device.
pub const MAX_GROUPS: usize = 128;

/// What a group is to the slot it's on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Kind {
    Static,
    Dynamic,
    Timed,
    AutoStatic,
    Blocked,
}

impl Kind {
    /// Each kind, its field in the profile and its key in each slot of
    /// `GET /api/v1/links`.
    pub const ALL: [(Self, &str, &str); 5] = [
        (Self::Static, "staticSubscriptions", "statics"),
        (Self::Dynamic, "dynamicSubscriptions", "dynamic"),
        (Self::Timed, "timedSubscriptions", "timed"),
        (Self::AutoStatic, "autoStatic", "auto_static"),
        (Self::Blocked, "blockedGroups", "blocked"),
    ];
}

/// One talkgroup in the profile.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub struct Group {
    #[serde(skip)]
    pub kind: Kind,
    /// 1 or 2; 0 a simplex hotspot's one slot; 3 both (blocked groups).
    #[serde(skip)]
    pub slot: u8,
    pub talkgroup: u32,
    /// From the host file, when known (filled in by [`read`]).
    pub name: Option<String>,
    /// `BrandMeister`'s expiry, Unix seconds, when it gives one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub until: Option<u64>,
}

impl Group {
    /// Whether the group is on `slot` of a hotspot that is `duplex` or not.
    pub fn on(&self, slot: u8, duplex: bool) -> bool {
        self.slot == slot || self.slot == 3 || (self.slot == 0 && !duplex)
    }
}

/// A device's profile, as `GET /api/v1/links` shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Profile {
    /// The network's name in the config (`BM`).
    pub network: String,
    /// When it was fetched, in seconds since 1970 (UTC).
    pub fetched_at: u64,
    /// Whether statics can be changed from here: always `false` until #352.
    pub editable: bool,
    pub groups: Vec<Group>,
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
    let id = network.login_id(config.station.dmr_id);
    let api = config.dmr.brandmeister_api.trim_end_matches('/');
    Some(format!("{api}/device/{id}/profile"))
}

/// A number, or a string holding one (`BrandMeister` sends both).
fn number(v: &Value) -> Option<u64> {
    v.as_u64().or_else(|| v.as_str()?.trim().parse().ok())
}

/// One entry of a list, if it is a talkgroup on slot 0 to 3 (an
/// auto-static has no slot: 0). Slot 3 (both slots) is taken from every
/// list on purpose: measured on blocked groups only, it means the same
/// wherever `BrandMeister` sends it.
fn entry(kind: Kind, e: &Value) -> Option<Group> {
    let talkgroup = u32::try_from(number(e.get("talkgroup")?)?)
        .ok()
        .filter(|tg| (1..=0x00FF_FFFF).contains(tg))?;
    let slot = match kind {
        Kind::AutoStatic => 0,
        _ => u8::try_from(number(e.get("slot")?)?)
            .ok()
            .filter(|s| *s <= 3)?,
    };
    let until = match kind {
        Kind::Dynamic | Kind::Blocked => e.get("timeout").and_then(number).filter(|t| *t > 0),
        _ => None,
    };
    Some(Group {
        kind,
        slot,
        talkgroup,
        name: None,
        until,
    })
}

/// The profile's groups, sorted, each once. **Measured** 2026-12-21:
/// numbers come as numbers or strings; a dynamic's `timeout` is its expiry
/// (Unix s); a timed group is listed once per day of its `SelfCare`
/// schedule; `autoStatic` is one object or `null`; a blocked group's slot 3
/// is taken as both slots (unverified), its `timeout` 0 as none. An answer
/// without the statics list isn't a profile; another list that isn't one
/// (`BrandMeister` sends `{}` for an empty one) counts as empty.
pub fn parse(body: &[u8]) -> Result<Vec<Group>, String> {
    let value: Value =
        serde_json::from_slice(body).map_err(|_| "the answer is not JSON".to_owned())?;
    if !value
        .get("staticSubscriptions")
        .is_some_and(Value::is_array)
    {
        return Err("the answer is not a device profile".to_owned());
    }
    let mut out: Vec<Group> = Kind::ALL
        .iter()
        .flat_map(|&(kind, field, _)| match &value[field] {
            Value::Array(list) => list.iter().filter_map(|e| entry(kind, e)).collect(),
            e @ Value::Object(_) => entry(kind, e).into_iter().collect(),
            _ => Vec::new(),
        })
        .collect();
    out.sort_unstable();
    out.dedup_by(|a, b| (a.kind, a.slot, a.talkgroup) == (b.kind, b.slot, b.talkgroup));
    out.truncate(MAX_GROUPS);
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

/// A fetched profile: when (monotonic and wall clock, Unix seconds) and what.
type Got = (Instant, u64, Vec<Group>);

/// One device's cache entry.
#[derive(Default)]
struct Entry {
    got: Option<Got>,
    failures: u32,
    retry_at: Option<Instant>,
    /// The last answer said no requests are left (`x-ratelimit-remaining:
    /// 0`): no watched refresh before [`FRESH`].
    limited: bool,
}

impl Entry {
    /// The cached profile, if it is younger than `max_age` at `now`.
    fn fresh(&self, now: Instant, max_age: Duration) -> Option<(u64, Vec<Group>)> {
        let max_age = if self.limited { FRESH } else { max_age };
        let (at, wall, list) = self.got.as_ref()?;
        (now.duration_since(*at) < max_age).then(|| (*wall, list.clone()))
    }

    /// Note a failure at `now`; returns how long until the next try.
    fn failed(&mut self, now: Instant, retry_after: Option<Duration>) -> Duration {
        self.failures = self.failures.saturating_add(1);
        let wait = backoff(self.failures).max(retry_after.unwrap_or_default());
        self.got = None;
        self.retry_at = Some(now + wait);
        wait
    }
}

/// Per device URL. Held across a fetch, so concurrent lists fetch once.
static CACHE: LazyLock<Mutex<HashMap<String, Entry>>> = LazyLock::new(Mutex::default);

/// Why a download failed, and the `Retry-After` the server sent.
type Failed = (String, Option<Duration>);

/// The profile and the `x-ratelimit-remaining` it came with.
async fn download(url: &str, callsign: &str) -> Result<(Vec<Group>, Option<u64>), Failed> {
    let url = HttpUrl::parse(url).map_err(|e| (e.to_owned(), None))?;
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
        addresses: fetch::AddressPolicy::Any,
    };
    let outcome = tokio::time::timeout(TIMEOUT, fetch::fetch(&request, || Ok(Collect::default())))
        .await
        .map_err(|_| ("timed out".to_owned(), None))?
        .map_err(|e| {
            let wait = match &e {
                FetchError::RateLimited { retry_after, .. } => *retry_after,
                _ => None,
            };
            (e.to_string(), wait)
        })?;
    match outcome {
        Outcome::Fetched(f) => Ok((parse(&f.value).map_err(|e| (e, None))?, f.rate_remaining)),
        // Never asked conditionally, so a 304 is a confused server.
        Outcome::NotModified => Err(("the server answered HTTP 304".to_owned(), None)),
    }
}

/// The profile for `url`: cached (younger than `max_age`), fetched, or
/// `None` (failed, or backing off).
async fn cached(url: &str, callsign: &str, max_age: Duration) -> Option<(u64, Vec<Group>)> {
    let mut cache = CACHE.lock().await;
    let entry = cache.entry(url.to_owned()).or_default();
    let now = Instant::now();
    if let Some(got) = entry.fresh(now, max_age) {
        return Some(got);
    }
    if entry.retry_at.is_some_and(|r| now < r) {
        return None;
    }
    match download(url, callsign).await {
        Ok((list, remaining)) => {
            let wall = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |d| d.as_secs());
            *entry = Entry {
                got: Some((Instant::now(), wall, list.clone())),
                limited: remaining == Some(0),
                ..Entry::default()
            };
            Some((wall, list))
        }
        Err((e, retry_after)) => {
            let wait = entry.failed(Instant::now(), retry_after);
            let msg = format!(
                "BrandMeister device profile from {url}: {e}; next try in {} s",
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
        .and_then(|b| crate::talkgroups::read_groups(&b))
        .map_or_else(BTreeMap::new, |g| g.into_iter().collect())
}

/// The profile of the first enabled `BrandMeister` network, or `None`
/// (none, or it couldn't be read). `max_age` is [`FRESH`] or [`WATCHED`].
pub async fn read(config: &Config, hostfiles: &Path, max_age: Duration) -> Option<Profile> {
    let (network, url) = config
        .dmr
        .networks
        .iter()
        .filter(|n| n.enabled)
        .find_map(|n| Some((n, device_url(config, n)?)))?;
    let (fetched_at, mut groups) = cached(&url, &config.station.callsign, max_age).await?;
    let names = names(hostfiles);
    for g in &mut groups {
        g.name = names.get(&g.talkgroup).cloned();
    }
    Some(Profile {
        network: network.name.clone(),
        fetched_at,
        editable: false,
        groups,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_device_is_the_login_the_network_uses() {
        let text = crate::apply::tests::EXAMPLE.replace("dmr_id = 1234567", "dmr_id = 3192577")
            + "\n[[dmr.networks]]\nname = \"BM\"\naddress = \"3102.master.brandmeister.network\"\n\
               password = \"pw\"\nessid = 3\n";
        let mut config = ferrospot_config::load_toml(&text).expect("valid");
        let url = |c: &Config| device_url(c, &c.dmr.networks[0]);
        let device = |id: &str| {
            Some(format!(
                "https://api.brandmeister.network/v2/device/{id}/profile"
            ))
        };
        // A suffix follows the station ID (#622); a stored `id` is used as is.
        assert_eq!(url(&config), device("319257703"));
        config.station.dmr_id = 1_234_567;
        assert_eq!(url(&config), device("123456703"));
        config.dmr.networks[0].essid = None;
        assert_eq!(url(&config), device("1234567"));
        config.dmr.networks[0].id = Some(319_257_703);
        assert_eq!(url(&config), device("319257703"));
    }

    #[test]
    fn one_fetch_per_thirty_seconds_while_watched() {
        // A fake clock: each time is `start` plus an offset.
        let start = Instant::now();
        let at = |s: u64| start + Duration::from_secs(s);
        let fetched = |limited| Entry {
            got: Some((start, 1, Vec::new())),
            limited,
            ..Entry::default()
        };
        let e = fetched(false);
        // Watched: used for 30 s, then due; not watched: 5 minutes.
        assert!(e.fresh(at(29), WATCHED).is_some());
        assert!(e.fresh(at(30), WATCHED).is_none());
        assert!(e.fresh(at(299), FRESH).is_some());
        assert!(e.fresh(at(300), FRESH).is_none());
        // No requests left: the watched refresh waits the 5 minutes too.
        let e = fetched(true);
        assert!(e.fresh(at(299), WATCHED).is_some());
        assert!(e.fresh(at(300), WATCHED).is_none());
    }

    #[test]
    fn retry_after_can_make_the_back_off_longer_never_shorter() {
        let start = Instant::now();
        let mut e = Entry {
            got: Some((start, 1, Vec::new())),
            ..Entry::default()
        };
        assert_eq!(e.failed(start, None), FIRST_BACKOFF);
        // What was cached is dropped: unknown, not empty.
        assert!(e.fresh(start, WATCHED).is_none());
        assert_eq!(e.retry_at, Some(start + FIRST_BACKOFF));
        // A 429 with `Retry-After: 600` beats the minute of back-off ...
        let ten = Duration::from_mins(10);
        assert_eq!(e.failed(start, Some(ten)), ten);
        assert_eq!(e.retry_at, Some(start + ten));
        // ... and a short one doesn't cut the next two minutes short.
        let one = Duration::from_secs(1);
        assert_eq!(e.failed(start, Some(one)), Duration::from_mins(2));
    }
}
