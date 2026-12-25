//! The gateway host files from a downloaded `reflectors.json` (#741 part
//! 1c-3a, decisions 87 and 124): `YSFHosts.json`, `P25Hosts.json`,
//! `NXDNHosts.json` and `M17Hosts.txt`, each with the `DVRef` credit, plus
//! `ATTRIBUTION.txt` and `GENERATED_AT`.
//!
//! - The files are written by `dvhostfiles` (dvHostFileGeneration, pinned to
//!   a commit in `Cargo.toml`), the crate that renders the project's site, so
//!   a gateway gets the same records from either.
//! - The file is read here, leniently: only what the renderers use, so a
//!   member a newer generator adds doesn't stop the updates. What is read is
//!   limited before it is rendered ([`render`]): the header texts hold no
//!   control characters, and an address is an IP address a reflector can
//!   have.
//! - Everything is rendered in memory first. A file that can't be rendered
//!   is refused before anything on disk changes; [`Files::install`] then
//!   writes each file next to its destination and renames it into place.

use std::io;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::Path;

use dvhostfiles::model::{Lists, Reflector, ReflectorList, Snapshot, Source, YsfInfo};
use ferrospot_config::outbound::non_public;
use serde::Deserialize;

use crate::talkgroups::write_file;

#[cfg(test)]
pub(super) mod tests;

/// The credit, licence and "modified" note, as on the project's site.
pub const ATTRIBUTION_FILE: &str = "ATTRIBUTION.txt";
/// The `generated_at` of the copy the gateway files were rendered from.
/// `seed-hostfiles` compares it with the image's snapshot.
pub const GENERATED_AT_FILE: &str = "GENERATED_AT";
/// Longest credit, address or "modified" note taken from a file.
const MAX_HEADER_CHARS: usize = 300;

#[derive(Deserialize)]
struct Doc {
    generated_at: String,
    source: DocSource,
    lists: DocLists,
}

#[derive(Deserialize)]
struct DocSource {
    license: String,
    attribution: String,
    #[serde(default)]
    license_url: String,
    #[serde(default)]
    aup_url: String,
    #[serde(default)]
    modified: String,
}

/// The lists that become a gateway file. URF and the DMR networks are read
/// from `reflectors.json` itself (the D-Star host files, the pickers).
#[derive(Deserialize)]
struct DocLists {
    ysf: Option<DocList>,
    p25: Option<DocList>,
    nxdn: Option<DocList>,
    m17: Option<DocList>,
}

#[derive(Deserialize)]
struct DocList {
    entries: Vec<Entry>,
}

#[derive(Deserialize)]
struct Entry {
    designator: String,
    name: Option<String>,
    description: Option<String>,
    country: Option<String>,
    ipv4: Option<String>,
    ipv6: Option<String>,
    port: Option<u16>,
    ysf: Option<Ysf>,
}

#[derive(Deserialize)]
struct Ysf {
    use_xx_prefix: bool,
    user_count: u32,
}

/// `text` when it is an RFC 3339 UTC time (`2026-12-19T03:00:00Z`, with or
/// without fractions of a second): the only form `GENERATED_AT` takes.
pub(crate) fn is_utc_time(text: &str) -> bool {
    let b = text.as_bytes();
    b.len() >= 20
        && b.len() <= 40
        && b[4] == b'-'
        && b[7] == b'-'
        && b[10] == b'T'
        && b[13] == b':'
        && b[16] == b':'
        && text.ends_with('Z')
        && b.iter().all(|c| c.is_ascii_digit() || b"-T:.Z".contains(c))
}

/// A header text as it may be written into a file: one line of at most
/// [`MAX_HEADER_CHARS`] characters.
fn plain(text: &str) -> bool {
    text.chars().count() <= MAX_HEADER_CHARS && !text.chars().any(char::is_control)
}

/// `text` when it is an address of `T`'s family that a reflector can have:
/// public, or with `own_network` (the source's `allow_local`) on the
/// operator's own network, where a list of their own may name a reflector.
/// Never this machine, the local link, a metadata service or a reserved
/// range, and never a name: the gateways would resolve it.
fn address<T>(text: Option<String>, own_network: bool) -> Option<String>
where
    T: std::str::FromStr + Into<IpAddr>,
{
    let text = text?;
    let ip: IpAddr = text.parse::<T>().ok()?.into();
    non_public(ip)
        .is_none_or(|class| own_network && class.own_network())
        .then_some(text)
}

fn reflector(e: Entry, own_network: bool) -> Reflector {
    Reflector {
        designator: e.designator,
        name: e.name,
        description: e.description,
        country: e.country,
        ipv4: address::<Ipv4Addr>(e.ipv4, own_network),
        ipv6: address::<Ipv6Addr>(e.ipv6, own_network),
        port: e.port.filter(|port| *port != 0),
        ysf: e.ysf.map(|y| YsfInfo {
            use_xx_prefix: y.use_xx_prefix,
            user_count: y.user_count,
            ..YsfInfo::default()
        }),
        ..Reflector::default()
    }
}

fn list(list: Option<DocList>, own_network: bool) -> Option<ReflectorList> {
    // An empty designator names no reflector a gateway could link to.
    let entries: Vec<Reflector> = (list?.entries.into_iter())
        .filter(|e| !e.designator.is_empty())
        .map(|e| reflector(e, own_network))
        .collect();
    Some(ReflectorList {
        upstream_generated_at: String::new(),
        count: entries.len(),
        entries,
    })
}

/// The files of one render, in the order they are written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Files(Vec<(&'static str, String)>);

/// Render the gateway files from a `reflectors.json` that passed
/// [`super::check`]. The error is a sentence for the operator that never
/// quotes the file.
///
/// A list the file doesn't have, or one with no record a gateway can use,
/// gives no file, so the one in use stays. `own_network`: keep a reflector's
/// address on the operator's own network (the source's `allow_local`).
pub fn render(body: &[u8], own_network: bool) -> Result<Files, String> {
    let doc: Doc = serde_json::from_slice(body)
        .map_err(|_| "this version can't render the file's reflector lists".to_owned())?;
    if !is_utc_time(&doc.generated_at) {
        return Err("the file's generated_at is not a UTC time".to_owned());
    }
    let source = doc.source;
    let texts = [
        &source.attribution,
        &source.license_url,
        &source.aup_url,
        &source.modified,
    ];
    if source.attribution.trim().is_empty() || !texts.into_iter().all(|text| plain(text)) {
        return Err(
            "the file's credit and licence notes are not one line of text each, or there is no credit"
                .to_owned(),
        );
    }
    let snapshot = Snapshot {
        format: dvhostfiles::model::FORMAT,
        generated_at: doc.generated_at,
        content_hash: String::new(),
        source: Source {
            name: String::new(),
            url: String::new(),
            license: source.license,
            license_url: source.license_url,
            attribution: source.attribution,
            aup_url: source.aup_url,
            modified: source.modified,
        },
        lists: Lists {
            ysf: list(doc.lists.ysf, own_network),
            p25: list(doc.lists.p25, own_network),
            nxdn: list(doc.lists.nxdn, own_network),
            m17: list(doc.lists.m17, own_network),
            ..Lists::default()
        },
    };
    let mut files: Vec<(&'static str, String)> = dvhostfiles::render::all(&snapshot)
        .into_iter()
        .filter(|file| file.kept > 0)
        .map(|file| (file.name, file.text))
        .collect();
    files.push((
        ATTRIBUTION_FILE,
        dvhostfiles::render::attribution(&snapshot),
    ));
    // Last: it says which copy the files before it are from.
    files.push((GENERATED_AT_FILE, format!("{}\n", snapshot.generated_at)));
    Ok(Files(files))
}

impl Files {
    /// Write each file in `dir` through a temporary file renamed into place.
    /// The first failure ends it: the files before it are new, the rest are
    /// the old ones, each of them whole.
    pub fn install(&self, dir: &Path) -> io::Result<()> {
        for (name, text) in &self.0 {
            write_file(dir, name, text.as_bytes())
                .map_err(|e| io::Error::new(e.kind(), format!("{name}: {e}")))?;
        }
        Ok(())
    }

    #[cfg(test)]
    pub fn get(&self, name: &str) -> Option<&str> {
        let file = self.0.iter().find(|(n, _)| *n == name)?;
        Some(&file.1)
    }
}
