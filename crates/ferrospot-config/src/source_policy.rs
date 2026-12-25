//! Which addresses a download source the operator set may be at (#741,
//! `docs/hostfiles.md`, *A source of your own*).
//!
//! Each source has an `allow_local` key next to its `url`. A config from
//! before the key existed has none, and its sources keep going to any
//! address, as they did (NFR-12); [`notices`] says so in the log. With the
//! key, a source other than the default is held to public addresses
//! (`false`) or to those plus the operator's own network (`true`), by
//! [`validate`] for an address written in the URL and by the downloader for
//! what a name resolves or redirects to.
//!
//! The reflector lists' source (`[hostfiles.reflectors]`) became a setting
//! together with its key, so it has no "before": without the key it is held
//! to public addresses.

use std::net::IpAddr;

use crate::model::{
    Config, DEFAULT_DMR_IDS_URL, DEFAULT_REFLECTORS_URL, DEFAULT_TALKGROUPS_URL, DmrIds,
    Reflectors, Talkgroups,
};
use crate::outbound::{NonPublic, non_public};
use crate::source_url::HttpUrl;
use crate::validate::ValidationError;

/// Where a source's download may go.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reach {
    /// Any address: the default source, and a source without the key.
    Any,
    /// Public addresses only.
    PublicOnly,
    /// Public addresses and the operator's own network
    /// ([`NonPublic::own_network`]).
    OwnNetwork,
}

impl Reach {
    const fn of(source: &Source<'_>) -> Self {
        match source.allow_local {
            Some(true) if source.own => Self::OwnNetwork,
            Some(false) if source.own => Self::PublicOnly,
            _ => Self::Any,
        }
    }

    /// Where the DMR ID database's download may go.
    #[must_use]
    pub fn of_dmr_ids(dmr_ids: &DmrIds) -> Self {
        Self::of(&Source::dmr_ids(dmr_ids))
    }

    /// Where the talkgroup names' download may go.
    #[must_use]
    pub fn of_talkgroups(talkgroups: &Talkgroups) -> Self {
        Self::of(&Source::talkgroups(talkgroups))
    }

    /// Where the reflector lists' download may go: never [`Self::Any`] for
    /// a source of the operator's own.
    #[must_use]
    pub fn of_reflectors(reflectors: &Reflectors) -> Self {
        Self::of(&Source::reflectors(reflectors))
    }
}

/// One source in `[hostfiles]`.
struct Source<'a> {
    /// The config table, such as `hostfiles.dmr_ids`.
    table: &'static str,
    enabled: bool,
    url: &'a str,
    /// The operator's own source: `url` isn't the default.
    own: bool,
    allow_local: Option<bool>,
}

impl<'a> Source<'a> {
    fn dmr_ids(s: &'a DmrIds) -> Self {
        Self {
            table: "hostfiles.dmr_ids",
            enabled: s.enabled,
            url: &s.url,
            own: s.url != DEFAULT_DMR_IDS_URL,
            allow_local: s.allow_local,
        }
    }

    fn talkgroups(s: &'a Talkgroups) -> Self {
        Self {
            table: "hostfiles.talkgroups",
            enabled: s.enabled,
            url: &s.url,
            own: s.url != DEFAULT_TALKGROUPS_URL,
            allow_local: s.allow_local,
        }
    }

    /// The reflector lists' table is as new as the key, so no config is
    /// from before it: the key left out is `false`.
    fn reflectors(s: &'a Reflectors) -> Self {
        Self {
            table: "hostfiles.reflectors",
            enabled: s.enabled,
            url: &s.url,
            own: s.url != DEFAULT_REFLECTORS_URL,
            allow_local: Some(s.allow_local),
        }
    }

    fn all(config: &'a Config) -> [Self; 3] {
        [
            Self::dmr_ids(&config.hostfiles.dmr_ids),
            Self::talkgroups(&config.hostfiles.talkgroups),
            Self::reflectors(&config.hostfiles.reflectors),
        ]
    }
}

/// What the address written in `url` is, when it's written there and isn't
/// public: an IP address, or `localhost`. Any other name is judged by what
/// it resolves to, at the download.
fn written_address(url: &HttpUrl) -> Option<NonPublic> {
    let host = url.host.trim_end_matches('.').to_ascii_lowercase();
    if host == "localhost" || host.ends_with(".localhost") {
        return Some(NonPublic::Loopback);
    }
    host.parse::<IpAddr>().ok().and_then(non_public)
}

/// The checks on a source that has the `allow_local` key: its URL may not
/// name an address the download would be refused at.
pub(crate) fn validate(config: &Config, errors: &mut Vec<ValidationError>) {
    for source in Source::all(config) {
        let Some(allow_local) = source.allow_local else {
            continue;
        };
        // A URL that doesn't parse is reported by `validate_urls`.
        let Some(class) = HttpUrl::parse(source.url)
            .ok()
            .as_ref()
            .and_then(written_address)
        else {
            continue;
        };
        let what = class.describe();
        let message = if !class.own_network() {
            format!("is {what}, which can't be a download source")
        } else if allow_local {
            continue;
        } else {
            format!(
                "is {what}; to download from a mirror on your own network, set \
                 allow_local = true in [{}]",
                source.table
            )
        };
        errors.push(ValidationError::new(
            &format!("{}.url", source.table),
            message,
        ));
    }
}

/// What to say in the log about the sources in use: one that isn't held to
/// public addresses because its `allow_local` key is missing, and one that
/// is downloaded without encryption. Neither stops the config from loading
/// or applying.
#[must_use]
pub fn notices(config: &Config) -> Vec<ValidationError> {
    let mut notices = Vec::new();
    for source in Source::all(config) {
        if !source.enabled || !source.own {
            continue;
        }
        let table = source.table;
        if source.allow_local.is_none() {
            notices.push(ValidationError::new(
                &format!("{table}.allow_local"),
                format!(
                    "isn't set, so this source of your own may be at any address, also one on \
                     your own network, as before this setting existed. Set allow_local = false \
                     in [{table}] to hold it to public addresses, or allow_local = true for a \
                     mirror on your own network."
                ),
            ));
        }
        if HttpUrl::parse(source.url).is_ok_and(|url| !url.tls) {
            notices.push(ValidationError::new(
                &format!("{table}.url"),
                "is not encrypted (http://): anyone between the hotspot and this source can \
                 change what is downloaded. Use https:// if the source offers it.",
            ));
        }
    }
    notices
}

#[cfg(test)]
mod tests;
