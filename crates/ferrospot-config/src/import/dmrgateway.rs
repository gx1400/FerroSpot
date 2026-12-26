//! The legacy `dmrgateway` file of a Pi-Star or WPSD Classic backup (#495):
//! each `[DMR Network N]` becomes one `[[dmr.networks]]` entry of the draft,
//! in file order, disabled ones included (they still hold the logins).
//!
//! A key missing from a network gets `DMRGateway`'s default where it differs
//! from FerroSpot's, so the network does what it did: `Enabled` off,
//! `Location` on. Flags are on only at `1`, as `DMRGateway` reads them. The
//! rewrite families stay in file order, one config entry per key.
//!
//! The login ID (`Id`, decision 39) is checked by #490's rules: one that is
//! the station ID plus a suffix from 01 to 99 becomes `essid` (#622), one
//! `BrandMeister` refuses is left out, its network is imported disabled, and
//! it is listed in [`Notes::refused`]: nothing logs in with an identity the
//! backup didn't have.
//! A network without `Id` takes the `mmdvmhost` login suffix, if it had one.
//! A name FerroSpot refuses, or one an earlier network has, is replaced by a
//! proposed one and listed in [`Notes::renamed`]: never changed silently.
//!
//! Key names are the G4KLX `DMRGateway.ini` ones (clean room, AGENTS.md).

use std::fmt;

use super::mmdvmhost::{Draft, flag};
use super::reader::{Entry, IniFile, Section};
use super::report::Report;
use crate::model::DmrNetwork;

/// The file's name in both backups.
pub const FILE: &str = "dmrgateway";

/// A reason a key was left out: a code and the reason in plain words.
type Reason = (&'static str, &'static str);

const INVALID: Reason = (
    "invalid_value",
    "not a value FerroSpot can read, so the default is used",
);
const INVALID_RULE: Reason = (
    "invalid_rule",
    "not a rule FerroSpot can read, so it is left out",
);
const REFUSED: Reason = (
    "login_id_refused",
    "a login ID FerroSpot refuses, so the network is imported disabled",
);
pub(super) const RENDERS_OWN: Reason = ("renders_own", "FerroSpot renders its own");
const NO_XLX: Reason = ("xlx_not_supported", "XLX not supported yet");

/// Sections whose keys FerroSpot renders itself.
const OWN: [&str; 10] = [
    "General",
    "Info",
    "Log",
    "Voice",
    "APRS",
    "GPSD",
    "MQTT",
    "Dynamic TG Control",
    "Remote Control",
    "Remote Commands",
];

/// A network name replaced by a proposed one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Renamed {
    pub field: String,
    pub original: String,
    pub proposed: String,
    pub reason: &'static str,
}

impl fmt::Display for Renamed {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (field, from, to) = (&self.field, &self.original, &self.proposed);
        write!(
            f,
            "{field}: {from:?} {}, so it is renamed {to:?}",
            self.reason
        )
    }
}

/// A login ID #490's rules refuse; not imported. Login IDs are public
/// (decision 39), so the value is shown.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refused {
    pub field: String,
    pub value: String,
    pub reason: &'static str,
}

impl fmt::Display for Refused {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (field, value) = (&self.field, &self.value);
        let reason = self.reason;
        write!(
            f,
            "{field}: {value:?} can't be imported: {reason}; the network is imported disabled"
        )
    }
}

/// What the user must see besides the report: names and login IDs only.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Notes {
    pub renamed: Vec<Renamed>,
    pub refused: Vec<Refused>,
}

impl fmt::Display for Notes {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for renamed in &self.renamed {
            writeln!(f, "renamed: {renamed}")?;
        }
        for refused in &self.refused {
            writeln!(f, "refused: {refused}")?;
        }
        Ok(())
    }
}

/// Map `file`, the backup's `dmrgateway`, into `draft` (from the
/// `mmdvmhost` mapping, whose station ID the login IDs are checked against),
/// filling in `report`.
pub fn map(file: &IniFile, report: &mut Report, draft: &mut Draft) -> Notes {
    let mut notes = Notes::default();
    let mut networks: Vec<DmrNetwork> = Vec::new();
    for section in file.sections() {
        let Some(name) = section.name().filter(|n| n.starts_with("DMR Network")) else {
            continue;
        };
        let mut net = network(file, section, networks.len(), report, draft, &mut notes);
        let field = format!("dmr.networks[{}].name", networks.len());
        if let Some((proposed, reason)) = propose(&net.name, name, &networks) {
            let original = std::mem::replace(&mut net.name, proposed.clone());
            notes.renamed.push(Renamed {
                field,
                original,
                proposed,
                reason,
            });
        }
        networks.push(net);
    }
    draft.config.dmr.networks = networks;
    for section in file.sections() {
        let reason = match section.name() {
            Some("XLX Network") => NO_XLX,
            Some(name) if name.starts_with("DMR Network") || OWN.contains(&name) => RENDERS_OWN,
            _ => continue,
        };
        report.ignore_section(file, section, reason.0, reason.1);
    }
    notes
}

/// One `[DMR Network N]`, the `i`th, with its keys reported.
fn network(
    file: &IniFile,
    section: &Section,
    i: usize,
    report: &mut Report,
    draft: &Draft,
    notes: &mut Notes,
) -> DmrNetwork {
    let p = |field: &str| format!("dmr.networks[{i}].{field}");
    let mut net = DmrNetwork {
        name: String::new(),
        enabled: false,
        address: String::new(),
        port: 62031,
        password: None,
        id: None,
        essid: None,
        api_key: None,
        options: None,
        location: true,
        pass_all_tg: Vec::new(),
        pass_all_pc: Vec::new(),
        tg_rewrite: Vec::new(),
        pc_rewrite: Vec::new(),
        type_rewrite: Vec::new(),
        src_rewrite: Vec::new(),
        tg_dyn_rewrite: Vec::new(),
        id_rewrite: Vec::new(),
    };
    for (key, field) in [("Address", "address"), ("Port", "port")] {
        if section.get(key).is_none() {
            report.default_used(p(field));
        }
    }
    for entry in section.entries() {
        let (key, value) = (entry.key(), entry.value());
        let field = match key {
            "Name" => {
                value.clone_into(&mut net.name);
                Some("name")
            }
            "Address" => {
                value.clone_into(&mut net.address);
                Some("address")
            }
            "Password" => {
                net.password = non_empty(value);
                Some("password")
            }
            "Options" => {
                net.options = non_empty(value);
                Some("options")
            }
            "Enabled" => flag(value).map(|on| {
                net.enabled = on;
                "enabled"
            }),
            "Location" => flag(value).map(|on| {
                net.location = on;
                "location"
            }),
            "Port" => value.parse().ok().map(|n| {
                net.port = n;
                "port"
            }),
            "Id" => continue,
            _ => {
                match rule(key, value, &mut net) {
                    Rule::Added { list, len } => {
                        report.map(file, entry, format!("{}[{}]", p(list), len - 1));
                    }
                    Rule::Unreadable => {
                        report.ignore(file, entry, INVALID_RULE.0, INVALID_RULE.1);
                    }
                    Rule::Other => {}
                }
                continue;
            }
        };
        if let Some(field) = field {
            report.map(file, entry, p(field));
        } else {
            report.ignore(file, entry, INVALID.0, INVALID.1);
            report.default_used(p(&key.to_ascii_lowercase()));
        }
    }
    let refused = if let Some(entry) = section.get("Id") {
        login(file, entry, &mut net, i, report, draft, notes)
    } else {
        net.essid = draft.login_suffix;
        false
    };
    // Nothing logs in with an identity the backup didn't have: the user
    // sets the ID and enables the network.
    if refused {
        net.enabled = false;
        if let Some(enabled) = section.get("Enabled") {
            report.ignore(file, enabled, REFUSED.0, REFUSED.1);
        }
    }
    net
}

/// The login ID: `essid` when it is the station ID plus a suffix, `id`
/// unless #490's rules refuse it. `true` if they do: the ID is left out.
fn login(
    file: &IniFile,
    entry: &Entry,
    net: &mut DmrNetwork,
    i: usize,
    report: &mut Report,
    draft: &Draft,
    notes: &mut Notes,
) -> bool {
    let station = draft.config.station.dmr_id;
    let field = |f: &str| format!("dmr.networks[{i}].{f}");
    // `DMRGateway` reads `Id=` and `Id=0` as no ID.
    let digits = entry.value().trim_start_matches('0');
    if digits.len() > 9 || !digits.bytes().all(|b| b.is_ascii_digit()) {
        report.ignore(file, entry, INVALID.0, INVALID.1);
        report.default_used(field("id"));
        return false;
    }
    let id: Option<u32> = digits.parse().ok();
    net.essid = match id {
        None => draft.login_suffix,
        Some(id) => crate::dmr_id::suffix_on(id, station),
    };
    if net.essid.is_some() {
        report.map(file, entry, field("essid"));
        return false;
    }
    net.id = id;
    if let Some(reason) = crate::dmr_id::login_id_problem(net, station) {
        net.id = None;
        let (field, value) = (field("id"), entry.value().to_owned());
        notes.refused.push(Refused {
            field,
            value,
            reason,
        });
        report.ignore(file, entry, REFUSED.0, REFUSED.1);
        return true;
    }
    report.map(file, entry, field("id"));
    false
}

/// What a rewrite or pass-all key did.
enum Rule {
    /// Not a rewrite or pass-all key.
    Other,
    /// Its value can't be read.
    Unreadable,
    /// Added to `list`, which now has `len` entries.
    Added { list: &'static str, len: usize },
}

/// A rewrite or pass-all key into its list, in file order.
fn rule(key: &str, value: &str, net: &mut DmrNetwork) -> Rule {
    let numbers: Option<Vec<u32>> = value
        .split([',', ' '])
        .filter(|n| !n.is_empty())
        .map(|n| n.parse().ok())
        .collect();
    let numbers = numbers.unwrap_or_default();
    let five = |n: &[u32]| <[u32; 5]>::try_from(n).ok();
    let (field, added) = if key.starts_with("TGRewrite") {
        ("tg_rewrite", add(&mut net.tg_rewrite, five(&numbers)))
    } else if key.starts_with("PCRewrite") {
        ("pc_rewrite", add(&mut net.pc_rewrite, five(&numbers)))
    } else if key.starts_with("TypeRewrite") {
        // `DMRGateway` takes a missing range as 1.
        let with_range = [numbers.as_slice(), &[1]].concat();
        let rule = five(&numbers).or_else(|| five(&with_range));
        ("type_rewrite", add(&mut net.type_rewrite, rule))
    } else if key.starts_with("SrcRewrite") {
        ("src_rewrite", add(&mut net.src_rewrite, five(&numbers)))
    } else if key.starts_with("TGDynRewrite") {
        let rule = (numbers.len() >= 6).then(|| numbers.clone());
        ("tg_dyn_rewrite", add(&mut net.tg_dyn_rewrite, rule))
    } else if key.starts_with("IdRewrite") {
        let rule = <[u32; 2]>::try_from(numbers.as_slice()).ok();
        ("id_rewrite", add(&mut net.id_rewrite, rule))
    } else if key.starts_with("PassAllPC") {
        ("pass_all_pc", add(&mut net.pass_all_pc, value.parse().ok()))
    } else if key.starts_with("PassAllTG") {
        ("pass_all_tg", add(&mut net.pass_all_tg, value.parse().ok()))
    } else {
        return Rule::Other;
    };
    added.map_or(Rule::Unreadable, |len| Rule::Added { list: field, len })
}

/// `item` pushed onto `list`; the list's new length.
fn add<T>(list: &mut Vec<T>, item: Option<T>) -> Option<usize> {
    item.map(|item| {
        list.push(item);
        list.len()
    })
}

/// A proposed name, and why, if `name` is refused or `taken` has it.
fn propose(name: &str, section: &str, taken: &[DmrNetwork]) -> Option<(String, &'static str)> {
    let used = |n: &str| taken.iter().any(|net| net.name == n);
    let clean = |n: &str| -> String {
        let kept: String = n
            .chars()
            .filter(|&c| crate::validate::is_network_name(&c.to_string()))
            .collect();
        kept.trim().chars().take(32).collect()
    };
    let (mut base, mut reason) = (name.to_owned(), "is the name of an earlier network");
    if !crate::validate::is_network_name(name) {
        reason = if name.is_empty() {
            "is empty"
        } else {
            "isn't 1-32 characters of letters, digits, space, - _ + ."
        };
        base = Some(clean(name))
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| clean(section));
    } else if !used(name) {
        return None;
    }
    let mut proposed = base.clone();
    for n in 2.. {
        if !used(&proposed) {
            break;
        }
        let tail = format!(" {n}");
        let head: String = base.chars().take(32 - tail.len()).collect();
        proposed = format!("{}{tail}", head.trim_end());
    }
    Some((proposed, reason))
}

fn non_empty(value: &str) -> Option<String> {
    (!value.is_empty()).then(|| value.to_owned())
}

#[cfg(test)]
pub(super) mod tests;
