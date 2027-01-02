use super::*;
use crate::load_toml;

const EXAMPLE: &str = include_str!("../../../../examples/ferrospot.toml");
const BM: &str = "3102.master.brandmeister.network";

/// The example with station ID `station` and one network at `address`
/// logging in with `id`.
fn text(station: u32, address: &str, id: Option<u32>) -> String {
    let id = id.map_or_else(String::new, |id| format!("id = {id}\n"));
    EXAMPLE.replace("dmr_id = 1234567", &format!("dmr_id = {station}"))
        + &format!(
            "\n[[dmr.networks]]\nname = \"BM\"\naddress = \"{address}\"\npassword = \"pw\"\n{id}"
        )
}

fn config(station: u32, address: &str, id: Option<u32>) -> Config {
    toml::from_str(&text(station, address, id)).expect("parses")
}

fn paths(errors: &[ValidationError]) -> Vec<&str> {
    errors.iter().map(|e| e.path.as_str()).collect()
}

#[test]
fn station_ids_are_6_or_7_digits_and_24_bits() {
    for ok in [100_000, 999_999, 1_000_000, 3_192_577, 9_999_999] {
        assert_eq!(station_id_problem(ok), None, "{ok}");
    }
    for (bad, why) in [
        (0, "0 has 1 digit"),
        (99_999, "99999 has 5 digits"),
        (16_777_215, "16777215 has 8 digits"),
        (16_777_216, "16777216 has 8 digits"),
        (319_257_700, "319257700 ends in 00"),
        (u32::MAX, "4294967295 has 10 digits"),
    ] {
        let message = station_id_problem(bad).expect("refused");
        assert!(message.contains(why), "{message}");
    }
    let message = station_id_problem(319_257_703).expect("refused");
    assert!(message.contains("not a hotspot login ID"), "{message}");
    assert!(
        message.contains("Put 3192577 here, and the suffix 03") && message.contains("`essid = 3`"),
        "{message}"
    );
}

#[test]
fn only_what_never_loaded_stops_a_config_loading() {
    // 8 digits within 24 bits loaded before: only an apply refuses it.
    assert!(load_toml(&text(16_777_215, BM, None)).is_ok());
    for (station, kind) in [(16_777_216, "has 8 digits"), (319_257_703, "login ID")] {
        let error = load_toml(&text(station, BM, None)).expect_err("refused");
        let shown = error.to_string();
        assert!(shown.contains("station.dmr_id: must be"), "{shown}");
        assert!(shown.contains(kind) && !shown.contains(';'), "{shown}");
    }
}

#[test]
fn brandmeister_login_ids() {
    let bm = |id| refused(&config(3_192_577, BM, Some(id)), None);
    for ok in [3_192_577, 319_257_701, 319_257_799, 312_345_601] {
        assert_eq!(bm(ok), [], "{ok}");
    }
    for (bad, says) in [
        (319_257_700, "doesn't accept 00"),
        (31_234_501, "no suffix on a 6-digit repeater ID"),
        (3_192_578, "for example 123456701"),
    ] {
        let errors = bm(bad);
        assert_eq!(paths(&errors), ["dmr.networks[0].id"], "{bad}");
        assert!(errors[0].message.contains(says), "{}", errors[0].message);
    }
    // Suffix 100 makes 10 digits, past what DMRGateway's `atoi` reads.
    assert!(load_toml(&text(3_192_577, BM, Some(3_192_577_100))).is_err());
    // A repeater logs in to BrandMeister with its own 6-digit ID.
    assert_eq!(refused(&config(312_345, BM, Some(312_345)), None), []);
}

#[test]
fn a_login_id_is_the_station_id_and_a_suffix_only_when_it_splits_into_it() {
    assert_eq!(suffix_on(319_257_701, 3_192_577), Some(1));
    assert_eq!(suffix_on(319_257_799, 3_192_577), Some(99));
    for (id, station) in [
        (319_257_700, 3_192_577), // 00 is no suffix
        (312_345_601, 3_192_577), // another radio ID
        (3_192_577, 3_192_577),   // the station ID itself
        (31_234_501, 312_345),    // no suffix on a repeater ID
    ] {
        assert_eq!(suffix_on(id, station), None, "{id} on {station}");
    }
}

#[test]
fn other_networks_take_any_id_up_to_9_digits() {
    for id in [31_234_501, 319_257_700, 1, 999_999_999] {
        assert_eq!(
            refused(&config(3_192_577, "tgif.network", Some(id)), None),
            []
        );
    }
}

#[test]
fn values_kept_from_the_stored_config_only_warn() {
    let stored = text(16_777_215, BM, Some(31_234_501));
    let submitted = config(16_777_215, BM, Some(31_234_501));
    assert_eq!(refused(&submitted, Some(&stored)), []);
    assert_eq!(
        paths(&crate::warnings(&submitted)),
        ["station.dmr_id", "dmr.networks[0].id"]
    );
    // A changed value, or one moved to another master, is checked again.
    let changed = config(99_999, BM, Some(31_234_502));
    assert_eq!(
        paths(&refused(&changed, Some(&stored))),
        ["station.dmr_id", "dmr.networks[0].id"]
    );
    let moved = text(16_777_215, "tgif.network", Some(31_234_501));
    assert_eq!(
        paths(&refused(&submitted, Some(&moved))),
        ["dmr.networks[0].id"]
    );
    // A stored file that isn't a config keeps nothing.
    assert_eq!(refused(&submitted, Some("not toml [")).len(), 2);
}

#[test]
fn login_ids_wait_while_dmr_is_off() {
    let off = text(3_192_577, BM, Some(31_234_501))
        .replace("[dmr]\nenabled = true", "[dmr]\nenabled = false");
    assert_eq!(refused(&toml::from_str(&off).expect("parses"), None), []);
}

#[test]
fn a_login_id_in_the_station_id_gets_a_fix() {
    let pistar = text(319_257_703, BM, None);
    let fix = proposal(&pistar).expect("a fix");
    assert_eq!(
        fix,
        Fix {
            field: "station.dmr_id",
            old: 319_257_703,
            station_id: 3_192_577,
            essid: 3,
            network: 0,
            network_name: "BM".into(),
        }
    );
    let fixed = with_fix(&pistar).expect("fixed");
    let config = load_toml(&fixed).expect("valid once fixed");
    assert_eq!(config.station.dmr_id, 3_192_577);
    // The network gets only the suffix (decision 112), and logs in as before.
    assert_eq!(config.dmr.networks[0].essid, Some(3));
    assert_eq!(config.dmr.networks[0].id, None);
    assert_eq!(
        config.dmr.networks[0].login_id(config.station.dmr_id),
        319_257_703
    );
    // Only the two values changed: the example's comments stay.
    assert_eq!(fixed.lines().count(), pistar.lines().count() + 1);
    assert!(fixed.contains("dmr_id = 3192577\n") && fixed.contains("essid = 3\n"));
    assert!(!fixed.contains("id = 319257703"), "{fixed}");
}

#[test]
fn no_fix_unless_it_splits_and_one_network_takes_it() {
    for (station, address, id) in [
        (319_257_700, BM, None),              // suffix 00
        (31_925_701, BM, None),               // 8 digits
        (319_257_703, "tgif.network", None),  // no BrandMeister network
        (319_257_703, BM, Some(319_257_704)), // it has another login ID
        (3_192_577, BM, None),                // nothing to fix
    ] {
        assert_eq!(proposal(&text(station, address, id)), None, "{station}");
        assert_eq!(with_fix(&text(station, address, id)), None, "{station}");
    }
    let two = text(319_257_703, BM, None)
        + &format!("[[dmr.networks]]\nname = \"BM2\"\naddress = \"{BM}\"\npassword = \"pw\"\n");
    assert_eq!(proposal(&two), None);
    assert_eq!(proposal("not toml ["), None);
}

#[test]
fn the_networks_copy_of_the_login_id_becomes_the_suffix() {
    // A stored `id` equal to the value would keep the 7 digits twice: it goes.
    let both = text(319_257_703, BM, Some(319_257_703));
    let fix = proposal(&both).expect("a fix");
    assert_eq!((fix.station_id, fix.network), (3_192_577, 0));
    let config = load_toml(&with_fix(&both).expect("fixed")).expect("valid once fixed");
    assert_eq!(config.station.dmr_id, 3_192_577);
    assert_eq!(
        (config.dmr.networks[0].id, config.dmr.networks[0].essid),
        (None, Some(3))
    );
    assert_eq!(config.dmr.networks[0].login_id(3_192_577), 319_257_703);
}

#[test]
fn a_fix_keeps_comments_or_writes_inline_tables_out_again() {
    let commented = text(319_257_703, BM, Some(319_257_703))
        .replace("dmr_id = 319257703", "dmr_id = 319257703 # from Pi-Star");
    let fixed = with_fix(&commented).expect("fixed");
    assert!(fixed.contains("dmr_id = 3192577 # from Pi-Star"), "{fixed}");

    let inline = EXAMPLE.replace("dmr_id = 1234567", "dmr_id = 319257703").replace(
        "[dmr]\nenabled = true",
        &format!("[dmr]\nenabled = true\nnetworks = [{{ name = \"BM\", address = \"{BM}\", password = \"pw\" }}]"),
    );
    let config = load_toml(&with_fix(&inline).expect("fixed")).expect("valid");
    assert_eq!(
        (config.dmr.networks[0].id, config.dmr.networks[0].essid),
        (None, Some(3))
    );
}

/// [`text`] with the network's hotspot suffix set to `essid`.
fn with_essid(station: u32, id: Option<u32>, essid: u32) -> String {
    text(station, BM, id) + &format!("essid = {essid}\n")
}

#[test]
fn a_suffix_logs_in_as_the_station_id_and_its_two_digits() {
    let suffixed = load_toml(&with_essid(1_234_567, None, 3)).expect("valid");
    assert_eq!(suffixed.dmr.networks[0].login_id(1_234_567), 123_456_703);
    assert_eq!(suffixed.dmr.networks[0].login_id(7_654_321), 765_432_103);
    assert_eq!(refused(&suffixed, None), []);
    let stored = config(1_234_567, BM, Some(765_432_101));
    assert_eq!(stored.dmr.networks[0].login_id(1_234_567), 765_432_101);
    let plain = config(1_234_567, BM, None);
    assert_eq!(plain.dmr.networks[0].login_id(1_234_567), 1_234_567);
}

#[test]
fn a_suffix_is_refused_with_the_field_and_why() {
    for (station, id, essid, why) in [
        (1_234_567, None, 0, "from 1 to 99 (01 to 99): 0 isn't one"),
        (
            1_234_567,
            None,
            100,
            "from 1 to 99 (01 to 99): 100 isn't one",
        ),
        (
            1_234_567,
            Some(123_456_703),
            3,
            "can't be set together with `id`",
        ),
        (123_456, None, 3, "a 6-digit repeater ID takes no suffix"),
        (16_777_215, None, 3, "16777215 isn't one"),
    ] {
        let config: Config = toml::from_str(&with_essid(station, id, essid)).expect("parses");
        let errors = crate::validate(&config);
        let essid_errors: Vec<_> = errors
            .iter()
            .filter(|e| e.path == "dmr.networks[0].essid")
            .collect();
        assert_eq!(essid_errors.len(), 1, "{station} {essid}: {errors:?}");
        assert!(essid_errors[0].message.contains(why), "{errors:?}");
        let shown = load_toml(&with_essid(station, id, essid))
            .expect_err("refused")
            .to_string();
        assert!(shown.contains("dmr.networks[0].essid"), "{shown}");
    }
}

#[test]
fn a_suffix_waits_while_dmr_is_off() {
    let off =
        with_essid(123_456, None, 3).replace("[dmr]\nenabled = true", "[dmr]\nenabled = false");
    assert!(off.contains("enabled = false"));
    assert!(load_toml(&off).is_ok());
}

#[test]
fn a_matching_suffix_on_the_network_leaves_only_the_station_id_to_fix() {
    let suffixed = with_essid(319_257_703, None, 3);
    let fix = proposal(&suffixed).expect("a fix");
    assert_eq!((fix.station_id, fix.network), (3_192_577, 0));
    let fixed = with_fix(&suffixed).expect("fixed");
    let config = load_toml(&fixed).expect("valid once fixed");
    assert_eq!(config.station.dmr_id, 3_192_577);
    assert_eq!(
        (config.dmr.networks[0].id, config.dmr.networks[0].essid),
        (None, Some(3))
    );
    assert_eq!(config.dmr.networks[0].login_id(3_192_577), 319_257_703);
    assert_eq!(fixed.lines().count(), suffixed.lines().count());
}

#[test]
fn a_different_suffix_on_the_network_gets_no_fix_and_the_error_names_both() {
    let other = with_essid(319_257_703, None, 4);
    assert_eq!(proposal(&other), None);
    assert_eq!(with_fix(&other), None);
    let shown = load_toml(&other).expect_err("refused").to_string();
    assert!(shown.contains("station.dmr_id: must be"), "{shown}");
    assert!(
        shown.contains("Put 3192577 here")
            && shown.contains("suffix 03")
            && shown.contains("suffix 04 your BrandMeister network \"BM\" has (`essid = 4`)"),
        "{shown}"
    );
}

/// Another `BrandMeister` network, logging in with `id`.
fn and_network(name: &str, id: Option<u32>) -> String {
    let id = id.map_or_else(String::new, |id| format!("id = {id}\n"));
    format!("\n[[dmr.networks]]\nname = \"{name}\"\naddress = \"{BM}\"\npassword = \"pw\"\n{id}")
}

#[test]
fn a_network_with_another_login_id_is_named_with_it_and_no_essid_is_suggested() {
    let one = text(319_257_703, BM, Some(319_257_704));
    let two = one.clone() + &and_network("BM2", Some(312_345_601));
    for (text, has) in [
        (&one, "\"BM\" has `id = 319257704`"),
        (
            &two,
            "\"BM\" has `id = 319257704`, \"BM2\" has `id = 312345601`",
        ),
    ] {
        assert_eq!(proposal(text), None);
        assert_eq!(with_fix(text), None);
        let config: Config = toml::from_str(text).expect("parses");
        let message = station_problem(&config).expect("refused");
        let todo = format!(
            "Put 3192577 here, and check the login ID your hotspot has for BrandMeister: {has}"
        );
        assert!(message.ends_with(&todo), "{message}");
    }
}

#[test]
fn the_error_names_the_networks_the_suffix_can_go_on() {
    let free = text(319_257_703, BM, None);
    let same = text(319_257_703, BM, Some(319_257_703));
    for (text, on, fix) in [
        // One network, and it has this login ID: `essid` takes its place.
        (same, "\"BM\"", Some(0)),
        // Only one of two can take it.
        (
            text(319_257_703, BM, Some(319_257_704)) + &and_network("BM2", None),
            "\"BM2\"",
            Some(1),
        ),
        // The server can't tell which of these logs in with it.
        (
            free + &and_network("BM2", Some(319_257_703)) + &and_network("BM3", None),
            "\"BM\" or \"BM2\" or \"BM3\"",
            None,
        ),
    ] {
        assert_eq!(proposal(&text).map(|f| f.network), fix, "{on}");
        let config: Config = toml::from_str(&text).expect("parses");
        let message = station_problem(&config).expect("refused");
        let todo = format!(
            "Put 3192577 here, and the suffix 03 on the BrandMeister network {on} \
             (`essid = 3`, in place of any `id`)"
        );
        assert!(message.ends_with(&todo), "{message}");
    }
}

#[test]
fn other_networks_change_nothing_in_the_error() {
    let tgif = text(319_257_703, "tgif.network", Some(319_257_704));
    for text in [tgif.clone() + &and_network("BM2", None), tgif] {
        let config: Config = toml::from_str(&text).expect("parses");
        assert_eq!(station_problem(&config), station_id_problem(319_257_703));
    }
}

#[test]
fn a_fix_that_would_not_validate_is_not_offered() {
    // The split itself is sound, but the config it makes still breaks
    // another rule, so confirming it couldn't apply.
    let broken = text(319_257_703, BM, None).replace("callsign = \"N0CALL\"", "callsign = \"X\"");
    assert!(broken.contains("callsign = \"X\""));
    assert_eq!(proposal(&broken), None);
    assert_eq!(with_fix(&broken), None);
}
