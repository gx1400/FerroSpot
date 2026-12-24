//! Naming callers from the DMR ID database (#184).

use std::collections::HashMap;
use std::sync::Arc;

use super::*;
use crate::dmrid::{Caller, Lookup};

/// A database in memory; `broken` makes every lookup fail.
#[derive(Debug, Default)]
struct Fake {
    ids: HashMap<u32, Caller>,
    broken: bool,
}

impl Fake {
    fn with(callers: &[(u32, &str, &str, &str)]) -> Self {
        let ids = callers
            .iter()
            .map(|&(id, callsign, name, city)| {
                (
                    id,
                    Caller {
                        id,
                        callsign: callsign.into(),
                        name: name.into(),
                        city: city.into(),
                        state: if city.is_empty() {
                            String::new()
                        } else {
                            "Missouri".into()
                        },
                        country: if city.is_empty() {
                            String::new()
                        } else {
                            "United States".into()
                        },
                    },
                )
            })
            .collect();
        Self { ids, broken: false }
    }
}

/// Callers from `ids`, no talkgroup or reflector names.
fn by(ids: &Fake) -> Sources<'_> {
    Sources {
        ids: Some(ids),
        names: None,
    }
}

impl Lookup for Fake {
    fn by_id(&self, id: u32) -> std::io::Result<Option<Caller>> {
        if self.broken {
            return Err(std::io::Error::other("disk gone"));
        }
        Ok(self.ids.get(&id).cloned())
    }

    fn by_callsign(&self, callsign: &str) -> std::io::Result<Option<Caller>> {
        if self.broken {
            return Err(std::io::Error::other("disk gone"));
        }
        let cs = callsign
            .split('/')
            .next()
            .unwrap_or_default()
            .to_ascii_uppercase();
        Ok(self.ids.values().find(|c| c.callsign == cs).cloned())
    }
}

fn dmr_start(src: u64, info: &str) -> String {
    format!(
        r#"{{"DMR":{{"timestamp":"2026-12-19T12:00:00Z","source":"network","action":"start","slot":2,"src_id":{src},"dst_id":313136,"group":"yes","src_info":"{info}"}}}}"#
    )
}

fn ysf_start(callsign: &str) -> String {
    format!(
        r#"{{"YSF":{{"timestamp":"2026-12-19T12:01:00Z","source":"rf","action":"start","src_callsign":"{callsign}","dg-id":0}}}}"#
    )
}

fn fake() -> Fake {
    Fake::with(&[
        (3_212_661, "W6IDK", "Jason", "Frenchtown"),
        (3_027_335, "K0ABC", "", ""),
        (3_100_000, "NZ0P", "Derek", "Kansas City"),
    ])
}

#[test]
fn a_dmr_call_gets_callsign_name_and_location() {
    let ids = fake();
    let mut s = Snapshot::default();
    assert!(s.apply_with(
        "mmdvm-host",
        dmr_start(3_212_661, "3212661").as_bytes(),
        "t",
        by(&ids)
    ));
    let c = &s.last_heard[0];
    assert_eq!(c.from, "W6IDK");
    assert_eq!(c.from_id, Some(3_212_661));
    assert_eq!(c.name.as_deref(), Some("Jason"));
    assert_eq!(
        c.location.as_deref(),
        Some("Frenchtown, Missouri, United States")
    );
    assert_eq!(c.lookup, Some(CallerLookup::Found));
    let json = serde_json::to_value(c).unwrap();
    assert_eq!(json["lookup"], "found");
    assert_eq!(json["name"], "Jason");
    // No name or location in the database: left out.
    s.apply_with(
        "mmdvm-host",
        dmr_start(3_027_335, "").as_bytes(),
        "t",
        by(&ids),
    );
    let c = &s.last_heard[0];
    assert_eq!(
        (c.from.as_str(), &c.name, &c.location),
        ("K0ABC", &None, &None)
    );
}

#[test]
fn unknown_ids_stay_numeric_and_say_so() {
    let ids = fake();
    let mut s = Snapshot::default();
    s.apply_with(
        "mmdvm-host",
        dmr_start(1_234_567, "1234567").as_bytes(),
        "t",
        by(&ids),
    );
    let c = &s.last_heard[0];
    assert_eq!(
        (c.from.as_str(), c.lookup),
        ("1234567", Some(CallerLookup::NotFound))
    );
    assert_eq!(serde_json::to_value(c).unwrap()["lookup"], "not_found");
    // An ID past 32 bits can't be in the database.
    s.apply_with(
        "mmdvm-host",
        dmr_start(1 << 40, "").as_bytes(),
        "t",
        by(&ids),
    );
    assert_eq!(s.last_heard[0].lookup, Some(CallerLookup::NotFound));
    // Without a database nothing is claimed.
    s.apply_with(
        "mmdvm-host",
        dmr_start(3_212_661, "3212661").as_bytes(),
        "t",
        Sources::default(),
    );
    let c = &s.last_heard[0];
    assert_eq!((c.from.as_str(), c.lookup), ("3212661", None));
    assert!(serde_json::to_value(c).unwrap().get("lookup").is_none());
}

#[test]
fn a_failing_database_leaves_the_call_alone() {
    let ids = Fake {
        broken: true,
        ..fake()
    };
    let mut s = Snapshot::default();
    s.apply_with(
        "mmdvm-host",
        dmr_start(3_212_661, "3212661").as_bytes(),
        "t",
        by(&ids),
    );
    assert_eq!(
        (s.last_heard[0].from.as_str(), s.last_heard[0].lookup),
        ("3212661", None)
    );
}

#[test]
fn ysf_callers_get_name_and_location_by_callsign() {
    let ids = fake();
    let mut s = Snapshot::default();
    s.apply_with("mmdvm-host", ysf_start("nz0p/m").as_bytes(), "t", by(&ids));
    let c = &s.last_heard[0];
    assert_eq!(c.from, "nz0p/m", "the callsign as sent");
    assert_eq!(c.name.as_deref(), Some("Derek"));
    assert_eq!(c.lookup, Some(CallerLookup::Found));
    s.apply_with("mmdvm-host", ysf_start("KD0SIM").as_bytes(), "t", by(&ids));
    assert_eq!(s.last_heard[0].lookup, Some(CallerLookup::NotFound));
    // A call without a callsign isn't looked up.
    s.apply_with("mmdvm-host", ysf_start("").as_bytes(), "t", by(&ids));
    assert_eq!(s.last_heard[0].lookup, None);
}

#[test]
fn a_new_database_names_the_calls_already_listed() {
    let feed = Feed::default();
    feed.apply(
        "mmdvm-host",
        dmr_start(3_212_661, "3212661").as_bytes(),
        "t",
    );
    feed.apply("mmdvm-host", ysf_start("").as_bytes(), "t");
    assert!(feed.callers().is_none());
    assert_eq!(
        feed.busy_modes(std::time::Duration::ZERO),
        ["DMR".to_owned(), "YSF".to_owned()].into()
    );
    let mut changes = feed.subscribe();
    feed.set_callers(Some(Arc::new(fake())));
    assert!(changes.try_recv().is_ok(), "the change is announced");
    let calls = feed.snapshot().last_heard;
    assert_eq!(calls[1].from, "W6IDK");
    assert_eq!(calls[0].lookup, None, "nothing to look up");
    // Calls already named are not looked up again; nothing changes.
    feed.set_callers(Some(Arc::new(fake())));
    assert!(changes.try_recv().is_err());
    // New calls use the database.
    feed.apply("mmdvm-host", dmr_start(3_100_000, "").as_bytes(), "t2");
    assert_eq!(feed.snapshot().last_heard[0].from, "NZ0P");
    feed.set_callers(None);
    assert!(feed.callers().is_none());
}

// --- The station's own IDs against the database (#441) ---------------------

/// A config with DMR on, BM logging in with the station's ID plus ESSID 01
/// (`essid`, so the checked login follows the station ID, #622),
/// and TGIF with an ID of its own.
fn station(callsign: &str, dmr_id: u32, download: bool) -> StationConfig {
    let toml = format!(
        r#"
[station]
callsign = "{callsign}"
dmr_id = {dmr_id}
[modem]
kind = "null"
[rf]
rx_frequency_hz = 438800000
tx_frequency_hz = 438800000
[dmr]
enabled = true
[[dmr.networks]]
name = "BM"
address = "3104.master.brandmeister.network"
essid = 1
password = "p"
[[dmr.networks]]
name = "TGIF"
address = "tgif.network"
id = 3027335
password = "p"
[[dmr.networks]]
name = "Off"
enabled = false
address = "off.example"
id = 1234567
[hostfiles.dmr_ids]
enabled = {download}
"#
    );
    StationConfig::from_config(&ferrospot_config::load_toml(&toml).expect("valid config"))
}

/// (ID, network, verdict, listed) of each ID checked, or `None` while unknown.
type Seen = Vec<(
    u32,
    Option<String>,
    crate::dmrid::check::Verdict,
    Option<String>,
)>;

fn seen(feed: &Feed) -> Option<Seen> {
    let check = feed.snapshot().station?.radioid?;
    Some(
        check
            .ids
            .into_iter()
            .map(|r| (r.id, r.network, r.result, r.listed))
            .collect(),
    )
}

#[test]
fn the_station_ids_are_checked_once_the_database_loads() {
    use crate::dmrid::check::Verdict::{Ok, Other};
    let feed = Feed::default();
    feed.set_config(Some(&station("NZ0P", 3_100_000, true)));
    assert_eq!(seen(&feed), None, "unknown before the database loads");
    let json = serde_json::to_value(feed.snapshot()).expect("serialises");
    assert!(json["station"].get("radioid").is_none(), "{json}");
    let mut changes = feed.subscribe();
    feed.set_callers(Some(Arc::new(fake())));
    assert!(changes.try_recv().is_ok(), "the result is announced");
    // BM's ESSID stands for the station's ID, checked once; TGIF's own ID
    // belongs to K0ABC; the network that is off is left out.
    assert_eq!(
        seen(&feed),
        Some(vec![
            (3_100_000, None, Ok, None),
            (3_027_335, Some("TGIF".into()), Other, Some("K0ABC".into())),
        ])
    );
    // The same database again: nothing changes.
    feed.set_callers(Some(Arc::new(fake())));
    assert!(changes.try_recv().is_err());
}

#[test]
fn applying_a_config_checks_it_again() {
    use crate::dmrid::check::Verdict::{Missing, Other};
    let feed = Feed::default();
    feed.set_callers(Some(Arc::new(fake())));
    // A typo in the callsign.
    feed.set_config(Some(&station("NZ0R", 3_100_000, true)));
    let got = seen(&feed).expect("checked");
    assert_eq!(got[0], (3_100_000, None, Other, Some("NZ0P".into())));
    assert_eq!(
        feed.snapshot()
            .station
            .and_then(|s| s.radioid)
            .map(|r| r.callsign),
        Some("NZ0R".into())
    );
    // A typo in the ID: not in the database.
    feed.set_config(Some(&station("NZ0P", 3_100_009, true)));
    let got = seen(&feed).expect("checked");
    assert_eq!(got[0], (3_100_009, None, Missing, None));
    // Download off: an old copy may miss a new ID, so no verdict.
    feed.set_config(Some(&station("NZ0P", 3_100_009, false)));
    assert_eq!(seen(&feed), None);
    // No config: nothing to check.
    feed.set_config(None);
    assert_eq!(feed.snapshot().station, None);
}

#[test]
fn a_failing_database_says_nothing_about_the_ids() {
    let feed = Feed::default();
    feed.set_config(Some(&station("NZ0P", 3_100_000, true)));
    feed.set_callers(Some(Arc::new(Fake {
        broken: true,
        ..fake()
    })));
    assert_eq!(seen(&feed), None);
    // A database before any config: nothing to check yet.
    let feed = Feed::default();
    feed.set_callers(Some(Arc::new(fake())));
    assert_eq!(feed.snapshot().station, None);
}
