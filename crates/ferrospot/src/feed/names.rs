//! Names for what a call is to and what the hotspot is linked to (#245):
//! a screen shows `TG 3100 · USA Nationwide` and `US-KCWide`, not only
//! numbers, without a copy of the host files of its own.
//!
//! The names come from the host files already on the hotspot, read from
//! disk and kept in memory until a file's size or modification time
//! changes. Nothing is fetched here (NFR-3, docs/hostfiles.md):
//!
//! - talkgroups from `groups.txt` (`crate::talkgroups`, #219), about 1,900
//!   names. That list is `BrandMeister`'s, so the feed asks only where it
//!   fits the networks ([`applies`]);
//! - YSF reflectors from `YSFHosts.json`, parsed once for everything that
//!   reads it (`crate::apply::ysf_hosts`);
//! - FCS rooms from the `FCSRooms.txt` the image ships (decision 55).
//!
//! D-Star and M17 reflectors have no name but their callsign, and private
//! calls no list, so those get none. Every name is cleaned like the feed's
//! other strings (decision 44) and left out when unknown.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::SystemTime;

use ferrospot_config::Config;
use ferrospot_config::hosts;

use super::sanitize_trimmed;

/// A YSF reflector or FCS room, as the host files list it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Reflector {
    /// A YSF reflector's 5-digit ID; an FCS room has none but its name.
    pub id: Option<String>,
    /// `US-KCWide` as the list spells it, or the FCS room's name.
    pub name: String,
    /// The list's description of a YSF reflector (often the place).
    pub description: Option<String>,
}

/// Where the names come from: the host files ([`HostNames`]), or a test's
/// own list.
pub trait TargetNames: Send + Sync + std::fmt::Debug {
    /// The name of talkgroup `tg`.
    fn talkgroup(&self, tg: u32) -> Option<String>;
    /// The reflector or room `YSFGateway` reports as `reflector`.
    fn reflector(&self, reflector: &str) -> Option<Reflector>;
}

/// Whether `groups.txt` names this config's talkgroups: the downloaded list
/// is `BrandMeister`'s, and a talkgroup number alone doesn't say which
/// network a call is on, so every enabled DMR network must be
/// `BrandMeister` (other networks have no list, decision 109). With the
/// download off the file is the owner's own (docs/nextion.md), written for
/// the networks in use.
#[must_use]
pub fn applies(config: &Config) -> bool {
    if !config.hostfiles.talkgroups.enabled {
        return true;
    }
    let mut enabled = config.dmr.networks.iter().filter(|n| n.enabled).peekable();
    enabled.peek().is_some() && enabled.all(ferrospot_config::model::DmrNetwork::is_brandmeister)
}

/// A name as the feed sends it, `None` when nothing is left.
fn clean(raw: &str) -> Option<String> {
    Some(sanitize_trimmed(raw)).filter(|n| !n.is_empty())
}

type Stamp = (SystemTime, u64);

/// One parsed file, read again only when its size or time changes. A file
/// that doesn't parse is remembered as such, and not read at every call.
#[derive(Debug)]
struct Cached<T>(Mutex<Option<(Stamp, Option<Arc<T>>)>>);

impl<T> Default for Cached<T> {
    fn default() -> Self {
        Self(Mutex::new(None))
    }
}

impl<T> Cached<T> {
    fn get(&self, path: &Path, parse: impl FnOnce(&[u8]) -> Option<T>) -> Option<Arc<T>> {
        let meta = std::fs::metadata(path).ok()?;
        let stamp = (meta.modified().ok()?, meta.len());
        let mut slot = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((at, value)) = slot.as_ref()
            && *at == stamp
        {
            return value.clone();
        }
        let value = std::fs::read(path)
            .ok()
            .and_then(|bytes| parse(&bytes))
            .map(Arc::new);
        *slot = Some((stamp, value.clone()));
        value
    }
}

/// The names in the host-file directory and the image's `FCSRooms.txt`.
#[derive(Debug)]
pub struct HostNames {
    hostfiles: PathBuf,
    fcs_rooms: PathBuf,
    groups: Cached<BTreeMap<u32, String>>,
    rooms: Cached<BTreeMap<String, String>>,
}

impl HostNames {
    #[must_use]
    pub fn new(hostfiles: &Path, fcs_rooms: &Path) -> Self {
        Self {
            hostfiles: hostfiles.to_owned(),
            fcs_rooms: fcs_rooms.to_owned(),
            groups: Cached::default(),
            rooms: Cached::default(),
        }
    }
}

impl TargetNames for HostNames {
    fn talkgroup(&self, tg: u32) -> Option<String> {
        let path = self.hostfiles.join(crate::talkgroups::GROUPS_FILE);
        let groups = self.groups.get(&path, |bytes| {
            crate::talkgroups::read_groups(bytes).map(|g| g.into_iter().collect())
        })?;
        groups.get(&tg).and_then(|name| clean(name))
    }

    fn reflector(&self, reflector: &str) -> Option<Reflector> {
        // A room first: `FCS00290` is never a YSF reflector's
        // `<country>-<name>`.
        let rooms = self.rooms.get(&self.fcs_rooms, |bytes| {
            let text = String::from_utf8_lossy(bytes);
            Some(
                hosts::parse_fcs_rooms(&text)
                    .into_iter()
                    .map(|room| (room.id, room.name))
                    .collect(),
            )
        });
        if let Some(name) = rooms.and_then(|r| r.get(reflector).and_then(|n| clean(n))) {
            return Some(Reflector {
                name,
                ..Reflector::default()
            });
        }
        if reflector.trim().is_empty() {
            return None;
        }
        let list = crate::apply::ysf_hosts(&self.hostfiles)?;
        let found = list.find(reflector)?;
        Some(Reflector {
            id: clean(&found.id),
            name: clean(&found.name)?,
            description: clean(&found.description),
        })
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::apply::tests::TempLayout;

    /// Names in memory.
    #[derive(Debug, Default)]
    pub(crate) struct Fake {
        pub groups: BTreeMap<u32, String>,
        pub reflectors: BTreeMap<String, Reflector>,
    }

    impl Fake {
        pub(crate) fn new() -> Self {
            Self {
                groups: [(3100, "USA Nationwide".to_owned())].into(),
                reflectors: [
                    (
                        "US-KCWIDE".to_owned(),
                        Reflector {
                            id: Some("32453".into()),
                            name: "US-KCWide".into(),
                            description: Some("Kansas City".into()),
                        },
                    ),
                    (
                        "FCS00290".to_owned(),
                        Reflector {
                            name: "Room 90".into(),
                            ..Reflector::default()
                        },
                    ),
                ]
                .into(),
            }
        }
    }

    impl TargetNames for Fake {
        fn talkgroup(&self, tg: u32) -> Option<String> {
            self.groups.get(&tg).cloned()
        }

        fn reflector(&self, reflector: &str) -> Option<Reflector> {
            self.reflectors.get(reflector).cloned()
        }
    }

    const YSF: &str = r#"{"reflectors": [
        {"designator": "32453", "country": "US", "name": "KCWide", "description": " Kansas City "},
        {"designator": "00001", "country": "DE", "name": "Bare"},
        {"designator": "1\u0007", "country": "GB", "name": "Bell\u0007", "description": "\u0007"}
    ]}"#;
    const FCS: &str =
        "# rooms\nFCS00290;Room 90;FCS002 - Room 90;;;\nFCS00100;\u{7}Deutsch\u{7} ;x;;;\n";

    fn dir(tag: &str) -> (TempLayout, HostNames) {
        let t = TempLayout::new(&format!("names-{tag}"));
        std::fs::create_dir_all(&t.paths.hostfiles_dir).unwrap();
        let names = HostNames::new(&t.paths.hostfiles_dir, &t.paths.fcs_rooms);
        (t, names)
    }

    /// Writes `text` with a modification time `age` seconds back, so two
    /// versions of a file differ even on a coarse clock.
    fn write(path: &Path, text: &str, age: u64) {
        std::fs::write(path, text).unwrap();
        let at = SystemTime::now() - std::time::Duration::from_secs(age);
        let file = std::fs::File::options().write(true).open(path).unwrap();
        file.set_modified(at).unwrap();
    }

    #[test]
    fn nothing_is_named_without_the_files() {
        let (_t, names) = dir("none");
        assert_eq!(names.talkgroup(3100), None);
        assert_eq!(names.reflector("US-KCWIDE"), None);
        assert_eq!(names.reflector("FCS00290"), None);
    }

    #[test]
    fn talkgroups_come_from_groups_txt_and_follow_the_file() {
        let (t, names) = dir("x");
        let path = t.paths.hostfiles_dir.join(crate::talkgroups::GROUPS_FILE);
        write(
            &path,
            r#"{"3100": "USA Nationwide", "91": "World-wide"}"#,
            60,
        );
        assert_eq!(names.talkgroup(3100).as_deref(), Some("USA Nationwide"));
        assert_eq!(names.talkgroup(91).as_deref(), Some("World-wide"));
        assert_eq!(names.talkgroup(92), None);
        // The owner's own file, one talkgroup a line (docs/nextion.md).
        write(&path, "3100 Nationwide\n92 Europe\n", 30);
        assert_eq!(names.talkgroup(3100).as_deref(), Some("Nationwide"));
        assert_eq!(names.talkgroup(92).as_deref(), Some("Europe"));
        assert_eq!(names.talkgroup(91), None);
        // A file that can't be read as either names nothing.
        write(&path, "not a list", 10);
        assert_eq!(names.talkgroup(3100), None);
        assert_eq!(names.talkgroup(3100), None, "remembered, not read again");
        std::fs::remove_file(&path).unwrap();
        assert_eq!(names.talkgroup(3100), None);
    }

    #[test]
    fn a_file_is_read_once_per_version() {
        let (t, names) = dir("x");
        let path = t.paths.hostfiles_dir.join(crate::talkgroups::GROUPS_FILE);
        write(&path, r#"{"3100": "USA Nationwide"}"#, 60);
        let parses = std::cell::Cell::new(0);
        let parse = |bytes: &[u8]| {
            parses.set(parses.get() + 1);
            crate::talkgroups::read_groups(bytes).map(|g| g.into_iter().collect())
        };
        assert!(names.groups.get(&path, parse).is_some());
        assert!(names.groups.get(&path, parse).is_some());
        assert_eq!(parses.get(), 1);
        write(&path, r#"{"3100": "USA"}"#, 30);
        assert!(names.groups.get(&path, parse).is_some());
        assert_eq!(parses.get(), 2);
    }

    #[test]
    fn reflectors_and_rooms_are_named_as_listed() {
        let (t, names) = dir("x");
        write(&t.paths.hostfiles_dir.join(hosts::YSF_HOSTS_FILE), YSF, 60);
        write(&t.paths.fcs_rooms, FCS, 60);
        // As YSFGateway reports it: upper case, its padding already cut.
        assert_eq!(
            names.reflector("US-KCWIDE"),
            Some(Reflector {
                id: Some("32453".into()),
                name: "US-KCWide".into(),
                description: Some("Kansas City".into()),
            })
        );
        assert_eq!(
            names.reflector("DE-BARE"),
            Some(Reflector {
                id: Some("00001".into()),
                name: "DE-Bare".into(),
                description: None,
            })
        );
        assert_eq!(
            names.reflector("FCS00290"),
            Some(Reflector {
                name: "Room 90".into(),
                ..Reflector::default()
            })
        );
        assert_eq!(names.reflector("FCS00999"), None);
        assert_eq!(names.reflector("US-NOWHERE"), None);
        assert_eq!(names.reflector(""), None);
        assert_eq!(names.reflector("   "), None);
    }

    /// Decision 44: no control characters reach the stream.
    #[test]
    fn names_are_cleaned() {
        let (t, names) = dir("x");
        write(&t.paths.hostfiles_dir.join(hosts::YSF_HOSTS_FILE), YSF, 60);
        write(&t.paths.fcs_rooms, FCS, 60);
        assert_eq!(
            names.reflector("GB-BELL\u{7}"),
            Some(Reflector {
                id: Some("1".into()),
                name: "GB-Bell".into(),
                description: None,
            })
        );
        assert_eq!(names.reflector("FCS00100").unwrap().name, "Deutsch");
        let long = "x".repeat(300);
        let path = t.paths.hostfiles_dir.join(crate::talkgroups::GROUPS_FILE);
        write(&path, &format!("5 {long}\n6 \u{7}Bell\u{7} \n"), 60);
        assert!(names.talkgroup(5).unwrap().chars().count() <= 128);
        assert_eq!(names.talkgroup(6).as_deref(), Some("Bell"));
    }

    const BM: &str = "3104.master.brandmeister.network";
    const TGIF: &str = "tgif.network";

    /// A snapshot whose station has these DMR networks.
    pub(crate) fn station(networks: &[(&str, bool)]) -> crate::feed::StationConfig {
        crate::feed::StationConfig::from_config(&config(networks))
    }

    fn named(s: &mut crate::feed::Snapshot, service: &str, msg: &serde_json::Value) -> bool {
        let fake = Fake::new();
        let src = crate::feed::Sources {
            ids: None,
            names: Some(&fake),
        };
        s.apply_with(service, msg.to_string().as_bytes(), "now", src)
    }

    fn dmr_start(dst: u64, group: &str) -> serde_json::Value {
        serde_json::json!({"DMR": {"timestamp": "t", "source": "network", "action": "start",
            "slot": 2, "src_id": 1_234_567, "dst_id": dst, "group": group, "src_info": "N0CALL"}})
    }

    #[test]
    fn a_group_call_carries_its_talkgroups_name() {
        let mut s = crate::feed::Snapshot::default();
        // Before the config is known nothing says the list fits.
        named(&mut s, "mmdvm-host", &dmr_start(3100, "yes"));
        assert_eq!(s.last_heard[0].to_name, None);
        s.set_config(Some(&station(&[(BM, true)])));
        named(&mut s, "mmdvm-host", &dmr_start(3100, "yes"));
        let call = &s.last_heard[0];
        assert_eq!(
            (call.to.as_str(), call.to_name.as_deref()),
            ("TG 3100", Some("USA Nationwide"))
        );
        let json = serde_json::to_value(call).unwrap();
        assert_eq!(json["to_name"], "USA Nationwide");
        // A talkgroup the list doesn't have: the field is left out.
        named(&mut s, "mmdvm-host", &dmr_start(4321, "yes"));
        let json = serde_json::to_value(&s.last_heard[0]).unwrap();
        assert!(json.get("to_name").is_none(), "{json}");
        // A private call to the same number is not that talkgroup.
        named(&mut s, "mmdvm-host", &dmr_start(3100, "no"));
        assert_eq!(s.last_heard[0].to, "3100");
        assert_eq!(s.last_heard[0].to_name, None);
        // Larger than any talkgroup number.
        named(&mut s, "mmdvm-host", &dmr_start(1 << 40, "yes"));
        assert_eq!(s.last_heard[0].to_name, None);
        // Without a source of names, none.
        s.apply(
            "mmdvm-host",
            dmr_start(3100, "yes").to_string().as_bytes(),
            "now",
        );
        assert_eq!(s.last_heard[0].to_name, None);
    }

    /// The same number is another talkgroup on another network.
    #[test]
    fn no_talkgroup_name_beside_a_network_without_a_list() {
        let mut s = crate::feed::Snapshot::default();
        s.set_config(Some(&station(&[(BM, true), (TGIF, true)])));
        named(&mut s, "mmdvm-host", &dmr_start(3100, "yes"));
        assert_eq!(s.last_heard[0].to_name, None);
    }

    fn ysf_link(action: &str, reflector: &str, protocol: &str) -> serde_json::Value {
        serde_json::json!({"link": {"timestamp": "t", "action": action, "reason": "startup",
            "reflector": reflector, "protocol": protocol}})
    }

    fn ysf_start(source: &str) -> serde_json::Value {
        serde_json::json!({"YSF": {"timestamp": "t", "src_callsign": "WA4IRU    ",
            "source": source, "action": "start", "dg-id": 0, "reflector": "WA4IRU    "}})
    }

    #[test]
    fn a_ysf_link_and_its_network_calls_carry_the_reflectors_name() {
        let mut s = crate::feed::Snapshot::default();
        assert!(named(
            &mut s,
            "ysf-gateway",
            &ysf_link("linking", "US-KCWIDE       ", "ysf")
        ));
        let json = serde_json::to_value(s.ysf_gateway.as_ref().unwrap()).unwrap();
        assert_eq!(json["reflector"], "US-KCWIDE");
        assert_eq!(json["reflector_id"], "32453");
        assert_eq!(json["reflector_name"], "US-KCWide");
        assert_eq!(json["reflector_description"], "Kansas City");
        named(&mut s, "mmdvm-host", &ysf_start("network"));
        let call = &s.last_heard[0];
        assert_eq!(
            (call.to.as_str(), call.to_name.as_deref()),
            ("US-KCWIDE", Some("US-KCWide"))
        );
        // The hotspot's own radio: a DG-ID, which has no name.
        named(&mut s, "mmdvm-host", &ysf_start("rf"));
        assert_eq!(s.last_heard[0].to_name, None);

        // An FCS room has a name and no other ID.
        named(
            &mut s,
            "ysf-gateway",
            &ysf_link("relinking", "FCS00290", "fcs"),
        );
        let json = serde_json::to_value(s.ysf_gateway.as_ref().unwrap()).unwrap();
        assert_eq!(json["reflector_name"], "Room 90");
        assert!(json.get("reflector_id").is_none(), "{json}");
        assert!(json.get("reflector_description").is_none(), "{json}");
        named(&mut s, "mmdvm-host", &ysf_start("network"));
        assert_eq!(s.last_heard[0].to_name.as_deref(), Some("Room 90"));

        // A reflector the list doesn't have: every name field is left out.
        named(
            &mut s,
            "ysf-gateway",
            &ysf_link("relinking", "XX-UNLISTED", "ysf"),
        );
        let json = serde_json::to_value(s.ysf_gateway.as_ref().unwrap()).unwrap();
        assert_eq!(json["reflector"], "XX-UNLISTED");
        assert!(json.get("reflector_name").is_none(), "{json}");
        named(&mut s, "mmdvm-host", &ysf_start("network"));
        assert_eq!(s.last_heard[0].to, "XX-UNLISTED");
        assert_eq!(s.last_heard[0].to_name, None);

        // Unlinked: nothing left to name.
        let unlinked = serde_json::json!({"link": {"timestamp": "t", "action": "unlinked"}});
        named(&mut s, "ysf-gateway", &unlinked);
        let json = serde_json::to_value(s.ysf_gateway.as_ref().unwrap()).unwrap();
        assert!(json.get("reflector_name").is_none(), "{json}");
    }

    /// The example config with these DMR networks: address and enabled.
    fn config(networks: &[(&str, bool)]) -> Config {
        let tables: Vec<String> = networks
            .iter()
            .enumerate()
            .map(|(i, (address, enabled))| {
                format!(
                    "\n[[dmr.networks]]\nname = \"N{i}\"\nenabled = {enabled}\naddress = \"{address}\"\npassword = \"x\"\n"
                )
            })
            .collect();
        let text = format!("{}{}", crate::apply::tests::EXAMPLE, tables.concat());
        ferrospot_config::load_toml(&text).unwrap()
    }

    #[test]
    fn the_list_fits_only_brandmeister_or_an_own_file() {
        assert!(applies(&config(&[(BM, true)])));
        assert!(applies(&config(&[(BM, true), (TGIF, false)])));
        assert!(!applies(&config(&[(BM, true), (TGIF, true)])));
        assert!(!applies(&config(&[(TGIF, true)])));
        assert!(!applies(&config(&[(BM, false)])), "no network in use");
        assert!(!applies(&config(&[])));
        let mut own = config(&[(TGIF, true)]);
        own.hostfiles.talkgroups.enabled = false;
        assert!(applies(&own), "the owner's own file");
    }
}
