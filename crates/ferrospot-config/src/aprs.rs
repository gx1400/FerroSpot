//! `[aprs]`: FerroSpot's own APRS-IS client (#236, decision 110).
//!
//! One connection from `ferrospot` to an APRS-IS server of the user's
//! choice, never through a FerroSpot server. The G4KLX gateways' own APRS
//! output stays off whatever this section says (see `render`).

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::ValidationError;

/// The APRS-IS server pool FerroSpot connects to unless the config names
/// another one.
pub const DEFAULT_APRS_SERVER: &str = "rotate.aprs2.net";

/// The APRS-IS user-defined filter port.
pub const DEFAULT_APRS_PORT: u16 = 14580;

/// Longest `filter`, well under the 512-byte APRS-IS line limit with the
/// rest of the login line.
pub const MAX_FILTER_BYTES: usize = 256;

/// The highest APRS-IS passcode (15 bits).
pub const MAX_PASSCODE: u16 = 32767;

/// The APRS-IS connection (`[aprs]`, #236). **Off by default.**
///
/// APRS-IS is public and archived (aprs.fi and others keep what it carries).
/// Without a `passcode` FerroSpot logs in receive-only and sends nothing but
/// its login line and keepalive comments. With one it can send the station
/// beacon (`[aprs.beacon]`).
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Aprs {
    /// Connect to APRS-IS. Off by default.
    #[serde(default)]
    pub enabled: bool,
    /// The APRS-IS passcode that goes with `station.callsign`: a number
    /// from 0 to 32767. Unset (the default): a receive-only login. Stored
    /// in plain text here; never logged, sent back or exported.
    #[serde(default)]
    #[schemars(extend("writeOnly" = true))]
    pub passcode: Option<String>,
    /// The station beacon (`[aprs.beacon]`).
    #[serde(default)]
    pub beacon: Beacon,
    /// The APRS-IS server's host name or IP address, without a port.
    /// `rotate.aprs2.net` (the Tier 2 pool) by default.
    #[serde(default = "default_server")]
    pub server: String,
    /// The server's TCP port: 14580 (the filter port) by default.
    #[serde(default = "default_port")]
    pub port: u16,
    /// Connect with TLS, checked against the system's CA certificates. Only
    /// for a server that offers TLS on `port`; the public pool's 14580 is
    /// plain TCP. Off by default.
    #[serde(default)]
    pub tls: bool,
    /// The APRS-IS server filter sent at login, e.g. `r/38.6/-90.2/50`
    /// (what the server sends back). Empty (the default): none. Printable
    /// ASCII, at most 256 bytes.
    #[serde(default)]
    pub filter: String,
}

/// The passcode is a secret: never in `{:?}` output.
impl std::fmt::Debug for Aprs {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Aprs")
            .field("enabled", &self.enabled)
            .field("passcode", &self.passcode.as_ref().map(|_| "[redacted]"))
            .field("beacon", &self.beacon)
            .field("server", &self.server)
            .field("port", &self.port)
            .field("tls", &self.tls)
            .field("filter", &self.filter)
            .finish()
    }
}

/// The station beacon (`[aprs.beacon]`, #236). **Off by default.**
///
/// One APRS position packet for the hotspot itself, after each verified
/// login and then every 30 minutes, never sooner: the `[station]` position
/// as `[gps] location_precision` allows, with the frequency, the offset and
/// the modes that are on in the comment. Needs `[aprs] enabled`, a
/// `passcode`, and a `[station]` latitude and longitude.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Beacon {
    /// Send the station beacon. Off by default.
    #[serde(default)]
    pub enabled: bool,
    /// The SSID the beacon is sent under, after `station.callsign` and a
    /// hyphen (`10` sends as `N0CALL-10`): 1 or 2 upper-case letters or
    /// digits, 9 characters at most with the callsign and hyphen. Empty
    /// (the default): the callsign alone.
    #[serde(default)]
    pub ssid: String,
}

impl Aprs {
    /// The passcode as the number the login line takes; `None` when unset
    /// or not a passcode.
    #[must_use]
    pub fn passcode_number(&self) -> Option<u16> {
        let p = self.passcode.as_deref()?;
        let digits = !p.is_empty() && p.len() <= 5 && p.bytes().all(|b| b.is_ascii_digit());
        p.parse().ok().filter(|n| digits && *n <= MAX_PASSCODE)
    }

    /// The address the beacon is sent from: `callsign`, or `callsign-ssid`.
    /// `None` when the two don't make an APRS-IS address.
    #[must_use]
    pub fn beacon_source(&self, callsign: &str) -> Option<String> {
        let ssid = &self.beacon.ssid;
        let alnum = |s: &str| {
            s.bytes()
                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
        };
        if callsign.is_empty() || !alnum(callsign) || !alnum(ssid) || ssid.len() > 2 {
            return None;
        }
        let source = if ssid.is_empty() {
            callsign.to_owned()
        } else {
            format!("{callsign}-{ssid}")
        };
        (source.len() <= 9).then_some(source)
    }
}

fn default_server() -> String {
    DEFAULT_APRS_SERVER.into()
}

const fn default_port() -> u16 {
    DEFAULT_APRS_PORT
}

impl Default for Aprs {
    fn default() -> Self {
        Self {
            enabled: false,
            passcode: None,
            beacon: Beacon::default(),
            server: default_server(),
            port: DEFAULT_APRS_PORT,
            tls: false,
            filter: String::new(),
        }
    }
}

/// Check `[aprs]`.
pub(crate) fn validate(aprs: &Aprs, is_host: fn(&str) -> bool, errors: &mut Vec<ValidationError>) {
    if !is_host(&aprs.server) {
        errors.push(ValidationError::new(
            "aprs.server",
            "must be a hostname or IP address, without a port",
        ));
    }
    if aprs.port == 0 {
        errors.push(ValidationError::new(
            "aprs.port",
            "must be greater than zero",
        ));
    }
    if aprs.filter.len() > MAX_FILTER_BYTES
        || !aprs.filter.bytes().all(|b| (b' '..=b'~').contains(&b))
    {
        errors.push(ValidationError::new(
            "aprs.filter",
            "must be printable ASCII, at most 256 bytes",
        ));
    }
    // Never quote the value: it is a secret.
    if aprs.passcode.is_some() && aprs.passcode_number().is_none() {
        errors.push(ValidationError::new(
            "aprs.passcode",
            "must be a number from 0 to 32767",
        ));
    }
}

/// Check what the station beacon needs from the rest of the config, while
/// it is on: a refused config never sends a beacon that is wrong or that
/// APRS-IS would drop.
pub(crate) fn validate_beacon(config: &crate::Config, errors: &mut Vec<ValidationError>) {
    let aprs = &config.aprs;
    // A callsign that is wrong in itself is reported at `station.callsign`.
    let ssid = &aprs.beacon.ssid;
    let shaped = ssid.len() <= 2
        && ssid
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit());
    if !shaped || (!ssid.is_empty() && config.station.callsign.len() + 1 + ssid.len() > 9) {
        errors.push(ValidationError::new(
            "aprs.beacon.ssid",
            "must be 1 or 2 upper-case letters or digits, or empty; at most 9 characters \
             with station.callsign and the hyphen",
        ));
    }
    if !(aprs.enabled && aprs.beacon.enabled) {
        return;
    }
    let mut needs = |what| errors.push(ValidationError::new("aprs.beacon.enabled", what));
    if aprs.passcode.is_none() {
        needs("the beacon needs aprs.passcode: a receive-only login sends nothing");
    }
    if config.station.latitude == 0.0 && config.station.longitude == 0.0 {
        needs("the beacon needs station.latitude and station.longitude");
    }
    if config.gps.location_precision == crate::model::LocationPrecision::Off {
        needs(
            "the beacon publishes the station position: \
             set gps.location_precision to grid4, grid6 or exact, or turn the beacon off",
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn errors(aprs: &Aprs) -> Vec<String> {
        let mut errors = Vec::new();
        validate(aprs, crate::validate::is_host, &mut errors);
        errors.into_iter().map(|e| e.path).collect()
    }

    #[test]
    fn off_by_default_on_the_public_pool() {
        let aprs: Aprs = toml::from_str("").unwrap();
        assert_eq!(aprs, Aprs::default());
        assert!(!aprs.enabled);
        assert!(!aprs.tls);
        assert_eq!(
            (aprs.server.as_str(), aprs.port),
            ("rotate.aprs2.net", 14580)
        );
        assert_eq!(errors(&aprs), Vec::<String>::new());
    }

    #[test]
    fn refuses_a_bad_server_port_or_filter() {
        let bad = Aprs {
            server: "rotate.aprs2.net:14580".into(),
            port: 0,
            filter: "r/1/2/3\r\nuser X".into(),
            ..Aprs::default()
        };
        assert_eq!(errors(&bad), ["aprs.server", "aprs.port", "aprs.filter"]);
        let long = Aprs {
            filter: "b".repeat(MAX_FILTER_BYTES + 1),
            ..Aprs::default()
        };
        assert_eq!(errors(&long), ["aprs.filter"]);
        let ok = Aprs {
            server: "192.0.2.1".into(),
            filter: "r/38.6/-90.2/50 b/N0CALL*".into(),
            ..Aprs::default()
        };
        assert_eq!(errors(&ok), Vec::<String>::new());
    }

    /// The passcode is write-only in the schema (decision 36), is a number
    /// from 0 to 32767, and never shows in `{:?}` or in an error.
    #[test]
    fn the_passcode_is_a_checked_secret() {
        let schema = serde_json::to_string(&crate::json_schema()).unwrap();
        assert!(
            crate::secrets::is_secret_setting("aprs.passcode"),
            "{schema}"
        );
        let with = |p: &str| Aprs {
            passcode: Some(p.into()),
            ..Aprs::default()
        };
        for (text, number) in [
            ("13023", Some(13023)),
            ("0", Some(0)),
            ("32767", Some(32767)),
        ] {
            assert_eq!(with(text).passcode_number(), number);
            assert_eq!(errors(&with(text)), Vec::<String>::new());
        }
        for bad in [
            "",
            "-1",
            "32768",
            "+1234",
            "12 34",
            "1234\r\nuser X",
            "123456",
        ] {
            let aprs = with(bad);
            assert_eq!(aprs.passcode_number(), None, "{bad:?}");
            let mut errs = Vec::new();
            validate(&aprs, crate::validate::is_host, &mut errs);
            assert_eq!(errs.len(), 1, "{bad:?}");
            assert_eq!(errs[0].path, "aprs.passcode");
            assert!(bad.is_empty() || !errs[0].message.contains(bad));
        }
        let debug = format!("{:?}", with("13023"));
        assert!(!debug.contains("13023"), "{debug}");
        assert!(debug.contains("[redacted]"), "{debug}");
    }

    #[test]
    fn the_beacon_source_is_the_callsign_with_an_optional_ssid() {
        let with = |ssid: &str| Aprs {
            beacon: Beacon {
                enabled: true,
                ssid: ssid.into(),
            },
            ..Aprs::default()
        };
        assert_eq!(with("").beacon_source("N0CALL").as_deref(), Some("N0CALL"));
        assert_eq!(
            with("10").beacon_source("N0CALL").as_deref(),
            Some("N0CALL-10")
        );
        assert_eq!(
            with("D").beacon_source("N0CALL").as_deref(),
            Some("N0CALL-D")
        );
        for (call, ssid) in [
            ("N0CALL", "100"),
            ("N0CALL", "d"),
            ("N0CALL", "-1"),
            ("AB0CALL", "10"),
            ("", ""),
        ] {
            assert_eq!(with(ssid).beacon_source(call), None, "{call}-{ssid}");
        }
    }

    /// The beacon is off by default, and on only with what it needs.
    #[test]
    fn the_beacon_needs_a_passcode_a_position_and_a_precision() {
        let example = include_str!("../../../examples/ferrospot.toml");
        let mut config = crate::load_toml(example).unwrap();
        assert!(!config.aprs.beacon.enabled, "off by default");
        let beacon_errors = |c: &crate::Config| {
            let mut errs = Vec::new();
            validate_beacon(c, &mut errs);
            errs.into_iter().map(|e| e.path).collect::<Vec<_>>()
        };
        config.aprs.beacon.enabled = true;
        config.station.latitude = 0.0;
        config.station.longitude = 0.0;
        config.gps.location_precision = crate::model::LocationPrecision::Off;
        assert_eq!(
            beacon_errors(&config),
            Vec::<String>::new(),
            "[aprs] is off"
        );
        config.aprs.enabled = true;
        assert_eq!(beacon_errors(&config), ["aprs.beacon.enabled"; 3]);
        config.aprs.passcode = Some("13023".into());
        config.station.latitude = 38.6;
        config.gps.location_precision = crate::model::LocationPrecision::Grid6;
        assert_eq!(beacon_errors(&config), Vec::<String>::new());
        config.aprs.beacon.ssid = "100".into();
        assert_eq!(beacon_errors(&config), ["aprs.beacon.ssid"]);
        // A callsign that is wrong in itself is not the SSID's mistake.
        config.aprs.beacon.ssid = "10".into();
        config.station.callsign = "nocall".into();
        assert_eq!(beacon_errors(&config), Vec::<String>::new());
        config.station.callsign = "AB0CALL".into();
        assert_eq!(
            beacon_errors(&config),
            ["aprs.beacon.ssid"],
            "10 characters"
        );
        config.aprs.beacon.ssid = "100".into();
        assert!(
            crate::validate(&config)
                .iter()
                .any(|e| e.path == "aprs.beacon.ssid")
        );
    }
}
