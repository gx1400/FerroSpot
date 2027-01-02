//! The DMR ID rules (#490, decision 97): the station's own ID, which
//! MMDVM-Host sends on air (`[General] Id`), and each network's login ID
//! (`[DMR Network N] Id`, decision 39's ESSID).
//!
//! [`crate::validate`] refuses what never loaded: a station ID past the 24
//! bits DMR sends (so any 9-digit one), and a login ID past 9 digits. The
//! rest is stricter than older images were, so a config on disk keeps
//! loading with it (NFR-12): [`refused`] is checked only for a config being
//! applied, and only for a value that differs from the stored one. A value
//! kept from the stored config is a warning, never rewritten.
//!
//! A station ID that is a `BrandMeister` login ID (a `Pi-Star` habit) gets a
//! [`Fix`] proposed, made only when the user confirms it ([`with_fix`]): the
//! DMR ID goes in once, and the network gets only the suffix (`essid`,
//! decision 112).

use std::ops::RangeInclusive;

use serde::Serialize;
use toml_edit::{DocumentMut, Item, TableLike, Value};

use crate::model::{Config, DmrNetwork};
use crate::validate::ValidationError;

/// The station ID: a 6-digit repeater ID or a 7-digit radio ID. A TOML or
/// JSON integer has no leading zeros, so the digits are its size.
const STATION_IDS: RangeInclusive<u32> = 100_000..=9_999_999;

/// 9 digits: a 7-digit radio ID and a 2-digit suffix, the form a `BrandMeister`
/// hotspot logs in with.
const SUFFIXED_IDS: RangeInclusive<u32> = 100_000_000..=999_999_999;

/// The largest login ID: 9 digits. `DMRGateway` reads `Id` with `atoi`
/// into an `int` (`Conf.cpp`) and sends it as 4 bytes (`DMRNetwork.cpp`),
/// so a value past `i32::MAX` would be undefined there; 9 digits fit.
pub(crate) const LOGIN_ID_MAX: u32 = *SUFFIXED_IDS.end();

/// The 7-digit radio ID in `id`, if `id` is one plus a suffix from 01 to 99.
const fn split(id: u32) -> Option<u32> {
    if id >= *SUFFIXED_IDS.start() && id <= LOGIN_ID_MAX && !id.is_multiple_of(100) {
        Some(id / 100)
    } else {
        None
    }
}

/// The hotspot suffix (`essid`) in `id`, if `id` is `station` plus a suffix
/// from 01 to 99: the login ID decision 112 enters as the station ID and a
/// suffix, not as an `id`.
pub(crate) fn suffix_on(id: u32, station: u32) -> Option<u8> {
    if split(id) == Some(station) {
        u8::try_from(id % 100).ok()
    } else {
        None
    }
}

/// What is wrong with `id` as the station's DMR ID, if anything. Names the
/// value, so a restored or imported one says what it was.
pub(crate) fn station_id_problem(id: u32) -> Option<String> {
    if STATION_IDS.contains(&id) {
        return None;
    }
    if let Some(base) = split(id) {
        let essid = id % 100;
        return Some(login_id_as_station(
            id,
            &format!(
                "Put {base} here, and the suffix {essid:02} on your BrandMeister network \
                 (`essid = {essid}` under [[dmr.networks]])"
            ),
        ));
    }
    let digits = id.checked_ilog10().unwrap_or(0) + 1;
    let why = if SUFFIXED_IDS.contains(&id) {
        "ends in 00, and a login suffix is 01 to 99".to_owned()
    } else {
        format!("has {digits} digit{}", if digits == 1 { "" } else { "s" })
    };
    Some(format!(
        "must be your 7-digit DMR ID from RadioID.net, or a 6-digit repeater ID: {id} {why}"
    ))
}

/// The message for a station ID `id` that is a radio ID plus a suffix,
/// ending with `what_to_do`.
fn login_id_as_station(id: u32, what_to_do: &str) -> String {
    format!(
        "must be your 7-digit DMR ID, not a hotspot login ID: {id} is your DMR ID plus a \
         2-digit suffix. {what_to_do}"
    )
}

/// [`station_id_problem`] for `config`'s station ID. When it is a radio ID
/// plus a suffix, the message goes by the `BrandMeister` networks `config`
/// has ([`on_the_networks`]).
pub(crate) fn station_problem(config: &Config) -> Option<String> {
    let old = config.station.dmr_id;
    let message = station_id_problem(old)?;
    let named = split(old).and_then(|base| {
        let then = on_the_networks(config)?;
        Some(login_id_as_station(old, &format!("Put {base} here{then}")))
    });
    Some(named.unwrap_or(message))
}

/// Where the suffix of `config`'s station ID goes, by network name. An
/// `essid` beside an `id` is refused ([`essid_problem`]), so a network with
/// another login ID is only named with it. `None` when "your `BrandMeister`
/// network" is clear: there is one without a login ID, or none yet.
fn on_the_networks(config: &Config) -> Option<String> {
    let old = config.station.dmr_id;
    let suffix = old % 100;
    let networks = &config.dmr.networks;
    let all: Vec<&DmrNetwork> = networks.iter().filter(|n| n.is_brandmeister()).collect();
    let takers: Vec<&DmrNetwork> = networks.iter().filter(|n| takes_suffix(n, old)).collect();
    if let [net] = takers[..]
        && let Some(essid) = net.essid.filter(|&e| u32::from(e) != suffix)
    {
        return Some(format!(
            ". Its suffix {suffix:02} isn't the suffix {essid:02} your BrandMeister network \
             \"{}\" has (`essid = {essid}`): set `essid` to the one you log in with",
            net.name
        ));
    }
    if all.is_empty() || (all.len() == 1 && takers.iter().any(|n| n.id.is_none())) {
        return None;
    }
    if takers.is_empty() {
        let own: Vec<String> = all
            .iter()
            .filter_map(|n| Some(format!("\"{}\" has `id = {}`", n.name, n.id?)))
            .collect();
        return Some(format!(
            ", and check the login ID your hotspot has for BrandMeister: {}",
            own.join(", ")
        ));
    }
    let names: Vec<String> = takers.iter().map(|n| format!("\"{}\"", n.name)).collect();
    Some(format!(
        ", and the suffix {suffix:02} on the BrandMeister network {} (`essid = {suffix}`, in \
         place of any `id`)",
        names.join(" or ")
    ))
}

/// What is wrong with `net`'s login ID for a station whose ID is `station`,
/// if anything. Only `BrandMeister` has rules of its own: the station ID, or
/// a 7-digit radio ID plus a suffix from 01 to 99. Other networks (TGIF,
/// `FreeDMR`, DMR+) take any ID up to [`LOGIN_ID_MAX`], which
/// [`crate::validate`] checks.
pub(crate) fn login_id_problem(net: &DmrNetwork, station: u32) -> Option<&'static str> {
    let id = net.id?;
    if !net.is_brandmeister() || id == station || split(id).is_some() || id > LOGIN_ID_MAX {
        return None;
    }
    Some(if SUFFIXED_IDS.contains(&id) {
        "must end in a suffix from 01 to 99: BrandMeister doesn't accept 00"
    } else if (10_000_000..=99_999_999).contains(&id) {
        "must be the station's DMR ID, or a 7-digit DMR ID plus a suffix from 01 to 99: \
         BrandMeister takes no suffix on a 6-digit repeater ID"
    } else {
        "must be the station's DMR ID, or a 7-digit DMR ID plus a suffix from 01 to 99 \
         (for example 123456701)"
    })
}

/// 7 digits: the radio IDs that take a hotspot suffix (`essid`).
const RADIO_IDS: RangeInclusive<u32> = 1_000_000..=9_999_999;

/// What is wrong with `net`'s hotspot suffix (`essid`, #622) for a station
/// whose ID is `station`, if anything. `essid` is newer than every config on
/// disk, so [`crate::validate`] refuses these outright: none of them loaded
/// before. `BrandMeister`, TGIF and `FreeDMR` all build a login from a 7-digit
/// ID and 01 to 99, and none puts a suffix on a 6-digit repeater ID.
pub(crate) fn essid_problem(net: &DmrNetwork, station: u32) -> Option<String> {
    let essid = net.essid?;
    if net.id.is_some() {
        return Some(
            "can't be set together with `id`: `id` is the whole login ID, and `essid` builds \
             one from station.dmr_id. Keep one of them"
                .to_owned(),
        );
    }
    if !(1..=99).contains(&essid) {
        return Some(format!(
            "must be a hotspot suffix from 1 to 99 (01 to 99): {essid} isn't one"
        ));
    }
    if RADIO_IDS.contains(&station) {
        return None;
    }
    Some(if STATION_IDS.contains(&station) {
        "needs a 7-digit station.dmr_id: a 6-digit repeater ID takes no suffix. Remove \
         `essid`, or put the whole login in `id`"
            .to_owned()
    } else {
        format!("needs a 7-digit station.dmr_id to add the suffix to, and {station} isn't one")
    })
}

/// Every value that breaks these rules; `None` for the station ID, the
/// network's index for a login ID. A login ID is checked only while DMR is
/// on, like the network's other IDs (#356).
fn problems(config: &Config) -> Vec<(ValidationError, Option<usize>)> {
    let station = config.station.dmr_id;
    let mut out = Vec::new();
    if let Some(message) = station_problem(config) {
        out.push((ValidationError::new("station.dmr_id", message), None));
    }
    if config.dmr.enabled {
        for (i, net) in config.dmr.networks.iter().enumerate() {
            if let Some(message) = login_id_problem(net, station) {
                let path = format!("dmr.networks[{i}].id");
                out.push((ValidationError::new(&path, message), Some(i)));
            }
        }
    }
    out
}

/// Every value that breaks these rules, as warnings: for a config that
/// loads, they never stop it.
pub(crate) fn warnings(config: &Config) -> Vec<ValidationError> {
    problems(config).into_iter().map(|(e, _)| e).collect()
}

/// The values in `config`, a config being applied, that break these rules
/// and aren't kept from `stored`, the config file now. A station ID is kept
/// when it is the stored one; a login ID when a stored network with the same
/// name and address has it. A `stored` that isn't a config keeps nothing.
#[must_use]
pub fn refused(config: &Config, stored: Option<&str>) -> Vec<ValidationError> {
    let stored: Option<Config> = stored.and_then(|text| toml::from_str(text).ok());
    let kept = |field: Option<usize>| {
        stored.as_ref().is_some_and(|old| match field {
            None => old.station.dmr_id == config.station.dmr_id,
            Some(i) => {
                let net = &config.dmr.networks[i];
                old.dmr
                    .networks
                    .iter()
                    .any(|o| (&o.name, &o.address, o.id) == (&net.name, &net.address, net.id))
            }
        })
    };
    problems(config)
        .into_iter()
        .filter(|(_, field)| !kept(*field))
        .map(|(e, _)| e)
        .collect()
}

/// The fix proposed for a station ID that is a `BrandMeister` login ID: its
/// first 7 digits become the station ID, and its last 2 the hotspot suffix
/// (`essid`) of that network, which then logs in with the same ID as before
/// (decision 112). Shown before anything is applied; nothing is cut off.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Fix {
    /// The setting with the login ID: `station.dmr_id`.
    pub field: &'static str,
    /// Its value now.
    pub old: u32,
    /// The station ID it becomes.
    pub station_id: u32,
    /// The hotspot suffix (`essid`, 1 to 99) the network gets. A login ID
    /// in its `id` equal to `old` is removed: the suffix makes the same one.
    pub essid: u8,
    /// That network's index in `dmr.networks`.
    pub network: usize,
    /// That network's name.
    pub network_name: String,
}

/// Whether `net` can take the suffix of the station ID `old`: a
/// `BrandMeister` network with no login ID, or that one.
fn takes_suffix(net: &DmrNetwork, old: u32) -> bool {
    net.is_brandmeister() && net.id.is_none_or(|id| id == old)
}

/// The one network that takes the suffix of `config`'s station ID
/// ([`takes_suffix`]). `None` for none or several.
fn taker(config: &Config) -> Option<(usize, &DmrNetwork)> {
    let old = config.station.dmr_id;
    let mut takers = config
        .dmr
        .networks
        .iter()
        .enumerate()
        .filter(|(_, n)| takes_suffix(n, old));
    let found = takers.next()?;
    takers.next().is_none().then_some(found)
}

/// The fix for `config`, if its station ID splits cleanly, exactly one
/// `BrandMeister` network can take the suffix (it has no login ID, or that
/// one) and it has no other suffix. Not checked against the rest of the
/// config: [`proposal`] and [`with_fix`] do that.
fn proposed_fix(config: &Config) -> Option<Fix> {
    let old = config.station.dmr_id;
    let station_id = split(old)?;
    let essid = u8::try_from(old % 100).ok()?;
    let (network, net) = taker(config)?;
    if net.essid.is_some_and(|e| e != essid) {
        return None;
    }
    Some(Fix {
        field: "station.dmr_id",
        old,
        station_id,
        essid,
        network,
        network_name: net.name.clone(),
    })
}

/// The fix for a config document and the document with it made, if there
/// is one and the config it makes is valid ([`crate::validate`]). A fix
/// that would still be refused isn't offered: confirming it couldn't apply.
fn fixed(text: &str) -> Option<(Fix, String)> {
    let mut config: Config = toml::from_str(text).ok()?;
    let fix = proposed_fix(&config)?;
    config.station.dmr_id = fix.station_id;
    let net = &mut config.dmr.networks[fix.network];
    net.id = None;
    net.essid = Some(fix.essid);
    let edited =
        edit(text, &fix).filter(|t| toml::from_str::<Config>(t).ok() == Some(config.clone()));
    let out = match edited {
        Some(t) => t,
        None => toml::to_string(&config).ok()?,
    };
    crate::validate(&config).is_empty().then_some((fix, out))
}

/// The fix for a config document, if it has one ([`fixed`]); `None` if it
/// doesn't parse.
#[must_use]
pub fn proposal(text: &str) -> Option<Fix> {
    fixed(text).map(|(fix, _)| fix)
}

/// `text` with its proposed fix made, once the user has confirmed it.
/// Only the station ID and the network's `essid` change (and its `id`, when
/// that was the same login ID, goes), so comments and layout stay; a layout
/// that edit can't handle (inline network tables) is written out again
/// instead. `None` when there is no fix to make.
#[must_use]
pub fn with_fix(text: &str) -> Option<String> {
    fixed(text).map(|(_, text)| text)
}

/// The line edits behind [`with_fix`]; its caller checks the result.
fn edit(text: &str, fix: &Fix) -> Option<String> {
    let mut doc: DocumentMut = text.parse().ok()?;
    set(
        doc.get_mut("station")?.as_table_like_mut()?,
        "dmr_id",
        fix.station_id,
    );
    let networks = doc.get_mut("dmr")?.get_mut("networks")?;
    let net = networks.as_array_of_tables_mut()?.get_mut(fix.network)?;
    net.remove("id");
    set(net, "essid", u32::from(fix.essid));
    Some(doc.to_string())
}

/// Sets `key` to `n`, keeping the old value's comment.
fn set(table: &mut dyn TableLike, key: &str, n: u32) {
    let mut value = Value::from(i64::from(n));
    if let Some(old) = table.get(key).and_then(Item::as_value) {
        *value.decor_mut() = old.decor().clone();
    }
    table.insert(key, Item::Value(value));
}

#[cfg(test)]
#[path = "dmr_id/tests.rs"]
mod tests;
