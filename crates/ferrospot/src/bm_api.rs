//! `BrandMeister`'s keyed API (#508, decision 116). The API key is a
//! write-only secret of the `BrandMeister` network (`api_key`); it reaches
//! the whole `SelfCare` account, so it is only ever sent:
//!
//! - to `[dmr] brandmeister_api`, over HTTPS (or to this machine), never
//!   through a redirect;
//! - for this hotspot's own device: the network's login ID;
//! - for an [`Action`]: nothing else can be built, so `removeContext` and
//!   `devicepassword` can't be called.
//!
//! The key check ([`run`]) asks `getRepeater` whenever its [`Settings`]
//! change (the network's name or key, the device, the API URL or the
//! callsign; or DMR or the network is turned on), at most once per
//! [`MIN_GAP`], then every [`RECHECK`], and keeps the answer for
//! `GET /api/v1/links` ([`Report`]). An answer about settings that are no
//! longer current is withdrawn, never shown. Part A changes nothing on air:
//! the other actions are for #511.

use std::future::Future;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ferrospot_config::model::Config;
use ferrospot_config::source_url::HttpUrl;
use hyper::Method;
use serde::Serialize;
use tokio::sync::watch;

use crate::dmrid::fetch::{self, Call, FetchError, Timeouts};

#[cfg(test)]
mod tests;

/// How often a key that got an answer is checked again.
pub const RECHECK: Duration = Duration::from_hours(6);
/// How soon a check without an answer (offline at boot, a timeout, a 5xx,
/// a 429, a redirect) is tried again.
pub const RETRY: Duration = Duration::from_mins(10);
/// Fewest seconds between two checks: saves in a row are checked once,
/// with the last key, so the check can't be used to try keys quickly.
pub const MIN_GAP: Duration = Duration::from_mins(1);
/// Longest wait for one call, everything included.
pub const TIMEOUT: Duration = Duration::from_secs(10);

/// A slot of the device: 0 on a simplex hotspot.
#[cfg_attr(
    not(test),
    expect(dead_code, reason = "the talkgroup controls (#511) use it")
)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Slot {
    Simplex = 0,
    One = 1,
    Two = 2,
}

/// Every keyed call the hotspot may make (decision 116).
#[cfg_attr(
    not(test),
    expect(dead_code, reason = "the talkgroup controls (#511) use the rest")
)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    /// Read the device: the key check.
    GetRepeater,
    AddStatic {
        slot: Slot,
        group: u32,
    },
    RemoveStatic {
        slot: Slot,
        group: u32,
    },
    DropDynamicGroups(Slot),
    DropCallRoute(Slot),
}

impl Action {
    /// Method, path after `/device/<id>/`, and JSON body.
    fn request(self) -> (Method, String, Option<String>) {
        match self {
            Self::GetRepeater => (Method::GET, "action/getRepeater".into(), None),
            Self::AddStatic { slot, group } => (
                Method::POST,
                "talkgroup".into(),
                Some(serde_json::json!({ "slot": slot as u8, "group": group }).to_string()),
            ),
            Self::RemoveStatic { slot, group } => (
                Method::DELETE,
                format!("talkgroup/{}/{group}", slot as u8),
                None,
            ),
            Self::DropDynamicGroups(slot) => (
                Method::GET,
                format!("action/dropDynamicGroups/{}", slot as u8),
                None,
            ),
            Self::DropCallRoute(slot) => (
                Method::GET,
                format!("action/dropCallRoute/{}", slot as u8),
                None,
            ),
        }
    }
}

/// What the keyed calls need, from the applied config: the first enabled
/// `BrandMeister` network while DMR is on.
#[derive(Clone, PartialEq, Eq)]
pub struct Settings {
    pub network: String,
    pub api: String,
    /// The network's login ID (`id`, else DMR ID plus `essid`).
    pub device: u32,
    pub key: Option<String>,
    pub callsign: String,
}

impl std::fmt::Debug for Settings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Settings")
            .field("network", &self.network)
            .field("api", &self.api)
            .field("device", &self.device)
            .field("key", &self.key.as_ref().map(|_| "<redacted>"))
            .finish_non_exhaustive()
    }
}

impl Settings {
    /// `None` while DMR is off or has no enabled `BrandMeister` network.
    pub fn from_config(config: &Config) -> Option<Self> {
        let net = config
            .dmr
            .networks
            .iter()
            .find(|n| n.enabled && n.is_brandmeister())
            .filter(|_| config.dmr.enabled)?;
        Some(Self {
            network: net.name.clone(),
            api: config.dmr.brandmeister_api.clone(),
            device: net.login_id(config.station.dmr_id),
            key: net.api_key.clone(),
            callsign: config.station.callsign.clone(),
        })
    }
}

/// Why a keyed call wasn't made or got no answer. Never holds the key.
#[derive(Debug, thiserror::Error)]
pub enum CallError {
    #[error("there is no API key")]
    NoKey,
    #[error("only this hotspot's own device can be changed")]
    OtherDevice,
    #[error("{0}")]
    Fetch(#[from] FetchError),
}

/// Make `action` for `device`, which must be `s.device`; the HTTP status.
/// Every refusal comes before anything is sent.
pub async fn call(
    s: &Settings,
    device: u32,
    action: Action,
    timeout: Duration,
) -> Result<u16, CallError> {
    let key = s.key.as_deref().ok_or(CallError::NoKey)?;
    if device != s.device {
        return Err(CallError::OtherDevice);
    }
    let (method, path, json) = action.request();
    let api = s.api.trim_end_matches('/');
    let url = HttpUrl::parse(&format!("{api}/device/{device}/{path}"))
        .map_err(|e| FetchError::Network(e.into()))?;
    // `fetch::call` refuses plain HTTP beyond this machine before connecting.
    let request = fetch::Request {
        url,
        user_agent: format!(
            "FerroSpot/{} (+https://github.com/gx1400/FerroSpot; {})",
            env!("CARGO_PKG_VERSION"),
            s.callsign
        ),
        accept: "application/json",
        etag: None,
        last_modified: None,
        ca_file: None,
        // `timeout` below holds the whole call; these only bound each step.
        timeouts: Timeouts {
            connect: timeout * 2,
            response: timeout * 2,
            idle: timeout * 2,
            body: timeout * 2,
        },
        max_body: 0,
        addresses: fetch::AddressPolicy::Any,
    };
    let call = Call {
        method,
        bearer: key,
        json,
    };
    tokio::time::timeout(timeout, fetch::call(&request, &call))
        .await
        .map_err(|_| FetchError::Timeout)?
        .map_err(CallError::from)
}

/// The key check's answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum KeyStatus {
    NotSet,
    /// `getRepeater` answered 200.
    Valid,
    /// 401 or 403: the key is wrong, revoked or not for this device.
    Refused,
    /// No answer about the key: offline, a timeout, or any other status
    /// (5xx, 429, a redirect, another 4xx). Tried again after [`RETRY`],
    /// or after [`RECHECK`] for a 4xx other than 429: a definite answer,
    /// such as 404 for a device `BrandMeister` doesn't know.
    Unreachable,
}

/// Check `s`'s key with `getRepeater`: its status, and when to check again.
pub async fn check(s: &Settings, timeout: Duration) -> (KeyStatus, Duration) {
    let (status, again) = match call(s, s.device, Action::GetRepeater, timeout).await {
        Ok(200) => (KeyStatus::Valid, RECHECK),
        Ok(401 | 403) => (KeyStatus::Refused, RECHECK),
        Ok(code) => {
            tracing::debug!(code, "BrandMeister API key check: no answer about the key");
            // Asking again soon won't change a definite 4xx (404: no such
            // device); a 429, a 5xx or a redirect might pass.
            let definite = (400..500).contains(&code) && code != 429;
            let again = if definite { RECHECK } else { RETRY };
            (KeyStatus::Unreachable, again)
        }
        Err(e) => {
            tracing::debug!(error = %e, "BrandMeister API key check failed");
            (KeyStatus::Unreachable, RETRY)
        }
    };
    tracing::info!(network = %s.network, ?status, "BrandMeister API key checked");
    (status, again)
}

/// The last check, as `GET /api/v1/links` shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Report {
    pub network: String,
    pub status: KeyStatus,
    /// Unix seconds; `None` without a key.
    pub checked_at: Option<u64>,
}

/// The key check's input and output.
#[derive(Debug)]
pub struct KeyCheck {
    pub settings: watch::Sender<Option<Settings>>,
    pub report: watch::Sender<Option<Report>>,
}

impl KeyCheck {
    pub fn new(settings: Option<Settings>) -> Self {
        Self {
            settings: watch::Sender::new(settings),
            report: watch::Sender::new(None),
        }
    }
}

/// Start the key check for the server's lifetime.
pub fn start(state: &crate::app::State) {
    let keys = &state.bm_key;
    tokio::spawn(run(
        keys.settings.subscribe(),
        keys.report.clone(),
        |s| async move { check(&s, TIMEOUT).await },
    ));
}

/// Check with `probe` (a status and when to check again) whenever the
/// settings change and when the last check is due again, at most once per
/// [`MIN_GAP`], into `out`; sleeps in between. A report stays in `out`
/// only while its settings are the current ones: a change withdraws it
/// (`None`) until the new settings' report. Ends when the settings' sender
/// goes.
pub async fn run<F, Fut>(
    mut settings: watch::Receiver<Option<Settings>>,
    out: watch::Sender<Option<Report>>,
    probe: F,
) where
    F: Fn(Settings) -> Fut,
    Fut: Future<Output = (KeyStatus, Duration)>,
{
    // `None` without waking anyone when there is nothing to withdraw.
    let withdraw = || out.send_if_modified(|r| r.take().is_some());
    let mut last: Option<tokio::time::Instant> = None;
    loop {
        let mut current = settings.borrow_and_update().clone();
        if let Some(at) = last.filter(|_| current.as_ref().is_some_and(|s| s.key.is_some())) {
            // Saves during the wait are taken together: the latest counts.
            tokio::time::sleep_until(at + MIN_GAP).await;
            current.clone_from(&settings.borrow_and_update());
        }
        let mut again = None;
        let report = match current {
            None => None,
            Some(s) if s.key.is_none() => Some(Report {
                network: s.network,
                status: KeyStatus::NotSet,
                checked_at: None,
            }),
            Some(s) => {
                last = Some(tokio::time::Instant::now());
                let (status, wait) = probe(s.clone()).await;
                if settings.has_changed().unwrap_or(false) {
                    // Changed while asking: the answer is about settings
                    // that are gone. The latest are checked after the gap.
                    withdraw();
                    continue;
                }
                again = Some(wait);
                let now = SystemTime::now().duration_since(UNIX_EPOCH);
                Some(Report {
                    network: s.network,
                    status,
                    checked_at: Some(now.map_or(0, |d| d.as_secs())),
                })
            }
        };
        out.send_replace(report);
        let due = async {
            match again {
                Some(wait) => tokio::time::sleep(wait).await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            changed = settings.changed() => {
                if changed.is_err() {
                    return;
                }
                // The report is about the settings before this change.
                withdraw();
            }
            () = due => {}
        }
    }
}
