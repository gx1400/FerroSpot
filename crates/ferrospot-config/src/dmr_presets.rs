//! DMR network presets (#636, decision 111): the networks a user picks from
//! instead of a blank form, from `crates/ferrospot-config/data/dmr-networks.toml` (fs-analyst's
//! sourced facts), and the rules that turn a pick into a [`DmrNetwork`]:
//! which server to recommend, which dial prefix a later network gets, and
//! when that prefix would clash with a rule already in the config.
//!
//! Routing (pinned `DMRGateway.cpp`): every network's rewrite rules are
//! tried in list order before any network's pass-all rules. The first
//! network keeps `PassAllTG`/`PassAllPC`; each later one is reached through
//! one leading digit, `TGRewrite=<slot>,<p>000001,<slot>,1,999999` (TGIF's
//! documented scheme), which `DMRGateway` also applies backwards to the
//! network's traffic. [`crate::render`] writes such prefixed networks first,
//! so a *Radio and web* rule (#510) on the pass-all network can't take
//! their numbers.

use std::collections::BTreeMap;
use std::sync::OnceLock;

use serde::Deserialize;

use crate::model::{DmrNetwork, WEB_SWITCH_RULE};

const PRESETS_TOML: &str = include_str!("../data/dmr-networks.toml");

/// What a preset asks for as the password.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PasswordKind {
    /// The user's own, from the network's self-care page.
    User,
    /// One public value for everyone, filled in.
    Shared,
    /// The public value, unless the user set their own on the network.
    SharedOrUser,
}

/// The login ID a preset takes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum IdRule {
    /// The station's DMR ID, or the DMR ID plus a suffix 01 to 99 (#622).
    Suffix,
}

/// How a preset with several servers recommends one; see
/// [`recommended_server`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Recommend {
    /// Only the single server in the station's country.
    #[default]
    Country,
    /// As `Country`, and several in the country are picked by DMR ID.
    Spread,
}

/// One server of a preset.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Server {
    /// What the server list shows, e.g. `United States 3102`.
    pub label: String,
    pub address: String,
    /// The network's number for it; its first three digits are the country.
    #[serde(default)]
    pub number: Option<u32>,
    /// A port of its own, else the preset's.
    #[serde(default)]
    pub port: Option<u16>,
    /// A shared password of its own, else the preset's.
    #[serde(default)]
    pub shared_password: Option<String>,
    /// Other addresses that reach it (IPs in imported configs).
    #[serde(default)]
    pub aliases: Vec<String>,
}

/// One DMR network preset; field meanings are in the data file's header.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Preset {
    pub id: String,
    pub name: String,
    pub short_name: String,
    pub description: String,
    pub port: u16,
    pub password: PasswordKind,
    #[serde(default)]
    pub shared_password: Option<String>,
    #[serde(default)]
    pub password_help: Option<String>,
    pub docs_site: String,
    pub docs_url: String,
    pub id_rule: IdRule,
    #[serde(default)]
    pub recommend: Recommend,
    /// The address the network itself names, when nothing else applies.
    #[serde(default)]
    pub recommended: Option<String>,
    pub prefix: u8,
    #[serde(default)]
    pub detect_suffix: Vec<String>,
    #[serde(default)]
    pub detect_hosts: Vec<String>,
    pub checked: String,
    pub sources: Vec<String>,
    pub server: Vec<Server>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PresetFile {
    schema: u32,
    network: Vec<Preset>,
}

/// The bundled presets. Empty if the file doesn't load, which its tests
/// rule out; a UI then offers only the custom form.
#[must_use]
pub fn presets() -> &'static [Preset] {
    static PRESETS: OnceLock<Vec<Preset>> = OnceLock::new();
    PRESETS.get_or_init(|| parse(PRESETS_TOML).unwrap_or_default())
}

/// Parse and check a presets file.
pub fn parse(text: &str) -> Result<Vec<Preset>, String> {
    let file: PresetFile = toml::from_str(text).map_err(|e| e.to_string())?;
    if file.schema != 1 {
        return Err(format!("unknown schema {}", file.schema));
    }
    for (i, p) in file.network.iter().enumerate() {
        check_preset(p).map_err(|e| format!("{}: {e}", p.id))?;
        if file.network[..i].iter().any(|q| q.id == p.id) {
            return Err(format!("{}: the id is used twice", p.id));
        }
        for q in &file.network[..i] {
            if let Some(host) = hosts(p)
                .find(|h| matches(q, h))
                .or_else(|| hosts(q).find(|h| matches(p, h)))
            {
                return Err(format!("{host} is in both {} and {}", q.id, p.id));
            }
        }
    }
    Ok(file.network)
}

fn check_preset(p: &Preset) -> Result<(), String> {
    let chars = |s: &str| s.chars().count();
    let shared =
        p.shared_password.is_some() || p.server.iter().any(|s| s.shared_password.is_some());
    let date = p.checked.len() == 10
        && p.checked.char_indices().all(|(i, c)| {
            if i == 4 || i == 7 {
                c == '-'
            } else {
                c.is_ascii_digit()
            }
        });
    let problem = if p.server.is_empty() {
        "no servers"
    } else if chars(&p.description) > 60 {
        "the description is over 60 characters"
    } else if p.password_help.as_deref().is_some_and(|h| chars(h) > 100) {
        "the password help is over 100 characters"
    } else if (p.password == PasswordKind::User) == shared
        || (p.password != PasswordKind::User && p.shared_password.is_none())
    {
        "the shared password doesn't fit the password kind"
    } else if !(2..=9).contains(&p.prefix) {
        "the prefix must be 2 to 9"
    } else if !date || p.sources.is_empty() || !p.docs_url.starts_with("https://") {
        "the date, sources or docs link is missing"
    } else if p.recommend == Recommend::Spread && p.server.iter().any(|s| s.number.is_none()) {
        "every server needs a number to spread by"
    } else if p
        .recommended
        .as_deref()
        .is_some_and(|r| !p.server.iter().any(|s| s.address == r))
    {
        "the recommended address isn't one of its servers"
    } else if let Some(h) = hosts(p).find(|h| !crate::validate::is_host(h) || normalize(h) != *h) {
        return Err(format!("{h} isn't a lower-case host or address"));
    } else {
        return Ok(());
    };
    Err(problem.to_string())
}

/// Every address a preset lists: its servers', their aliases, `detect_hosts`.
fn hosts(p: &Preset) -> impl Iterator<Item = &str> {
    p.server
        .iter()
        .flat_map(|s| std::iter::once(&s.address).chain(&s.aliases))
        .chain(&p.detect_hosts)
        .map(String::as_str)
}

/// An address as presets compare it: trimmed, lower case, no trailing dot.
fn normalize(address: &str) -> String {
    address.trim().trim_end_matches('.').to_ascii_lowercase()
}

/// Whether `host` (normalized) belongs to `p`.
fn matches(p: &Preset, host: &str) -> bool {
    hosts(p).any(|h| h == host) || p.detect_suffix.iter().any(|s| host.ends_with(s.as_str()))
}

/// The preset a stored address belongs to, and its server if the address
/// is in the list (`None`: the network's domain, but not a listed server).
/// The port isn't compared: a different one is the user's own value.
#[must_use]
pub fn detect<'a>(
    presets: &'a [Preset],
    address: &str,
) -> Option<(&'a Preset, Option<&'a Server>)> {
    let host = normalize(address);
    let preset = presets.iter().find(|p| matches(p, &host))?;
    let server = preset
        .server
        .iter()
        .find(|s| s.address == host || s.aliases.contains(&host));
    Some((preset, server))
}

/// DMR ID prefix → country (decision 113): which country each 3-digit
/// prefix of a 7-digit DMR ID belongs to. The hotspot builds it from its own
/// copy of `RadioID`'s `user.csv` (decision 42), so the repo and the image
/// carry nothing derived from that file. Empty until the first download:
/// then no server is "in the country", and the UI says why.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CountryTable {
    by_prefix: Vec<(u32, String)>,
}

impl CountryTable {
    /// Builds the table from a whole `user.csv`; a file without
    /// `RADIO_ID` and `COUNTRY` columns gives an empty table.
    #[must_use]
    pub fn from_user_csv(csv: &str) -> Self {
        let mut lines = csv.lines();
        let header = fields(lines.next().unwrap_or_default());
        let col = |name: &str| header.iter().position(|h| h == name);
        let (Some(id_col), Some(country_col)) = (col("RADIO_ID"), col("COUNTRY")) else {
            return Self::default();
        };
        let mut count = CountryCount::default();
        for line in lines {
            let row = fields(line);
            if let (Some(id), Some(country)) = (row.get(id_col), row.get(country_col)) {
                count.add(id, country);
            }
        }
        count.finish()
    }

    /// No `user.csv` read yet (or nothing in it qualified).
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.by_prefix.is_empty()
    }

    /// How many prefixes have a country.
    #[must_use]
    pub fn len(&self) -> usize {
        self.by_prefix.len()
    }

    /// The country of a DMR ID, a repeater ID or a server number: its first
    /// three digits. `None` for a number under four digits or a prefix with
    /// no clear country.
    #[must_use]
    pub fn country_of(&self, id: u32) -> Option<&str> {
        if id < 1000 {
            return None;
        }
        let mut prefix = id;
        while prefix >= 1000 {
            prefix /= 10;
        }
        self.by_prefix
            .binary_search_by_key(&prefix, |(p, _)| *p)
            .ok()
            .map(|i| self.by_prefix[i].1.as_str())
    }
}

/// Counts a `user.csv`'s rows per prefix and country, one row at a time, so
/// the pass that already reads the download can build the table as it goes.
#[derive(Debug, Default)]
pub struct CountryCount {
    counts: BTreeMap<u32, BTreeMap<String, u64>>,
}

impl CountryCount {
    /// A prefix gets a country when at least this share of its IDs is there.
    pub const SHARE_PERCENT: u64 = 95;
    /// ... and at least this many IDs.
    pub const MIN_IDS: u64 = 5;

    /// Counts one row; anything but a 7-digit ID with a country is skipped.
    pub fn add(&mut self, radio_id: &str, country: &str) {
        let country = country.trim();
        let seven = radio_id.len() == 7
            && !radio_id.starts_with('0')
            && radio_id.bytes().all(|b| b.is_ascii_digit());
        if !seven || country.is_empty() {
            return;
        }
        let prefix = radio_id
            .bytes()
            .take(3)
            .fold(0, |p, b| p * 10 + u32::from(b - b'0'));
        *self
            .counts
            .entry(prefix)
            .or_default()
            .entry(country.to_owned())
            .or_default() += 1;
    }

    /// The table: each prefix whose leading country holds
    /// [`Self::SHARE_PERCENT`] of its IDs, and [`Self::MIN_IDS`] or more.
    #[must_use]
    pub fn finish(self) -> CountryTable {
        let by_prefix = self
            .counts
            .into_iter()
            .filter_map(|(prefix, per)| {
                let total: u64 = per.values().sum();
                let (country, n) = per.into_iter().max_by_key(|(_, n)| *n)?;
                (n >= Self::MIN_IDS && n * 100 >= total * Self::SHARE_PERCENT)
                    .then_some((prefix, country))
            })
            .collect();
        CountryTable { by_prefix }
    }
}

/// Splits one CSV line; `RadioID` quotes a field only when it has a comma.
fn fields(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut field = String::new();
    let mut quoted = false;
    for ch in line.chars() {
        match ch {
            '"' => quoted = !quoted,
            ',' if !quoted => out.push(std::mem::take(&mut field)),
            _ => field.push(ch),
        }
    }
    out.push(field);
    out
}

/// The server a new network of `preset` starts on for station `dmr_id`
/// (decision 111): a preset's only server; else the single server in the
/// station's country (from `countries`); for [`Recommend::Spread`] one of
/// several there, the DMR ID modulo their number (sorted by number); else
/// the address the network names. `None`: the user chooses.
#[must_use]
pub fn recommended_server<'a>(
    preset: &'a Preset,
    dmr_id: u32,
    countries: &CountryTable,
) -> Option<&'a Server> {
    if let [only] = preset.server.as_slice() {
        return Some(only);
    }
    // No clear country (no DMR ID yet, no table yet, or a prefix the table
    // doesn't list): nothing is "in the country", so only the named address
    // is left.
    let mut here: Vec<&Server> = match countries.country_of(dmr_id) {
        Some(country) => preset
            .server
            .iter()
            .filter(|s| s.number.and_then(|n| countries.country_of(n)) == Some(country))
            .collect(),
        None => Vec::new(),
    };
    here.sort_by_key(|s| s.number);
    match here.as_slice() {
        [one] => Some(one),
        [_, _, ..] if preset.recommend == Recommend::Spread => {
            usize::try_from(dmr_id).ok().map(|id| here[id % here.len()])
        }
        _ => preset
            .recommended
            .as_deref()
            .and_then(|r| preset.server.iter().find(|s| s.address == r)),
    }
}

/// The talkgroups prefix `p` covers on the radio: `p000001` to `p999999`.
#[must_use]
pub fn prefix_range(p: u8) -> (u32, u32) {
    let base = u32::from(p) * 1_000_000;
    (base + 1, base + 999_999)
}

fn is_prefix_rule(r: &[u32; 5]) -> bool {
    r[0] == r[2]
        && r[3] == 1
        && r[4] == 999_999
        && r[1] % 1_000_000 == 1
        && (1..=9).contains(&(r[1] / 1_000_000))
}

/// A network reached only through a dial prefix: a prefix `TGRewrite` and
/// no pass-all rule. [`crate::render`] writes these first.
#[must_use]
pub fn is_prefixed(net: &DmrNetwork) -> bool {
    net.pass_all_tg.is_empty()
        && net.pass_all_pc.is_empty()
        && net.tg_rewrite.iter().any(is_prefix_rule)
}

/// The first rule in `networks` that already takes a group call in prefix
/// `p`'s range on one of `slots`, as fs-analyst's message. `PCRewrite`
/// matches private calls only and is left out; so is the *Radio and web*
/// rule, which comes after a prefixed network once rendered.
#[must_use]
pub fn prefix_conflict(networks: &[DmrNetwork], slots: &[u8], p: u8) -> Option<String> {
    let (lo, hi) = prefix_range(p);
    networks.iter().find_map(|net| {
        let fixed = [
            ("TGRewrite", &net.tg_rewrite),
            ("TypeRewrite", &net.type_rewrite),
        ];
        let rules = fixed
            .into_iter()
            .flat_map(|(key, rules)| rules.iter().map(move |r| (key, r.to_vec(), r[1], r[4])))
            .chain(
                net.tg_dyn_rewrite
                    .iter()
                    .filter(|r| r.get(1..) != Some(&WEB_SWITCH_RULE[..]))
                    .filter_map(|r| Some(("TGDynRewrite", r.clone(), *r.get(1)?, *r.get(5)?))),
            );
        rules
            .filter(|(_, r, _, _)| slots.iter().any(|&s| r.first() == Some(&u32::from(s))))
            .find_map(|(key, r, from, range)| {
                let to = from.saturating_add(range.max(1) - 1);
                (from <= hi && to >= lo).then(|| {
                    let rule = r
                        .iter()
                        .map(ToString::to_string)
                        .collect::<Vec<_>>()
                        .join(",");
                    format!(
                        "{}'s rule {key}={rule} already takes talkgroups {from}–{to} on slot {}.",
                        net.name, r[0]
                    )
                })
            })
    })
}

/// The prefix a new network gets: `preferred` if free on `slots`, else the
/// next free digit up to 9, then from 2. Refused with the preferred digit's
/// clash when none is free.
pub fn allocate_prefix(networks: &[DmrNetwork], slots: &[u8], preferred: u8) -> Result<u8, String> {
    (preferred..=9)
        .chain(2..preferred)
        .find(|&p| prefix_conflict(networks, slots, p).is_none())
        .ok_or_else(|| prefix_conflict(networks, slots, preferred).unwrap_or_default())
}

/// The network a pick of `preset` on `server` adds after `networks`, on
/// the hotspot's `slots`. The first network passes everything; a later one
/// gets a prefix ([`allocate_prefix`]). A shared password is filled in;
/// a user's own is left for the user, and the login ID stays the station's.
pub fn preset_network(
    preset: &Preset,
    server: &Server,
    networks: &[DmrNetwork],
    slots: &[u8],
) -> Result<DmrNetwork, String> {
    let password = match preset.password {
        PasswordKind::User => None,
        _ => server
            .shared_password
            .clone()
            .or_else(|| preset.shared_password.clone()),
    };
    let mut net = DmrNetwork {
        name: preset.short_name.clone(),
        enabled: true,
        address: server.address.clone(),
        port: server.port.unwrap_or(preset.port),
        password,
        id: None,
        essid: None,
        options: None,
        location: false,
        pass_all_tg: vec![],
        pass_all_pc: vec![],
        tg_rewrite: vec![],
        pc_rewrite: vec![],
        type_rewrite: vec![],
        src_rewrite: vec![],
        tg_dyn_rewrite: vec![],
        id_rewrite: vec![],
        api_key: None,
    };
    if networks.is_empty() {
        net.pass_all_tg = slots.to_vec();
        net.pass_all_pc = slots.to_vec();
    } else {
        let (from, _) = prefix_range(allocate_prefix(networks, slots, preset.prefix)?);
        net.tg_rewrite = slots
            .iter()
            .map(|&s| [s.into(), from, s.into(), 1, 999_999])
            .collect();
    }
    Ok(net)
}

#[cfg(test)]
mod tests;
