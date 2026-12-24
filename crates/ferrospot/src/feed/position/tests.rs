//! Fixtures built from the pinned upstream format strings: MMDVM-Host's
//! `GPS position [%f,%f] (Position error %s)` and `DMR Slot %u, Embedded GPS
//! Info` (`DMRSlot.cpp`), YSFGateway's `GPS Position from %10.10s of
//! radio=%s lat=%f long=%f` (`YSFGateway/GPS.cpp`), each behind the G4KLX
//! log prefix `%c: %04d-%02d-%02d %02d:%02d:%02d.%03lld `.

use serde_json::Value;

use super::*;
use crate::feed::Feed;

const STAMP: &str = "2026-12-21 16:40:00.123 ";

fn line(level: char, msg: &str) -> Vec<u8> {
    format!("{level}: {STAMP}{msg}").into_bytes()
}

fn at(lat: f64, lon: f64) -> Position {
    Position::new(lat, lon).expect("a valid position")
}

#[test]
fn dmr_lines_are_read() {
    let gps = line(
        'M',
        "GPS position [38.626450,-90.184776] (Position error < 2m)",
    );
    assert_eq!(
        parse("mmdvm-host", &gps),
        Some(Line::Dmr(at(38.626_45, -90.184_776)))
    );
    let unknown = line('M', "GPS position [-33.9,151.2] (Position error not known)");
    assert_eq!(
        parse("mmdvm-host", &unknown),
        Some(Line::Dmr(at(-33.9, 151.2)))
    );
    for (n, want) in [
        ("1", Some(Line::DmrSlot(1))),
        ("2", Some(Line::DmrSlot(2))),
        ("3", None),
    ] {
        let title = line('D', &format!("DMR Slot {n}, Embedded GPS Info"));
        assert_eq!(parse("mmdvm-host", &title), want, "slot {n}");
    }
}

#[test]
fn ysf_lines_are_read() {
    let padded = line(
        'M',
        "GPS Position from     N0CALL of radio=FT-5D lat=38.626450 long=-90.184776",
    );
    assert_eq!(
        parse("ysf-gateway", &padded),
        Some(Line::Ysf("N0CALL".into(), at(38.626_45, -90.184_776)))
    );
    let full = line(
        'M',
        "GPS Position from N0CALL-ANN of radio=0x2A lat=-1.500000 long=36.800000",
    );
    assert_eq!(
        parse("ysf-gateway", &full),
        Some(Line::Ysf("N0CALL-ANN".into(), at(-1.5, 36.8)))
    );
}

#[test]
fn malformed_lines_are_ignored() {
    for (service, payload) in [
        // Another service, or the right line on the wrong topic.
        (
            "dmr-gateway",
            line('M', "GPS position [1.0,2.0] (Position error < 2m)"),
        ),
        (
            "ysf-gateway",
            line('M', "GPS position [1.0,2.0] (Position error < 2m)"),
        ),
        (
            "mmdvm-host",
            line(
                'M',
                "GPS Position from     N0CALL of radio=FT-5D lat=1.0 long=2.0",
            ),
        ),
        // Not a G4KLX line.
        (
            "mmdvm-host",
            b"GPS position [1.0,2.0] (Position error < 2m)".to_vec(),
        ),
        (
            "mmdvm-host",
            b"m: GPS position [1.0,2.0] (Position error < 2m)".to_vec(),
        ),
        ("mmdvm-host", vec![b'M', b':', b' ', 0xff]),
        // DMR: no bracket, no error, one number, text.
        (
            "mmdvm-host",
            line('M', "GPS position [1.0,2.0 (Position error < 2m)"),
        ),
        ("mmdvm-host", line('M', "GPS position [1.0,2.0]")),
        (
            "mmdvm-host",
            line('M', "GPS position [1.0] (Position error < 2m)"),
        ),
        (
            "mmdvm-host",
            line('M', "GPS position [a,b] (Position error < 2m)"),
        ),
        (
            "mmdvm-host",
            line('D', "DMR Slot 1, Embedded Talker Alias Header"),
        ),
        // YSF: short, no radio, no long, empty or odd callsign, text.
        ("ysf-gateway", line('M', "GPS Position from N0CALL")),
        (
            "ysf-gateway",
            line(
                'M',
                "GPS Position from     N0CALL radio=FT-5D lat=1.0 long=2.0",
            ),
        ),
        (
            "ysf-gateway",
            line('M', "GPS Position from     N0CALL of radio=FT-5D lat=1.0"),
        ),
        (
            "ysf-gateway",
            line('M', "GPS Position from     N0CALL of radio=FT-5D long=2.0"),
        ),
        (
            "ysf-gateway",
            line(
                'M',
                "GPS Position from            of radio=FT-5D lat=1.0 long=2.0",
            ),
        ),
        (
            "ysf-gateway",
            line(
                'M',
                "GPS Position from   N0\u{1}CALL of radio=FT-5D lat=1.0 long=2.0",
            ),
        ),
        (
            "ysf-gateway",
            line(
                'M',
                "GPS Position from     N0CALL of radio=FT-5D lat=x long=2.0",
            ),
        ),
    ] {
        assert_eq!(
            parse(service, &payload),
            None,
            "{}",
            String::from_utf8_lossy(&payload)
        );
    }
}

#[test]
fn out_of_range_positions_are_refused() {
    for (lat, lon) in [
        ("90.000001", "0.5"),
        ("-91.0", "0.5"),
        ("10.0", "180.000001"),
        ("10.0", "-181.0"),
        ("NaN", "1.0"),
        ("1.0", "inf"),
        // No fix.
        ("0.000000", "0.000000"),
    ] {
        let dmr = line(
            'M',
            &format!("GPS position [{lat},{lon}] (Position error < 2m)"),
        );
        assert_eq!(parse("mmdvm-host", &dmr), None, "{lat},{lon}");
        let ysf = line(
            'M',
            &format!("GPS Position from     N0CALL of radio=FT-5D lat={lat} long={lon}"),
        );
        assert_eq!(parse("ysf-gateway", &ysf), None, "{lat},{lon}");
    }
    assert!(
        Position::new(90.0, -180.0).is_some(),
        "the edges are positions"
    );
    assert!(Position::new(0.0, 1.0).is_some(), "on the equator");
}

const DMR_START: &str = r#"{"DMR":{"timestamp":"2026-12-21T16:40:00.000Z","source":"rf","action":"start","slot":SLOT,"src_id":ID,"dst_id":91,"group":"yes","src_info":"CALL"}}"#;

fn dmr_start(feed: &Feed, slot: u8, id: u32, call: &str) {
    let msg = DMR_START
        .replace("SLOT", &slot.to_string())
        .replace("ID", &id.to_string())
        .replace("CALL", call);
    feed.apply("mmdvm-host", msg.as_bytes(), "now");
}

fn positions(feed: &Feed) -> Vec<Option<Position>> {
    feed.snapshot()
        .last_heard
        .iter()
        .map(|c| c.position)
        .collect()
}

fn gps(feed: &Feed, slot: Option<u8>, lat: f64) {
    if let Some(n) = slot {
        feed.log(
            "mmdvm-host",
            &line('D', &format!("DMR Slot {n}, Embedded GPS Info")),
        );
    }
    let msg = format!("GPS position [{lat:.6},-94.500000] (Position error < 20m)");
    feed.log("mmdvm-host", &line('M', &msg));
}

#[test]
fn a_dmr_position_goes_to_the_call_on_its_slot() {
    let feed = Feed::default();
    dmr_start(&feed, 1, 1_234_567, "N0CALL");
    dmr_start(&feed, 2, 2_345_678, "N1CALL");
    // Newest first: slot 2's call, then slot 1's.
    gps(&feed, Some(1), 39.1);
    assert_eq!(positions(&feed), [None, Some(at(39.1, -94.5))]);
    // Two calls on air and no slot named: no guess.
    gps(&feed, None, 39.2);
    assert_eq!(positions(&feed), [None, Some(at(39.1, -94.5))]);
}

/// Until #176 part A1b, a position stays on the call in memory and goes
/// nowhere: not in the status, not in a `call` event, not in the history,
/// and its arrival announces nothing.
#[test]
fn a_position_is_kept_but_not_sent() {
    let feed = Feed::default();
    dmr_start(&feed, 1, 1_234_567, "N0CALL");
    let mut events = feed.hub().subscribe();
    let mut changes = feed.subscribe();
    gps(&feed, Some(1), 39.1);
    assert_eq!(positions(&feed), [Some(at(39.1, -94.5))]);
    assert!(events.try_recv().is_err(), "no `call` update");
    assert!(changes.try_recv().is_err(), "no status");

    let call = feed.snapshot().last_heard[0].clone();
    let v = serde_json::to_value(&call).expect("a call is JSON");
    assert!(v.get("position").is_none(), "{v}");
    let (_, data) = feed.snapshot_event(crate::stream::Topics::DEFAULT);
    let v: Value = serde_json::from_str(&data).expect("the snapshot is JSON");
    assert!(v["status"]["last_heard"][0].get("position").is_none());

    // The call ends: its `call` event and the history leave it out too.
    let end = r#"{"DMR":{"timestamp":"2026-12-21T16:40:05.000Z","action":"end","slot":1,"duration":5.0,"ber":0.0}}"#;
    feed.apply("mmdvm-host", end.as_bytes(), "now");
    assert_eq!(positions(&feed), [Some(at(39.1, -94.5))]);
    let event = events.try_recv().expect("the call's end");
    assert_eq!(event.kind, crate::stream::Kind::Call);
    assert!(event.data.contains(r#""state":"end""#), "{}", event.data);
    assert!(!event.data.contains("position"), "{}", event.data);
    let (_, data) = feed.snapshot_event(crate::stream::Topics::DEFAULT);
    assert!(data.contains("N0CALL"), "{data}");
    assert!(!data.contains("position"), "{data}");
}

#[test]
fn a_dmr_position_for_a_slot_without_a_call_is_dropped() {
    let feed = Feed::default();
    dmr_start(&feed, 1, 1_234_567, "N0CALL");
    gps(&feed, Some(2), 39.1);
    assert_eq!(positions(&feed), [None]);
    // The slot was used up: the next line without one goes to the only call.
    gps(&feed, None, 39.3);
    assert_eq!(positions(&feed), [Some(at(39.3, -94.5))]);
    // The same position again changes nothing.
    let mut s = feed.snapshot();
    assert!(!s.dmr_position(None, at(39.3, -94.5)));
}

#[test]
fn a_ysf_position_goes_to_the_call_from_that_callsign() {
    let feed = Feed::default();
    let start = r#"{"YSF":{"timestamp":"2026-12-21T16:40:00.000Z","source":"rf","action":"start","src_callsign":"N0CALL","dg-id":0}}"#;
    feed.apply("mmdvm-host", start.as_bytes(), "now");
    let from = |call: &str| {
        line(
            'M',
            &format!("GPS Position from {call:>10} of radio=FT-5D lat=38.626450 long=-90.184776"),
        )
    };
    feed.log("ysf-gateway", &from("N1CALL"));
    assert_eq!(positions(&feed), [None]);
    feed.log("ysf-gateway", &from("n0call"));
    assert_eq!(positions(&feed), [Some(at(38.626_45, -90.184_776))]);
    // Any other line changes nothing.
    feed.log("ysf-gateway", &line('I', "Linked to DEMO"));
    feed.log(
        "dmr-gateway",
        &line('M', "GPS position [1.0,2.0] (Position error < 2m)"),
    );
    assert_eq!(positions(&feed), [Some(at(38.626_45, -90.184_776))]);
}
