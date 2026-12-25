//! FerroSpot configuration: the single source-of-truth schema, its
//! validation, and the renderers that turn it into the INI files the
//! G4KLX programs read.

pub mod aprs;
pub mod band_plan;
pub mod cidr;
pub mod diagnostic;
pub mod diff;
pub mod dmr_id;
pub mod dmr_presets;
pub mod dstar_hosts;
pub mod gps;
pub mod hosts;
pub mod import;
pub mod ini;
pub mod layout;
pub mod m17;
pub mod model;
pub mod options;
pub mod outbound;
pub mod own_hosts;
pub mod proxy;
pub mod render;
pub mod secrets;
pub mod source_policy;
pub mod source_url;
pub mod targets;
pub mod validate;

use std::borrow::Cow;

pub use diagnostic::{Diagnostic, ParseError};
pub use diff::{Change, ChangeKind, Changes, diff};
pub use model::Config;
pub use validate::{
    ValidationError, is_tls_path, validate, validate_gps, validate_https, warnings,
};

/// Errors raised while loading a configuration file.
#[derive(thiserror::Error)]
pub enum LoadError {
    #[error("config is not valid TOML: {0}")]
    Parse(#[from] ParseError),
    #[error("config failed validation: {}", format_errors(.0))]
    Invalid(Vec<ValidationError>),
}

impl std::fmt::Debug for LoadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // `ParseError` keeps no source text and no value from it, unlike
        // `toml::de::Error`'s Debug/Display, which quote raw source lines.
        match self {
            Self::Parse(err) => f.debug_tuple("Parse").field(&err.to_string()).finish(),
            Self::Invalid(errors) => f.debug_tuple("Invalid").field(errors).finish(),
        }
    }
}

/// Without the source text the location is unknown; [`load_toml`] resolves it.
impl From<toml::de::Error> for LoadError {
    fn from(err: toml::de::Error) -> Self {
        Self::Parse(err.into())
    }
}

/// Drop the offending value from serde's "wrong type/value/variant" messages:
/// `password = 12345` would otherwise be quoted back. The part after the last
/// ", expected " describes our own types, never the input.
pub(crate) fn without_value(message: &str) -> Cow<'_, str> {
    const QUOTES_VALUE: [&str; 4] = [
        "invalid type:",
        "invalid value:",
        "invalid length",
        "unknown variant",
    ];
    if !QUOTES_VALUE.iter().any(|start| message.starts_with(start)) {
        return Cow::Borrowed(message);
    }
    match message.rsplit_once(", expected ") {
        Some((_, expected)) => Cow::Owned(format!("invalid value, expected {expected}")),
        None => Cow::Borrowed("invalid value"),
    }
}

fn format_errors(errors: &[ValidationError]) -> String {
    let shown = errors
        .iter()
        .take(diagnostic::MAX_DIAGNOSTICS)
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join("; ");
    match errors.len().saturating_sub(diagnostic::MAX_DIAGNOSTICS) {
        0 => shown,
        1 => format!("{shown}; and 1 more problem"),
        more => format!("{shown}; and {more} more problems"),
    }
}

/// Parse and validate a TOML configuration document.
pub fn load_toml(text: &str) -> Result<Config, LoadError> {
    let config: Config =
        toml::from_str(text).map_err(|e| LoadError::Parse(ParseError::new(&e, text)))?;
    let errors = validate(&config);
    if errors.is_empty() {
        Ok(config)
    } else {
        Err(LoadError::Invalid(errors))
    }
}

/// [`load_toml`] for the config already on disk, which startup renders
/// (#457, decision 91): when every mistake is an enabled DMR network without
/// a password, the config with those networks switched off, and their names.
/// Any other mistake is the same error as [`load_toml`]'s.
pub fn load_stored_toml(text: &str) -> Result<(Config, Vec<String>), LoadError> {
    let config: Config =
        toml::from_str(text).map_err(|e| LoadError::Parse(ParseError::new(&e, text)))?;
    let errors = validate(&config);
    if errors.is_empty() {
        return Ok((config, Vec::new()));
    }
    validate::without_passwordless_networks(&config, &errors).ok_or(LoadError::Invalid(errors))
}

/// Whether `[auth] anonymous_view` lets people look without signing in
/// (decision 53), read from a config file's text even when the rest of it has
/// mistakes, so a typo elsewhere can't open a dashboard its owner closed.
/// No file (`None`) or no setting: on, the default. A file that isn't TOML,
/// or an `auth` / `anonymous_view` of the wrong type: off (fails closed).
#[must_use]
pub fn anonymous_view(text: Option<&str>) -> bool {
    let Some(text) = text else { return true };
    let Ok(table) = text.parse::<toml::Table>() else {
        return false;
    };
    match table.get("auth") {
        None => true,
        Some(toml::Value::Table(auth)) => match auth.get("anonymous_view") {
            None => true,
            Some(value) => value.as_bool().unwrap_or(false),
        },
        Some(_) => false,
    }
}

/// The serial ports a config file's text gives to a Nextion screen
/// (`[display] port`, unless it is the modem's header) and to the GPS
/// (`[gps] device`, while enabled), read even when the rest of it has
/// mistakes, so a typo elsewhere can't hand those ports to the modem probe
/// (decision 93). A `type` or `enabled` of the wrong type counts as taking
/// the port (fails closed). `None` if `text` isn't TOML.
#[must_use]
pub fn assigned_ports(text: &str) -> Option<Vec<String>> {
    let table = text.parse::<toml::Table>().ok()?;
    let section = |name: &str| table.get(name).and_then(toml::Value::as_table);
    let mut out = Vec::new();
    if let Some(display) = section("display")
        && display
            .get("type")
            .and_then(toml::Value::as_str)
            .is_none_or(|t| t == "nextion")
        && let Some(port) = display.get("port").and_then(toml::Value::as_str)
        && port != model::NEXTION_PORT_MODEM
    {
        out.push(port.to_owned());
    }
    if let Some(gps) = section("gps")
        && gps
            .get("enabled")
            .is_some_and(|e| e.as_bool() != Some(false))
        && let Some(device) = gps.get("device").and_then(toml::Value::as_str)
        && !device.is_empty()
    {
        out.push(device.to_owned());
    }
    Some(out)
}

/// `text` with `[<section>] startup` set to `target`, for `ysf` and `dstar`:
/// what link control's "keep after restart" applies (#610). Every other value
/// stays as it is; comments are dropped, as with `PUT /api/v1/config`. `None`
/// when `text` isn't TOML or has a `<section>` that isn't a table.
#[must_use]
pub fn with_startup(text: &str, section: &str, target: &str) -> Option<String> {
    let mut doc: toml::Table = text.parse().ok()?;
    doc.entry(section)
        .or_insert_with(|| toml::Value::Table(toml::Table::new()))
        .as_table_mut()?
        .insert("startup".into(), target.into());
    toml::to_string(&doc).ok()
}

/// `text` with `[auth] anonymous_view` set to `on` (Settings → Security,
/// decision 53). The line is changed or added in place, so comments and the
/// rest of the file stay as they are; a layout that edit can't handle
/// (an inline `auth` table, dotted keys) gets the file written out again
/// instead. `None` if `text` isn't TOML or has an `auth` that isn't a table.
#[must_use]
pub fn with_anonymous_view(text: &str, on: bool) -> Option<String> {
    let mut want = text.parse::<toml::Table>().ok()?;
    let auth = want
        .entry("auth")
        .or_insert_with(|| toml::Value::Table(toml::Table::new()))
        .as_table_mut()?;
    auth.insert("anonymous_view".into(), toml::Value::Boolean(on));
    let edited = edit_anonymous_view(text, on);
    if edited.parse::<toml::Table>().ok().as_ref() == Some(&want) {
        return Some(edited);
    }
    toml::to_string(&want).ok()
}

/// The line edit behind [`with_anonymous_view`]; its caller checks the result.
fn edit_anonymous_view(text: &str, on: bool) -> String {
    let line = format!("anonymous_view = {on}\n");
    let mut out = String::with_capacity(text.len() + 32);
    let mut in_auth = false;
    let mut found_auth = false;
    let mut done = false;
    for raw in text.split_inclusive('\n') {
        let t = raw.trim();
        if t.starts_with('[') {
            if in_auth && !done {
                out.push_str(&line);
                done = true;
            }
            in_auth = t
                .strip_prefix("[auth]")
                .is_some_and(|rest| rest.trim().is_empty() || rest.trim_start().starts_with('#'));
            found_auth |= in_auth;
        } else if in_auth && !done {
            let key = t.split('=').next().unwrap_or_default().trim();
            if key == "anonymous_view" {
                out.push_str(&line);
                done = true;
                continue;
            }
        }
        out.push_str(raw);
    }
    if !done {
        if !out.is_empty() && !out.ends_with('\n') {
            out.push('\n');
        }
        if !found_auth {
            if !out.is_empty() {
                out.push('\n');
            }
            out.push_str("[auth]\n");
        }
        out.push_str(&line);
    }
    out
}

/// JSON Schema for the configuration file, for editors and the web UI.
#[must_use]
pub fn json_schema() -> serde_json::Value {
    serde_json::to_value(schemars::schema_for!(Config)).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The stored config's loader (#457): a valid config as it is, one whose
    /// only mistake is a network without a password with it switched off,
    /// and anything else refused as [`load_toml`] refuses it.
    #[test]
    fn a_stored_config_switches_off_only_networks_without_a_password() {
        let example = include_str!("../../../examples/ferrospot.toml");
        let with_network = |extra: &str| {
            example.replacen(
                "\n[ysf]\n",
                &format!(
                    "\n[[dmr.networks]]\nname = \"BM\"\naddress = \"3102.master.brandmeister.network\"\n{extra}\n[ysf]\n"
                ),
                1,
            )
        };
        let (config, off) = load_stored_toml(example).expect("the example is valid");
        assert_eq!(config, load_toml(example).expect("valid"));
        assert_eq!(off, Vec::<String>::new());

        let (config, off) = load_stored_toml(&with_network("")).expect("degraded");
        assert_eq!(off, ["BM"]);
        assert_eq!(
            config,
            load_toml(&with_network("enabled = false\n")).expect("switched off")
        );

        let mixed = with_network("").replace("N0CALL", "nocall");
        let refused = load_stored_toml(&mixed);
        assert!(
            matches!(&refused, Err(LoadError::Invalid(e)) if e.len() == 2),
            "a bad callsign as well is refused: {refused:?}"
        );
        assert!(matches!(
            load_stored_toml("[station"),
            Err(LoadError::Parse(_))
        ));
    }

    /// The schema the web editor generates its forms from (#40), as the
    /// server sends it, shared with the web tests and the demo build.
    /// Regenerate with `UPDATE_GOLDEN=1 cargo test`, then review the diff.
    #[test]
    fn json_schema_matches_the_web_fixture() {
        let mut text = serde_json::to_string_pretty(&json_schema()).unwrap();
        text.push('\n');
        let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../web/src/fixtures/config-schema.json");
        if std::env::var_os("UPDATE_GOLDEN").is_some() {
            std::fs::write(&path, &text).unwrap(); // coverage: ignore runs only with UPDATE_GOLDEN=1
        }
        let want = std::fs::read_to_string(&path).unwrap();
        assert_eq!(text, want, "regenerate with UPDATE_GOLDEN=1 cargo test");
    }

    /// `GET /api/v1/config` of the full fixture, which the web editor's TOML
    /// reader and writer are tested against (#40). Regenerate as above.
    #[test]
    fn redacted_toml_matches_the_web_fixture() {
        let text = secrets::redacted_toml(include_str!("../tests/fixtures/full.toml")).unwrap();
        let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../web/src/fixtures/config-redacted.toml");
        if std::env::var_os("UPDATE_GOLDEN").is_some() {
            std::fs::write(&path, &text).unwrap(); // coverage: ignore runs only with UPDATE_GOLDEN=1
        }
        let want = std::fs::read_to_string(&path).unwrap();
        assert_eq!(text, want, "regenerate with UPDATE_GOLDEN=1 cargo test");
    }

    /// `[web] lookup` (#304): QRZ.com unless set, so a config from before
    /// it loads unchanged (NFR-12); every documented value parses, and
    /// anything else is refused.
    #[test]
    fn the_station_lookup_default() {
        use model::LookupSite;
        let base = include_str!("../../../examples/ferrospot.toml");
        let old = load_toml(base).expect("the example config loads");
        assert_eq!(old.web.lookup, LookupSite::Qrz, "no [web] lookup: QRZ.com");
        assert_eq!(old.web, model::Web::default(), "nothing else changes");
        let full = load_toml(include_str!("../tests/fixtures/full.toml")).expect("full loads");
        assert_eq!(full.web.lookup, LookupSite::Qrz);
        for (text, want) in [
            ("qrz", LookupSite::Qrz),
            ("hamqth", LookupSite::Hamqth),
            ("radioid", LookupSite::Radioid),
            ("off", LookupSite::Off),
        ] {
            let config = load_toml(&format!("{base}\n[web]\nlookup = \"{text}\"\n"))
                .expect("a documented value loads");
            assert_eq!(config.web.lookup, want);
            assert_eq!(want.as_str(), text);
            assert_eq!(validate(&config), [], "{text} is valid");
        }
        for bad in ["\"QRZ\"", "\"qrz.com\"", "\"\"", "true"] {
            let text = format!("{base}\n[web]\nlookup = {bad}\n");
            let err = load_toml(&text).expect_err("an unknown lookup site is refused");
            assert!(matches!(err, LoadError::Parse(_)), "{bad}: {err:?}");
        }
    }

    #[test]
    fn rejects_unknown_fields() {
        let text =
            include_str!("../../../examples/ferrospot.toml").to_owned() + "\n[extra]\nfoo = 1\n";
        assert!(matches!(load_toml(&text), Err(LoadError::Parse(_))));
    }

    /// #438, NFR-12: a config from before the calibration offsets loads as
    /// it did, with both at 0.
    #[test]
    fn configs_without_modem_offsets_load_unchanged() {
        let base = include_str!("../../../examples/ferrospot.toml");
        let config = load_toml(base).expect("the example loads");
        assert_eq!(
            config.modem,
            model::Modem::Serial {
                port: "/dev/ttyAMA0".into(),
                speed: 115_200,
                rx_offset_hz: 0,
                tx_offset_hz: 0,
            }
        );
        let set = base.replace(
            "speed = 115200\n",
            "speed = 115200\nrx_offset_hz = -150\ntx_offset_hz = 275\n",
        );
        assert!(matches!(
            load_toml(&set).expect("offsets load").modem,
            model::Modem::Serial {
                rx_offset_hz: -150,
                tx_offset_hz: 275,
                ..
            }
        ));
    }

    #[test]
    fn assigned_ports_are_read_from_a_config_with_mistakes() {
        let base = include_str!("../../../examples/ferrospot.toml");
        assert_eq!(assigned_ports(base), Some(Vec::new()));
        assert_eq!(assigned_ports("not toml = "), None);
        // An unrelated mistake keeps both ports taken.
        let both = "[station]\ncallsign = 5\n[display]\ntype = \"nextion\"\nport = \"/dev/ttyUSB0\"\n[gps]\nenabled = true\ndevice = \"/dev/ttyACM0\"\n";
        assert_eq!(
            assigned_ports(both),
            Some(vec!["/dev/ttyUSB0".into(), "/dev/ttyACM0".into()])
        );
        // Wrong types fail closed.
        assert_eq!(
            assigned_ports(
                "[display]\ntype = 3\nport = \"/dev/a\"\n[gps]\nenabled = \"yes\"\ndevice = \"/dev/b\"\n"
            ),
            Some(vec!["/dev/a".into(), "/dev/b".into()])
        );
        // No port: the modem's header, another display, GPS off or unset,
        // no device, or sections that aren't tables.
        for free in [
            "[display]\ntype = \"nextion\"\nport = \"modem\"\n",
            "[display]\ntype = \"nextion\"\n",
            "[display]\ntype = \"oled\"\nport = \"/dev/a\"\n",
            "[gps]\nenabled = false\ndevice = \"/dev/b\"\n",
            "[gps]\ndevice = \"/dev/b\"\n",
            "[gps]\nenabled = true\ndevice = \"\"\n",
            "[gps]\nenabled = true\n",
            "display = 1\ngps = 2\n",
        ] {
            assert_eq!(assigned_ports(free), Some(Vec::new()), "{free}");
        }
    }

    #[test]
    fn anonymous_view_is_on_by_default_and_fails_closed() {
        let base = include_str!("../../../examples/ferrospot.toml");
        assert!(anonymous_view(None), "no config file yet");
        assert!(anonymous_view(Some(base)), "no [auth] section");
        assert!(anonymous_view(Some("[auth]\n")), "no setting");
        assert!(anonymous_view(Some("[auth]\nanonymous_view = true\n")));
        assert!(!anonymous_view(Some("[auth]\nanonymous_view = false\n")));
        // A mistake elsewhere keeps the owner's choice.
        assert!(!anonymous_view(Some(
            "[auth]\nanonymous_view = false\n[station]\ncallsign = 5\n"
        )));
        for closed in [
            "[auth\nanonymous_view = true\n",
            "auth = true\n",
            "[auth]\nanonymous_view = \"yes\"\n",
        ] {
            assert!(!anonymous_view(Some(closed)), "{closed}");
        }
        let config = load_toml(base).unwrap();
        assert!(config.auth.anonymous_view, "the model's default agrees");
        let off = load_toml(&format!("{base}\n[auth]\nanonymous_view = false\n")).unwrap();
        assert!(!off.auth.anonymous_view);
    }

    /// "Keep after restart" changes one key and nothing else (#610).
    #[test]
    fn the_startup_is_set_and_nothing_else() {
        let table = |text: &str| text.parse::<toml::Table>().unwrap();
        let kept = with_startup(
            "[ysf]\nenabled = true\nstartup = \"FCS00120\"\nrevert = true\n",
            "ysf",
            "US-KCWide",
        )
        .unwrap();
        assert_eq!(
            table(&kept),
            table("[ysf]\nenabled = true\nstartup = \"US-KCWide\"\nrevert = true\n")
        );
        // A section that isn't there yet is added.
        let added = with_startup("[station]\ncallsign = \"N0CALL\"\n", "dstar", "XRF757 C");
        assert_eq!(
            table(&added.unwrap()),
            table("[station]\ncallsign = \"N0CALL\"\n[dstar]\nstartup = \"XRF757 C\"\n")
        );
        assert_eq!(with_startup("ysf = 1\n", "ysf", "US-KCWide"), None);
        assert_eq!(with_startup("not toml", "ysf", "US-KCWide"), None);
    }

    #[test]
    fn the_anonymous_view_is_set_in_place() {
        // Changed where it is, comments kept.
        let text = "# mine\n[station]\ncallsign = \"N0CALL\"\n\n[auth] # who may look\nanonymous_view = true # yes\n\n[mqtt]\nmode = \"embedded\"\n";
        let off = with_anonymous_view(text, false).unwrap();
        assert_eq!(
            off,
            text.replace("anonymous_view = true # yes", "anonymous_view = false")
        );
        assert!(!anonymous_view(Some(&off)));
        // Added to an `[auth]` without it, before the next section.
        let bare = "[auth]\n[mqtt]\nmode = \"embedded\"\n";
        assert_eq!(
            with_anonymous_view(bare, false).unwrap(),
            "[auth]\nanonymous_view = false\n[mqtt]\nmode = \"embedded\"\n"
        );
        // `[auth]` last, without a final newline.
        assert_eq!(
            with_anonymous_view("[auth]", true).unwrap(),
            "[auth]\nanonymous_view = true\n"
        );
        // No `[auth]` yet: appended.
        assert_eq!(
            with_anonymous_view("[station]\ncallsign = \"N0CALL\"", false).unwrap(),
            "[station]\ncallsign = \"N0CALL\"\n\n[auth]\nanonymous_view = false\n"
        );
        assert_eq!(
            with_anonymous_view("", false).unwrap(),
            "[auth]\nanonymous_view = false\n"
        );
        // A sub-table isn't `[auth]` itself; the key lands in a new `[auth]`.
        let sub = "[auth.oidc]\nissuer = \"x\"\n";
        let set = with_anonymous_view(sub, false).unwrap();
        assert!(!anonymous_view(Some(&set)), "{set}");
        // Layouts the line edit can't handle: written out again.
        for odd in [
            "auth = { anonymous_view = true }\n",
            "auth.anonymous_view = true\n",
            "[auth]\n\"anonymous_view\" = true\n",
        ] {
            let set = with_anonymous_view(odd, false).unwrap();
            assert!(!anonymous_view(Some(&set)), "{odd} -> {set}");
        }
        // Not TOML, or an `auth` that isn't a table: refused.
        assert!(with_anonymous_view("[auth", false).is_none());
        assert!(with_anonymous_view("auth = 1\n", false).is_none());
    }

    #[test]
    fn schema_describes_station() {
        let schema = json_schema();
        assert!(schema.to_string().contains("callsign"));
    }

    #[test]
    fn parse_error_never_echoes_secret_source_lines() {
        let secret = "fixture-secret-value-99";
        let base = include_str!("../../../examples/ferrospot.toml");
        let cases = [
            // Unterminated string on a password line
            format!(
                "{base}\n[mqtt]\nmode = \"external\"\nhost = \"broker.lan\"\npassword = \"{secret}\n"
            ),
            // Trailing syntax error on the same line as a password
            format!(
                "{base}\n[mqtt]\nmode = \"external\"\nhost = \"broker.lan\"\npassword = \"{secret}\" junk\n"
            ),
            // Unknown field next to a password line
            format!(
                "{base}\n[mqtt]\nmode = \"external\"\nhost = \"broker.lan\"\npassword = \"{secret}\"\nextra = 1\n"
            ),
        ];
        for text in cases {
            let err = load_toml(&text).unwrap_err();
            assert!(matches!(err, LoadError::Parse(_)));
            assert!(
                !err.to_string().contains(secret),
                "Display leaked secret: {err}"
            );
            assert!(
                !format!("{err:?}").contains(secret),
                "Debug leaked secret: {err:?}"
            );
        }
    }

    #[test]
    fn parse_error_never_echoes_a_mistyped_password() {
        let base = include_str!("../../../examples/ferrospot.toml");
        let external = "[mqtt]\nmode = \"external\"\nhost = \"broker.lan\"\n";
        for (password, secret) in [
            ("98765432", "98765432"),
            ("98765.25", "98765.25"),
            ("[\"fixture-secret\"]", "fixture-secret"),
            ("{ a = \"fixture-secret\" }", "fixture-secret"),
            ("2026-12-17", "2026-12-17"),
        ] {
            for text in [
                format!("{base}\n{external}password = {password}\n"),
                format!(
                    "{base}\n[[dmr.networks]]\nname = \"X\"\naddress = \"x.example\"\npassword = {password}\n"
                ),
            ] {
                let err = load_toml(&text).unwrap_err();
                assert!(matches!(err, LoadError::Parse(_)), "{password}: {err:?}");
                for shown in [err.to_string(), format!("{err:?}")] {
                    assert!(!shown.contains(secret), "leaked {password}: {shown}");
                }
            }
        }
        // The message still says what was expected.
        let err = load_toml(&format!("{base}\n{external}password = 98765432\n")).unwrap_err();
        assert!(err.to_string().contains("expected a string"), "{err}");
    }

    #[test]
    fn values_are_dropped_from_serde_messages() {
        for (message, want) in [
            (
                "invalid type: string \"a, expected b\", expected u16",
                "invalid value, expected u16",
            ),
            ("invalid value: integer `5`", "invalid value"),
            (
                "unknown variant `s3cret`, expected `embedded` or `external`",
                "invalid value, expected `embedded` or `external`",
            ),
            ("missing field `callsign`", "missing field `callsign`"),
        ] {
            assert_eq!(without_value(message), want);
        }
    }

    #[test]
    fn schema_documents_the_limits() {
        let schema = json_schema().to_string();
        for limit in [
            "64 ASCII bytes",
            "256 bytes",
            "291 bytes",
            "bytes, not characters",
            "36 bytes",
            "16 networks",
            "128 entries",
            "2 GHz",
            "RFC 1123",
        ] {
            assert!(schema.contains(limit), "schema doesn't mention {limit:?}");
        }
    }

    #[test]
    fn config_debug_redacts_dmr_and_mqtt_passwords() {
        let mut config = load_toml(include_str!("../tests/fixtures/full.toml")).unwrap();
        let mqtt_pw = "fixture-mqtt-password";
        config.mqtt = model::Mqtt::External {
            host: "broker.lan".into(),
            port: 1883,
            username: Some("hotspot".into()),
            password: Some(mqtt_pw.into()),
            topic_prefix: Some("ferrospot/N0CALL".into()),
            tls: false,
            tls_port: None,
            ca_file: None,
        };
        config.dmr.networks[1].options = Some("TS2=31672;PASS=fixture-options-pass".into());
        let debug = format!("{config:?}");
        assert!(!debug.contains("fixture-options-pass"));
        assert!(debug.contains("TS2=31672;PASS=[hidden]"), "{debug}");
        assert!(!debug.contains("fixture-bm-password"));
        assert!(!debug.contains("fixture-tgif-password"));
        assert!(!debug.contains(mqtt_pw));
        assert!(debug.contains("<redacted>"));
    }
}
