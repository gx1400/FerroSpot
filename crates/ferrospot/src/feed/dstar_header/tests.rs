//! Fixtures: the two lines rig-zero's MMDVM-Host logged in the D-Star
//! on-air test of 2026-12-22 (a TH-D74, board card `t_fadce1b6`), byte for
//! byte after the G4KLX prefix (the milliseconds weren't recorded), and
//! lines built from the pinned format strings (`DStarControl.cpp`) with
//! synthetic callsigns.

use super::*;
use crate::feed::{Feed, StationConfig};

/// 18:15:10Z: the radio in plain DV, not DR.
const RIG_ZERO_NOT_REPEATER: &str =
    "M: 2026-12-22 18:15:10.000 D-Star, non repeater RF header received from NZ0P    ";
/// 18:36:55Z: `NZ0P  B ` (2 spaces, B in place 7, 1 trailing space).
const RIG_ZERO_WRONG_RPT1: &str = "M: 2026-12-22 18:36:55.000 D-Star, received RF header for wrong repeater (NZ0P  B ) from NZ0P    ";

fn header(kind: IgnoredKind, call: &str, rpt1: Option<&str>) -> Header {
    Header {
        kind,
        call: call.to_owned(),
        rpt1: rpt1.map(str::to_owned),
    }
}

/// `%8.8s` of a callsign: padded to 8 on the right.
fn field(call: &str) -> String {
    format!("{call:<8}")
}

#[test]
fn the_rig_zero_lines_are_read() {
    assert_eq!(
        parse("mmdvm-host", RIG_ZERO_NOT_REPEATER.as_bytes()),
        Some((
            header(IgnoredKind::NotRepeater, "NZ0P", None),
            "2026-12-22T18:15:10.000Z".to_owned()
        ))
    );
    let (wrong, at) = parse("mmdvm-host", RIG_ZERO_WRONG_RPT1.as_bytes()).expect("read");
    // Exactly as received: never trimmed or re-padded.
    assert_eq!(
        wrong,
        header(IgnoredKind::WrongRepeater, "NZ0P", Some("NZ0P  B "))
    );
    assert_eq!(at, "2026-12-22T18:36:55.000Z");
}

#[test]
fn calls_of_3_to_7_characters_are_read() {
    for call in ["W1A", "N0CA", "W0ABC", "KD0ABC", "KD0ABCD"] {
        let not = format!(
            "M: 2026-12-22 18:00:00.123 D-Star, non repeater RF header received from {}",
            field(call)
        );
        let (h, _) = parse("mmdvm-host", not.as_bytes()).expect(call);
        assert_eq!(h, header(IgnoredKind::NotRepeater, call, None));
        // A wrong module letter: the call is right, the module isn't.
        let rpt1 = format!("{call:<7}C");
        let wrong = format!(
            "M: 2026-12-22 18:00:00.123 D-Star, received RF header for wrong repeater ({rpt1}) from {}\n",
            field(call)
        );
        let (h, _) = parse("mmdvm-host", wrong.as_bytes()).expect(call);
        assert_eq!(h, header(IgnoredKind::WrongRepeater, call, Some(&rpt1)));
    }
}

#[test]
fn other_lines_are_not_notices() {
    for line in [
        // An accepted header (rig-zero, 18:44:06Z).
        "M: 2026-12-22 18:44:06.522 D-Star, received RF header from NZ0P    /D74  to        E",
        // No time.
        "M: D-Star, non repeater RF header received from NZ0P    ",
        // No callsign.
        "M: 2026-12-22 18:15:10.000 D-Star, non repeater RF header received from         ",
        // Fields wider than `%8.8s`.
        "M: 2026-12-22 18:15:10.000 D-Star, non repeater RF header received from NZ0P/LONGER",
        "M: 2026-12-22 18:36:55.000 D-Star, received RF header for wrong repeater (NZ0P    BB) from NZ0P    ",
        "M: 2026-12-22 18:36:55.000 D-Star, received RF header for wrong repeater () from NZ0P    ",
        "M: 2026-12-22 18:36:55.000 D-Star, received RF header for wrong repeater (NZ0P  B )",
        "M: 2026-12-22 18:36:55.000 D-Star, received RF header for wrong repeater (NZ0P\u{1b}  B) from NZ0P    ",
        "M: 2026-12-22 18:36:55.000 D-Star, received RF header for wrong repeater (NZ0P   B) from N\u{7}0P    ",
        // No prefix at all.
        "D-Star, non repeater RF header received from NZ0P    ",
    ] {
        assert_eq!(parse("mmdvm-host", line.as_bytes()), None, "{line:?}");
    }
    // Only MMDVM-Host's lines.
    assert_eq!(parse("ysf-gateway", RIG_ZERO_NOT_REPEATER.as_bytes()), None);
    assert_eq!(parse("mmdvm-host", &[0xff, 0xfe]), None);
}

fn config(dstar: bool) -> StationConfig {
    let mut c = ferrospot_config::load_toml(include_str!("../../../../../examples/ferrospot.toml"))
        .expect("the example config loads");
    c.station.callsign = "NZ0P".to_owned();
    c.dstar.enabled = dstar;
    c.dstar.module = "B".to_owned();
    StationConfig::from_config(&c)
}

fn feed() -> Feed {
    let feed = Feed::default();
    feed.set_config(Some(&config(true)));
    feed
}

fn notice(feed: &Feed) -> Option<DstarIgnored> {
    feed.snapshot().dstar_ignored
}

fn rf_start(feed: &Feed, source: &str, call: &str) {
    let msg = format!(
        r#"{{"D-Star":{{"timestamp":"2026-12-22T18:44:06.522Z","source":"{source}","action":"start","src_callsign":"{}","src_ext":"D74 ","dst_callsign":"       E"}}}}"#,
        field(call)
    );
    feed.apply("mmdvm-host", msg.as_bytes(), "now");
}

#[test]
fn the_station_names_its_dstar_module_only_while_dstar_is_on() {
    let on = config(true).station.dstar.expect("D-Star on");
    assert_eq!((on.callsign.as_str(), on.module.as_str()), ("NZ0P", "B"));
    assert_eq!(config(false).station.dstar, None);
    let json = serde_json::to_value(feed().snapshot()).expect("serialises");
    assert_eq!(
        json["station"]["dstar"],
        serde_json::json!({"callsign": "NZ0P", "module": "B"})
    );
}

#[test]
fn an_ignored_header_shows_and_is_announced() {
    let feed = feed();
    let mut events = feed.hub().subscribe();
    feed.log("mmdvm-host", RIG_ZERO_WRONG_RPT1.as_bytes());
    let want = DstarIgnored {
        kind: IgnoredKind::WrongRepeater,
        call: "NZ0P".to_owned(),
        rpt1: Some("NZ0P  B ".to_owned()),
        at: "2026-12-22T18:36:55.000Z".to_owned(),
    };
    assert_eq!(notice(&feed), Some(want));
    let event = events.try_recv().expect("a modem event");
    assert_eq!(event.kind, crate::stream::Kind::Modem);
    let data: serde_json::Value = serde_json::from_str(&event.data).expect("JSON");
    assert_eq!(
        data["dstar_ignored"],
        serde_json::json!({"kind": "wrong_repeater", "call": "NZ0P", "rpt1": "NZ0P  B ", "at": "2026-12-22T18:36:55.000Z"})
    );
    // A simplex header has no RPT1 field.
    feed.log("mmdvm-host", RIG_ZERO_NOT_REPEATER.as_bytes());
    let json = serde_json::to_value(feed.snapshot()).expect("serialises");
    assert_eq!(
        json["dstar_ignored"],
        serde_json::json!({"kind": "not_repeater", "call": "NZ0P", "at": "2026-12-22T18:15:10.000Z"})
    );
}

#[tokio::test(start_paused = true)]
async fn a_repeat_within_two_minutes_only_moves_the_time() {
    let feed = feed();
    feed.log("mmdvm-host", RIG_ZERO_WRONG_RPT1.as_bytes());
    let mut events = feed.hub().subscribe();
    let again = RIG_ZERO_WRONG_RPT1.replace("18:36:55.000", "18:37:30.000");
    feed.log("mmdvm-host", again.as_bytes());
    assert_eq!(
        notice(&feed).map(|n| n.at).as_deref(),
        Some("2026-12-22T18:37:30.000Z")
    );
    assert!(events.try_recv().is_err(), "no event for a repeat");
    // A different sent value is a new notice, announced at once.
    let other = RIG_ZERO_WRONG_RPT1.replace("(NZ0P  B )", "(NZ0P   C)");
    feed.log("mmdvm-host", other.as_bytes());
    assert_eq!(
        notice(&feed).and_then(|n| n.rpt1).as_deref(),
        Some("NZ0P   C")
    );
    assert!(events.try_recv().is_ok(), "a new value is announced");
    // After the window, the same one again is announced.
    tokio::time::advance(REPEAT_WINDOW).await;
    let later = other.replace("18:36:55.000", "18:39:00.000");
    feed.log("mmdvm-host", later.as_bytes());
    assert!(events.try_recv().is_ok(), "announced after the window");
    // Within the window, the other kind replaces it, announced.
    feed.log("mmdvm-host", RIG_ZERO_NOT_REPEATER.as_bytes());
    assert_eq!(
        notice(&feed).map(|n| n.kind),
        Some(IgnoredKind::NotRepeater)
    );
    assert!(events.try_recv().is_ok(), "another kind is announced");
}

#[test]
fn an_accepted_rf_call_from_that_callsign_clears_it() {
    let feed = feed();
    feed.log("mmdvm-host", RIG_ZERO_WRONG_RPT1.as_bytes());
    rf_start(&feed, "rf", "N0CALL");
    assert!(notice(&feed).is_some(), "another callsign leaves it");
    rf_start(&feed, "network", "NZ0P");
    assert!(notice(&feed).is_some(), "a network call leaves it");
    let mut events = feed.hub().subscribe();
    rf_start(&feed, "rf", "NZ0P");
    assert_eq!(notice(&feed), None);
    let cleared = std::iter::from_fn(|| events.try_recv().ok())
        .find(|e| e.kind == crate::stream::Kind::Modem)
        .expect("a modem event");
    let data: serde_json::Value = serde_json::from_str(&cleared.data).expect("JSON");
    assert_eq!(data["dstar_ignored"], serde_json::Value::Null);
    assert!(
        data.as_object()
            .is_some_and(|o| o.contains_key("dstar_ignored"))
    );

    // A MY with a suffix keeps it: only the same call, `/P` and all, clears.
    let portable = RIG_ZERO_WRONG_RPT1.replace("from NZ0P    ", "from DL1AB/P ");
    feed.log("mmdvm-host", portable.as_bytes());
    assert_eq!(notice(&feed).map(|n| n.call).as_deref(), Some("DL1AB/P"));
    rf_start(&feed, "rf", "DL1AB");
    assert!(notice(&feed).is_some(), "DL1AB isn't DL1AB/P");
    rf_start(&feed, "rf", "DL1AB/P ");
    assert_eq!(notice(&feed), None);

    // A leading space on either side doesn't stop it.
    let spaced = RIG_ZERO_WRONG_RPT1.replace("from NZ0P    ", "from  NZ0P   ");
    feed.log("mmdvm-host", spaced.as_bytes());
    assert!(notice(&feed).is_some());
    rf_start(&feed, "rf", "NZ0P");
    assert_eq!(notice(&feed), None);
}

#[test]
fn no_notice_while_dstar_is_off() {
    let feed = Feed::default();
    feed.set_config(Some(&config(false)));
    feed.log("mmdvm-host", RIG_ZERO_WRONG_RPT1.as_bytes());
    assert_eq!(notice(&feed), None);
    // Turning D-Star off clears one on show.
    let feed = self::feed();
    feed.log("mmdvm-host", RIG_ZERO_NOT_REPEATER.as_bytes());
    assert!(notice(&feed).is_some());
    feed.set_config(Some(&config(false)));
    assert_eq!(notice(&feed), None);
    // An unchanged config keeps it.
    let feed = self::feed();
    feed.log("mmdvm-host", RIG_ZERO_NOT_REPEATER.as_bytes());
    feed.set_config(Some(&config(true)));
    assert!(notice(&feed).is_some());
}
