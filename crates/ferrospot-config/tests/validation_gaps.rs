//! Validation and rendering cases the unit tests did not reach (found with
//! `cargo llvm-cov`, issue #72): rejected modem, network and broker values,
//! the error messages users see, and a switched-off DMR network without a
//! password.

use ferrospot_config::model::Mqtt;
use ferrospot_config::render::{Runtime, dmr_gateway_ini};
use ferrospot_config::{LoadError, ValidationError, load_toml};

const EXAMPLE: &str = include_str!("../../../examples/ferrospot.toml");

/// Paths of the validation errors for `text`, or a panic if it loads.
fn invalid_paths(text: &str) -> Vec<String> {
    match load_toml(text) {
        Err(LoadError::Invalid(errors)) => errors.into_iter().map(|e| e.path).collect(),
        other => panic!("expected validation errors, got {other:?}"),
    }
}

fn with_network(fields: &str) -> String {
    format!("{EXAMPLE}\n[[dmr.networks]]\n{fields}\n")
}

#[test]
fn zero_modem_speed_is_rejected() {
    let text = EXAMPLE.replace("speed = 115200", "speed = 0");
    assert_eq!(invalid_paths(&text), ["modem.speed"]);
}

#[test]
fn bad_network_names_are_rejected() {
    for name in ["", "BM/../x", "a\\tb", &"x".repeat(33)] {
        let text = with_network(&format!(
            "name = {name:?}\naddress = \"bm.example.net\"\npassword = \"p\""
        ));
        assert_eq!(
            invalid_paths(&text),
            ["dmr.networks[0].name"],
            "name {name:?}"
        );
    }
}

#[test]
fn bad_network_options_are_rejected() {
    let long = "x".repeat(301);
    for options in ["", "TS2=1\\nPassword=evil", long.as_str()] {
        let text = with_network(&format!(
            "name = \"BM\"\naddress = \"bm.example.net\"\npassword = \"p\"\noptions = \"{options}\""
        ));
        assert_eq!(
            invalid_paths(&text),
            ["dmr.networks[0].options"],
            "options {options:?}"
        );
    }
}

#[test]
fn external_broker_port_zero_is_rejected() {
    let text = format!("{EXAMPLE}\n[mqtt]\nmode = \"external\"\nhost = \"broker.lan\"\nport = 0\n");
    assert_eq!(invalid_paths(&text), ["mqtt.port"]);
}

#[test]
fn validation_errors_read_as_path_and_message() {
    let text = EXAMPLE
        .replace("speed = 115200", "speed = 0")
        .replace("N0CALL", "nocall");
    let err = load_toml(&text).unwrap_err();
    let shown = err.to_string();
    assert!(shown.starts_with("config failed validation: "), "{shown}");
    assert!(shown.contains("station.callsign: "), "{shown}");
    assert!(
        shown.contains("; modem.speed: must be greater than zero"),
        "{shown}"
    );
    let debug = format!("{err:?}");
    assert!(debug.starts_with("Invalid("), "{debug}");

    let one = ValidationError {
        path: "a.b".into(),
        list_line: None,
        message: "bad".into(),
    };
    assert_eq!(one.to_string(), "a.b: bad");
}

#[test]
fn embedded_broker_debug_is_plain() {
    let config = load_toml(EXAMPLE).unwrap();
    assert!(matches!(config.mqtt, Mqtt::Embedded));
    assert_eq!(format!("{:?}", config.mqtt), "Embedded");
}

/// Only a switched-off network may have no password (#457): `DMRGateway`
/// doesn't start it, so its section goes without a `Password=` line.
#[test]
fn disabled_network_without_password_renders_no_password_key() {
    let text = with_network("name = \"Open\"\nenabled = false\naddress = \"open.example.net\"");
    let config = load_toml(&text).unwrap();
    let ini = dmr_gateway_ini(&config, &Runtime::new("internal")).unwrap();
    let section = ini
        .split("[DMR Network 1]")
        .nth(1)
        .and_then(|rest| rest.split("\n[").next())
        .unwrap();
    assert!(section.contains("Address=open.example.net"), "{section}");
    assert!(!section.contains("Password="), "{section}");
}
