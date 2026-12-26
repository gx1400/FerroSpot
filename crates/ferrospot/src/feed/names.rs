//! Names for what a call is to and what the hotspot is linked to (#245):
//! a screen shows `TG 3100 · USA Nationwide`, not only numbers, without a
//! copy of the host files of its own.
//!
//! The names come from the host files already on the hotspot, read from
//! disk and kept in memory until a file's size or modification time
//! changes. Nothing is fetched here (NFR-3, docs/hostfiles.md):
//!
//! - talkgroups from `groups.txt` (`crate::talkgroups`, #219), about 1,900
//!   names. That list is `BrandMeister`'s, so the feed asks only where it
//!   fits the networks ([`applies`]).
//!
//! Private calls have no list, so those get no name. Every name is cleaned
//! like the feed's other strings (decision 44) and left out when unknown.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::SystemTime;

use ferrospot_config::Config;

use super::sanitize_trimmed;

/// Where the names come from: the host files ([`HostNames`]), or a test's
/// own list.
pub trait TargetNames: Send + Sync + std::fmt::Debug {
    /// The name of talkgroup `tg`.
    fn talkgroup(&self, tg: u32) -> Option<String>;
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

/// The names in the host-file directory.
#[derive(Debug)]
pub struct HostNames {
    hostfiles: PathBuf,
    groups: Cached<BTreeMap<u32, String>>,
}

impl HostNames {
    #[must_use]
    pub fn new(hostfiles: &Path) -> Self {
        Self {
            hostfiles: hostfiles.to_owned(),
            groups: Cached::default(),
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
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::apply::tests::TempLayout;

    /// Names in memory.
    #[derive(Debug, Default)]
    pub(crate) struct Fake {
        pub groups: BTreeMap<u32, String>,
    }

    impl Fake {
        pub(crate) fn new() -> Self {
            Self {
                groups: [(3100, "USA Nationwide".to_owned())].into(),
            }
        }
    }

    impl TargetNames for Fake {
        fn talkgroup(&self, tg: u32) -> Option<String> {
            self.groups.get(&tg).cloned()
        }
    }

    fn dir(tag: &str) -> (TempLayout, HostNames) {
        let t = TempLayout::new(&format!("names-{tag}"));
        std::fs::create_dir_all(&t.paths.hostfiles_dir).unwrap();
        let names = HostNames::new(&t.paths.hostfiles_dir);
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

    /// Decision 44: no control characters reach the stream, and no name is
    /// longer than the feed's other strings.
    #[test]
    fn names_are_cleaned() {
        let (t, names) = dir("clean");
        let path = t.paths.hostfiles_dir.join(crate::talkgroups::GROUPS_FILE);
        let long = "x".repeat(300);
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
