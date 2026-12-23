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
//! The key check that uses it, and `GET /api/v1/links`' report of it, are
//! part 2 of #508. Nothing here changes what transmits: the actions besides
//! `getRepeater` are for #511.

use std::time::Duration;

use ferrospot_config::model::Config;
use ferrospot_config::source_url::HttpUrl;
use hyper::Method;

use crate::dmrid::fetch::{self, Call, FetchError, Timeouts};

#[cfg(test)]
mod tests;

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
