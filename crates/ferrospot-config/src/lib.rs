//! FerroSpot configuration: the single source-of-truth schema, its
//! validation, and the renderers that turn it into the INI files the
//! G4KLX programs read.

pub mod diagnostic;
pub mod ini;
pub mod model;
pub mod render;
pub mod validate;

use std::borrow::Cow;

pub use diagnostic::{Diagnostic, ParseError};
pub use model::Config;
pub use validate::{
    ALLOW_PRIVATE_DIRECTORY_ENV, DNS01_ALLOW_ANY_PORT_ENV, USER_TLS_DIR, ValidationError,
    dns01_any_port_allowed, is_flag_on, is_never_a_dns_server, is_public,
    private_directory_allowed, user_tls_name, validate, validate_https, validate_https_with,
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

/// Replace `[web.https]` in a config document, keeping the rest of the text
/// (and its comments) as it is. Every `[web...]` table is removed and the new
/// settings are appended. If the result doesn't parse back to exactly the old
/// config with the new HTTPS settings (for example `web` was written as an
/// inline table), the whole document is written out again instead, which
/// drops its comments.
pub fn set_https(text: &str, https: &model::Https) -> Result<String, LoadError> {
    let old = load_toml(text)?;
    let mut want = old.clone();
    want.web.https = https.clone();
    let errors = validate(&want);
    if !errors.is_empty() {
        return Err(LoadError::Invalid(errors));
    }

    let mut kept = String::with_capacity(text.len());
    let mut in_web = false;
    for line in text.split_inclusive('\n') {
        if let Some(first) = table_header_first_key(line) {
            in_web = first == "web";
        }
        if !in_web {
            kept.push_str(line);
        }
    }
    let mut out = kept.trim_end().to_owned();
    out.push_str("\n\n");
    out.push_str(&https_section(https));
    match toml::from_str::<Config>(&out) {
        Ok(parsed) if parsed == want => Ok(out),
        _ => toml::to_string(&want).map_err(|_| {
            // coverage: ignore-start toml::to_string can't fail for Config (plain structs, string keys)
            LoadError::Invalid(vec![ValidationError {
                path: String::new(),
                message: "the config can't be written back as TOML".into(),
            }])
        }),
        // coverage: ignore-end
    }
}

/// `[web.https]` (and its sub-tables) as TOML.
fn https_section(https: &model::Https) -> String {
    #[derive(serde::Serialize)]
    struct Doc<'a> {
        web: Web<'a>,
    }
    #[derive(serde::Serialize)]
    struct Web<'a> {
        https: &'a model::Https,
    }
    toml::to_string(&Doc { web: Web { https } }).unwrap_or_default()
}

/// First dotted key of a `[table]` or `[[array]]` header line, unquoted.
fn table_header_first_key(line: &str) -> Option<String> {
    let line = line.trim();
    let inner = line.strip_prefix('[')?;
    let inner = inner.strip_prefix('[').unwrap_or(inner);
    let end = inner.find(']')?;
    let first = inner[..end].split('.').next()?.trim();
    Some(first.trim_matches(['"', '\'']).to_owned())
}

/// JSON Schema for the configuration file, for editors and the web UI.
#[must_use]
pub fn json_schema() -> serde_json::Value {
    serde_json::to_value(schemars::schema_for!(Config)).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unknown_fields() {
        let text =
            include_str!("../../../examples/ferrospot.toml").to_owned() + "\n[extra]\nfoo = 1\n";
        assert!(matches!(load_toml(&text), Err(LoadError::Parse(_))));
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
        };
        let debug = format!("{config:?}");
        assert!(!debug.contains("fixture-bm-password"));
        assert!(!debug.contains("fixture-tgif-password"));
        assert!(!debug.contains(mqtt_pw));
        assert!(debug.contains("<redacted>"));
    }

    fn self_signed() -> model::Https {
        model::Https {
            mode: model::HttpsMode::SelfSigned,
            port: 9443,
            redirect_http: true,
            extra_names: vec!["hotspot.lan".into()],
            ..model::Https::default()
        }
    }

    #[test]
    fn set_https_appends_and_keeps_comments() {
        let base = include_str!("../../../examples/ferrospot.toml");
        let out = set_https(base, &self_signed()).unwrap();
        assert!(out.starts_with(base.trim_end()), "rest of the file kept");
        assert!(out.contains("# MQTT: the embedded broker is the default"));
        let parsed = load_toml(&out).unwrap();
        assert_eq!(parsed.web.https, self_signed());
        // Setting it again replaces the section instead of adding another.
        let again = set_https(&out, &model::Https::default()).unwrap();
        assert_eq!(again.lines().filter(|l| *l == "[web.https]").count(), 1);
        assert_eq!(
            load_toml(&again).unwrap().web.https,
            model::Https::default()
        );
    }

    #[test]
    fn set_https_replaces_every_web_table_in_place() {
        let base = include_str!("../../../examples/ferrospot.toml");
        let text = format!(
            "{base}\n[web]\n[ \"web\" . https ]\nmode = \"acme\"\n[web.https.acme]\ndomains = [\"h.example.org\"]\naccept_terms = true\n\n[mqtt]\nmode = \"embedded\"\n"
        );
        let out = set_https(&text, &self_signed()).unwrap();
        assert!(!out.contains("h.example.org"), "{out}");
        assert!(out.contains("[mqtt]\nmode = \"embedded\""));
        assert_eq!(load_toml(&out).unwrap().web.https, self_signed());
    }

    #[test]
    fn set_https_rewrites_the_document_when_it_must() {
        // An inline `web` table can't be cut out line by line.
        let base = include_str!("../../../examples/ferrospot.toml");
        let (head, tail) = base.split_once("[station]").unwrap();
        let text = format!("{head}web = {{ https = {{ port = 9000 }} }}\n[station]{tail}");
        assert_eq!(load_toml(&text).unwrap().web.https.port, 9000);
        let out = set_https(&text, &self_signed()).unwrap();
        let parsed = load_toml(&out).unwrap();
        assert_eq!(parsed.web.https, self_signed());
        assert_eq!(parsed.station, load_toml(base).unwrap().station);
    }

    #[test]
    fn set_https_refuses_invalid_input_or_settings() {
        let base = include_str!("../../../examples/ferrospot.toml");
        assert!(matches!(
            set_https("not toml [", &self_signed()),
            Err(LoadError::Parse(_))
        ));
        let bad = model::Https {
            port: 0,
            ..model::Https::default()
        };
        assert!(matches!(
            set_https(base, &bad),
            Err(LoadError::Invalid(e)) if e[0].path == "web.https.port"
        ));
    }

    #[test]
    fn table_headers_are_recognised() {
        assert_eq!(table_header_first_key("[web]\n").as_deref(), Some("web"));
        assert_eq!(
            table_header_first_key("  [[ 'web'.x ]]").as_deref(),
            Some("web")
        );
        assert_eq!(
            table_header_first_key("[station]").as_deref(),
            Some("station")
        );
        assert_eq!(table_header_first_key("mode = \"x\""), None);
        assert_eq!(table_header_first_key("[unclosed"), None);
    }
}
