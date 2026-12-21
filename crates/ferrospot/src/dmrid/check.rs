//! Is the station's DMR ID in `RadioID.net`'s database, and under its
//! callsign (#441)? A typo in the callsign or the ID, an old ID or one
//! `RadioID` dropped at its yearly check stops every DMR login, and the
//! networks only say the login failed.
//!
//! The check runs on the hotspot against the local copy of the database
//! (#184), with no network call of its own (NFR-3), each ID one indexed
//! lookup. `feed.rs` runs it again when the database is loaded or replaced
//! and when a config is applied.

use std::io;

use serde::Serialize;

use super::Lookup;

/// What `RadioID` says about one ID.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Verdict {
    /// Listed for the station's callsign.
    Ok,
    /// Not in the database.
    Missing,
    /// Listed for another callsign.
    Other,
}

/// One ID the station logs in with, as `RadioID` lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IdResult {
    /// The ID looked up: the login ID, without its ESSID.
    pub id: u32,
    /// The first DMR network that logs in with it (its own `id`); absent
    /// for the station's DMR ID, which comes first.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub network: Option<String>,
    pub result: Verdict,
    /// For [`Verdict::Other`]: the callsign `RadioID` has for the ID.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub listed: Option<String>,
}

/// The station's IDs against the database.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IdCheck {
    /// The station's callsign the IDs were checked against.
    pub callsign: String,
    /// The station's DMR ID first, then each enabled network's own ID that
    /// stands for another one, each ID once.
    pub ids: Vec<IdResult>,
}

/// The ID `RadioID` lists for a login ID: a 7-digit ID as it is, a 9-digit
/// one (an ID with a two-digit ESSID, `313713601`) without its last two
/// digits. `None` for any other length, which `RadioID`'s user list doesn't
/// hold (repeaters have 6 digits) or which can't be told apart from an ESSID
/// reliably (8 digits): those are not checked rather than warned about.
#[must_use]
pub const fn radioid_base(id: u32) -> Option<u32> {
    match id {
        1_000_000..=9_999_999 => Some(id),
        100_000_000..=999_999_999 => Some(id / 100),
        _ => None,
    }
}

/// Check `station_id` and the `networks`' own IDs (name, login ID) against
/// `ids` for `callsign`. An ID that isn't checked ([`radioid_base`]) is left
/// out; a failing lookup fails the whole check, which then says nothing.
pub fn check(
    callsign: &str,
    station_id: u32,
    networks: &[(&str, u32)],
    ids: &dyn Lookup,
) -> io::Result<IdCheck> {
    let mut out: Vec<IdResult> = Vec::new();
    let logins = std::iter::once((None, station_id))
        .chain(networks.iter().map(|&(name, id)| (Some(name), id)));
    for (network, login) in logins {
        let Some(id) = radioid_base(login) else {
            continue;
        };
        if out.iter().any(|r| r.id == id) {
            continue;
        }
        let (result, listed) = match ids.by_id(id)? {
            None => (Verdict::Missing, None),
            Some(c) if c.callsign.trim().eq_ignore_ascii_case(callsign.trim()) => {
                (Verdict::Ok, None)
            }
            Some(c) => (Verdict::Other, Some(c.callsign)),
        };
        out.push(IdResult {
            id,
            network: network.map(str::to_owned),
            result,
            listed,
        });
    }
    Ok(IdCheck {
        callsign: callsign.to_owned(),
        ids: out,
    })
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;
    use crate::dmrid::Caller;

    /// A database in memory; `broken` makes every lookup fail.
    #[derive(Debug, Default)]
    struct Fake {
        ids: HashMap<u32, String>,
        broken: bool,
    }

    impl Lookup for Fake {
        fn by_id(&self, id: u32) -> io::Result<Option<Caller>> {
            if self.broken {
                return Err(io::Error::other("disk gone"));
            }
            Ok(self.ids.get(&id).map(|callsign| Caller {
                id,
                callsign: callsign.clone(),
                name: String::new(),
                city: String::new(),
                state: String::new(),
                country: String::new(),
            }))
        }

        fn by_callsign(&self, _: &str) -> io::Result<Option<Caller>> {
            Ok(None)
        }
    }

    fn fake() -> Fake {
        Fake {
            ids: [
                (3_100_000, "N0CALL".to_owned()),
                (3_100_001, "K1ABC".to_owned()),
            ]
            .into(),
            broken: false,
        }
    }

    fn one(r: &IdCheck) -> (u32, Verdict, Option<&str>) {
        let r = r.ids.first().expect("one result");
        (r.id, r.result, r.listed.as_deref())
    }

    #[test]
    fn each_verdict() {
        let ids = fake();
        let ok = check("N0CALL", 3_100_000, &[], &ids).expect("lookup works");
        assert_eq!(one(&ok), (3_100_000, Verdict::Ok, None));
        // Case and stray spaces don't matter.
        let ok = check(" n0call", 3_100_000, &[], &ids).expect("lookup works");
        assert_eq!(one(&ok).1, Verdict::Ok);
        let other = check("N0CLL", 3_100_000, &[], &ids).expect("lookup works");
        assert_eq!(one(&other), (3_100_000, Verdict::Other, Some("N0CALL")));
        assert_eq!(other.callsign, "N0CLL");
        let missing = check("N0CALL", 3_199_999, &[], &ids).expect("lookup works");
        assert_eq!(one(&missing), (3_199_999, Verdict::Missing, None));
    }

    #[test]
    fn the_json_shape() {
        let ids = fake();
        let r = check("N0CLL", 3_100_000, &[("TGIF", 3_100_002)], &ids).expect("lookup works");
        assert_eq!(
            serde_json::to_value(&r).expect("serialises"),
            serde_json::json!({
                "callsign": "N0CLL",
                "ids": [
                    { "id": 3_100_000, "result": "other", "listed": "N0CALL" },
                    { "id": 3_100_002, "network": "TGIF", "result": "missing" },
                ],
            })
        );
    }

    #[test]
    fn an_essid_is_checked_as_its_base_id_once() {
        assert_eq!(radioid_base(313_713_601), Some(3_137_136));
        assert_eq!(radioid_base(3_137_136), Some(3_137_136));
        assert_eq!(radioid_base(31_371_361), None, "8 digits: not checked");
        assert_eq!(radioid_base(310_996), None, "a repeater's 6 digits");
        assert_eq!(radioid_base(0), None);
        let ids = fake();
        // BM logs in with the station's ID plus ESSID 01: the same ID, once,
        // under the station; DMR+ with TGIF's ID plus another ESSID: once,
        // under TGIF. Each network's ID field finds its result by base ID
        // (`fieldProblem`, web/src/stationId.ts), so BM's and DMR+'s warn too.
        let r = check(
            "N0CALL",
            3_100_000,
            &[
                ("BM", 310_000_001),
                ("TGIF", 310_000_101),
                ("FreeDMR", 31_000_001),
                ("DMR+", 310_000_102),
            ],
            &ids,
        )
        .expect("lookup works");
        let got: Vec<_> = r
            .ids
            .iter()
            .map(|r| (r.id, r.network.as_deref(), r.result))
            .collect();
        assert_eq!(
            got,
            [
                (3_100_000, None, Verdict::Ok),
                (3_100_001, Some("TGIF"), Verdict::Other),
            ]
        );
        // A station ID that isn't checked leaves only the networks'.
        let r = check("N0CALL", 310_996, &[("BM", 310_000_001)], &ids).expect("lookup works");
        assert_eq!(r.ids.len(), 1);
        assert_eq!(r.ids[0].network.as_deref(), Some("BM"));
    }

    #[test]
    fn a_failing_lookup_fails_the_check() {
        let ids = Fake {
            broken: true,
            ..fake()
        };
        assert!(check("N0CALL", 3_100_000, &[], &ids).is_err());
        // Nothing looked up, nothing to fail.
        let r = check("N0CALL", 1, &[], &ids).expect("no lookup");
        assert_eq!(r.ids.len(), 0, "nothing checked");
        // The Fake's by_callsign, never used by the check.
        assert!(fake().by_callsign("N0CALL").expect("works").is_none());
    }
}
