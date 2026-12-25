//! The HTTPS settings in effect: `[web.tls]` from the config file, with
//! `FSP_TLS_*` environment overrides for people who script their setup.

use ferrospot_config::ValidationError;
use ferrospot_config::model::Https;

/// Environment variables that override `[web.tls]`, in the order shown.
pub const ENV_KEYS: [&str; 5] = [
    "FSP_TLS_CERT_FILE",
    "FSP_TLS_KEY_FILE",
    "FSP_TLS_SELF_SIGNED",
    "FSP_TLS_PORT",
    "FSP_TLS_REDIRECT_HTTP",
];

/// `FSP_TLS_*` values (unset or empty means "use the config file").
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Env(Vec<(&'static str, String)>);

impl Env {
    /// Read the process environment.
    #[must_use]
    pub fn from_process() -> Self {
        Self::from_lookup(|k| std::env::var(k).ok())
    }

    /// Read through `lookup` (tests pass a map).
    pub fn from_lookup(lookup: impl Fn(&str) -> Option<String>) -> Self {
        Self(
            ENV_KEYS
                .iter()
                .filter_map(|k| {
                    lookup(k)
                        .map(|v| v.trim().to_owned())
                        .filter(|v| !v.is_empty())
                        .map(|v| (*k, v))
                })
                .collect(),
        )
    }
}

/// Settings after overrides, and why they can't be used if they can't.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Effective {
    pub https: Https,
    /// The environment variables that changed something.
    pub overridden: Vec<&'static str>,
    pub errors: Vec<ValidationError>,
}

/// Apply `env` on top of `config` (`None`: no valid config file, so off
/// unless the environment sets both files).
#[must_use]
pub fn effective(config: Option<&Https>, env: &Env) -> Effective {
    let mut https = config.cloned().unwrap_or_default();
    let mut overridden = Vec::new();
    let mut errors = Vec::new();
    for (key, value) in &env.0 {
        let ok = match *key {
            "FSP_TLS_CERT_FILE" => {
                https.cert_file = Some(value.clone());
                Some(())
            }
            "FSP_TLS_KEY_FILE" => {
                https.key_file = Some(value.clone());
                Some(())
            }
            "FSP_TLS_PORT" => value.parse::<u16>().ok().map(|p| https.port = p),
            "FSP_TLS_SELF_SIGNED" => parse_bool(value).map(|b| https.self_signed = b),
            _ => parse_bool(value).map(|b| https.redirect_http = b),
        };
        if ok.is_some() {
            overridden.push(*key);
        } else {
            errors.push(ValidationError {
                path: (*key).to_owned(),
                list_line: None,
                message: env_hint(key).to_owned(),
            });
        }
    }
    errors.extend(ferrospot_config::validate_https(&https));
    Effective {
        https,
        overridden,
        errors,
    }
}

fn env_hint(key: &str) -> &'static str {
    match key {
        "FSP_TLS_PORT" => "must be a port number between 1 and 65535",
        _ => "must be true or false",
    }
}

fn parse_bool(v: &str) -> Option<bool> {
    match v.to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" | "on" => Some(true),
        "0" | "false" | "no" | "off" => Some(false),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(pairs: &[(&str, &str)]) -> Env {
        Env::from_lookup(|k| {
            pairs
                .iter()
                .find(|(key, _)| *key == k)
                .map(|(_, v)| (*v).to_owned())
        })
    }

    #[test]
    fn no_config_and_no_env_is_off() {
        let e = effective(None, &Env::default());
        assert_eq!(e.https, Https::default());
        assert!(!e.https.enabled());
        assert_eq!(e.overridden, [] as [&str; 0]);
        assert_eq!(e.errors, []);
    }

    #[test]
    fn env_overrides_the_config() {
        let config = Https {
            port: 7000,
            ..Https::default()
        };
        let e = effective(
            Some(&config),
            &env(&[
                ("FSP_TLS_CERT_FILE", " /certs/fullchain.pem "),
                ("FSP_TLS_KEY_FILE", "/certs/key.pem"),
                ("FSP_TLS_SELF_SIGNED", "on"),
                ("FSP_TLS_PORT", "9443"),
                ("FSP_TLS_REDIRECT_HTTP", "yes"),
            ]),
        );
        assert_eq!(e.errors, []);
        assert_eq!(e.overridden, ENV_KEYS);
        assert!(e.https.enabled());
        assert_eq!(e.https.port, 9443);
        assert!(e.https.redirect_http);
        assert!(e.https.self_signed);
        assert_eq!(e.https.cert_file.as_deref(), Some("/certs/fullchain.pem"));
        assert_eq!(e.https.key_file.as_deref(), Some("/certs/key.pem"));
    }

    #[test]
    fn empty_env_values_are_ignored() {
        let e = effective(None, &env(&[("FSP_TLS_CERT_FILE", "  ")]));
        assert_eq!(e.overridden, [] as [&str; 0]);
    }

    #[test]
    fn bad_env_values_are_errors() {
        let e = effective(
            None,
            &env(&[
                ("FSP_TLS_SELF_SIGNED", "maybe"),
                ("FSP_TLS_PORT", "70000"),
                ("FSP_TLS_REDIRECT_HTTP", "sometimes"),
            ]),
        );
        let paths: Vec<_> = e.errors.iter().map(|e| e.path.as_str()).collect();
        assert_eq!(
            paths,
            [
                "FSP_TLS_SELF_SIGNED",
                "FSP_TLS_PORT",
                "FSP_TLS_REDIRECT_HTTP"
            ]
        );
        assert_eq!(e.errors[0].message, "must be true or false");
        assert_eq!(e.errors[2].message, "must be true or false");
        // Validation of the result runs too.
        let e = effective(None, &env(&[("FSP_TLS_CERT_FILE", "/certs/c.pem")]));
        assert_eq!(e.errors[0].path, "web.tls.key_file");
    }

    #[test]
    fn booleans_parse() {
        for s in ["1", "true", "on"] {
            assert_eq!(parse_bool(s), Some(true));
        }
        for s in ["0", "false", "no", "off"] {
            assert_eq!(parse_bool(s), Some(false));
        }
        assert_eq!(
            Env::from_process().0,
            Env::from_lookup(|k| std::env::var(k).ok()).0
        );
    }
}
