//! Apply and rollback cases the first coverage report showed untested
//! (issue #72): syntax errors, missing or unreadable files, failed writes,
//! a failing reconcile and best-effort rollback.

use super::tests::{EXAMPLE, Recorder, TempLayout};
use super::*;

#[test]
fn toml_syntax_error_is_invalid_with_an_empty_path() {
    let t = TempLayout::new("syntax");
    match apply("[station", &t.paths, &Recorder::default()) {
        Err(ApplyError::Invalid(errors)) => {
            assert_eq!(errors.len(), 1);
            assert_eq!(errors[0].path, "");
        }
        other => panic!("expected Invalid, got {other:?}"),
    }
    assert!(!t.paths.config.exists());
}

#[test]
fn missing_internal_password_file_is_an_io_error() {
    let t = TempLayout::new("nopass");
    std::fs::remove_file(&t.paths.mqtt_internal_pass).unwrap();
    match apply(EXAMPLE, &t.paths, &Recorder::default()) {
        Err(ApplyError::Io(msg)) => assert!(msg.starts_with("reading "), "{msg}"),
        other => panic!("expected Io, got {other:?}"),
    }
    assert!(!t.paths.config.exists());
    assert!(!t.paths.rendered_dir.exists());
}

#[test]
fn unreadable_rendered_file_stops_the_apply_before_writing() {
    let t = TempLayout::new("unreadable");
    std::fs::create_dir_all(t.paths.rendered_dir.join("MMDVM-Host.ini")).unwrap();
    let svc = Recorder::default();
    match apply(EXAMPLE, &t.paths, &svc) {
        Err(ApplyError::Io(msg)) => assert!(msg.contains("MMDVM-Host.ini"), "{msg}"),
        other => panic!("expected Io, got {other:?}"),
    }
    assert!(!t.paths.config.exists());
    assert!(!t.paths.rendered_dir.join("mqtt-mode").exists());
    assert!(svc.restarted.lock().unwrap().is_empty());
}

#[test]
fn disabled_mode_on_a_fresh_layout_writes_and_restarts_nothing_for_it() {
    let t = TempLayout::new("freshoff");
    let no_ysf = EXAMPLE.replace("[ysf]\nenabled = true\n", "[ysf]\nenabled = false\n");
    let svc = Recorder::default();
    let r = apply(&no_ysf, &t.paths, &svc).unwrap();
    assert!(!r.changed.contains(&"YSFGateway.ini".to_owned()));
    assert!(!t.paths.rendered_dir.join("YSFGateway.ini").exists());
    assert!(
        !svc.restarted
            .lock()
            .unwrap()
            .contains(&"ysfgateway".to_owned())
    );
}

#[test]
fn failed_rename_removes_the_temp_file() {
    let t = TempLayout::new("rename");
    // A non-empty directory where the file should go: open succeeds, rename fails.
    let target = t.root.join("out/target");
    std::fs::create_dir_all(target.join("keep")).unwrap();
    match write_atomic(&target, b"data") {
        Err(ApplyError::Io(msg)) => assert!(msg.starts_with("writing "), "{msg}"),
        other => panic!("expected Io, got {other:?}"),
    }
    let left: Vec<_> = std::fs::read_dir(t.root.join("out"))
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(left, ["target"], "temp file left behind");
}

#[test]
fn rollback_restore_is_best_effort() {
    let t = TempLayout::new("rollback");
    let blocker = t.root.join("not-a-dir");
    std::fs::write(&blocker, b"x").unwrap();
    let busy_dir = t.root.join("busy");
    std::fs::create_dir_all(busy_dir.join("inner")).unwrap();
    let restored = t.root.join("restored");
    std::fs::write(&restored, b"new").unwrap();
    let created = t.root.join("created");
    std::fs::write(&created, b"new").unwrap();

    let mut rollback = Rollback::default();
    // Restored last-to-first; each failure is logged and skipped.
    rollback.record(restored.clone(), Some(b"old".to_vec()));
    rollback.record(created.clone(), None);
    rollback.record(blocker.join("child"), Some(b"old".to_vec()));
    rollback.record(t.root.join("never-existed"), None);
    rollback.record(busy_dir.clone(), None);
    rollback.restore();

    assert_eq!(std::fs::read(&restored).unwrap(), b"old");
    assert!(!created.exists());
    assert!(busy_dir.join("inner").exists());
}

#[test]
fn s6_reports_a_missing_svc_binary() {
    let t = TempLayout::new("nos6");
    let s6 = S6 {
        scan_dir: t.root.clone(),
        svc_bin: t.root.join("no-such-s6-svc"),
        timeout: Duration::from_secs(1),
    };
    let err = s6.restart("mmdvm-host").unwrap_err();
    assert!(err.contains("no-such-s6-svc"), "{err}");
    let default = S6::new(t.root.clone()).with_timeout(Duration::from_millis(5));
    assert_eq!(default.timeout, Duration::from_millis(5));
}

#[test]
fn reconcile_reports_an_unreadable_config() {
    let t = TempLayout::new("recdir");
    std::fs::create_dir_all(&t.paths.config).unwrap();
    match reconcile(&t.paths, &Recorder::default()) {
        Err(ApplyError::Io(msg)) => assert!(msg.starts_with("reading "), "{msg}"),
        other => panic!("expected Io, got {other:?}"),
    }
}

#[test]
fn reconcile_write_failure_restarts_nothing() {
    let t = TempLayout::new("recfail");
    apply(EXAMPLE, &t.paths, &Recorder::default()).unwrap();
    let edited = EXAMPLE.replace(
        "[ysf]\nenabled = true\n",
        "[ysf]\nenabled = true\nstartup = \"FCS00120\"\n",
    );
    std::fs::write(&t.paths.config, edited).unwrap();
    let dir = &t.paths.rendered_dir;
    let before = std::fs::read(dir.join("YSFGateway.ini")).unwrap();
    // reconcile makes the rendered directory writable for its owner, so a
    // read-only directory can't make the write fail: inject the failure.
    let write = |path: &Path, contents: &[u8]| {
        if path.ends_with("YSFGateway.ini") {
            return Err(io_err("writing", path, &std::io::Error::other("injected")));
        }
        write_atomic(path, contents)
    };
    let services = Recorder::default();
    match reconcile_with(&t.paths, &services, write, remove_managed) {
        Err(ApplyError::Io(msg)) => assert!(msg.contains("YSFGateway.ini"), "{msg}"),
        other => panic!("expected Io, got {other:?}"),
    }
    assert_eq!(std::fs::read(dir.join("YSFGateway.ini")).unwrap(), before);
    assert!(services.restarted.lock().unwrap().is_empty());
}

// --- ysf.startup against YSFHosts.json (#192) -----------------------------

pub(crate) const HOSTS: &str = r#"{"reflectors":[
    {"designator":"32453","country":"US","name":"KCWide","use_xx_prefix":false}
]}"#;

/// The example config with YSF linking to `startup` at start.
pub(crate) fn with_startup(startup: &str) -> String {
    EXAMPLE.replace(
        "# startup = \"US-KCWide\"",
        &format!("startup = \"{startup}\""),
    )
}

pub(crate) fn write_hosts(t: &TempLayout, text: &str) {
    std::fs::create_dir_all(&t.paths.hostfiles_dir).unwrap();
    std::fs::write(t.paths.hostfiles_dir.join("YSFHosts.json"), text).unwrap();
}

#[test]
fn an_unknown_ysf_startup_is_refused_with_a_suggestion() {
    let t = TempLayout::new("ysf-unknown");
    write_hosts(&t, HOSTS);
    assert_ne!(with_startup("KCWide"), EXAMPLE);
    match apply(&with_startup("KCWide"), &t.paths, &Recorder::default()) {
        Err(ApplyError::Invalid(errors)) => {
            assert_eq!(errors.len(), 1);
            assert_eq!(errors[0].path, "ysf.startup");
            assert!(
                errors[0].message.ends_with("Did you mean US-KCWide?"),
                "{errors:?}"
            );
        }
        other => panic!("expected Invalid, got {other:?}"),
    }
    assert!(!t.paths.config.exists());
    apply(&with_startup("us-kcwide"), &t.paths, &Recorder::default()).unwrap();
}

#[test]
fn without_a_host_file_the_startup_is_applied_unchecked() {
    let t = TempLayout::new("ysf-nohosts");
    apply(&with_startup("KCWide"), &t.paths, &Recorder::default()).unwrap();
    let config = ferrospot_config::load_toml(&with_startup("KCWide")).unwrap();
    let check = check_ysf_startup(&config, &t.paths);
    assert_eq!(check.error, None);
    let w = warnings(&config, check);
    assert_eq!(
        w.iter().map(|w| w.path.as_str()).collect::<Vec<_>>(),
        ["ysf.startup"]
    );
}

/// A config already on disk keeps rendering at startup (NFR-12).
#[test]
fn reconcile_renders_a_stored_unknown_startup() {
    let t = TempLayout::new("ysf-reconcile");
    write_hosts(&t, HOSTS);
    std::fs::create_dir_all(t.paths.config.parent().unwrap()).unwrap();
    std::fs::write(&t.paths.config, with_startup("KCWide")).unwrap();
    assert!(reconcile(&t.paths, &Recorder::default()).unwrap().is_some());
    let ini = std::fs::read_to_string(t.paths.rendered_dir.join("YSFGateway.ini")).unwrap();
    assert!(ini.contains("\nStartup=KCWide\n"), "{ini}");
}

#[test]
fn the_host_file_is_parsed_once_per_version() {
    let t = TempLayout::new("ysf-cache");
    let dir = &t.paths.hostfiles_dir;
    assert!(ysf_hosts(dir).is_none(), "missing");
    write_hosts(&t, HOSTS);
    let first = ysf_hosts(dir).unwrap();
    let again = ysf_hosts(dir).unwrap();
    assert!(Arc::ptr_eq(&first, &again), "cached");
    assert!(first.find("US-KCWide").is_some());
    // A new version (another size) is parsed again.
    write_hosts(&t, &HOSTS.replace("KCWide", "KCWide2"));
    let next = ysf_hosts(dir).unwrap();
    assert!(next.find("US-KCWide2").is_some());
    // One that doesn't parse is reported once and then remembered as such.
    write_hosts(&t, "{ not json");
    assert!(ysf_hosts(dir).is_none());
    assert!(ysf_hosts(dir).is_none());
    // A directory in its place can't be read.
    let blocked = TempLayout::new("ysf-cache-dir");
    std::fs::create_dir_all(blocked.paths.hostfiles_dir.join("YSFHosts.json")).unwrap();
    assert!(ysf_hosts(&blocked.paths.hostfiles_dir).is_none());
}

/// A config with the band check overridden applies, and the override shows
/// as a warning (#172).
#[test]
fn band_check_override_applies_with_a_warning() {
    let t = TempLayout::new("bandoverride");
    let text = EXAMPLE
        .replacen(
            "region = \"itu2\"",
            "region = \"itu2\"\nband_check = \"override\"",
            1,
        )
        .replace("438800000", "460000000");
    assert_ne!(text, EXAMPLE);
    apply(&text, &t.paths, &Recorder::default()).unwrap();
    let config = ferrospot_config::load_toml(&text).unwrap();
    let w = warnings(&config, hosts::StartupCheck::default());
    assert!(w.iter().any(|w| w.path == "rf.band_check"), "{w:?}");
    // Enforced, the same frequencies are refused.
    let enforced = text.replacen("band_check = \"override\"", "", 1);
    assert!(matches!(
        apply(&enforced, &t.paths, &Recorder::default()),
        Err(ApplyError::Invalid(_))
    ));
}

/// A config from before `allow_local` (#741) with a mirror on the LAN still
/// applies, and the log is told what `plan` is told: the missing key and the
/// missing encryption.
#[test]
fn a_source_without_the_address_key_applies_with_notices() {
    let t = TempLayout::new("sourcenotice");
    let text = format!("{EXAMPLE}\n[hostfiles.dmr_ids]\nurl = \"http://192.168.1.10/user.csv\"\n");
    apply(&text, &t.paths, &Recorder::default()).unwrap();
    let config = ferrospot_config::load_toml(&text).unwrap();
    let notices = ferrospot_config::source_policy::notices(&config);
    let paths: Vec<_> = notices.iter().map(|n| n.path.as_str()).collect();
    assert_eq!(
        paths,
        ["hostfiles.dmr_ids.allow_local", "hostfiles.dmr_ids.url"]
    );
    // Held to public addresses, the same address is refused.
    let held = format!("{text}allow_local = false\n");
    assert!(matches!(
        apply(&held, &t.paths, &Recorder::default()),
        Err(ApplyError::Invalid(_))
    ));
}

/// `EXAMPLE` with one enabled `BrandMeister` network and `password` lines.
fn with_bm_network(password: &str) -> String {
    EXAMPLE.replacen(
        "\n[ysf]\n",
        &format!(
            "\n[[dmr.networks]]\nname = \"BM\"\naddress = \"3102.master.brandmeister.network\"\n{password}pass_all_tg = [1, 2]\n\n[ysf]\n"
        ),
        1,
    )
}

/// `[DMR Network <n>]` of a rendered `DMRGateway.ini`, without its header.
fn network_section(ini: &str, n: u8) -> String {
    ini.split(&format!("[DMR Network {n}]\n"))
        .nth(1)
        .expect("the network is written")
        .split("\n[")
        .next()
        .expect("a section")
        .to_owned()
}

/// Every managed file `reconcile` renders from `config` in a fresh layout.
fn rendered_from(tag: &str, config: &str) -> Vec<(&'static str, Option<String>)> {
    let t = TempLayout::new(tag);
    std::fs::create_dir_all(t.paths.config.parent().expect("a config folder")).expect("mkdir");
    std::fs::write(&t.paths.config, config).expect("write config");
    reconcile(&t.paths, &Recorder::default())
        .expect("renders")
        .expect("a config");
    MANAGED
        .iter()
        .map(|(name, _)| {
            (
                *name,
                std::fs::read_to_string(t.paths.rendered_dir.join(name)).ok(),
            )
        })
        .collect()
}

/// A fresh start with an enabled `BrandMeister` network without a password
/// (#457, decision 91): everything renders as for the same config with that
/// network switched off, so YSF keeps working, and `DMRGateway.ini` has the
/// network at `Enabled=0`, which `DMRGateway` skips instead of aborting.
#[test]
fn reconcile_switches_off_a_network_without_a_password() {
    let rendered = rendered_from("nopassword", &with_bm_network(""));
    assert_eq!(
        rendered,
        rendered_from("nopassword-off", &with_bm_network("enabled = false\n")),
        "the same as with the network switched off"
    );
    let file = |name: &str| {
        rendered
            .iter()
            .find(|(n, _)| *n == name)
            .and_then(|(_, text)| text.clone())
            .expect("rendered")
    };
    for name in ["MMDVM-Host.ini", "YSFGateway.ini"] {
        file(name);
    }
    let network = network_section(&file("DMRGateway.ini"), 1);
    assert!(network.starts_with("Enabled=0\nName=BM\n"), "{network}");
    assert!(!network.contains("Password="), "{network}");
}

/// A second network that has a password stays on.
#[test]
fn reconcile_keeps_a_network_with_a_password_on() {
    let config = with_bm_network("").replacen(
        "\n[ysf]\n",
        "\n[[dmr.networks]]\nname = \"TGIF\"\naddress = \"tgif.network\"\npassword = \"pw\"\n\n[ysf]\n",
        1,
    );
    let rendered = rendered_from("nopassword-two", &config);
    let dmr = rendered
        .iter()
        .find(|(n, _)| *n == "DMRGateway.ini")
        .and_then(|(_, text)| text.clone())
        .expect("rendered");
    assert!(
        network_section(&dmr, 1).starts_with("Enabled=0\nName=BM\n"),
        "{dmr}"
    );
    let tgif = network_section(&dmr, 2);
    assert!(tgif.starts_with("Enabled=1\n"), "{dmr}");
    assert!(tgif.contains("\nName=TGIF\n"), "{dmr}");
    assert!(tgif.contains("\nPassword=pw\n"), "{dmr}");
}

/// A missing password with any other mistake renders nothing, as for any
/// invalid config on disk: both are reported.
#[test]
fn reconcile_renders_nothing_for_a_missing_password_and_another_mistake() {
    let t = TempLayout::new("nopassword-mixed");
    std::fs::create_dir_all(t.paths.config.parent().expect("a config folder")).expect("mkdir");
    let config = with_bm_network("").replacen("\"N0CALL\"", "\"nocall\"", 1);
    std::fs::write(&t.paths.config, config).expect("write config");
    let svc = Recorder::default();
    match reconcile(&t.paths, &svc) {
        Err(ApplyError::Invalid(errors)) => assert_eq!(
            errors.into_iter().map(|e| e.path).collect::<Vec<_>>(),
            ["station.callsign", "dmr.networks[0].password"]
        ),
        other => panic!("expected Invalid, got {other:?}"),
    }
    assert!(!t.paths.rendered_dir.exists());
    assert!(svc.restarted.lock().expect("lock").is_empty());
}

/// With a good render in place, a hand edit that drops the password
/// switches that network off: only `DMRGateway.ini` changes and only
/// `DMRGateway` restarts, so the other modes keep running.
#[test]
fn reconcile_switches_off_a_network_whose_password_was_removed() {
    let t = TempLayout::new("nopassword-edit");
    std::fs::create_dir_all(t.paths.config.parent().expect("a config folder")).expect("mkdir");
    std::fs::write(&t.paths.config, with_bm_network("password = \"pw\"\n")).expect("write");
    let svc = Recorder::default();
    reconcile(&t.paths, &svc)
        .expect("a good config")
        .expect("a config");
    let ini = t.paths.rendered_dir.join("DMRGateway.ini");
    let good = std::fs::read_to_string(&ini).expect("rendered");
    assert!(good.contains("\nPassword=pw\n"), "{good}");

    std::fs::write(&t.paths.config, with_bm_network("password = \"  \"\n")).expect("write");
    let report = reconcile(&t.paths, &svc)
        .expect("switched off")
        .expect("a config");
    assert_eq!(report.changed, ["DMRGateway.ini"]);
    assert_eq!(report.restarted, ["dmrgateway"]);
    // Written as for `enabled = false`, the spaces included.
    let network = network_section(&std::fs::read_to_string(&ini).expect("rendered"), 1);
    assert!(network.starts_with("Enabled=0\nName=BM\n"), "{network}");
    let off = with_bm_network("password = \"  \"\nenabled = false\n");
    let want = rendered_from("nopassword-edit-off", &off)
        .into_iter()
        .find(|(n, _)| *n == "DMRGateway.ini")
        .and_then(|(_, text)| text)
        .expect("rendered");
    assert_eq!(network, network_section(&want, 1));
}

/// An apply still refuses such a config (decision 91): only a config already
/// on disk is rendered with the network switched off.
#[test]
fn apply_refuses_a_network_without_a_password() {
    let t = TempLayout::new("nopassword-apply");
    let svc = Recorder::default();
    match apply(&with_bm_network(""), &t.paths, &svc) {
        Err(ApplyError::Invalid(errors)) => assert_eq!(
            errors.into_iter().map(|e| e.path).collect::<Vec<_>>(),
            ["dmr.networks[0].password"]
        ),
        other => panic!("expected Invalid, got {other:?}"),
    }
    assert!(!t.paths.config.exists());
    assert!(!t.paths.rendered_dir.exists());
    assert!(svc.restarted.lock().expect("lock").is_empty());
}

#[test]
fn the_switched_off_note_names_the_network_and_no_password() {
    let note = super::switched_off_note("BM");
    assert_eq!(
        note,
        "DMR network \"BM\" has no password; rendered switched off until one is set"
    );
}

/// Your own M17 reflectors (#740): rendered next to `m17-gateway.ini`, named
/// in it, and a change to them alone restarts m17-gateway and nothing else.
#[test]
fn your_own_m17_reflectors_are_rendered_and_restart_only_m17_gateway() {
    let t = TempLayout::new("own-m17");
    let sx1255 = include_str!("../../../../examples/sx1255.toml");
    let with = |lines: &str| format!("{sx1255}\n[hostfiles.own]\nm17 = [{lines}]\n");
    let own = t.paths.rendered_dir.join("M17Hosts-own.txt");
    let ini = || std::fs::read_to_string(t.paths.rendered_dir.join("m17-gateway.ini")).unwrap();
    apply(sx1255, &t.paths, &Recorder::default()).unwrap();
    assert!(!own.exists());

    // The line added by hand on rig-pi5sx, now in the config.
    let rig = with("\"M17-SEC 44.6.128.98 17000\"");
    assert_eq!(
        preview::preview(&rig, &t.paths).unwrap().restarts,
        ["m17-gateway"]
    );
    let svc = Recorder::default();
    let r = apply(&rig, &t.paths, &svc).unwrap();
    assert_eq!(r.changed, ["m17-gateway.ini", "M17Hosts-own.txt"]);
    assert_eq!(*svc.restarted.lock().unwrap(), ["m17-gateway"]);
    let text = std::fs::read_to_string(&own).unwrap();
    assert!(text.ends_with("\nM17-SEC 44.6.128.98 17000\n"), "{text}");
    let key = format!("OverrideHostFile={}\n", own.display());
    assert!(ini().contains(&key), "{}", ini());

    // Another entry: only the list changes, and m17-gateway restarts once.
    let two = with("\"M17-SEC 44.6.128.98 17000\", \"M17-ABC m17.example.org 17001\"");
    let svc = Recorder::default();
    let r = apply(&two, &t.paths, &svc).unwrap();
    assert_eq!(r.changed, ["M17Hosts-own.txt"]);
    assert_eq!(*svc.restarted.lock().unwrap(), ["m17-gateway"]);

    // Only a note and spacing change: the file is written from the parsed
    // entries, so it stays the same and nothing restarts (docs/ux.md).
    let notes = with(
        "\"# my reflectors\", \"M17-SEC  44.6.128.98   17000\", \"M17-ABC m17.example.org 17001\"",
    );
    let none: [&str; 0] = [];
    assert_eq!(preview::preview(&notes, &t.paths).unwrap().restarts, none);
    let svc = Recorder::default();
    let r = apply(&notes, &t.paths, &svc).unwrap();
    assert!(r.changed.is_empty(), "{:?}", r.changed);
    assert!(svc.restarted.lock().unwrap().is_empty());

    // A bad line is refused with its number, and nothing is written.
    match apply(
        &with("\"# ok\", \"M17-SEC 44.6.128.98\""),
        &t.paths,
        &Recorder::default(),
    ) {
        Err(ApplyError::Invalid(errors)) => {
            assert_eq!(errors[0].path, "hostfiles.own.m17");
            assert!(errors[0].message.starts_with("line 2: "), "{errors:?}");
            // What `PUT /api/v1/config` answers with: the line and the kind.
            assert_eq!(
                serde_json::to_value(&errors[0]).unwrap()["list_line"],
                serde_json::json!({ "kind": "shape", "line": 2 })
            );
        }
        other => panic!("expected Invalid, got {other:?}"),
    }
    assert!(std::fs::read_to_string(&own).unwrap().contains("M17-ABC"));

    // Taken out again: the file goes, and so does the key that names it.
    apply(sx1255, &t.paths, &Recorder::default()).unwrap();
    assert!(!own.exists());
    assert!(!ini().contains("OverrideHostFile"));
}
