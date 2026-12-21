use std::path::PathBuf;

use ferrospot_config::model::Modem;
use ferrospot_sim::schema::Schema;
use serde_json::{Value, json};

use super::*;
use crate::feed::Snapshot;

/// MMDVM-Host's `Modem` message for a modem's `GET_VERSION` reply, checked
/// against the pinned upstream schema, read the way the feed reads it.
fn report(protocol: u64, description: &str, modes: &[&str]) -> ModemInfo {
    let msg = json!({"Modem": {"timestamp": "t1", "open": true, "protocol": protocol,
        "description": description, "modes": modes, "connection": "uart",
        "port": "/dev/ttyAMA0", "speed": 115_200}});
    let path =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../upstream/MMDVMHost/schema.json");
    let schema = Schema::parse(&std::fs::read_to_string(path).unwrap()).unwrap();
    assert!(
        schema.check(&msg).is_empty(),
        "{msg} is not an MMDVM-Host Modem message"
    );
    let mut s = Snapshot::default();
    s.apply("mmdvm-host", msg.to_string().as_bytes(), "now");
    s.modem.unwrap()
}

/// Protocol 1 `MMDVM_HS` hat firmware, as both test beds report it: no
/// capability bits, so MMDVM-Host lists the modes it assumes.
fn hs_protocol_1() -> ModemInfo {
    report(
        1,
        "MMDVM_HS_Hat-v1.4.17 20190529 14.7456MHz ADF7021 FW by CA6JAU GitID #cc451c4",
        &["D-Star", "DMR", "YSF", "P25", "NXDN", "POCSAG"],
    )
}

/// Protocol 2 full MMDVM board firmware: every mode bit set.
fn full_protocol_2() -> ModemInfo {
    report(
        2,
        "MMDVM 20210617 TCXO (D-Star/DMR/System Fusion/P25/NXDN/POCSAG/FM/AX.25)",
        &["D-Star", "DMR", "YSF", "P25", "NXDN", "FM", "POCSAG"],
    )
}

/// Protocol 2 `MMDVM_HS` firmware built without D-Star.
fn hs_protocol_2_no_dstar() -> ModemInfo {
    report(
        2,
        "MMDVM_HS_Hat-v1.6.1 20231115 14.7456MHz ADF7021 FW by CA6JAU",
        &["DMR", "YSF", "P25", "NXDN", "POCSAG"],
    )
}

fn json_of(c: &Capability) -> Value {
    serde_json::to_value(c).unwrap()
}

#[test]
fn protocol_1_modes_are_supported_as_mmdvm_host_assumes_them() {
    let info = hs_protocol_1();
    let caps = all(Radio::Mmdvm(Some(&info)));
    for mode in ["D-Star", "DMR", "YSF"] {
        assert_eq!(
            caps[mode],
            Capability::Supported { assumed: true },
            "{mode}"
        );
    }
    assert_eq!(
        json_of(&caps["DMR"]),
        json!({"status": "supported", "assumed": true})
    );
    // M17 isn't in the pinned MMDVM-Host; P25, NXDN and POCSAG have no
    // gateway in the image, whatever the firmware says.
    assert_eq!(
        json_of(&caps["M17"]),
        json!({"status": "unsupported_by_software", "needs": "m17_on_mmdvm"})
    );
    assert_eq!(
        caps["P25"],
        Capability::UnsupportedBySoftware {
            needs: "p25_gateway"
        }
    );
    assert_eq!(
        caps["NXDN"],
        Capability::UnsupportedBySoftware {
            needs: "nxdn_gateway"
        }
    );
    assert_eq!(
        caps["POCSAG"],
        Capability::UnsupportedBySoftware {
            needs: "dapnet_gateway"
        }
    );
    assert_eq!(caps.len(), MODES.len());
}

#[test]
fn protocol_2_modes_are_what_the_firmware_reports() {
    let full = full_protocol_2();
    for mode in ["D-Star", "DMR", "YSF"] {
        let cap = of(Radio::Mmdvm(Some(&full)), mode);
        assert_eq!(cap, Capability::Supported { assumed: false }, "{mode}");
        assert_eq!(json_of(&cap), json!({"status": "supported"}));
    }
    // Firmware with M17 bits wouldn't help: the host has no M17.
    assert_eq!(
        of(Radio::Mmdvm(Some(&full)), "M17"),
        Capability::UnsupportedBySoftware {
            needs: "m17_on_mmdvm"
        }
    );
    let hs = hs_protocol_2_no_dstar();
    assert_eq!(
        of(Radio::Mmdvm(Some(&hs)), "DMR"),
        Capability::Supported { assumed: false }
    );
    assert_eq!(
        json_of(&of(Radio::Mmdvm(Some(&hs)), "D-Star")),
        json!({"status": "unsupported_by_modem", "radio": "mmdvm",
            "firmware": "MMDVM_HS_Hat-v1.6.1 20231115 14.7456MHz ADF7021 FW by CA6JAU",
            "protocol": 2})
    );
}

#[test]
fn the_sx1255_runs_m17_only() {
    let caps = all(Radio::Sx1255);
    assert_eq!(caps["M17"], Capability::Supported { assumed: false });
    for mode in ["D-Star", "DMR", "YSF"] {
        assert_eq!(
            json_of(&caps[mode]),
            json!({"status": "unsupported_by_modem", "radio": "sx1255"}),
            "{mode}"
        );
    }
    assert_eq!(
        caps["P25"],
        Capability::UnsupportedBySoftware {
            needs: "p25_gateway"
        }
    );
}

#[test]
fn the_null_modem_does_every_mmdvm_mode() {
    let caps = all(Radio::Null);
    for mode in ["D-Star", "DMR", "YSF"] {
        assert_eq!(
            caps[mode],
            Capability::Supported { assumed: false },
            "{mode}"
        );
    }
    assert_eq!(
        caps["M17"],
        Capability::UnsupportedBySoftware {
            needs: "m17_on_mmdvm"
        }
    );
}

#[test]
fn an_mmdvm_modem_is_unknown_until_it_lists_its_modes() {
    assert_eq!(of(Radio::Mmdvm(None), "DMR"), Capability::Unknown);
    assert_eq!(json_of(&Capability::Unknown), json!({"status": "unknown"}));
    // A report without the modes list (a partial one) doesn't say either.
    let mut partial = hs_protocol_1();
    partial.modes = None;
    assert_eq!(of(Radio::Mmdvm(Some(&partial)), "DMR"), Capability::Unknown);
    // Firmware facts are left out when the report lacks them.
    let mut bare = hs_protocol_2_no_dstar();
    bare.firmware = None;
    bare.protocol = None;
    assert_eq!(
        json_of(&of(Radio::Mmdvm(Some(&bare)), "D-Star")),
        json!({"status": "unsupported_by_modem", "radio": "mmdvm"})
    );
}

#[test]
fn the_radio_follows_the_applied_modem_kind() {
    let info = hs_protocol_1();
    assert_eq!(radio_of(Some("null"), Some(&info)), Radio::Null);
    assert_eq!(radio_of(Some("sx1255"), None), Radio::Sx1255);
    assert_eq!(
        radio_of(Some("serial"), Some(&info)),
        Radio::Mmdvm(Some(&info))
    );
    assert_eq!(radio_of(None, None), Radio::Mmdvm(None));
}

#[test]
fn firmware_is_named_with_what_is_known() {
    assert_eq!(
        firmware_words(Some("MMDVM_HS"), Some(1)),
        "this modem's firmware (MMDVM_HS, protocol 1)"
    );
    assert_eq!(
        firmware_words(Some("MMDVM_HS"), None),
        "this modem's firmware (MMDVM_HS)"
    );
    assert_eq!(
        firmware_words(None, Some(2)),
        "this modem's firmware (protocol 2)"
    );
    assert_eq!(firmware_words(None, None), "this modem's firmware");
}

fn example() -> Config {
    ferrospot_config::load_toml(include_str!("../../../../examples/ferrospot.toml")).unwrap()
}

fn paths(v: &[ValidationError]) -> Vec<&str> {
    v.iter().map(|e| e.path.as_str()).collect()
}

#[test]
fn turning_on_a_mode_the_firmware_lacks_is_refused_with_its_name() {
    let applied = example();
    let mut new = applied.clone();
    new.dstar.enabled = true;
    let hs = hs_protocol_2_no_dstar();
    let v = check(&new, Some(&applied), Some(&hs), false);
    assert_eq!(paths(&v.errors), ["dstar.enabled"]);
    assert_eq!(
        v.errors[0].message,
        "must be false: this modem's firmware (MMDVM_HS_Hat-v1.6.1 20231115 14.7456MHz ADF7021 FW \
         by CA6JAU, protocol 2) doesn't support D-Star. Update the modem's firmware to use it"
    );
    assert_eq!(paths(&v.warnings), Vec::<&str>::new());
    // The override is for modes that can't be checked, not for these.
    assert_eq!(check(&new, Some(&applied), Some(&hs), true).errors.len(), 1);
    // Firmware that does D-Star: nothing to say.
    assert_eq!(
        check(&new, Some(&applied), Some(&full_protocol_2()), false),
        Verdict::default()
    );
}

#[test]
fn a_mode_already_on_is_only_warned_about() {
    let mut applied = example();
    applied.dstar.enabled = true;
    let v = check(
        &applied,
        Some(&applied),
        Some(&hs_protocol_2_no_dstar()),
        false,
    );
    assert_eq!(paths(&v.errors), Vec::<&str>::new());
    assert_eq!(paths(&v.warnings), ["dstar.enabled"]);
    assert!(
        v.warnings[0]
            .message
            .starts_with("is on, but this modem's firmware (MMDVM_HS_Hat-v1.6.1")
    );
    assert!(
        v.warnings[0]
            .message
            .ends_with("so MMDVM-Host leaves it off. Turn it off, or update the modem's firmware")
    );
}

#[test]
fn a_mode_that_cant_be_checked_needs_the_override() {
    let applied = example();
    let mut new = applied.clone();
    new.dstar.enabled = true;
    // No report yet.
    let v = check(&new, Some(&applied), None, false);
    assert_eq!(paths(&v.errors), ["dstar.enabled"]);
    assert!(
        v.errors[0]
            .message
            .starts_with("can't be checked yet: the modem hasn't said")
    );
    let v = check(&new, Some(&applied), None, true);
    assert_eq!(paths(&v.errors), Vec::<&str>::new());
    assert_eq!(paths(&v.warnings), ["dstar.enabled"]);
    assert!(v.warnings[0].message.starts_with("couldn't be checked"));
    // Modes already on (DMR and YSF here) aren't held up.
    assert_eq!(
        check(&applied, Some(&applied), None, false),
        Verdict::default()
    );
    // Before the first config every mode is new, and no modem has run to
    // report (a report then is ignored: it can't be about this port).
    let v = check(&applied, None, Some(&hs_protocol_1()), false);
    assert_eq!(paths(&v.errors), Vec::<&str>::new());
    assert_eq!(paths(&v.warnings), ["dmr.enabled", "ysf.enabled"]);
}

#[test]
fn a_report_counts_only_for_the_same_port() {
    let applied = example();
    let mut new = applied.clone();
    new.dstar.enabled = true;
    new.modem = Modem::Serial {
        port: "/dev/ttyUSB0".into(),
        speed: 115_200,
        rx_offset_hz: 0,
        tx_offset_hz: 0,
    };
    // The report is about the modem on /dev/ttyAMA0, and nothing has run
    // the new port yet: unknown, a warning without the override.
    let v = check(&new, Some(&applied), Some(&hs_protocol_2_no_dstar()), false);
    assert_eq!(paths(&v.errors), Vec::<&str>::new());
    assert_eq!(paths(&v.warnings), ["dstar.enabled"]);
    assert!(v.warnings[0].message.starts_with("couldn't be checked"));
    // The same port: the report decides.
    new.modem = applied.modem.clone();
    assert_eq!(
        check(&new, Some(&applied), Some(&full_protocol_2()), false),
        Verdict::default()
    );
    // The applied config had no serial modem: every mode is new and unknown,
    // and needs no override.
    let mut null = applied.clone();
    null.modem = Modem::Null;
    null.dmr.enabled = false;
    null.ysf.enabled = false;
    null.dstar.enabled = false;
    let v = check(&new, Some(&null), Some(&full_protocol_2()), false);
    assert_eq!(paths(&v.errors), Vec::<&str>::new());
    assert_eq!(
        paths(&v.warnings),
        ["dstar.enabled", "dmr.enabled", "ysf.enabled"]
    );
}

#[test]
fn moving_from_the_sx1255_to_an_mmdvm_modem_needs_no_override() {
    let applied =
        ferrospot_config::load_toml(include_str!("../../../../examples/sx1255.toml")).unwrap();
    let new = example();
    let v = check(&new, Some(&applied), None, false);
    assert_eq!(paths(&v.errors), Vec::<&str>::new());
    assert_eq!(paths(&v.warnings), ["dmr.enabled", "ysf.enabled"]);
    assert!(same_radio(&new.modem, &example().modem));
    assert!(!same_radio(&new.modem, &applied.modem));
    assert!(same_radio(&Modem::Null, &Modem::Null));
}

#[test]
fn other_radios_are_left_to_the_configs_own_validation() {
    let mut new = example();
    new.modem = Modem::Null;
    new.dstar.enabled = true;
    assert_eq!(check(&new, None, None, false), Verdict::default());
}

#[test]
fn the_override_is_a_query_parameter() {
    assert!(allows_unknown(Some("unknown_modes=allow")));
    assert!(allows_unknown(Some("when=idle&unknown_modes=allow")));
    assert!(!allows_unknown(Some("unknown_modes=deny")));
    assert!(!allows_unknown(Some("when=now")));
    assert!(!allows_unknown(None));
}

#[test]
fn d_star_on_the_sx1255_is_refused_and_an_old_config_only_warned() {
    let mut applied =
        ferrospot_config::load_toml(include_str!("../../../../examples/sx1255.toml")).unwrap();
    let mut new = applied.clone();
    new.dstar.enabled = true;
    let v = check(&new, Some(&applied), None, true);
    assert_eq!(paths(&v.errors), ["dstar.enabled"]);
    assert_eq!(
        v.errors[0].message,
        "must be false: the SX1255 radio runs M17 only (m17-gateway)"
    );
    // M17 on it is fine; DMR and YSF are the config's own errors.
    assert_eq!(paths(&v.warnings), Vec::<&str>::new());
    applied.dstar.enabled = true;
    let v = check(&applied, Some(&applied), None, false);
    assert_eq!(paths(&v.errors), Vec::<&str>::new());
    assert_eq!(paths(&v.warnings), ["dstar.enabled"]);
    assert!(
        v.warnings[0]
            .message
            .starts_with("is on, but the SX1255 radio runs M17 only")
    );
    new.dmr.enabled = true;
    assert_eq!(
        paths(&check(&new, Some(&applied), None, false).errors),
        Vec::<&str>::new()
    );
}

#[test]
fn a_new_snapshot_has_an_unreported_modem() {
    let caps = Snapshot::default().capabilities;
    assert_eq!(caps.0["DMR"], Capability::Unknown);
    assert_eq!(
        caps.0["M17"],
        Capability::UnsupportedBySoftware {
            needs: "m17_on_mmdvm"
        }
    );
    assert_eq!(
        serde_json::to_value(&caps).unwrap()["YSF"],
        json!({"status": "unknown"})
    );
}
