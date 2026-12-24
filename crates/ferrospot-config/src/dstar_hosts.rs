//! D-Star host files for `DStarGateway` (decision 79), written by FerroSpot
//! from the `DVRef` reflector snapshot (`reflectors.json`, decision 12), never
//! by the gateway's own downloader.
//!
//! `DVRef`'s REF, DCS and XRF listings are paused, so the D-Star reflectors it
//! lists are the URF multi-protocol ones (`lists.urf`): each one whose modes
//! include `D-Star (DExtra)` becomes `XRF<designator>` and each with
//! `D-Star (DCS)` becomes `DCS<designator>`. `DStarGateway` reads one
//! `NAME address` line each and skips `#` lines; an IPv4 address spares it a
//! DNS lookup per entry at start. `DPlus` (REF) and XLX names have no source
//! here yet: put them in the custom host files (`DSTAR_CUSTOM_HOSTS_DIR`).

use std::fmt::Write as _;
use std::net::Ipv4Addr;

/// The two lists, ready to write.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DstarHosts {
    /// `DExtra_Hosts.txt`.
    pub dextra: String,
    /// `DCS_Hosts.txt`.
    pub dcs: String,
    pub dextra_count: usize,
    pub dcs_count: usize,
}

/// `DExtra` host file name `DStarGateway` reads.
pub const DEXTRA_HOSTS_FILE: &str = "DExtra_Hosts.txt";
/// DCS host file name `DStarGateway` reads.
pub const DCS_HOSTS_FILE: &str = "DCS_Hosts.txt";
/// The `DVRef` snapshot in the host-files directory.
pub const REFLECTORS_FILE: &str = "reflectors.json";

/// At most this many entries per list: `DVRef` lists about 160 URF reflectors.
const MAX_ENTRIES: usize = 2000;

const HEADER: &str = "# Written by FerroSpot from DVRef's reflector data (https://dvref.com/, \
CC BY 4.0), reformatted. Your own entries go in /config/dstar-hosts/.\n";

/// A designator a D-Star reflector name can take: three upper-case letters
/// or digits (`757`, `US1`).
fn designator(s: &str) -> Option<&str> {
    (s.len() == 3
        && s.bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit()))
    .then_some(s)
}

/// One URF reflector the host files take.
pub(crate) struct Listed<'a> {
    pub designator: &'a str,
    pub ip: Ipv4Addr,
    /// In `DExtra_Hosts.txt`, as `XRF<designator>`.
    pub dextra: bool,
    /// In `DCS_Hosts.txt`, as `DCS<designator>`.
    pub dcs: bool,
    /// The snapshot's entry, for the picker's details (`crate::targets`).
    pub entry: &'a serde_json::Value,
}

/// The reflectors of `lists.urf.entries` that go into the host files, in
/// its order. An entry that doesn't fit (no IPv4 address, a bad designator,
/// no D-Star protocol the gateway links by, or past the cap) is left out.
pub(crate) fn listed(entries: &[serde_json::Value]) -> Vec<Listed<'_>> {
    let (mut dextra_count, mut dcs_count) = (0, 0);
    let mut out = Vec::new();
    for entry in entries {
        let Some(des) = entry
            .get("designator")
            .and_then(serde_json::Value::as_str)
            .and_then(designator)
        else {
            continue;
        };
        let Some(ip) = entry
            .get("ipv4")
            .and_then(serde_json::Value::as_str)
            .and_then(|s| s.parse::<Ipv4Addr>().ok())
            .filter(|ip| !ip.is_unspecified() && !ip.is_broadcast())
        else {
            continue;
        };
        let modes = entry.get("modes").and_then(serde_json::Value::as_array);
        let has = |mode: &str| modes.is_some_and(|m| m.iter().any(|v| v.as_str() == Some(mode)));
        let dextra = has("D-Star (DExtra)") && dextra_count < MAX_ENTRIES;
        let dcs = has("D-Star (DCS)") && dcs_count < MAX_ENTRIES;
        dextra_count += usize::from(dextra);
        dcs_count += usize::from(dcs);
        if dextra || dcs {
            out.push(Listed {
                designator: des,
                ip,
                dextra,
                dcs,
                entry,
            });
        }
    }
    out
}

/// Build the lists from `reflectors.json`. `Err` names what is wrong with
/// the file; an entry that doesn't fit is left out ([`listed`]).
pub fn from_reflectors_json(text: &str) -> Result<DstarHosts, String> {
    let doc: serde_json::Value =
        serde_json::from_str(text).map_err(|e| format!("not JSON: {e}"))?;
    let entries = doc
        .pointer("/lists/urf/entries")
        .and_then(serde_json::Value::as_array)
        .ok_or("no lists.urf.entries")?;
    let mut out = DstarHosts {
        dextra: HEADER.to_owned(),
        dcs: HEADER.to_owned(),
        ..DstarHosts::default()
    };
    for Listed {
        designator: des,
        ip,
        dextra,
        dcs,
        ..
    } in listed(entries)
    {
        if dextra {
            let _ = writeln!(out.dextra, "XRF{des}\t{ip}");
            out.dextra_count += 1;
        }
        if dcs {
            let _ = writeln!(out.dcs, "DCS{des}\t{ip}");
            out.dcs_count += 1;
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SNAPSHOT: &str = r#"{"format": 1, "lists": {"urf": {"count": 5, "entries": [
        {"designator": "757", "ipv4": "192.0.2.7", "modes": ["D-Star (DExtra)", "D-Star (DPlus)", "D-Star (DCS)", "DMR"]},
        {"designator": "US1", "ipv4": "192.0.2.8", "modes": ["D-Star (DCS)"]},
        {"designator": "000", "ipv4": "192.0.2.9", "modes": ["YSF"]},
        {"designator": "toolong", "ipv4": "192.0.2.10", "modes": ["D-Star (DExtra)"]},
        {"designator": "123", "ipv4": "not an address", "modes": ["D-Star (DExtra)"]},
        {"designator": "124", "modes": ["D-Star (DExtra)"]},
        {"designator": "125", "ipv4": "0.0.0.0", "modes": ["D-Star (DExtra)"]},
        {"ipv4": "192.0.2.11", "modes": ["D-Star (DExtra)"]}
    ]}}}"#;

    #[test]
    fn urf_reflectors_with_d_star_become_xrf_and_dcs_lines() {
        let h = from_reflectors_json(SNAPSHOT).unwrap();
        assert_eq!(h.dextra, format!("{HEADER}XRF757\t192.0.2.7\n"));
        assert_eq!(
            h.dcs,
            format!("{HEADER}DCS757\t192.0.2.7\nDCSUS1\t192.0.2.8\n")
        );
        assert_eq!((h.dextra_count, h.dcs_count), (1, 2));
        // The gateway skips the header: it starts with '#'.
        assert!(h.dextra.lines().next().unwrap().starts_with('#'));
    }

    #[test]
    fn a_file_without_the_list_is_an_error() {
        assert!(
            from_reflectors_json("{")
                .unwrap_err()
                .starts_with("not JSON")
        );
        assert_eq!(
            from_reflectors_json(r#"{"lists": {}}"#).unwrap_err(),
            "no lists.urf.entries"
        );
    }

    #[test]
    fn lists_are_capped() {
        let one = r#"{"designator": "757", "ipv4": "192.0.2.7", "modes": ["D-Star (DExtra)"]}"#;
        let many = vec![one; MAX_ENTRIES + 5].join(",");
        let text = format!(r#"{{"lists": {{"urf": {{"entries": [{many}]}}}}}}"#);
        let h = from_reflectors_json(&text).unwrap();
        assert_eq!(h.dextra_count, MAX_ENTRIES);
        assert_eq!(h.dcs_count, 0);
    }
}
