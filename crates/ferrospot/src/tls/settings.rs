//! The HTTPS settings in effect: `[web.https]` from the config file, with
//! `FSP_HTTPS_*` environment overrides for people who script their setup.

use ferrospot_config::ValidationError;
use ferrospot_config::model::{Https, HttpsMode};

/// Environment variables that override `[web.https]`, in the order shown.
pub const ENV_KEYS: [&str; 5] = [
    "FSP_HTTPS_MODE",
    "FSP_HTTPS_PORT",
    "FSP_HTTPS_REDIRECT_HTTP",
    "FSP_HTTPS_CERT_FILE",
    "FSP_HTTPS_KEY_FILE",
];

/// `FSP_HTTPS_*` values (unset or empty means "use the config file").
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
    /// The settings in the config file, before the environment (`None`:
    /// no valid config file). The UI's form starts from these.
    pub saved: Option<Https>,
    /// The environment variables that changed something.
    pub overridden: Vec<&'static str>,
    pub errors: Vec<ValidationError>,
}

/// Apply `env` on top of `config` (`None`: no valid config file, so off
/// unless the environment switches it on).
#[must_use]
pub fn effective(config: Option<&Https>, env: &Env) -> Effective {
    let mut https = config.cloned().unwrap_or_default();
    let mut overridden = Vec::new();
    let mut errors = Vec::new();
    for (key, value) in &env.0 {
        let ok = match *key {
            "FSP_HTTPS_MODE" => parse_mode(value).map(|m| https.mode = m),
            "FSP_HTTPS_PORT" => value.parse::<u16>().ok().map(|p| https.port = p),
            "FSP_HTTPS_REDIRECT_HTTP" => parse_bool(value).map(|b| https.redirect_http = b),
            "FSP_HTTPS_CERT_FILE" => {
                https.cert_file = Some(value.clone());
                Some(())
            }
            _ => {
                https.key_file = Some(value.clone());
                Some(())
            }
        };
        if ok.is_some() {
            overridden.push(*key);
        } else {
            errors.push(ValidationError {
                path: (*key).to_owned(),
                message: env_hint(key).to_owned(),
            });
        }
    }
    errors.extend(ferrospot_config::validate_https(&https));
    Effective {
        saved: config.cloned(),
        https,
        overridden,
        errors,
    }
}

fn env_hint(key: &str) -> &'static str {
    match key {
        "FSP_HTTPS_MODE" => "must be off, self_signed, files or acme",
        "FSP_HTTPS_PORT" => "must be a port number between 1 and 65535",
        _ => "must be true or false",
    }
}

fn parse_mode(v: &str) -> Option<HttpsMode> {
    Some(match v.to_ascii_lowercase().replace('-', "_").as_str() {
        "off" => HttpsMode::Off,
        "self_signed" => HttpsMode::SelfSigned,
        "files" => HttpsMode::Files,
        "acme" => HttpsMode::Acme,
        _ => return None,
    })
}

fn parse_bool(v: &str) -> Option<bool> {
    match v.to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" | "on" => Some(true),
        "0" | "false" | "no" | "off" => Some(false),
        _ => None,
    }
}

/// Log one warning at startup for each operator opt-in that lifts an HTTPS
/// safety limit (decision 24, point 5): they are for labs and tests only.
/// Returns the variables that are set.
pub fn warn_opt_ins(lookup: impl Fn(&str) -> Option<String>) -> Vec<&'static str> {
    let set: Vec<&'static str> = [
        (
            ferrospot_config::ALLOW_PRIVATE_DIRECTORY_ENV,
            "ACME and DNS-01 may reach loopback, private and link-local addresses",
        ),
        (
            ferrospot_config::DNS01_ALLOW_ANY_PORT_ENV,
            "DNS-01 updates may go to any port, not only 53",
        ),
    ]
    .into_iter()
    .filter(|(key, _)| lookup(key).is_some_and(|v| ferrospot_config::is_flag_on(&v)))
    .map(|(key, what)| {
        tracing::warn!("{key} is set: {what}. Lab use only; unset it on a production hotspot");
        key
    })
    .collect();
    set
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
        assert_eq!(e.overridden, [] as [&str; 0]);
        assert_eq!(e.errors, []);
    }

    #[test]
    fn opt_ins_warn_only_while_set() {
        use ferrospot_config::{
            ALLOW_PRIVATE_DIRECTORY_ENV as PRIV, DNS01_ALLOW_ANY_PORT_ENV as PORT,
        };
        let with = |pairs: &'static [(&'static str, &'static str)]| {
            warn_opt_ins(move |k| {
                pairs
                    .iter()
                    .find(|(key, _)| *key == k)
                    .map(|(_, v)| (*v).to_owned())
            })
        };
        assert_eq!(with(&[]), [] as [&str; 0]);
        assert_eq!(with(&[(PRIV, "1")]), [PRIV]);
        assert_eq!(with(&[(PORT, "yes")]), [PORT]);
        assert_eq!(with(&[(PRIV, "true"), (PORT, "on")]), [PRIV, PORT]);
        // Set to anything that doesn't switch it on: no warning.
        assert_eq!(with(&[(PRIV, "0"), (PORT, "")]), [] as [&str; 0]);
    }

    #[test]
    fn env_overrides_the_config() {
        let config = Https {
            mode: HttpsMode::SelfSigned,
            ..Https::default()
        };
        let e = effective(
            Some(&config),
            &env(&[
                ("FSP_HTTPS_MODE", " Files "),
                ("FSP_HTTPS_PORT", "9443"),
                ("FSP_HTTPS_REDIRECT_HTTP", "yes"),
                ("FSP_HTTPS_CERT_FILE", "/config/tls/c.pem"),
                ("FSP_HTTPS_KEY_FILE", "k.pem"),
            ]),
        );
        assert_eq!(e.errors, []);
        assert_eq!(e.overridden, ENV_KEYS);
        assert_eq!(e.https.mode, HttpsMode::Files);
        assert_eq!(e.https.port, 9443);
        assert!(e.https.redirect_http);
        assert_eq!(e.https.cert_file.as_deref(), Some("/config/tls/c.pem"));
        assert_eq!(e.https.key_file.as_deref(), Some("k.pem"));
    }

    #[test]
    fn empty_env_values_are_ignored() {
        let e = effective(None, &env(&[("FSP_HTTPS_MODE", "  ")]));
        assert_eq!(e.overridden, [] as [&str; 0]);
    }

    #[test]
    fn bad_env_values_are_errors() {
        let e = effective(
            None,
            &env(&[
                ("FSP_HTTPS_MODE", "maybe"),
                ("FSP_HTTPS_PORT", "70000"),
                ("FSP_HTTPS_REDIRECT_HTTP", "sometimes"),
            ]),
        );
        let paths: Vec<_> = e.errors.iter().map(|e| e.path.as_str()).collect();
        assert_eq!(
            paths,
            [
                "FSP_HTTPS_MODE",
                "FSP_HTTPS_PORT",
                "FSP_HTTPS_REDIRECT_HTTP"
            ]
        );
        // Validation of the result runs too.
        let e = effective(None, &env(&[("FSP_HTTPS_MODE", "files")]));
        assert_eq!(e.errors[0].path, "web.https.cert_file");
    }

    #[test]
    fn modes_and_booleans_parse() {
        for (s, m) in [
            ("off", HttpsMode::Off),
            ("self-signed", HttpsMode::SelfSigned),
            ("ACME", HttpsMode::Acme),
        ] {
            assert_eq!(parse_mode(s), Some(m));
        }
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
