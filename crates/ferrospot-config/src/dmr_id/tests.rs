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
