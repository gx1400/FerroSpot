use serde::Serialize;

use super::super::mmdvmhost;
use super::super::reader::read;
use super::super::report::{Outcome, Report};
use super::*;

const DMRGATEWAY: &str = include_str!("../../../tests/fixtures/import/dmrgateway");

/// The draft the `mmdvmhost` part makes from `text`.
pub(in super::super) fn draft(text: &str) -> Draft {
    let file = read(mmdvmhost::FILE, text.as_bytes()).unwrap();
    let mut report = Report::new(std::slice::from_ref(&file));
    mmdvmhost::map(&file, &mut report).unwrap()
}

/// A station on DMR ID 1234567 with the login suffix 01.
pub(in super::super) fn station() -> Draft {
    draft("[General]\nId=123456701\n[DMR]\nEnable=1\n")
}

fn run(text: &str, mut draft: Draft) -> (Draft, Notes, Report) {
    let file = read(FILE, text.as_bytes()).unwrap();
    let mut report = Report::new(std::slice::from_ref(&file));
    let notes = map(&file, &mut report, &mut draft);
    (draft, notes, report)
}

/// `table` of the draft (secrets redacted, as the preview shows it) and
/// `shown`, against `tests/golden/import/<name>.{toml,report}`.
pub(in super::super) fn golden(name: &str, table: &impl Serialize, shown: &str) {
    let toml = toml::to_string(table).unwrap();
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/golden/import");
    // Regenerate with `UPDATE_GOLDEN=1 cargo test`, then review the diff.
    if std::env::var_os("UPDATE_GOLDEN").is_some() {
        std::fs::write(format!("{dir}/{name}.toml"), &toml).unwrap();
        std::fs::write(format!("{dir}/{name}.report"), shown).unwrap();
    }
    let read = |ext| std::fs::read_to_string(format!("{dir}/{name}.{ext}")).unwrap();
    assert_eq!(toml, read("toml"));
    assert_eq!(shown, read("report"));
}

#[derive(Serialize)]
struct DmrTable<'a> {
    dmr: &'a crate::model::Dmr,
}

#[test]
fn five_networks_map_in_order() {
    let (draft, notes, report) = run(DMRGATEWAY, station());
    let redacted = crate::secrets::redact(&draft.config);
    let shown = format!("{report}{notes}");
    golden("dmrgateway", &DmrTable { dmr: &redacted.dmr }, &shown);

    let nets = &draft.config.dmr.networks;
    let names: Vec<&str> = nets.iter().map(|n| n.name.as_str()).collect();
    assert_eq!(names, ["BM", "TGIF", "FreeDMR US", "BM 2", "DMR Network 5"]);
    let enabled: Vec<bool> = nets.iter().map(|n| n.enabled).collect();
    assert_eq!(enabled, [true, false, true, false, false]);
    // The golden file pins the rest; the plain password is in the draft.
    let bm = &nets[0];
    assert_eq!(bm.tg_rewrite[2], [1, 9990, 1, 9990, 1]);
    assert_eq!(bm.password.as_deref(), Some("SENTINEL-PASS-BM1"));
    // The station ID plus 01 is kept as `essid`; no Id takes the suffix.
    assert_eq!((bm.essid, bm.login_id(1_234_567)), (Some(1), 123_456_701));
    assert_eq!((nets[4].essid, nets[4].location), (Some(1), true));
    assert_eq!(nets[1].tg_dyn_rewrite, [crate::model::web_switch_rule(2)]);

    // The draft is a config FerroSpot reads back as it is.
    let back: crate::model::Config =
        toml::from_str(&crate::secrets::to_toml(&draft.config)).unwrap();
    assert_eq!(back, draft.config);
}

/// A 6-digit repeater ID plus a suffix: #490's rule refuses it on
/// `BrandMeister`, and the field is named. The network comes in disabled and
/// without the ID, so nothing logs in with an identity the backup didn't
/// have; the user sets the ID and enables it.
#[test]
fn a_refused_login_id_disables_its_network() {
    let (draft, notes, report) = run(DMRGATEWAY, station());
    let net = &draft.config.dmr.networks[3];
    assert_eq!((net.enabled, net.id, net.essid), (false, None, None));
    let refused = &notes.refused;
    assert_eq!(refused.len(), 1);
    assert_eq!(
        (refused[0].field.as_str(), refused[0].value.as_str()),
        ("dmr.networks[3].id", "31099901")
    );
    assert_eq!(
        refused[0].to_string(),
        "dmr.networks[3].id: \"31099901\" can't be imported: must be the station's DMR ID, or \
         a 7-digit DMR ID plus a suffix from 01 to 99: BrandMeister takes no suffix on a \
         6-digit repeater ID; the network is imported disabled"
    );
    let shown = report.to_string();
    for key in ["Enabled", "Id"] {
        let row = format!(
            "[DMR Network 4] {key}: ignored (login_id_refused): a login ID FerroSpot refuses, \
             so the network is imported disabled\n"
        );
        assert!(shown.contains(&row), "{shown}");
    }
    // The disabled network passes the checks an apply runs.
    let mut config = draft.config.clone();
    config.dmr.networks.truncate(4);
    let errors = crate::validate(&config).into_iter();
    let errors = errors.chain(crate::dmr_id::refused(&config, None));
    let paths: Vec<String> = errors
        .map(|e| e.path)
        .filter(|p| p.starts_with("dmr.networks[3]"))
        .collect();
    assert_eq!(paths, [] as [&str; 0]);
    // Without an `Enabled` key the network is off already; no row to change.
    let text = "[DMR Network 1]\nName=BM\nAddress=2222.master.brandmeister.network\nId=31099901\n";
    let (draft, notes, report) = run(text, station());
    assert!(!draft.config.dmr.networks[0].enabled);
    assert_eq!(notes.refused.len(), 1);
    assert_eq!(report.to_string().matches("login_id_refused").count(), 1);
    // The same ID on another network is any network's to take.
    let text = "[DMR Network 1]\nName=X\nAddress=x.example\nId=31099901\n";
    let (draft, notes, _) = run(text, station());
    assert_eq!(draft.config.dmr.networks[0].id, Some(31_099_901));
    assert_eq!(notes.refused, []);
}

#[test]
fn duplicate_and_refused_names_are_reported() {
    let (_, notes, _) = run(DMRGATEWAY, station());
    let shown: Vec<String> = notes.renamed.iter().map(ToString::to_string).collect();
    assert_eq!(
        shown,
        [
            "dmr.networks[2].name: \"FreeDMR (US)\" isn't 1-32 characters of letters, digits, \
             space, - _ + ., so it is renamed \"FreeDMR US\"",
            "dmr.networks[3].name: \"BM\" is the name of an earlier network, so it is renamed \
             \"BM 2\"",
            "dmr.networks[4].name: \"\" is empty, so it is renamed \"DMR Network 5\"",
        ]
    );
    // Long names stay within 32 characters; a third copy counts on.
    let long = "A".repeat(32);
    let text = format!(
        "[DMR Network 1]\nName={long}\n[DMR Network 2]\nName={long}\n[DMR Network 3]\n\
         Name={long}\n[DMR Network 4]\nName=\u{e9}\u{e9}\n"
    );
    let (draft, _, _) = run(&text, station());
    let names: Vec<String> = draft
        .config
        .dmr
        .networks
        .into_iter()
        .map(|n| n.name)
        .collect();
    let a30 = "A".repeat(30);
    assert_eq!(
        names,
        [
            long,
            format!("{a30} 2"),
            format!("{a30} 3"),
            "DMR Network 4".into()
        ]
    );
}

#[test]
fn each_ignored_section_has_its_reason() {
    let (_, _, report) = run(DMRGATEWAY, station());
    let reason = |section: &str| {
        let row = report
            .rows()
            .iter()
            .find(|r| r.section.as_deref() == Some(section));
        row.map(|r| r.outcome.clone()).unwrap()
    };
    let ignored = |code, reason| Outcome::Ignored { code, reason };
    assert_eq!(
        reason("XLX Network"),
        ignored("xlx_not_supported", "XLX not supported yet")
    );
    for section in [
        "General",
        "Info",
        "APRS",
        "GPSD",
        "Voice",
        "Dynamic TG Control",
        "Remote Control",
        "Log",
    ] {
        assert_eq!(
            reason(section),
            ignored("renders_own", "FerroSpot renders its own"),
            "{section}"
        );
    }
    assert_eq!(reason("Mystery"), Outcome::Unknown);
    // Every network key is mapped or ignored.
    for row in report.rows() {
        let net = row
            .section
            .as_deref()
            .is_some_and(|s| s.starts_with("DMR Network"));
        assert!(!net || row.outcome != Outcome::Unknown, "{row:?}");
    }
}

#[test]
fn unreadable_values_get_the_default() {
    let text = "[DMR Network 1]\nName=X\nEnabled=yes\nPort=x\nId=12ab\nPassAllTG1=x\n\
        TypeRewrite0=1,2,3\nIdRewrite0=1\nTGDynRewrite0=1,2\nPCRewrite0=1\nSrcRewrite0=-1,2,3,4,5\n";
    let (draft, notes, report) = run(text, station());
    let net = &draft.config.dmr.networks[0];
    assert_eq!(
        (net.enabled, net.port, net.id, net.essid),
        (false, 62031, None, None)
    );
    let shown = report.to_string();
    for key in ["Enabled", "Port", "Id"] {
        assert!(
            shown.contains(&format!("{key}: ignored (invalid_value)")),
            "{shown}"
        );
    }
    for key in [
        "PassAllTG1",
        "TypeRewrite0",
        "IdRewrite0",
        "TGDynRewrite0",
        "PCRewrite0",
    ] {
        assert!(
            shown.contains(&format!("{key}: ignored (invalid_rule)")),
            "{shown}"
        );
    }
    assert!(shown.contains("SrcRewrite0: ignored (invalid_rule)"));
    assert!(
        shown.contains("default used: dmr.networks[0].address, "),
        "{shown}"
    );
    for field in ["enabled", "port", "id"] {
        let field = format!("dmr.networks[0].{field}");
        assert!(report.defaults_used().contains(&field), "{field}");
    }
    assert_eq!(notes, Notes::default());
    assert_eq!(notes.to_string(), "");
    // A station without a suffix: no `essid` for a network without `Id`,
    // and a zero `Id` is no ID.
    let (draft, _, report) = run("[DMR Network 1]\nId=0\n", draft_without_suffix());
    assert_eq!(draft.config.dmr.networks[0].essid, None);
    assert!(
        report
            .to_string()
            .contains("Id: mapped to dmr.networks[0].id\n")
    );
}

fn draft_without_suffix() -> Draft {
    draft("[General]\nId=1234567\n")
}

/// NFR-4: no password or options value reaches the report, the notes, or
/// any `Debug` or `Display` of them, and the preview's redacted draft holds
/// no password or options passphrase.
#[test]
fn passwords_and_options_are_never_shown() {
    let (draft, notes, report) = run(DMRGATEWAY, station());
    assert_eq!(
        report.secrets_filled(),
        [
            "dmr.networks[0].password",
            "dmr.networks[1].password",
            "dmr.networks[1].options",
            "dmr.networks[2].password",
            "dmr.networks[2].options",
            "dmr.networks[3].password",
            "dmr.networks[4].password",
        ]
    );
    let planted = ["SENTINEL-", "TS2_1=31665", "TS2=3100"];
    for shown in [
        report.to_string(),
        format!("{report:?}"),
        serde_json::to_string(&report).unwrap(),
        notes.to_string(),
        format!("{notes:?}"),
    ] {
        for value in planted {
            assert!(!shown.contains(value), "{value} in {shown}");
        }
    }
    let redacted = crate::secrets::to_toml(&crate::secrets::redact(&draft.config));
    for shown in [format!("{draft:?}"), redacted] {
        assert!(
            !shown.contains("SENTINEL-PASS") && !shown.contains("SENTINEL-OPT"),
            "{shown}"
        );
    }
}
