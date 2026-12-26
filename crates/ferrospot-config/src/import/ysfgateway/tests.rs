use serde::Serialize;

use super::super::dmrgateway::tests::{draft, golden};
use super::super::reader::read;
use super::super::report::{Outcome, Report};
use super::*;
use crate::model::Ysf;

const WPSD: &str = include_str!("../../../tests/fixtures/import/wpsd-ysfgateway");

fn run(text: &str) -> (Ysf, Report) {
    let file = read(FILE, text.as_bytes()).unwrap();
    let mut report = Report::new(std::slice::from_ref(&file));
    let mut draft = draft("[System Fusion]\nEnable=1\n");
    map(&file, &mut report, &mut draft);
    (draft.config.ysf, report)
}

#[derive(Serialize)]
struct YsfTable {
    ysf: Ysf,
}

/// The current layout: `Startup` and the rest under `[Network]`.
#[test]
fn wpsd_file_maps_to_the_expected_settings() {
    let (ysf, report) = run(WPSD);
    golden(
        "wpsd-ysfgateway",
        &YsfTable { ysf: ysf.clone() },
        &report.to_string(),
    );
    assert!(ysf.enabled);
    assert_eq!(ysf.startup.as_deref(), Some("US-KCWide"));
    assert_eq!(
        (ysf.suffix.as_str(), ysf.options.as_deref()),
        ("ND", Some("20;21;"))
    );
    assert_eq!(ysf.inactivity_timeout_min, 20);
    assert!(ysf.revert && ysf.wires_x_passthrough);
    let mut config = draft("").config;
    config.ysf = ysf;
    let paths: Vec<String> = crate::validate(&config)
        .into_iter()
        .map(|e| e.path)
        .filter(|p| p.starts_with("ysf"))
        .collect();
    assert_eq!(paths, [] as [&str; 0]);
}

/// `[Network]` is where `YSFGateway` reads `Startup`, so it wins over a
/// leftover `[YSF Network]` one; a file with only the old layout still maps.
#[test]
fn startup_is_read_from_network_first() {
    let (ysf, report) = run("[YSF Network]\nStartup=FCS00290\nEnable=1\n");
    assert_eq!(ysf.startup.as_deref(), Some("FCS00290"));
    assert!(
        report
            .to_string()
            .contains("[YSF Network] Startup: mapped to ysf.startup\n")
    );

    let (ysf, report) = run("[YSF Network]\nStartup=US-Old\n[Network]\nStartup=US-New\n");
    assert_eq!(ysf.startup.as_deref(), Some("US-New"));
    assert!(
        report
            .to_string()
            .contains("[YSF Network] Startup: ignored (superseded): the [Network] value is used\n")
    );
    // An empty Startup links nothing at start.
    let (ysf, _) = run("[Network]\nStartup=\n");
    assert_eq!(ysf.startup, None);
}

#[test]
fn fcs_aprs_and_gpsd_are_ignored_with_a_reason() {
    let (_, report) = run(WPSD);
    let outcome = |section: &str, key: &str| {
        let row = report
            .rows()
            .iter()
            .find(|r| r.section.as_deref() == Some(section) && r.key == key);
        row.map(|r| r.outcome.clone()).unwrap()
    };
    let ignored = |code, reason| Outcome::Ignored { code, reason };
    assert_eq!(
        outcome("FCS Network", "Enable"),
        ignored("fcs_always_on", "FerroSpot keeps FCS on (decision 31)")
    );
    let own = ignored("renders_own", "FerroSpot renders its own");
    for (section, key) in [
        ("APRS", "Enable"),
        ("GPSD", "Enable"),
        ("FCS Network", "Port"),
    ] {
        assert_eq!(outcome(section, key), own, "{section}");
    }
    assert_eq!(outcome("Mobile GPS", "Enable"), Outcome::Unknown);
}

#[test]
fn unreadable_or_missing_values_get_the_default() {
    let text = "[General]\nSuffix=XYZ\nWiresXCommandPassthrough=on\n\
        [Network]\nInactivityTimeout=-1\nRevert=2\nOptions=20;PASS=SENTINEL-OPT-YSF\n";
    let (ysf, report) = run(text);
    assert_eq!(
        ysf,
        Ysf {
            enabled: true,
            ..Ysf::default()
        }
    );
    let shown = report.to_string();
    for key in [
        "Suffix",
        "WiresXCommandPassthrough",
        "InactivityTimeout",
        "Options",
    ] {
        assert!(
            shown.contains(&format!("{key}: ignored (invalid_value)")),
            "{shown}"
        );
    }
    // `Revert=2` is off, as YSFGateway reads it.
    assert!(shown.contains("Revert: mapped to ysf.revert\n"));
    assert!(
        shown.contains("default used: ysf.startup, ysf.options, "),
        "{shown}"
    );
    // NFR-4: an Options value the reader marks secret is never shown.
    for shown in [
        shown,
        format!("{report:?}"),
        serde_json::to_string(&report).unwrap(),
    ] {
        assert!(!shown.contains("SENTINEL"), "{shown}");
    }
}
