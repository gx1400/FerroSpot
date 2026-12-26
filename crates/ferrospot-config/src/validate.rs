//! Semantic validation that the type system and serde can't express.

use std::fmt;

use serde::Serialize;

use crate::band_plan::{self, NoStandard};
use crate::dmr_id::LOGIN_ID_MAX;
use crate::model::{
    BandCheck, BeaconMode, Config, DEFAULT_MQTT_TLS_PORT, Display, DmrBeacons, DmrNetwork, Https,
    MAX_MODEM_OFFSET_HZ, Modem, Mqtt, NEXTION_LAYOUTS, NEXTION_PORT_MODEM, NEXTION_SPEEDS,
    OLED_TYPE_SH1106, OLED_TYPE_SSD1306, OffsetMode, Region, Ysf,
};
use crate::source_url::HttpUrl;

const DMR_ID_MAX: u32 = 16_777_215;
const MAX_FREQUENCY_HZ: u64 = 2_000_000_000;
const MAX_MODEM_PORT_BYTES: usize = 256;
const MAX_MQTT_TOPIC_PREFIX_BYTES: usize = 64;
const MAX_CREDENTIAL_BYTES: usize = 256;
/// `YSFGateway` sends `Options` in a 50-byte packet. To a YSF reflector it
/// sends 36 bytes after the tag and callsign, padding or cutting the string
/// (`CYSFNetwork::setOptions`, `YSFNetwork.cpp`); to an FCS room it copies the
/// whole string to offset 12 of a 50-byte heap buffer with no length check
/// (`CFCSNetwork::writeOptions`, `FCSNetwork.cpp`), so more than 38 bytes
/// writes past it. 36 bytes is sent in full by both and can't overflow.
const MAX_YSF_OPTIONS_BYTES: usize = 36;
/// `DMRGateway` sends a network's `Options` at login from a 300-byte stack
/// buffer (`CDMRNetwork::writeOptions`, `DMRNetwork.cpp`): 8 bytes of header
/// (the `RPTO` or `DTCO` tag and the 4-byte ID), then `strcpy` of the string
/// and its NUL with no length check. 300 - 8 - 1 = 291. `strcpy` counts bytes,
/// so this is a byte limit: a non-ASCII character takes 2 to 4 of them.
const MAX_DMR_OPTIONS_BYTES: usize = 291;
const MAX_DMR_NETWORKS: usize = 16;
/// A `BrandMeister` API key (a JWT, about 400 characters in 2026).
const MAX_API_KEY_BYTES: usize = 2048;
const MAX_REWRITE_RULES: usize = 128;
/// Maximum elements in a `tg_dyn_rewrite` entry (6 required + up to 36
/// excluded TGs). Even with `u32::MAX` (10 digits) for every element,
/// `TGDynRewrite=<42 numbers>\n` is at most 475 bytes, below the 480-byte INI
/// line limit.
const MAX_TG_DYN_REWRITE_ELEMENTS: usize = 42;

/// One validation failure, addressed by a dotted path into the config.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ValidationError {
    pub path: String,
    pub message: String,
    /// On `hostfiles.own.<list>` only: which line of the list, and what kind
    /// of mistake (#740), so a page needn't read `message` to place it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list_line: Option<crate::own_hosts::LineDetail>,
}

impl ValidationError {
    pub(crate) fn new(path: &str, message: impl Into<String>) -> Self {
        Self {
            path: path.to_owned(),
            message: message.into(),
            list_line: None,
        }
    }
}

impl fmt::Display for ValidationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.path, self.message)
    }
}

/// The URLs the hotspot downloads from: each must be fetchable.
fn validate_urls(config: &Config, errors: &mut Vec<ValidationError>) {
    for (path, url) in [
        ("hostfiles.dmr_ids.url", &config.hostfiles.dmr_ids.url),
        ("hostfiles.talkgroups.url", &config.hostfiles.talkgroups.url),
        ("hostfiles.reflectors.url", &config.hostfiles.reflectors.url),
        ("updates.url", &config.updates.url),
        ("dmr.brandmeister_api", &config.dmr.brandmeister_api),
    ] {
        if let Err(why) = HttpUrl::parse(url) {
            errors.push(ValidationError::new(path, why));
        }
    }
}

/// Validate a parsed config. An empty result means it is valid.
#[must_use]
pub fn validate(config: &Config) -> Vec<ValidationError> {
    let mut errors = Vec::new();

    if !is_valid_callsign(&config.station.callsign) {
        errors.push(ValidationError::new(
            "station.callsign",
            "must be 3-8 uppercase letters and digits, containing at least one digit and one letter",
        ));
    }
    // Past the 24 bits DMR sends on air; the stricter rules are only for a
    // config being applied (`crate::dmr_id`, NFR-12).
    if !(1..=DMR_ID_MAX).contains(&config.station.dmr_id)
        && let Some(message) = crate::dmr_id::station_problem(config)
    {
        errors.push(ValidationError::new("station.dmr_id", message));
    }

    validate_serial_modem(config, &mut errors);

    for (path, hz) in [
        ("rf.rx_frequency_hz", config.rf.rx_frequency_hz),
        ("rf.tx_frequency_hz", config.rf.tx_frequency_hz),
    ] {
        if !(1..=MAX_FREQUENCY_HZ).contains(&hz) {
            errors.push(ValidationError::new(
                path,
                format!("must be between 1 and {MAX_FREQUENCY_HZ}"),
            ));
        }
    }
    if !config.station.duplex && config.rf.rx_frequency_hz != config.rf.tx_frequency_hz {
        errors.push(ValidationError::new(
            "rf.tx_frequency_hz",
            "must equal rx_frequency_hz on a simplex (non-duplex) hotspot",
        ));
    }
    validate_band(config, &mut errors);

    if config.dmr.color_code > 15 {
        errors.push(ValidationError::new(
            "dmr.color_code",
            "must be between 0 and 15",
        ));
    }
    validate_modes(config, &mut errors);

    validate_station_info(config, &mut errors);
    validate_station_id(config, &mut errors);
    if config.dmr.networks.len() > MAX_DMR_NETWORKS {
        errors.push(ValidationError::new(
            "dmr.networks",
            format!("must have at most {MAX_DMR_NETWORKS} networks"),
        ));
    }
    let mut names = std::collections::HashSet::new();
    // Past the cap only the count error above is reported, so a huge list
    // can't make thousands of errors.
    for (i, net) in config
        .dmr
        .networks
        .iter()
        .take(MAX_DMR_NETWORKS)
        .enumerate()
    {
        // The key is a secret stored whether DMR is on or off: its shape,
        // network and HTTPS are checked either way (decision 116).
        validate_api_key(i, net, &config.dmr.brandmeister_api, &mut errors);
        if !config.dmr.enabled {
            // DMRGateway isn't rendered and the station facts leave DMR out,
            // so only what guards the stored file is checked (#356).
            validate_dmr_network_off(i, net, &mut errors);
            continue;
        }
        validate_dmr_network(i, net, config.station.dmr_id, &mut errors);
        if !names.insert(net.name.as_str()) {
            errors.push(ValidationError::new(
                &format!("dmr.networks[{i}].name"),
                "must be unique",
            ));
        }
    }
    validate_ysf(&config.ysf, &mut errors);
    validate_dstar(config, &mut errors);
    validate_mqtt(&config.mqtt, &mut errors);
    validate_urls(config, &mut errors);
    crate::source_policy::validate(config, &mut errors);
    validate_metrics(&config.metrics, &mut errors);
    validate_display(&config.display, &config.modem, &mut errors);
    errors.extend(validate_https(&config.web.tls));
    crate::gps::validate(&config.gps, is_host, &mut errors);
    crate::aprs::validate(&config.aprs, is_host, &mut errors);
    errors.extend(crate::proxy::validate_web(&config.web));

    errors
}

/// Validate `[gps]` on its own (Settings → GPS's connection test). Paths
/// start with `gps`.
#[must_use]
pub fn validate_gps(gps: &crate::model::Gps) -> Vec<ValidationError> {
    let mut errors = Vec::new();
    crate::gps::validate(gps, is_host, &mut errors);
    errors
}

/// Most `[metrics] allow` entries.
pub const MAX_METRICS_ALLOW: usize = 32;

fn validate_metrics(metrics: &crate::model::Metrics, errors: &mut Vec<ValidationError>) {
    if metrics.allow.len() > MAX_METRICS_ALLOW {
        errors.push(ValidationError::new(
            "metrics.allow",
            format!("at most {MAX_METRICS_ALLOW} entries"),
        ));
    }
    for (i, entry) in metrics.allow.iter().take(MAX_METRICS_ALLOW).enumerate() {
        if let Err(why) = crate::cidr::Cidr::parse(entry) {
            errors.push(ValidationError::new(&format!("metrics.allow[{i}]"), why));
        }
    }
}

const MAX_EXTRA_NAMES: usize = 16;
const MAX_PATH_BYTES: usize = 4096;

/// Whether a configured certificate or key path is usable: absolute, at
/// most 4096 bytes, no control characters and no `.`, `..` or empty parts.
#[must_use]
pub fn is_tls_path(path: &str) -> bool {
    path.len() <= MAX_PATH_BYTES
        && !has_control_chars(path)
        && path.strip_prefix('/').is_some_and(|rest| {
            rest.split('/')
                .all(|c| !c.is_empty() && c != "." && c != "..")
        })
}

const TLS_PATH_MESSAGE: &str = "must be a path inside the container, such as \
     /certs/fullchain.pem (starting with /, no .., at most 4096 bytes)";

/// Validate `[web.tls]` on its own (also used for the settings after
/// environment overrides). Paths start with `web.tls`.
#[must_use]
pub fn validate_https(https: &Https) -> Vec<ValidationError> {
    let mut errors = Vec::new();
    if https.port == 0 {
        errors.push(ValidationError::new(
            "web.tls.port",
            "must be between 1 and 65535",
        ));
    }
    if https.extra_names.len() > MAX_EXTRA_NAMES {
        errors.push(ValidationError::new(
            "web.tls.extra_names",
            format!("must have at most {MAX_EXTRA_NAMES} names"),
        ));
    }
    for (i, name) in https.extra_names.iter().enumerate() {
        if !is_host(name) {
            errors.push(ValidationError::new(
                &format!("web.tls.extra_names[{i}]"),
                "must be a hostname (RFC 1123) or an IP address",
            ));
        }
    }
    for (path, value, other, other_set) in [
        (
            "web.tls.cert_file",
            &https.cert_file,
            "key_file",
            https.key_file.is_some(),
        ),
        (
            "web.tls.key_file",
            &https.key_file,
            "cert_file",
            https.cert_file.is_some(),
        ),
    ] {
        match value {
            Some(p) if !is_tls_path(p) => {
                errors.push(ValidationError::new(path, TLS_PATH_MESSAGE));
            }
            None if other_set => errors.push(ValidationError::new(
                path,
                format!("is needed too when {other} is set (HTTPS needs both files)"),
            )),
            _ => {}
        }
    }
    errors
}

fn validate_display(display: &Display, modem: &Modem, errors: &mut Vec<ValidationError>) {
    match display {
        Display::None => {}
        Display::Oled { oled_type, .. } => {
            if ![OLED_TYPE_SSD1306, OLED_TYPE_SH1106].contains(oled_type) {
                errors.push(ValidationError::new(
                    "display.oled_type",
                    format!(
                        "must be {OLED_TYPE_SSD1306} (0.96\" SSD1306) or {OLED_TYPE_SH1106} (1.3\" SH1106)"
                    ),
                ));
            }
        }
        Display::Nextion {
            port,
            speed,
            screen_layout,
            brightness,
            idle_brightness,
            ..
        } => validate_nextion(
            port,
            *speed,
            *screen_layout,
            [
                ("brightness", *brightness),
                ("idle_brightness", *idle_brightness),
            ],
            modem,
            errors,
        ),
    }
}

fn validate_nextion(
    port: &str,
    speed: u32,
    screen_layout: u8,
    levels: [(&str, u8); 2],
    modem: &Modem,
    errors: &mut Vec<ValidationError>,
) {
    if port != NEXTION_PORT_MODEM {
        if !is_valid_device_port(port) {
            errors.push(ValidationError::new(
                "display.port",
                "must be \"modem\" or a clean device path under /dev/ (at most 256 bytes)",
            ));
        } else if matches!(modem, Modem::Serial { port: modem_port, .. } if modem_port == port) {
            errors.push(ValidationError::new(
                "display.port",
                "is the modem's own port: use \"modem\" for a screen on the modem's Nextion header",
            ));
        }
    }
    if !NEXTION_SPEEDS.contains(&speed) {
        errors.push(ValidationError::new(
            "display.speed",
            format!("must be a Nextion baud rate: {NEXTION_SPEEDS:?}"),
        ));
    }
    if !NEXTION_LAYOUTS.contains(&screen_layout) {
        errors.push(ValidationError::new(
            "display.screen_layout",
            "must be 0 (G4KLX), 2 (ON7LDS) or 3 (ON7LDS DIY)",
        ));
    }
    for (name, value) in levels {
        if value > 100 {
            errors.push(ValidationError::new(
                &format!("display.{name}"),
                "must be 0 to 100 (%)",
            ));
        }
    }
}

/// The band check and the standard offset (#172, decision 40). Without a
/// region neither applies, so a config from before they existed loads
/// unchanged (NFR-12). Frequencies already out of range get no band error.
fn validate_band(config: &Config, errors: &mut Vec<ValidationError>) {
    let rf = &config.rf;
    let duplex = config.station.duplex;
    let standard = duplex && rf.offset == OffsetMode::Standard;
    let Some(region) = rf.region else {
        if standard {
            errors.push(ValidationError::new(
                "rf.offset",
                "needs region: the standard offset depends on the ITU region",
            ));
        }
        return;
    };
    let in_range = |hz: u64| (1..=MAX_FREQUENCY_HZ).contains(&hz);
    let tx_band = region.band_at(rf.tx_frequency_hz);
    let enforce = rf.band_check == BandCheck::Enforce;
    if enforce && in_range(rf.tx_frequency_hz) && tx_band.is_none() {
        errors.push(outside_bands("rf.tx_frequency_hz", region));
    }
    // On a simplex hotspot the receive frequency must equal the transmit one,
    // which is checked (and reported) on its own; with the standard offset
    // it must be the standard pair, which lies in the band.
    if enforce && duplex && !standard && in_range(rf.rx_frequency_hz) {
        match (region.band_at(rf.rx_frequency_hz), tx_band) {
            (None, _) => errors.push(outside_bands("rf.rx_frequency_hz", region)),
            (Some(rx), Some(tx)) if rx != tx => errors.push(ValidationError::new(
                "rf.rx_frequency_hz",
                format!(
                    "must be in the same band as tx_frequency_hz, {}",
                    band_plan::band_text(tx)
                ),
            )),
            _ => {}
        }
    }
    if standard && in_range(rf.tx_frequency_hz) && (tx_band.is_some() || !enforce) {
        validate_standard_offset(region, rf.tx_frequency_hz, rf.rx_frequency_hz, errors);
    }
}

fn outside_bands(path: &str, region: Region) -> ValidationError {
    ValidationError::new(
        path,
        format!(
            "must be inside an amateur band of {}: {}",
            region.name(),
            band_plan::bands_text(region)
        ),
    )
}

/// With `offset = "standard"`, the receive frequency must be the band plan's
/// pair for the transmit frequency.
fn validate_standard_offset(region: Region, tx: u64, rx: u64, errors: &mut Vec<ValidationError>) {
    let custom = "set offset = \"custom\" to use another";
    let tx_text = band_plan::mhz(tx);
    let (path, message) = match band_plan::standard_rx(region, tx) {
        Ok(pair) if pair.rx_hz == rx => return,
        Ok(pair) => (
            "rf.rx_frequency_hz",
            format!(
                "must be {}: the standard offset for {tx_text} in {} is {}{} ({custom})",
                band_plan::mhz(pair.rx_hz),
                region.name(),
                pair.direction.sign(),
                band_plan::offset_text(pair.offset_hz),
            ),
        ),
        Err(NoStandard::OutsideBands) => (
            "rf.offset",
            format!(
                "must be \"custom\": {tx_text} is outside the amateur bands of {}, which have the standard offsets",
                region.name()
            ),
        ),
        Err(NoStandard::NoOffset(band)) => (
            "rf.offset",
            format!(
                "must be \"custom\": the {} band plan of {} has no single standard offset for {tx_text}",
                band.name,
                region.name()
            ),
        ),
        Err(NoStandard::NoFit(band, offset)) => (
            "rf.offset",
            format!(
                "must be \"custom\": the standard {} offset from {tx_text} leaves {} either way",
                band_plan::offset_text(offset),
                band_plan::band_text(band)
            ),
        ),
    };
    errors.push(ValidationError::new(path, message));
}

/// Free text the networks display; it ends up in INI values.
fn is_valid_text(s: &str) -> bool {
    s.chars().count() <= 64 && !has_control_chars(s)
}

/// An FCS room as `YSFGateway` links to it: `FCS`, the 3-digit server and the
/// 2-digit room (`FCS00290` is room 90 on FCS002), as in its `FCSRooms.txt`.
/// A startup that begins with `FCS` (upper case, as the gateway compares it)
/// goes to `CFCSNetwork::writeLink`, which looks up its first 6 bytes under
/// `xreflector.net`, then splits the name at byte 6 and copies 8 bytes of it
/// into the ping and data packets without checking its length (#139). A name
/// under 6 bytes never links: xreflector.net has no wildcard record, so the
/// lookup fails ("Unknown FCS reflector"); on a resolver that answers every
/// name (NXDOMAIN-hijacking DNS, a wildcard search domain) the split throws
/// and aborts the gateway. A name of 6 or 7 bytes links to a garbage room, as
/// its closing NUL or the byte after it becomes part of the room number.
pub(crate) fn is_fcs_room(s: &str) -> bool {
    s.len() == 8 && s.starts_with("FCS") && s.bytes().skip(3).all(|b| b.is_ascii_digit())
}

/// A startup that begins with `FCS` in any case. Only upper case is FCS to
/// `YSFGateway`, but with an FCS rooms file loaded (#142) a lower-case name
/// matches the upper-cased room entry and is tried as a YSF reflector with no
/// address, so a wrong-case name never links either.
fn has_fcs_prefix(s: &str) -> bool {
    s.as_bytes()
        .get(..3)
        .is_some_and(|p| p.eq_ignore_ascii_case(b"FCS"))
}

fn validate_station_info(config: &Config, errors: &mut Vec<ValidationError>) {
    let st = &config.station;
    for (path, value) in [
        ("station.location", &st.location),
        ("station.description", &st.description),
    ] {
        if !is_valid_text(value) {
            errors.push(ValidationError::new(
                path,
                "must be at most 64 characters without control characters",
            ));
        }
    }
    if !is_valid_text(&st.url) {
        errors.push(ValidationError::new(
            "station.url",
            "must be at most 64 characters without control characters",
        ));
    } else if has_script_scheme(&st.url) {
        errors.push(ValidationError::new(
            "station.url",
            "must not use the javascript: or data: scheme",
        ));
    }
    if !(st.latitude.is_finite() && (-90.0..=90.0).contains(&st.latitude)) {
        errors.push(ValidationError::new(
            "station.latitude",
            "must be between -90 and 90",
        ));
    }
    if !(st.longitude.is_finite() && (-180.0..=180.0).contains(&st.longitude)) {
        errors.push(ValidationError::new(
            "station.longitude",
            "must be between -180 and 180",
        ));
    }
}

/// A serial modem's port, speed and calibration offsets (#438).
fn validate_serial_modem(config: &Config, errors: &mut Vec<ValidationError>) {
    if let Modem::Serial {
        port,
        speed,
        rx_offset_hz,
        tx_offset_hz,
    } = &config.modem
    {
        if !is_valid_device_port(port) {
            errors.push(ValidationError::new(
                "modem.port",
                "must be a clean device path under /dev/ (at most 256 bytes)",
            ));
        }
        if *speed == 0 {
            errors.push(ValidationError::new(
                "modem.speed",
                "must be greater than zero",
            ));
        }
        for (path, hz) in [
            ("modem.rx_offset_hz", rx_offset_hz),
            ("modem.tx_offset_hz", tx_offset_hz),
        ] {
            if !(-MAX_MODEM_OFFSET_HZ..=MAX_MODEM_OFFSET_HZ).contains(hz) {
                errors.push(ValidationError::new(
                    path,
                    format!(
                        "must be between -{MAX_MODEM_OFFSET_HZ} and {MAX_MODEM_OFFSET_HZ} Hz; \
                         a hat is rarely more than 1000 Hz off, so a larger difference means \
                         the frequency in [rf] is wrong"
                    ),
                ));
            }
        }
    }
}

/// Longest CW ID callsign. MMDVM-Host sends up to 200 characters, but a
/// station ID that long would tie up the channel.
const MAX_CW_ID_CALLSIGN: usize = 16;

fn validate_station_id(config: &Config, errors: &mut Vec<ValidationError>) {
    let cw_id = &config.station.cw_id;
    if !(1..=60).contains(&cw_id.interval_min) {
        errors.push(ValidationError::new(
            "station.cw_id.interval_min",
            "must be between 1 and 60 minutes",
        ));
    }
    if cw_id.callsign.as_deref().is_some_and(|c| {
        c.is_empty()
            || c.len() > MAX_CW_ID_CALLSIGN
            || !c
                .chars()
                .all(|ch| ch.is_ascii_uppercase() || ch.is_ascii_digit() || ch == '/')
    }) {
        errors.push(ValidationError::new(
            "station.cw_id.callsign",
            format!(
                "must be 1-{MAX_CW_ID_CALLSIGN} upper-case letters, digits and /, e.g. N0CALL/P"
            ),
        ));
    }
    validate_beacons(&config.dmr.beacons, errors);
}

fn validate_beacons(beacons: &DmrBeacons, errors: &mut Vec<ValidationError>) {
    if !(1..=60).contains(&beacons.duration_s) {
        errors.push(ValidationError::new(
            "dmr.beacons.duration_s",
            "must be between 1 and 60 seconds",
        ));
    }
    if beacons.mode != BeaconMode::Timed {
        return;
    }
    if !(10..=3600).contains(&beacons.interval_s) {
        errors.push(ValidationError::new(
            "dmr.beacons.interval_s",
            "must be between 10 and 3600 seconds",
        ));
    } else if beacons.duration_s >= beacons.interval_s {
        errors.push(ValidationError::new(
            "dmr.beacons.duration_s",
            "must be shorter than interval_s",
        ));
    }
}

/// Things that are allowed but probably not what the operator wants. Unlike
/// [`validate`], a warning never stops a config from loading or applying.
#[must_use]
pub fn warnings(config: &Config) -> Vec<ValidationError> {
    let mut warnings = Vec::new();
    // With no modem nothing is transmitted, so there is nothing to identify.
    if !config.station.cw_id.enabled && matches!(config.modem, Modem::Serial { .. }) {
        warnings.push(ValidationError::new(
            "station.cw_id.enabled",
            "Station identification is off: the hotspot never sends its callsign. \
             Most licences require an ID at least every 10 minutes; turn on CW ID \
             with enabled = true in [station.cw_id].",
        ));
    }
    // A config from before #172 has no region: it still loads (NFR-12), and
    // this asks for one. A null modem transmits nothing, so it needs none.
    if config.rf.region.is_none() && matches!(config.modem, Modem::Serial { .. } | Modem::Sx1255(_))
    {
        warnings.push(ValidationError::new(
            "rf.region",
            "No ITU region is set, so FerroSpot can't check that the frequencies are in an \
             amateur band. Set region in [rf] to \"itu1\" (Europe, Africa, the Middle East and \
             northern Asia), \"itu2\" (the Americas) or \"itu3\" (the rest of Asia and the \
             Pacific).",
        ));
    }
    if config.rf.band_check == BandCheck::Override {
        warnings.push(ValidationError::new(
            "rf.band_check",
            BAND_CHECK_OVERRIDE_WARNING,
        ));
    }
    warnings.extend(crate::dmr_id::warnings(config));
    warnings
}

/// Warned and logged while `band_check = "override"`.
pub const BAND_CHECK_OVERRIDE_WARNING: &str = "The band check is overridden: FerroSpot doesn't \
    check that the frequencies are in an amateur band. You alone are responsible for \
    transmitting only where your licence allows. Set band_check = \"enforce\" in [rf] to check \
    again.";

/// Schemes that run or embed content when a page shows the URL as a link.
/// Anything else is accepted, including a bare `www.example.com`: the G4KLX
/// programs pass the text on unchanged.
fn has_script_scheme(url: &str) -> bool {
    let url = url.trim_start();
    ["javascript:", "data:"].iter().any(|scheme| {
        url.get(..scheme.len())
            .is_some_and(|start| start.eq_ignore_ascii_case(scheme))
    })
}

fn is_valid_device_port(port: &str) -> bool {
    let Some(rest) = port.strip_prefix("/dev/") else {
        return false;
    };
    !rest.is_empty()
        && port.len() <= MAX_MODEM_PORT_BYTES
        && rest.split('/').all(|component| {
            !component.is_empty()
                && component != "."
                && component != ".."
                && component
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':' | '+'))
        })
}

pub(crate) fn is_host(s: &str) -> bool {
    if s.parse::<std::net::IpAddr>().is_ok() {
        return true;
    }
    // One trailing dot marks a fully qualified name; it isn't a label.
    let name = s.strip_suffix('.').unwrap_or(s);
    name.len() <= 253 && is_hostname(name)
}

/// RFC 1123, plus `_`: names such as `my_broker` are common on home networks
/// and resolve fine, so refusing them would stop working hotspots on upgrade.
fn is_hostname(s: &str) -> bool {
    let word = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
    s.split('.').all(|label| {
        let bytes = label.as_bytes();
        (1..=63).contains(&bytes.len())
            && word(bytes[0])
            && word(bytes[bytes.len() - 1])
            && bytes.iter().all(|b| word(*b) || *b == b'-')
    })
}

/// 1-32 characters: letters, digits, space, `-`, `_`, `+` and `.`.
fn is_network_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 32
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '+' | '.' | ' '))
}

fn validate_dmr_network(
    i: usize,
    net: &DmrNetwork,
    station: u32,
    errors: &mut Vec<ValidationError>,
) {
    let p = |field: &str| format!("dmr.networks[{i}].{field}");
    if !is_network_name(&net.name) {
        errors.push(ValidationError::new(
            &p("name"),
            "must be 1-32 characters: letters, digits, space, - _ + .",
        ));
    }
    if !is_host(&net.address) {
        errors.push(ValidationError::new(
            &p("address"),
            "must be a hostname or IP address",
        ));
    }
    if net.port == 0 {
        errors.push(ValidationError::new(
            &p("port"),
            "must be greater than zero",
        ));
    }
    let password = net.password.as_deref();
    if password.is_some_and(|v| v.len() > MAX_CREDENTIAL_BYTES || has_control_chars(v)) {
        errors.push(ValidationError::new(
            &p("password"),
            "must be 1-256 bytes without control characters",
        ));
    } else if net.enabled && password.is_none_or(|v| v.trim().is_empty()) {
        errors.push(ValidationError::new(&p("password"), password_needed(net)));
    } else if password == Some("") {
        errors.push(ValidationError::new(
            &p("password"),
            "must be 1-256 bytes without control characters",
        ));
    }
    if let Some(id) = net.id
        && !(1..=LOGIN_ID_MAX).contains(&id)
    {
        errors.push(ValidationError::new(
            &p("id"),
            format!("must be between 1 and {LOGIN_ID_MAX}"),
        ));
    }
    if let Some(message) = crate::dmr_id::essid_problem(net, station) {
        errors.push(ValidationError::new(&p("essid"), message));
    }
    if net
        .options
        .as_deref()
        .is_some_and(|v| v.is_empty() || v.len() > MAX_DMR_OPTIONS_BYTES || has_control_chars(v))
    {
        errors.push(ValidationError::new(
            &p("options"),
            format!(
                "must be 1-{MAX_DMR_OPTIONS_BYTES} bytes without control characters (letters with accents and emoji take 2 to 4 bytes each)"
            ),
        ));
    }
    validate_dmr_rewrites(i, net, errors);
}

/// Network `i`'s `BrandMeister` API key, sent to `api` (decision 116).
fn validate_api_key(i: usize, net: &DmrNetwork, api: &str, errors: &mut Vec<ValidationError>) {
    let Some(key) = net.api_key.as_deref() else {
        return;
    };
    let message = if key.is_empty()
        || key.len() > MAX_API_KEY_BYTES
        || !key.bytes().all(|b| b.is_ascii_graphic())
    {
        "must be 1-2048 visible ASCII characters: paste the key from BrandMeister SelfCare as it is"
    } else if !net.is_brandmeister() {
        "only a BrandMeister network takes an API key: remove it from this network"
    } else if HttpUrl::parse(api).is_ok_and(|u| !u.may_carry_secrets()) {
        "is only sent over HTTPS: make dmr.brandmeister_api an https:// address"
    } else {
        return;
    };
    errors.push(ValidationError::new(
        &format!("dmr.networks[{i}].api_key"),
        message,
    ));
}

/// How [`password_needed`]'s message ends, so the diagnostic can give it its
/// own hint.
pub(crate) const PASSWORD_NEEDED_END: &str = "DMRGateway can't start a network without one.";

/// The message for an enabled network without a password (#457).
/// `DMRGateway` asserts a non-empty password when it builds a network
/// (`DMRNetwork.cpp`), and the image builds it with asserts on, so one such
/// network aborts it and takes every DMR network down. A password of only
/// spaces counts as none: it is never a real hotspot password, and the
/// masked field would look filled in.
fn password_needed(net: &DmrNetwork) -> String {
    // A name that breaks its own rule (reported on its own) isn't repeated.
    let name = if is_network_name(&net.name) && !net.name.trim().is_empty() {
        net.name.as_str()
    } else {
        "This network"
    };
    if net.is_brandmeister() {
        format!(
            "{name}: enter your Hotspot Security password from BrandMeister SelfCare. {PASSWORD_NEEDED_END}"
        )
    } else {
        format!("{name}: enter this network's hotspot password. {PASSWORD_NEEDED_END}")
    }
}

/// `config` with each enabled DMR network that has no password switched off,
/// and those networks' names, when that is every mistake in `errors` (the
/// result of [`validate`] on `config`) and the result is then valid. `None`
/// otherwise: no errors, any other error, or a mix.
///
/// Only for a config already on disk (#457, decision 91): an image update
/// that adds the password check mustn't stop the modes that worked (NFR-12),
/// so startup renders such a network as `Enabled=0` and still reports the
/// error. Applying a config never uses this: it refuses the config instead.
#[must_use]
pub fn without_passwordless_networks(
    config: &Config,
    errors: &[ValidationError],
) -> Option<(Config, Vec<String>)> {
    if errors.is_empty() {
        return None;
    }
    let mut degraded = config.clone();
    let mut names = Vec::with_capacity(errors.len());
    for e in errors {
        let i: usize = e
            .path
            .strip_prefix("dmr.networks[")?
            .strip_suffix("].password")?
            .parse()
            .ok()?;
        let net = config.dmr.networks.get(i)?;
        // Exactly the missing-password error, not a bad password's.
        if !net.enabled || e.message != password_needed(net) {
            return None;
        }
        degraded.dmr.networks[i].enabled = false;
        names.push(net.name.clone());
    }
    validate(&degraded).is_empty().then_some((degraded, names))
}

/// A network's checks while DMR is off (#356). Settings hides a switched-off
/// mode, so a check that only matters once DMRGateway runs (an empty name, a
/// host's shape, a port, an ID, unique names, the rewrite rules' slots and
/// ranges) would block a config over something the user can't see. What
/// still applies is what bounds the stored file: no control characters and
/// the same length and count caps. Turning DMR on runs the full checks before
/// anything is rendered.
fn validate_dmr_network_off(i: usize, net: &DmrNetwork, errors: &mut Vec<ValidationError>) {
    let p = |field: &str| format!("dmr.networks[{i}].{field}");
    let text = |v: &str, max: usize| v.len() <= max && !has_control_chars(v);
    if !text(&net.name, 32) {
        errors.push(ValidationError::new(
            &p("name"),
            "must be at most 32 characters without control characters",
        ));
    }
    if !text(&net.address, 253) {
        errors.push(ValidationError::new(
            &p("address"),
            "must be at most 253 characters without control characters",
        ));
    }
    if net
        .password
        .as_deref()
        .is_some_and(|v| !text(v, MAX_CREDENTIAL_BYTES))
    {
        errors.push(ValidationError::new(
            &p("password"),
            "must be at most 256 bytes without control characters",
        ));
    }
    if net
        .options
        .as_deref()
        .is_some_and(|v| !text(v, MAX_DMR_OPTIONS_BYTES))
    {
        errors.push(ValidationError::new(
            &p("options"),
            format!("must be at most {MAX_DMR_OPTIONS_BYTES} bytes without control characters"),
        ));
    }
    validate_dmr_rewrite_sizes(i, net, errors);
}

/// The rewrite lists' count caps, and the per-rule cap on `tg_dyn_rewrite`:
/// they bound the stored file whether DMR is on or off.
fn validate_dmr_rewrite_sizes(i: usize, net: &DmrNetwork, errors: &mut Vec<ValidationError>) {
    let p = |field: &str| format!("dmr.networks[{i}].{field}");
    for (field, len) in [
        ("pass_all_tg", net.pass_all_tg.len()),
        ("pass_all_pc", net.pass_all_pc.len()),
        ("tg_rewrite", net.tg_rewrite.len()),
        ("pc_rewrite", net.pc_rewrite.len()),
        ("type_rewrite", net.type_rewrite.len()),
        ("src_rewrite", net.src_rewrite.len()),
        ("tg_dyn_rewrite", net.tg_dyn_rewrite.len()),
        ("id_rewrite", net.id_rewrite.len()),
    ] {
        if len > MAX_REWRITE_RULES {
            errors.push(ValidationError::new(
                &p(field),
                format!("must have at most {MAX_REWRITE_RULES} entries"),
            ));
        }
    }
    for (j, r) in net
        .tg_dyn_rewrite
        .iter()
        .take(MAX_REWRITE_RULES)
        .enumerate()
    {
        if r.len() > MAX_TG_DYN_REWRITE_ELEMENTS {
            errors.push(ValidationError::new(
                &format!("{}[{j}]", p("tg_dyn_rewrite")),
                format!("must have at most {MAX_TG_DYN_REWRITE_ELEMENTS} entries"),
            ));
        }
    }
}

fn validate_dmr_rewrites(i: usize, net: &DmrNetwork, errors: &mut Vec<ValidationError>) {
    let p = |field: &str| format!("dmr.networks[{i}].{field}");
    let slot_ok = |s: u32| s == 1 || s == 2;

    validate_dmr_rewrite_sizes(i, net, errors);

    for (field, slots) in [
        ("pass_all_tg", &net.pass_all_tg),
        ("pass_all_pc", &net.pass_all_pc),
    ] {
        if slots.iter().any(|s| !slot_ok(u32::from(*s))) {
            errors.push(ValidationError::new(&p(field), "slots must be 1 or 2"));
        }
    }
    // Slot positions per rule kind (0-based), checked so a typo can't route
    // traffic to a slot that doesn't exist.
    // The labels name the sides that `DMRGateway` spans over `range` IDs;
    // `src_rewrite` sends the whole range to a single TG, so only its from
    // side spans.
    for (field, rules, from, to) in [
        ("tg_rewrite", &net.tg_rewrite, "from TG", Some("to TG")),
        ("pc_rewrite", &net.pc_rewrite, "from ID", Some("to ID")),
        ("type_rewrite", &net.type_rewrite, "from TG", Some("to ID")),
        ("src_rewrite", &net.src_rewrite, "from ID", None),
    ] {
        for (j, r) in rules.iter().take(MAX_REWRITE_RULES).enumerate() {
            let rule_path = format!("{}[{j}]", p(field));
            if !slot_ok(r[0]) || !slot_ok(r[2]) {
                errors.push(ValidationError::new(
                    &rule_path,
                    "from and to slots must be 1 or 2",
                ));
            }
            if r[4] == 0 {
                errors.push(ValidationError::new(&rule_path, "range must be at least 1"));
            } else {
                let mut spans = vec![(from, r[1])];
                spans.extend(to.map(|label| (label, r[3])));
                check_rewrite_span(&rule_path, r[4], &spans, errors);
            }
        }
    }
    for (j, r) in net
        .tg_dyn_rewrite
        .iter()
        .take(MAX_REWRITE_RULES)
        .enumerate()
    {
        let rule_path = format!("{}[{j}]", p("tg_dyn_rewrite"));
        if r.len() < 6 || !slot_ok(r[0]) {
            errors.push(ValidationError::new(
                &rule_path,
                "needs slot (1 or 2), from TG, disconnect PC, status PC, to TG, range, then optional excluded TGs",
            ));
        } else if r[5] == 0 {
            errors.push(ValidationError::new(&rule_path, "range must be at least 1"));
        } else {
            // Only the from TGs span the range; the to TG is a single TG.
            check_rewrite_span(&rule_path, r[5], &[("from TG", r[1])], errors);
        }
    }
}

/// Check that every side of a rewrite rule, `start..=start + range - 1` as
/// `DMRGateway` computes it in `unsigned int`, stays within the 24-bit DMR ID
/// space. Without this, an end past `u32::MAX` wraps in `DMRGateway` and routes
/// traffic to the wrong ID with no error. `range` must already be at least 1.
fn check_rewrite_span(
    rule_path: &str,
    range: u32,
    spans: &[(&str, u32)],
    errors: &mut Vec<ValidationError>,
) {
    // u64 so `start + range - 1` can't overflow for any pair of u32 values.
    let max = u64::from(DMR_ID_MAX);
    if let Some((label, start)) = spans.iter().find(|(_, s)| u64::from(*s) > max) {
        errors.push(ValidationError::new(
            rule_path,
            format!("{label} {start} is past the largest DMR ID {DMR_ID_MAX}"),
        ));
        return;
    }
    let end = |start: u32| u64::from(start) + u64::from(range) - 1;
    if let Some((label, start)) = spans.iter().find(|(_, s)| end(*s) > max) {
        // Every start is at most `max` here, so the subtraction can't wrap.
        let allowed = spans
            .iter()
            .map(|(_, s)| max - u64::from(*s) + 1)
            .fold(max + 1, u64::min);
        errors.push(ValidationError::new(
            rule_path,
            format!(
                "range {range} takes {label} {start} past the largest DMR ID {DMR_ID_MAX}; use at most {allowed}"
            ),
        ));
    }
}

fn validate_ysf(ysf: &Ysf, errors: &mut Vec<ValidationError>) {
    if let Some(startup) = &ysf.startup {
        // Empty only matters once YSFGateway is rendered; control characters
        // and the length cap guard the stored file either way (#356).
        if (ysf.enabled && startup.is_empty()) || !is_valid_text(startup) {
            errors.push(ValidationError::new(
                "ysf.startup",
                "must be a YSF reflector name or an FCS room, without control characters",
            ));
        } else if ysf.enabled && has_fcs_prefix(startup) {
            // Checked only when YSF is on: YSFGateway isn't rendered
            // otherwise, and a leftover name must not block the config.
            if !startup.starts_with("FCS") {
                errors.push(ValidationError::new(
                    "ysf.startup",
                    "must start with FCS in upper case for an FCS room, e.g. FCS00290",
                ));
            } else if !is_fcs_room(startup) {
                errors.push(ValidationError::new(
                    "ysf.startup",
                    "must be FCS followed by 5 digits for an FCS room, e.g. FCS00290",
                ));
            }
        }
    }
    if !matches!(ysf.suffix.as_str(), "RPT" | "ND") {
        errors.push(ValidationError::new("ysf.suffix", "must be RPT or ND"));
    }
    if ysf.options.as_deref().is_some_and(|o| {
        o.is_empty()
            || o.len() > MAX_YSF_OPTIONS_BYTES
            || !o.chars().all(|c| c.is_ascii_digit() || c == ';')
    }) {
        errors.push(ValidationError::new(
            "ysf.options",
            format!(
                "must be at most {MAX_YSF_OPTIONS_BYTES} bytes of DG-IDs separated by semicolons, e.g. 20;21;"
            ),
        ));
    }
}

/// D-Star callsigns are 8 characters with the module letter last, so the
/// station's own callsign can take at most 7 of them.
const MAX_DSTAR_CALLSIGN: usize = 7;

/// A D-Star reflector module as radios and `DStarGateway` name it: `REF`,
/// `XRF`, `DCS` or `XLX`, three letters or digits, a space and the module
/// letter, such as `XRF757 C`.
#[must_use]
pub fn is_dstar_reflector(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 8
        && matches!(&b[..3], b"REF" | b"XRF" | b"DCS" | b"XLX")
        && b[3..6]
            .iter()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
        && b[6] == b' '
        && b[7].is_ascii_uppercase()
}

/// At least one mode on, and M17's own checks.
fn validate_modes(config: &Config, errors: &mut Vec<ValidationError>) {
    if !config.dmr.enabled && !config.ysf.enabled && !config.dstar.enabled && !config.m17.enabled {
        errors.push(ValidationError::new("", "enable at least one mode"));
    }
    crate::m17::validate(config, errors);
    crate::own_hosts::validate(config, errors);
}

fn validate_dstar(config: &Config, errors: &mut Vec<ValidationError>) {
    let dstar = &config.dstar;
    if !matches!(dstar.module.as_str(), "A" | "B" | "C" | "D" | "E") {
        errors.push(ValidationError::new(
            "dstar.module",
            "must be one module letter from A to E (B on 70 cm, C on 2 m, A on 23 cm)",
        ));
    }
    if let Some(startup) = &dstar.startup {
        if !is_dstar_reflector(startup) {
            errors.push(ValidationError::new(
                "dstar.startup",
                "must be a reflector and module such as XRF757 C, DCS001 C, XLX020 A or REF001 C",
            ));
        } else if startup.starts_with("REF") && !dstar.dplus {
            errors.push(ValidationError::new(
                "dstar.startup",
                "a REF reflector needs dplus = true (and a callsign registered for DPlus)",
            ));
        }
    } else if dstar.reconnect == crate::model::DstarReconnect::Fixed {
        errors.push(ValidationError::new(
            "dstar.reconnect",
            "fixed needs a startup reflector to stay linked to",
        ));
    }
    if dstar.ircddb.server.len() > 253 || !is_hostname(&dstar.ircddb.server) {
        errors.push(ValidationError::new(
            "dstar.ircddb.server",
            "must be a hostname such as ircv4.openquad.net",
        ));
    }
    if dstar.enabled && config.station.callsign.len() > MAX_DSTAR_CALLSIGN {
        errors.push(ValidationError::new(
            "station.callsign",
            format!(
                "must be at most {MAX_DSTAR_CALLSIGN} characters for D-Star, which adds the module letter"
            ),
        ));
    }
}

fn validate_mqtt(mqtt: &Mqtt, errors: &mut Vec<ValidationError>) {
    let Mqtt::External {
        host,
        port,
        username,
        password,
        topic_prefix,
        tls,
        tls_port,
        ca_file,
    } = mqtt
    else {
        return;
    };
    if !is_host(host) {
        errors.push(ValidationError::new(
            "mqtt.host",
            "must be a hostname or IP address",
        ));
    }
    if *port == 0 {
        errors.push(ValidationError::new(
            "mqtt.port",
            "must be greater than zero",
        ));
    }
    if username.is_some() != password.is_some() {
        errors.push(ValidationError::new(
            "mqtt.password",
            "username and password must be set together",
        ));
    }
    for (path, value) in [("mqtt.username", username), ("mqtt.password", password)] {
        if value
            .as_deref()
            .is_some_and(|v| v.is_empty() || v.len() > MAX_CREDENTIAL_BYTES || has_control_chars(v))
        {
            errors.push(ValidationError::new(
                path,
                "must be 1-256 bytes without control characters",
            ));
        }
    }
    if let Some(prefix) = topic_prefix
        && !is_valid_topic_prefix(prefix)
    {
        errors.push(ValidationError::new(
            "mqtt.topic_prefix",
            "must be at most 64 ASCII bytes of topic levels separated by '/', without wildcards, spaces or empty levels",
        ));
    }
    validate_mqtt_tls(*port, *tls, *tls_port, ca_file.as_deref(), errors);
}

fn validate_mqtt_tls(
    port: u16,
    tls: bool,
    tls_port: Option<u16>,
    ca_file: Option<&str>,
    errors: &mut Vec<ValidationError>,
) {
    if !tls {
        // Otherwise the connection would silently stay unencrypted.
        for (path, set) in [
            ("mqtt.tls_port", tls_port.is_some()),
            ("mqtt.ca_file", ca_file.is_some()),
        ] {
            if set {
                errors.push(ValidationError::new(path, "needs tls = true"));
            }
        }
        return;
    }
    let tls_port_or_default = tls_port.unwrap_or(DEFAULT_MQTT_TLS_PORT);
    if tls_port_or_default == 0 {
        errors.push(ValidationError::new(
            "mqtt.tls_port",
            "must be greater than zero",
        ));
    } else if tls_port_or_default == port {
        errors.push(ValidationError::new(
            "mqtt.tls_port",
            "must differ from port: the G4KLX programs can't use TLS and need an unencrypted port",
        ));
    }
    if ca_file.is_some_and(|f| !f.starts_with('/') || has_control_chars(f)) {
        errors.push(ValidationError::new(
            "mqtt.ca_file",
            "must be an absolute path, e.g. /config/broker-ca.pem",
        ));
    }
}

/// An MQTT topic prefix: one or more non-empty ASCII levels, no wildcards,
/// capped at 64 bytes so G4KLX's `char topicEx[100U]` `sprintf` buffer cannot
/// overflow.
fn is_valid_topic_prefix(prefix: &str) -> bool {
    !prefix.is_empty()
        && prefix.len() <= MAX_MQTT_TOPIC_PREFIX_BYTES
        && prefix.is_ascii()
        && prefix.split('/').all(|level| {
            !level.is_empty()
                && level
                    .chars()
                    .all(|c| !(c == '#' || c == '+' || c.is_whitespace() || c.is_control()))
        })
}

fn is_valid_callsign(callsign: &str) -> bool {
    (3..=8).contains(&callsign.len())
        && callsign
            .chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
        && callsign.chars().any(|c| c.is_ascii_digit())
        && callsign.chars().any(|c| c.is_ascii_uppercase())
}

fn has_control_chars(value: &str) -> bool {
    value.chars().any(char::is_control)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{CwId, Dmr, DmrNetwork, Mqtt, Rf, Station, Ysf};

    fn valid() -> Config {
        Config {
            station: Station {
                callsign: "N0CALL".into(),
                dmr_id: 1_234_567,
                duplex: false,
                location: String::new(),
                description: String::new(),
                url: String::new(),
                latitude: 0.0,
                longitude: 0.0,
                height_m: 0,
                cw_id: CwId::default(),
            },
            modem: Modem::Serial {
                port: "/dev/ttyAMA0".into(),
                speed: 115_200,
                rx_offset_hz: 0,
                tx_offset_hz: 0,
            },
            rf: Rf {
                rx_frequency_hz: 438_800_000,
                tx_frequency_hz: 438_800_000,
                region: None,
                offset: OffsetMode::Custom,
                band_check: BandCheck::Enforce,
            },
            dmr: Dmr {
                enabled: true,
                color_code: 1,
                networks: vec![network("BM")],
                beacons: DmrBeacons::default(),
                brandmeister_api: crate::model::DEFAULT_BRANDMEISTER_API.into(),
            },
            ysf: Ysf::default(),
            dstar: crate::model::Dstar::default(),
            m17: crate::model::M17::default(),
            mqtt: Mqtt::Embedded,
            hostfiles: crate::model::Hostfiles::default(),
            display: Display::None,
            auth: crate::model::AuthSettings::default(),
            web: crate::model::Web::default(),
            updates: crate::model::Updates::default(),
            gps: crate::model::Gps::default(),
            metrics: crate::model::Metrics::default(),
            aprs: crate::model::Aprs::default(),
            links: crate::model::Links::default(),
        }
    }

    #[test]
    fn display_oled_type_must_be_one_that_mmdvm_display_drives() {
        let mut config = valid();
        for oled_type in [OLED_TYPE_SSD1306, OLED_TYPE_SH1106] {
            config.display = Display::Oled {
                oled_type,
                brightness: 255,
                invert: true,
                rotate: true,
                scroll: false,
                logo_screensaver: false,
            };
            assert!(validate(&config).is_empty(), "{oled_type}");
        }
        // 0 to 2 are SPI or 128x32 types, 4 and 5 Seeed; FerroSpot offers
        // only the two I2C 128x64 types.
        for oled_type in [0, 2, 4, 7] {
            config.display = Display::Oled {
                oled_type,
                brightness: 0,
                invert: false,
                rotate: false,
                scroll: true,
                logo_screensaver: true,
            };
            let errors = validate(&config);
            assert_eq!(errors.len(), 1, "{oled_type}");
            assert_eq!(errors[0].path, "display.oled_type");
        }
    }

    #[test]
    fn display_nextion_settings_must_be_ones_mmdvm_display_takes() {
        let mut config = valid();
        let nextion = |extra: &str| -> Display {
            toml::from_str(&format!("type = \"nextion\"\n{extra}")).unwrap()
        };
        for ok in [
            "",
            "port = \"/dev/ttyUSB0\"\nspeed = 115200",
            "screen_layout = 0\nbrightness = 100\nidle_brightness = 0",
            "screen_layout = 2",
        ] {
            config.display = nextion(ok);
            assert!(validate(&config).is_empty(), "{ok}");
        }
        for (bad, path) in [
            ("port = \"ttyUSB0\"", "display.port"),
            ("port = \"/dev/../config/x\"", "display.port"),
            // the modem's own UART (valid() uses /dev/ttyAMA0)
            ("port = \"/dev/ttyAMA0\"", "display.port"),
            ("speed = 9601", "display.speed"),
            ("screen_layout = 1", "display.screen_layout"),
            ("screen_layout = 4", "display.screen_layout"),
            ("brightness = 101", "display.brightness"),
            ("idle_brightness = 255", "display.idle_brightness"),
        ] {
            config.display = nextion(bad);
            let errors = validate(&config);
            assert_eq!(errors.len(), 1, "{bad}: {errors:?}");
            assert_eq!(errors[0].path, path, "{bad}");
        }
    }

    #[test]
    fn brandmeister_api_must_be_fetchable() {
        let mut c = valid();
        c.dmr.brandmeister_api = "ftp://api.brandmeister.network/v2".into();
        let errors = validate(&c);
        assert_eq!(errors.len(), 1, "{errors:?}");
        assert_eq!(errors[0].path, "dmr.brandmeister_api");
    }

    /// The API key: its shape, a `BrandMeister` network, and HTTPS (or
    /// this machine) to send it over. No message quotes it.
    #[test]
    fn an_api_key_is_checked_without_being_quoted() {
        let mut c = valid();
        c.dmr.enabled = true;
        let mut bm = network("BM");
        bm.address = "3102.master.brandmeister.network".into();
        c.dmr.networks = vec![bm];
        let error = |c: &Config| -> Option<String> {
            let errors = validate(c);
            assert!(errors.len() <= 1, "{errors:?}");
            let e = errors.first()?;
            assert_eq!(e.path, "dmr.networks[0].api_key");
            assert!(!e.message.contains("planted"), "{e}");
            Some(e.message.clone())
        };
        for (key, api, address, problem) in [
            (
                "planted.jwt-key_1",
                "https://api.brandmeister.network/v2",
                "",
                None,
            ),
            ("planted", "http://127.0.0.1:9/v2", "", None),
            ("planted", "http://localhost/v2", "", None),
            ("", "", "", Some("visible ASCII")),
            ("planted key", "", "", Some("visible ASCII")),
            ("planted\n", "", "", Some("visible ASCII")),
            (
                "planted",
                "",
                "tgif.example.net",
                Some("only a BrandMeister"),
            ),
            (
                "planted",
                "http://api.brandmeister.network/v2",
                "",
                Some("HTTPS"),
            ),
        ] {
            c.dmr.networks[0].api_key = Some(key.to_owned());
            if !api.is_empty() {
                c.dmr.brandmeister_api = api.into();
            }
            if !address.is_empty() {
                c.dmr.networks[0].address = address.into();
            }
            let got = error(&c);
            assert_eq!(got.is_some(), problem.is_some(), "{key} {api}: {got:?}");
            if let (Some(got), Some(want)) = (got, problem) {
                assert!(got.contains(want), "{got}");
            }
            c.dmr.networks[0].address = "3102.master.brandmeister.network".into();
        }
        c.dmr.networks[0].api_key = Some("k".repeat(MAX_API_KEY_BYTES + 1));
        assert!(error(&c).is_some());
        // With DMR off (D-Star on) the key is still stored: every rule holds.
        c.dstar.enabled = true;
        c.dmr.enabled = false;
        c.dmr.brandmeister_api = "https://api.brandmeister.network/v2".into();
        let long = format!("planted{}", "k".repeat(MAX_API_KEY_BYTES + 1 - 7));
        assert_eq!(long.len(), MAX_API_KEY_BYTES + 1);
        for (key, api, address, problem) in [
            ("planted", "", "", None),
            ("planted\n", "", "", Some("visible ASCII")),
            (long.as_str(), "", "", Some("visible ASCII")),
            ("", "", "", Some("visible ASCII")),
            (
                "planted",
                "",
                "tgif.example.net",
                Some("only a BrandMeister"),
            ),
            (
                "planted",
                "http://api.brandmeister.network/v2",
                "",
                Some("HTTPS"),
            ),
        ] {
            c.dmr.networks[0].api_key = Some(key.to_owned());
            if !api.is_empty() {
                c.dmr.brandmeister_api = api.into();
            }
            if !address.is_empty() {
                c.dmr.networks[0].address = address.into();
            }
            let got = error(&c);
            assert_eq!(got.is_some(), problem.is_some(), "off {api}: {got:?}");
            if let (Some(got), Some(want)) = (got, problem) {
                assert!(got.contains(want), "{got}");
            }
            c.dmr.networks[0].address = "3102.master.brandmeister.network".into();
        }
    }

    #[test]
    fn updates_url_must_be_fetchable() {
        let mut c = valid();
        c.updates.url = "file:///etc/passwd".into();
        let errors = validate(&c);
        assert_eq!(errors.len(), 1, "{errors:?}");
        assert_eq!(errors[0].path, "updates.url");
        let c: Config = toml::from_str(
            "[station]\ncallsign = \"N0CALL\"\ndmr_id = 1234567\n[modem]\nkind = \"null\"\n\
             [rf]\nrx_frequency_hz = 438800000\ntx_frequency_hz = 438800000\n",
        )
        .unwrap();
        assert!(!c.updates.check_daily, "the daily check is off by default");
        assert_eq!(c.updates.url, crate::model::DEFAULT_UPDATES_URL);
    }

    #[test]
    fn metrics_are_off_by_default_and_allow_only_address_ranges() {
        let c = valid();
        assert!(!c.metrics.enabled, "off by default (#299)");
        assert_eq!(c.metrics.allow, Vec::<String>::new());
        let mut c = valid();
        c.metrics.enabled = true;
        c.metrics.allow = vec!["127.0.0.1".into(), "10.0.0.0/8".into(), "fd00::/8".into()];
        assert_eq!(validate(&c), Vec::new());
        c.metrics.allow = vec!["127.0.0.1".into(), "hotspot.lan".into()];
        let errors = validate(&c);
        assert_eq!(errors.len(), 1, "{errors:?}");
        assert_eq!(errors[0].path, "metrics.allow[1]");
        c.metrics.allow = vec!["10.0.0.1".into(); MAX_METRICS_ALLOW + 1];
        let errors = validate(&c);
        assert_eq!(errors.len(), 1, "{errors:?}");
        assert_eq!(errors[0].path, "metrics.allow");
    }

    #[test]
    fn talkgroups_default_to_brandmeister_and_need_a_fetchable_url() {
        let mut c = valid();
        assert!(c.hostfiles.talkgroups.enabled);
        assert_eq!(
            c.hostfiles.talkgroups.url,
            crate::model::DEFAULT_TALKGROUPS_URL
        );
        c.hostfiles.talkgroups.url = "file:///etc/passwd".into();
        let errors = validate(&c);
        assert_eq!(errors.len(), 1);
        assert_eq!(errors[0].path, "hostfiles.talkgroups.url");
    }

    #[test]
    fn dmr_ids_url_must_be_fetchable() {
        let mut c = valid();
        assert_eq!(validate(&c), []);
        c.hostfiles.dmr_ids.url = "ftp://radioid.net/user.csv".into();
        let errors = validate(&c);
        assert_eq!(errors.len(), 1);
        assert_eq!(errors[0].path, "hostfiles.dmr_ids.url");
        assert!(
            errors[0].message.contains("https://"),
            "{}",
            errors[0].message
        );
    }

    fn network(name: &str) -> DmrNetwork {
        DmrNetwork {
            name: name.into(),
            enabled: true,
            address: "bm.example.net".into(),
            port: 62031,
            password: Some("pw".into()),
            id: None,
            essid: None,
            api_key: None,
            options: None,
            location: false,
            pass_all_tg: vec![2],
            pass_all_pc: vec![2],
            tg_rewrite: vec![],
            pc_rewrite: vec![],
            type_rewrite: vec![],
            src_rewrite: vec![],
            tg_dyn_rewrite: vec![],
            id_rewrite: vec![],
        }
    }

    fn https_paths(h: &Https) -> Vec<String> {
        validate_https(h).into_iter().map(|e| e.path).collect()
    }

    #[test]
    fn https_defaults_are_off_and_valid() {
        let h = Https::default();
        assert!(!h.enabled());
        assert_eq!(h.port, 8443);
        assert!(!h.redirect_http);
        assert_eq!(validate_https(&h), []);
        let mut c = valid();
        c.web.tls.port = 0;
        assert_eq!(paths(&c), ["web.tls.port"]);
    }

    #[test]
    fn https_extra_names_are_checked() {
        let mut h = Https {
            extra_names: vec![
                "hotspot.lan".into(),
                "192.168.1.5".into(),
                "bad name".into(),
            ],
            ..Https::default()
        };
        assert_eq!(https_paths(&h), ["web.tls.extra_names[2]"]);
        h.extra_names = (0..17).map(|i| format!("h{i}.lan")).collect();
        assert_eq!(https_paths(&h), ["web.tls.extra_names"]);
    }

    #[test]
    fn https_needs_both_files_as_paths() {
        let mut h = Https {
            cert_file: Some("/certs/fullchain.pem".into()),
            ..Https::default()
        };
        assert!(!h.enabled());
        assert_eq!(https_paths(&h), ["web.tls.key_file"]);
        assert!(validate_https(&h)[0].message.contains("cert_file is set"));
        h.cert_file = None;
        h.key_file = Some("/certs/key.pem".into());
        assert_eq!(https_paths(&h), ["web.tls.cert_file"]);
        h.cert_file = Some("cert.pem".into());
        h.key_file = Some("/config/tls/key\n.pem".into());
        assert_eq!(https_paths(&h), ["web.tls.cert_file", "web.tls.key_file"]);
        h.cert_file = Some("/config/tls/fullchain.pem".into());
        h.key_file = Some("/config/tls/key.pem".into());
        assert!(h.enabled());
        assert_eq!(https_paths(&h), [] as [String; 0]);
    }

    #[test]
    fn self_signed_turns_https_on_and_own_files_win() {
        let mut h = Https {
            self_signed: true,
            ..Https::default()
        };
        assert!(h.enabled());
        assert!(!h.own_files());
        assert_eq!(validate_https(&h), []);
        h.cert_file = Some("/certs/fullchain.pem".into());
        h.key_file = Some("/certs/key.pem".into());
        assert!(h.enabled());
        assert!(h.own_files());
        assert_eq!(validate_https(&h), []);
        // Loaded from TOML, off when left out.
        let on: crate::model::Web = toml::from_str("[tls]\nself_signed = true\n").unwrap();
        assert!(on.tls.self_signed);
        let off: crate::model::Web = toml::from_str("[tls]\nport = 9443\n").unwrap();
        assert!(!off.tls.self_signed);
    }

    #[test]
    fn tls_paths_are_absolute_and_plain() {
        for ok in ["/config/tls/cert.pem", "/certs/a/b.pem", "/x"] {
            assert!(is_tls_path(ok), "{ok}");
        }
        let long = format!("/config/tls/{}", "a".repeat(4096));
        for bad in [
            "",
            "/",
            "cert.pem",
            "certs/cert.pem",
            "/config/tls/",
            "/config/tls/../ferrospot.toml",
            "/config/./cert.pem",
            "/a//b",
            "/a\nb",
            long.as_str(),
        ] {
            assert!(!is_tls_path(bad), "{bad:?}");
        }
    }

    fn paths(c: &Config) -> Vec<String> {
        validate(c).into_iter().map(|e| e.path).collect()
    }

    #[test]
    fn cw_id_fields_are_checked() {
        let mut c = valid();
        assert_eq!(paths(&c), Vec::<String>::new());
        for (minutes, ok) in [(0, false), (1, true), (60, true), (61, false)] {
            c.station.cw_id.interval_min = minutes;
            assert_eq!(validate(&c).is_empty(), ok, "{minutes}");
        }
        c.station.cw_id.interval_min = 10;
        for (callsign, ok) in [
            ("N0CALL/P", true),
            ("", false),
            ("n0call", false),
            ("N0 CALL", false),
            ("ABCDEFGHIJKLMNOP", true),
            ("ABCDEFGHIJKLMNOPQ", false),
        ] {
            c.station.cw_id.callsign = Some(callsign.into());
            let p = paths(&c);
            assert_eq!(p.is_empty(), ok, "{callsign:?}: {p:?}");
            if !ok {
                assert_eq!(p, ["station.cw_id.callsign"]);
            }
        }
    }

    #[test]
    fn dmr_beacon_fields_are_checked() {
        let mut c = valid();
        let b = |c: &mut Config, mode, interval_s, duration_s| {
            c.dmr.beacons = DmrBeacons {
                mode,
                interval_s,
                duration_s,
            };
        };
        // The interval only matters for timed beacons.
        b(&mut c, BeaconMode::Network, 0, 3);
        assert_eq!(paths(&c), Vec::<String>::new());
        b(&mut c, BeaconMode::Off, 0, 0);
        assert_eq!(paths(&c), ["dmr.beacons.duration_s"]);
        b(&mut c, BeaconMode::Timed, 9, 3);
        assert_eq!(paths(&c), ["dmr.beacons.interval_s"]);
        b(&mut c, BeaconMode::Timed, 3601, 3);
        assert_eq!(paths(&c), ["dmr.beacons.interval_s"]);
        b(&mut c, BeaconMode::Timed, 10, 10);
        assert_eq!(paths(&c), ["dmr.beacons.duration_s"]);
        b(&mut c, BeaconMode::Timed, 3600, 61);
        assert_eq!(paths(&c), ["dmr.beacons.duration_s"]);
        b(&mut c, BeaconMode::Timed, 10, 9);
        assert_eq!(paths(&c), Vec::<String>::new());
    }

    #[test]
    fn warns_when_a_station_that_can_transmit_never_identifies() {
        let mut c = valid();
        c.rf.region = Some(Region::Itu2);
        let w = warnings(&c);
        assert_eq!(w.len(), 1);
        assert_eq!(w[0].path, "station.cw_id.enabled");
        assert!(w[0].message.starts_with("Station identification is off"));
        c.station.cw_id.enabled = true;
        assert_eq!(warnings(&c), Vec::<ValidationError>::new());
        c.station.cw_id.enabled = false;
        c.modem = Modem::Null;
        assert_eq!(warnings(&c), Vec::<ValidationError>::new());
    }

    #[test]
    fn dmr_network_names_must_be_unique() {
        let mut c = valid();
        c.dmr.networks.push(network("BM"));
        assert_eq!(paths(&c), ["dmr.networks[1].name"]);
    }

    /// The one error for network 0 of `c`'s password, if any.
    fn password_error(c: &Config) -> Option<String> {
        let mut errors = validate(c);
        assert!(errors.len() <= 1, "{errors:?}");
        let e = errors.pop()?;
        assert_eq!(e.path, "dmr.networks[0].password");
        Some(e.message)
    }

    /// An enabled network needs a password: `DMRGateway` aborts at start
    /// without one (#457).
    #[test]
    fn an_enabled_dmr_network_needs_a_password() {
        let mut c = valid();
        assert_eq!(password_error(&c), None, "with a password");
        for missing in [None, Some(""), Some(" "), Some(" \u{3000} ")] {
            c.dmr.networks[0].password = missing.map(Into::into);
            let message = password_error(&c).expect("no password is an error");
            assert_eq!(
                message,
                "BM: enter this network's hotspot password. DMRGateway can't start a network without one.",
                "{missing:?}"
            );
        }
        // Spaces inside or around a real password are kept as they are.
        c.dmr.networks[0].password = Some(" pass word ".into());
        assert_eq!(password_error(&c), None);
    }

    #[test]
    fn a_brandmeister_network_says_where_its_password_comes_from() {
        let mut c = valid();
        let n = &mut c.dmr.networks[0];
        n.address = "3102.Master.BrandMeister.network".into();
        n.password = None;
        assert_eq!(
            password_error(&c).expect("BrandMeister without a password"),
            "BM: enter your Hotspot Security password from BrandMeister SelfCare. DMRGateway can't start a network without one."
        );
    }

    /// A name that breaks its own rule isn't repeated in the message.
    #[test]
    fn a_bad_network_name_is_not_repeated_in_the_password_message() {
        let mut c = valid();
        for name in ["", "  ", "BM/../x"] {
            c.dmr.networks[0].name = name.into();
            c.dmr.networks[0].password = None;
            let errors = validate(&c);
            let password = errors
                .iter()
                .find(|e| e.path == "dmr.networks[0].password")
                .expect("a password error");
            assert!(
                password.message.starts_with("This network: enter this"),
                "{name:?}: {}",
                password.message
            );
        }
    }

    /// A switched-off network, or any network while DMR is off, may keep its
    /// password empty: `DMRGateway` doesn't start it.
    #[test]
    fn a_dmr_network_that_does_not_run_needs_no_password() {
        let mut c = valid();
        c.dmr.networks[0].password = None;
        c.dmr.networks[0].enabled = false;
        assert_eq!(password_error(&c), None, "network off");
        c.dmr.networks[0].password = Some("   ".into());
        assert_eq!(password_error(&c), None, "network off, spaces");
        // An empty string is still refused, as before.
        c.dmr.networks[0].password = Some(String::new());
        assert_eq!(
            password_error(&c).expect("an empty string"),
            "must be 1-256 bytes without control characters"
        );
        c.dmr.networks[0].enabled = true;
        c.dmr.networks[0].password = None;
        c.dmr.enabled = false;
        assert!(
            !paths(&c).iter().any(|p| p.ends_with("password")),
            "DMR off"
        );
    }

    /// A password that is too long or has a control character gets that
    /// error, not the missing one.
    #[test]
    fn a_bad_password_is_reported_as_bad_not_missing() {
        let mut c = valid();
        for bad in ["x".repeat(MAX_CREDENTIAL_BYTES + 1), " \n ".to_owned()] {
            c.dmr.networks[0].password = Some(bad);
            assert_eq!(
                password_error(&c).expect("a bad password"),
                "must be 1-256 bytes without control characters"
            );
        }
    }

    /// A stored config whose only mistakes are enabled networks without a
    /// password gets those networks switched off (#457, decision 91); a
    /// network with a password stays on.
    #[test]
    fn networks_without_a_password_are_switched_off_when_that_is_all() {
        let mut c = valid();
        c.dmr.networks.push(network("TGIF"));
        c.dmr.networks.push(network("FreeDMR"));
        c.dmr.networks[0].password = None;
        c.dmr.networks[2].password = Some("  ".into());
        let errors = validate(&c);
        let (degraded, names) =
            without_passwordless_networks(&c, &errors).expect("only missing passwords");
        assert_eq!(names, ["BM", "FreeDMR"]);
        let on: Vec<bool> = degraded.dmr.networks.iter().map(|n| n.enabled).collect();
        assert_eq!(on, [false, true, false]);
        // Nothing else changes.
        let mut expected = c.clone();
        expected.dmr.networks[0].enabled = false;
        expected.dmr.networks[2].enabled = false;
        assert_eq!(degraded, expected);
        assert_eq!(validate(&degraded), Vec::<ValidationError>::new());
    }

    /// Any other mistake, alone or with a missing password, or none at all:
    /// nothing is switched off.
    #[test]
    fn only_missing_passwords_are_switched_off() {
        let c = valid();
        assert_eq!(without_passwordless_networks(&c, &[]), None, "no errors");

        // A missing password and a bad callsign.
        let mut mixed = c.clone();
        mixed.dmr.networks[0].password = None;
        mixed.station.callsign = "nocall".into();
        let errors = validate(&mixed);
        assert_eq!(errors.len(), 2, "{errors:?}");
        assert_eq!(without_passwordless_networks(&mixed, &errors), None);

        // A password that is too long is a bad password, not a missing one.
        let mut long = c.clone();
        long.dmr.networks[0].password = Some("x".repeat(MAX_CREDENTIAL_BYTES + 1));
        let errors = validate(&long);
        assert_eq!(errors.len(), 1, "{errors:?}");
        assert_eq!(without_passwordless_networks(&long, &errors), None);

        // An error at a password path that names no network, or a network
        // that is already off, or carries another message.
        let mut off = c.clone();
        off.dmr.networks[0].password = None;
        let message = password_needed(&off.dmr.networks[0]);
        off.dmr.networks[0].enabled = false;
        for (path, message) in [
            ("dmr.networks[7].password", message.as_str()),
            ("dmr.networks[x].password", message.as_str()),
            ("dmr.networks[0].name", message.as_str()),
            ("dmr.networks[0].password", message.as_str()),
            ("dmr.networks[0].password", "something else"),
        ] {
            let errors = [ValidationError::new(path, message)];
            assert_eq!(
                without_passwordless_networks(&off, &errors),
                None,
                "{path}: {message}"
            );
        }
    }

    #[test]
    fn dmr_network_fields_are_checked() {
        let mut c = valid();
        let n = &mut c.dmr.networks[0];
        n.address = "has space".into();
        n.port = 0;
        n.password = Some("x\n[General]".into());
        n.id = Some(0);
        n.pass_all_tg = vec![3];
        n.tg_rewrite = vec![[3, 9, 2, 9, 0]];
        n.tg_dyn_rewrite = vec![vec![2, 90, 4000]];
        assert_eq!(
            paths(&c),
            [
                "dmr.networks[0].address",
                "dmr.networks[0].port",
                "dmr.networks[0].password",
                "dmr.networks[0].id",
                "dmr.networks[0].pass_all_tg",
                "dmr.networks[0].tg_rewrite[0]",
                "dmr.networks[0].tg_rewrite[0]",
                "dmr.networks[0].tg_dyn_rewrite[0]",
            ]
        );
    }

    #[test]
    fn station_info_is_checked() {
        let mut c = valid();
        c.station.location = "a\nb".into();
        c.station.latitude = 91.0;
        c.station.longitude = f64::NAN;
        assert_eq!(
            paths(&c),
            ["station.location", "station.latitude", "station.longitude"]
        );
    }

    #[test]
    fn dstar_fields_are_checked() {
        let mut c = valid();
        c.dstar.enabled = true;
        assert_eq!(validate(&c), Vec::new(), "D-Star alone is a mode");
        c.dmr.enabled = false;
        c.ysf.enabled = false;
        assert_eq!(validate(&c), Vec::new());
        for good in ["XRF757 C", "DCS001 C", "XLX020 A", "XLXUS1 B"] {
            c.dstar.startup = Some(good.into());
            assert_eq!(validate(&c), Vec::new(), "{good}");
        }
        for bad in [
            "XRF757C",
            "xrf757 c",
            "YSF757 C",
            "XRF75 C",
            "XRF757 c",
            "XRF757  C",
        ] {
            c.dstar.startup = Some(bad.into());
            assert_eq!(paths(&c), ["dstar.startup"], "{bad}");
        }
        c.dstar.startup = Some("REF001 C".into());
        assert_eq!(paths(&c), ["dstar.startup"], "REF needs dplus");
        c.dstar.dplus = true;
        assert_eq!(validate(&c), Vec::new());
        c.dstar.startup = None;
        c.dstar.reconnect = crate::model::DstarReconnect::Fixed;
        c.dstar.module = "F".into();
        c.dstar.ircddb.server = "not a host".into();
        c.station.callsign = "N0CALLXY".into();
        assert_eq!(
            paths(&c),
            [
                "dstar.module",
                "dstar.reconnect",
                "dstar.ircddb.server",
                "station.callsign"
            ]
        );
        // Off, the callsign may be 8 characters again.
        c.dstar.enabled = false;
        c.dmr.enabled = true;
        assert_eq!(
            paths(&c),
            ["dstar.module", "dstar.reconnect", "dstar.ircddb.server"]
        );
    }

    #[test]
    fn ysf_fields_are_checked() {
        let mut c = valid();
        c.ysf.enabled = true;
        c.ysf.suffix = "XX".into();
        c.ysf.options = Some("20,21".into());
        c.ysf.startup = Some(String::new());
        assert_eq!(paths(&c), ["ysf.startup", "ysf.suffix", "ysf.options"]);
    }

    fn external(prefix: Option<&str>) -> Mqtt {
        Mqtt::External {
            host: "broker.lan".into(),
            port: 1883,
            username: Some("hotspot".into()),
            password: Some("secret".into()),
            topic_prefix: prefix.map(Into::into),
            tls: false,
            tls_port: None,
            ca_file: None,
        }
    }

    #[test]
    fn external_mqtt_is_valid() {
        let mut c = valid();
        c.mqtt = external(Some("ferrospot/N0CALL"));
        assert_eq!(validate(&c), Vec::new());
    }

    /// Error paths for an external broker with these extra `[mqtt]` lines.
    fn tls_errors(extra: &str) -> Vec<String> {
        let mqtt = format!("[mqtt]\nmode = \"external\"\nhost = \"broker.lan\"\n{extra}");
        let toml = include_str!("../../../examples/ferrospot.toml").to_owned() + "\n" + &mqtt;
        match crate::load_toml(&toml) {
            Ok(_) => Vec::new(),
            Err(crate::LoadError::Invalid(errors)) => errors.into_iter().map(|e| e.path).collect(),
            Err(e) => panic!("{e}"), // coverage: ignore reached only if the example config stops parsing
        }
    }

    #[test]
    fn mqtt_tls_is_optional() {
        for ok in [
            "",
            "port = 8883",
            "tls = false",
            "tls = true",
            "tls = true\ntls_port = 8884\nca_file = \"/config/broker-ca.pem\"",
        ] {
            assert_eq!(tls_errors(ok), Vec::<String>::new(), "{ok}");
        }
    }

    #[test]
    fn rejects_bad_mqtt_tls_settings() {
        for (bad, path) in [
            ("tls_port = 8883", "mqtt.tls_port"),
            ("ca_file = \"/config/ca.pem\"", "mqtt.ca_file"),
            ("tls = true\ntls_port = 0", "mqtt.tls_port"),
            ("tls = true\ntls_port = 1883", "mqtt.tls_port"),
            // The default tls_port counts too.
            ("tls = true\nport = 8883", "mqtt.tls_port"),
            ("tls = true\nca_file = \"\"", "mqtt.ca_file"),
            ("tls = true\nca_file = \"ca.pem\"", "mqtt.ca_file"),
            ("tls = true\nca_file = \"/config/a\\nb\"", "mqtt.ca_file"),
        ] {
            assert_eq!(tls_errors(bad), [path], "{bad}");
        }
    }

    #[test]
    fn rejects_bad_topic_prefixes() {
        for bad in ["", "/lead", "trail/", "a//b", "a/#", "a/+/b", "has space"] {
            let mut c = valid();
            c.mqtt = external(Some(bad));
            assert_eq!(validate(&c)[0].path, "mqtt.topic_prefix", "prefix {bad:?}");
        }
    }

    #[test]
    fn mqtt_credentials_must_be_paired() {
        let mut c = valid();
        c.mqtt = Mqtt::External {
            host: "broker.lan".into(),
            port: 1883,
            username: Some("hotspot".into()),
            password: None,
            topic_prefix: None,
            tls: false,
            tls_port: None,
            ca_file: None,
        };
        assert_eq!(validate(&c)[0].path, "mqtt.password");
    }

    #[test]
    fn rejects_password_injection() {
        let mut c = valid();
        c.mqtt = Mqtt::External {
            host: "broker.lan".into(),
            port: 1883,
            username: Some("hotspot".into()),
            password: Some("x\n[Modem]".into()),
            topic_prefix: None,
            tls: false,
            tls_port: None,
            ca_file: None,
        };
        assert_eq!(validate(&c)[0].path, "mqtt.password");
    }

    #[test]
    fn valid_config_has_no_errors() {
        assert_eq!(validate(&valid()), Vec::new());
    }

    #[test]
    fn rejects_bad_callsigns() {
        for bad in ["", "AB", "n0call", "NOCALL", "1234", "N0CALL123", "N0-CALL"] {
            let mut c = valid();
            c.station.callsign = bad.into();
            let errors = validate(&c);
            assert_eq!(errors.len(), 1, "callsign {bad:?}");
            assert_eq!(errors[0].path, "station.callsign");
        }
    }

    #[test]
    fn rejects_out_of_range_dmr_id() {
        for bad in [0, DMR_ID_MAX + 1] {
            let mut c = valid();
            c.station.dmr_id = bad;
            assert_eq!(validate(&c)[0].path, "station.dmr_id");
        }
    }

    #[test]
    fn rejects_non_device_port_and_injection() {
        for bad in ["ttyAMA0", "/dev/ttyAMA0\n[Modem]"] {
            let mut c = valid();
            c.modem = Modem::Serial {
                port: bad.into(),
                speed: 115_200,
                rx_offset_hz: 0,
                tx_offset_hz: 0,
            };
            assert_eq!(validate(&c)[0].path, "modem.port", "port {bad:?}");
        }
    }

    /// #438: the calibration offsets take -10000 to 10000 Hz, and a value
    /// outside says why in words.
    #[test]
    fn modem_offsets_are_checked_against_their_range() {
        let with = |rx: i32, tx: i32| {
            let mut c = valid();
            c.modem = Modem::Serial {
                port: "/dev/ttyAMA0".into(),
                speed: 115_200,
                rx_offset_hz: rx,
                tx_offset_hz: tx,
            };
            validate(&c)
        };
        for ok in [0, -10_000, 10_000, -150, 275] {
            assert_eq!(with(ok, ok), Vec::new(), "offset {ok}");
        }
        let errors = with(-10_001, 10_001);
        let got: Vec<&str> = errors.iter().map(|e| e.path.as_str()).collect();
        assert_eq!(got, ["modem.rx_offset_hz", "modem.tx_offset_hz"]);
        assert_eq!(
            errors[0].message,
            "must be between -10000 and 10000 Hz; a hat is rarely more than 1000 Hz off, \
             so a larger difference means the frequency in [rf] is wrong"
        );
        assert_eq!(with(i32::MIN, 0)[0].path, "modem.rx_offset_hz");
    }

    #[test]
    fn simplex_requires_equal_frequencies() {
        let mut c = valid();
        c.rf.tx_frequency_hz = 433_000_000;
        assert_eq!(validate(&c)[0].path, "rf.tx_frequency_hz");
        c.station.duplex = true;
        assert_eq!(validate(&c), Vec::new());
    }

    /// A config with these frequencies, region and settings.
    fn rf(duplex: bool, tx: u64, rx: u64, region: Option<Region>) -> Config {
        let mut c = valid();
        c.station.duplex = duplex;
        c.rf.tx_frequency_hz = tx;
        c.rf.rx_frequency_hz = rx;
        c.rf.region = region;
        c
    }

    fn errors(c: &Config) -> Vec<(String, String)> {
        validate(c)
            .into_iter()
            .map(|e| (e.path, e.message))
            .collect()
    }

    const R2: Option<Region> = Some(Region::Itu2);
    const R2_BANDS: &str = "must be inside an amateur band of ITU Region 2: 2 m (144-148 MHz), \
        1.25 m (220-225 MHz), 70 cm (420-450 MHz), 33 cm (902-928 MHz) or 23 cm (1240-1300 MHz)";

    /// A config from before #172 has no region: any frequency in range loads,
    /// as before, even with the duplex pair in two bands (NFR-12).
    #[test]
    fn no_region_skips_the_band_check() {
        let c = rf(true, 100_000_000, 145_000_000, None);
        assert_eq!(validate(&c), Vec::new());
        let c = rf(false, 300_000_000, 300_000_000, None);
        assert_eq!(validate(&c), Vec::new());
    }

    /// The test rigs: Pi 5 duplex 433.650 / 438.650 MHz, Zero simplex
    /// 438.750 MHz, both in Region 2.
    #[test]
    fn test_rig_frequencies_pass() {
        let mut pi5 = rf(true, 433_650_000, 438_650_000, R2);
        assert_eq!(validate(&pi5), Vec::new());
        pi5.rf.offset = OffsetMode::Standard;
        assert_eq!(validate(&pi5), Vec::new());
        let zero = rf(false, 438_750_000, 438_750_000, R2);
        assert_eq!(validate(&zero), Vec::new());
        // A simplex hotspot ignores the offset setting.
        let mut zero = zero;
        zero.rf.offset = OffsetMode::Standard;
        assert_eq!(validate(&zero), Vec::new());
    }

    #[test]
    fn band_check_rejects_frequencies_outside_the_region_bands() {
        // Simplex: only the transmit frequency is named.
        let c = rf(false, 300_000_000, 300_000_000, R2);
        assert_eq!(errors(&c), [("rf.tx_frequency_hz".into(), R2_BANDS.into())]);
        // 446 MHz is amateur in Region 2 (RR 5.270), not in Region 1.
        let c = rf(false, 446_000_000, 446_000_000, Some(Region::Itu1));
        assert_eq!(
            errors(&c),
            [(
                "rf.tx_frequency_hz".into(),
                "must be inside an amateur band of ITU Region 1: 2 m (144-146 MHz), \
                 70 cm (430-440 MHz) or 23 cm (1240-1300 MHz)"
                    .into()
            )]
        );
        // Duplex: each side on its own.
        let c = rf(true, 438_650_000, 460_000_000, R2);
        assert_eq!(errors(&c), [("rf.rx_frequency_hz".into(), R2_BANDS.into())]);
        let c = rf(true, 460_000_000, 438_650_000, R2);
        assert_eq!(errors(&c), [("rf.tx_frequency_hz".into(), R2_BANDS.into())]);
        // Out of range is reported once, without a band error.
        let c = rf(true, 0, 3_000_000_000, R2);
        assert_eq!(paths(&c), ["rf.rx_frequency_hz", "rf.tx_frequency_hz"]);
    }

    #[test]
    fn band_check_rejects_cross_band_pairs() {
        let c = rf(true, 438_650_000, 145_000_000, R2);
        assert_eq!(
            errors(&c),
            [(
                "rf.rx_frequency_hz".into(),
                "must be in the same band as tx_frequency_hz, 70 cm (420-450 MHz)".into()
            )]
        );
    }

    #[test]
    fn standard_offset_must_match_the_band_plan() {
        let mut c = rf(true, 433_650_000, 438_600_000, R2);
        c.rf.offset = OffsetMode::Standard;
        assert_eq!(
            errors(&c),
            [(
                "rf.rx_frequency_hz".into(),
                "must be 438.650 MHz: the standard offset for 433.650 MHz in ITU Region 2 is \
                 +5 MHz (set offset = \"custom\" to use another)"
                    .into()
            )]
        );
        // The receive side is checked against the pair only, not twice.
        c.rf.rx_frequency_hz = 460_000_000;
        assert_eq!(paths(&c), ["rf.rx_frequency_hz"]);
        // A 2 m repeater output in Region 1.
        let mut c = rf(true, 145_600_000, 145_000_000, Some(Region::Itu1));
        c.rf.offset = OffsetMode::Standard;
        assert_eq!(validate(&c), Vec::new());
        // Custom accepts any pair in the band.
        c.rf.offset = OffsetMode::Custom;
        c.rf.rx_frequency_hz = 144_500_000;
        assert_eq!(validate(&c), Vec::new());
    }

    #[test]
    fn standard_offset_needs_a_region_and_a_sourced_offset() {
        let mut c = rf(true, 433_650_000, 438_650_000, None);
        c.rf.offset = OffsetMode::Standard;
        assert_eq!(
            errors(&c),
            [(
                "rf.offset".into(),
                "needs region: the standard offset depends on the ITU region".into()
            )]
        );
        // Region 3's plan lists no repeater pairs.
        c.rf.region = Some(Region::Itu3);
        assert_eq!(
            errors(&c),
            [(
                "rf.offset".into(),
                "must be \"custom\": the 70 cm band plan of ITU Region 3 has no single standard \
                 offset for 433.650 MHz"
                    .into()
            )]
        );
        // 25 MHz fits nowhere from the middle of the 33 cm band.
        let mut c = rf(true, 915_000_000, 903_000_000, R2);
        c.rf.offset = OffsetMode::Standard;
        assert_eq!(
            errors(&c),
            [(
                "rf.offset".into(),
                "must be \"custom\": the standard 25 MHz offset from 915.000 MHz leaves \
                 33 cm (902-928 MHz) either way"
                    .into()
            )]
        );
        // Outside every band the band error says it all.
        let mut c = rf(true, 460_000_000, 465_000_000, R2);
        c.rf.offset = OffsetMode::Standard;
        assert_eq!(paths(&c), ["rf.tx_frequency_hz"]);
    }

    /// `band_check = "override"` accepts any frequency in range, warns, and
    /// keeps the standard-offset rule.
    #[test]
    fn band_check_override() {
        let mut c = rf(true, 460_000_000, 145_000_000, R2);
        c.rf.band_check = BandCheck::Override;
        assert_eq!(validate(&c), Vec::new());
        let w = warnings(&c);
        assert!(
            w.iter()
                .any(|w| w.path == "rf.band_check" && w.message == BAND_CHECK_OVERRIDE_WARNING)
        );
        c.rf.offset = OffsetMode::Standard;
        assert_eq!(
            errors(&c),
            [(
                "rf.offset".into(),
                "must be \"custom\": 460.000 MHz is outside the amateur bands of ITU Region 2, \
                 which have the standard offsets"
                    .into()
            )]
        );
        let mut c = rf(false, 300_000_000, 300_000_000, R2);
        c.rf.band_check = BandCheck::Override;
        assert_eq!(validate(&c), Vec::new());
    }

    #[test]
    fn warns_until_a_region_is_set() {
        let mut c = valid();
        c.station.cw_id.enabled = true;
        let w = warnings(&c);
        assert_eq!(w.len(), 1, "{w:?}");
        assert_eq!(w[0].path, "rf.region");
        assert!(w[0].message.starts_with("No ITU region is set"), "{w:?}");
        c.rf.region = R2;
        assert_eq!(warnings(&c), Vec::<ValidationError>::new());
        // A null modem transmits nothing.
        c.rf.region = None;
        c.modem = Modem::Null;
        assert_eq!(warnings(&c), Vec::<ValidationError>::new());
    }

    /// The new keys in a TOML file, their hints, and a bad value.
    #[test]
    fn rf_keys_load_from_toml() {
        let example = include_str!("../../../examples/ferrospot.toml");
        assert!(example.contains("\nregion = \"itu2\"\n"));
        let with = |lines: &str| example.replacen("region = \"itu2\"", lines, 1);
        let config = crate::load_toml(&with(
            "region = \"itu1\"\noffset = \"standard\"\nband_check = \"override\"",
        ))
        .expect("loads");
        assert_eq!(config.rf.region, Some(Region::Itu1));
        assert_eq!(config.rf.offset, OffsetMode::Standard);
        assert_eq!(config.rf.band_check, BandCheck::Override);
        assert!(matches!(
            crate::load_toml(&with("region = \"itu4\"")),
            Err(crate::LoadError::Parse(_))
        ));
        let text = with("region = \"itu1\"").replacen(
            "tx_frequency_hz = 438800000",
            "tx_frequency_hz = 445000000",
            1,
        );
        let err = crate::load_toml(&text).unwrap_err();
        let all = err.diagnostics(&text).errors;
        assert_eq!(all.len(), 2, "{all:?}");
        assert_eq!(all[1].path, "rf.tx_frequency_hz");
        assert_eq!(
            all[1].hint.as_deref(),
            Some(
                "Change `tx_frequency_hz`: it must be inside an amateur band of ITU Region 1: \
                 2 m (144-146 MHz), 70 cm (430-440 MHz) or 23 cm (1240-1300 MHz)."
            )
        );
    }

    #[test]
    fn rejects_color_code_above_15() {
        let mut c = valid();
        c.dmr.color_code = 16;
        assert_eq!(validate(&c)[0].path, "dmr.color_code");
    }

    #[test]
    fn requires_a_mode() {
        let mut c = valid();
        c.dmr.enabled = false;
        assert_eq!(validate(&c)[0].message, "enable at least one mode");
    }

    #[test]
    fn topic_prefix_enforces_64_ascii_byte_cap() {
        let mut c = valid();
        c.mqtt = external(Some(&"a".repeat(64)));
        assert_eq!(validate(&c), Vec::new());

        c.mqtt = external(Some(&"a".repeat(65)));
        assert_eq!(paths(&c), ["mqtt.topic_prefix"]);

        c.mqtt = external(Some("ferrospot/café"));
        assert_eq!(paths(&c), ["mqtt.topic_prefix"]);
    }

    #[test]
    fn modem_port_rejects_traversal_and_accepts_valid_dev_paths() {
        for good in [
            "/dev/ttyAMA0",
            "/dev/serial/by-id/usb-Foo_Bar:01-if00",
            "/dev/serial/by-path/platform-3f980000.usb-usb-0:1+2",
        ] {
            let mut c = valid();
            c.modem = Modem::Serial {
                port: good.into(),
                speed: 115_200,
                rx_offset_hz: 0,
                tx_offset_hz: 0,
            };
            assert_eq!(validate(&c), Vec::new(), "port {good:?}");
        }

        let too_long = format!("/dev/{}", "a".repeat(252)); // 257 bytes
        for bad in [
            "/dev/",
            "/dev/../config/ferrospot.toml",
            "/dev/./ttyAMA0",
            "/dev/ttyAMA0/",
            "/dev//ttyAMA0",
            "/dev/tty with space",
            "/dev/tty#comment",
            too_long.as_str(),
        ] {
            let mut c = valid();
            c.modem = Modem::Serial {
                port: bad.into(),
                speed: 115_200,
                rx_offset_hz: 0,
                tx_offset_hz: 0,
            };
            assert_eq!(paths(&c), ["modem.port"], "port {bad:?}");
        }
    }

    #[test]
    fn host_validation_for_mqtt_and_dmr_networks() {
        for good in [
            "127.0.0.1",
            "10.0.0.5",
            "::1",
            "2001:db8::1",
            "broker.lan",
            "3102.master.brandmeister.network",
            "a-b.c1.example",
            "broker.example.net.",
            "my_broker",
            "_mqtt.home_server.lan",
        ] {
            let mut c = valid();
            c.dmr.networks[0].address = good.into();
            c.mqtt = Mqtt::External {
                host: good.into(),
                port: 1883,
                username: None,
                password: None,
                topic_prefix: None,
                tls: false,
                tls_port: None,
                ca_file: None,
            };
            assert_eq!(validate(&c), Vec::new(), "host {good:?}");
        }

        let long_label = format!("{}.example", "a".repeat(64));
        for bad in [
            "",
            "127.0.0.1#evil",
            "has space",
            "foo/bar",
            "user@host",
            "host:1883",
            "host\"quote",
            "-leading.example",
            "trailing-.example",
            "empty..label",
            ".leadingdot",
            ".",
            "two-trailing-dots..",
            long_label.as_str(),
        ] {
            let mut c = valid();
            c.dmr.networks[0].address = bad.into();
            c.mqtt = Mqtt::External {
                host: bad.into(),
                port: 1883,
                username: None,
                password: None,
                topic_prefix: None,
                tls: false,
                tls_port: None,
                ca_file: None,
            };
            assert_eq!(
                paths(&c),
                ["dmr.networks[0].address", "mqtt.host"],
                "host {bad:?}"
            );
        }
    }

    #[test]
    fn station_url_needs_no_scheme_but_refuses_script_schemes() {
        for good in [
            "",
            "www.google.co.uk",
            "example.com/station",
            "http://example.com",
            "https://example.com/station",
            "data.example.com",
            "é",
        ] {
            let mut c = valid();
            c.station.url = good.into();
            assert_eq!(validate(&c), Vec::new(), "url {good:?}");
        }
        for bad in [
            "javascript:alert(1)",
            "JavaScript:alert(1)",
            "  javascript:alert(1)",
            "data:text/html,x",
            "https://example.com/\nx",
        ] {
            let mut c = valid();
            c.station.url = bad.into();
            assert_eq!(paths(&c), ["station.url"], "url {bad:?}");
        }
    }

    #[test]
    fn rf_frequencies_bounded_to_2_ghz() {
        let mut c = valid();
        c.rf.rx_frequency_hz = 2_000_000_000;
        c.rf.tx_frequency_hz = 2_000_000_000;
        assert_eq!(validate(&c), Vec::new());

        c.rf.rx_frequency_hz = 2_000_000_001;
        c.rf.tx_frequency_hz = 2_000_000_001;
        assert_eq!(paths(&c), ["rf.rx_frequency_hz", "rf.tx_frequency_hz"]);

        c.rf.rx_frequency_hz = 0;
        c.rf.tx_frequency_hz = 0;
        assert_eq!(paths(&c), ["rf.rx_frequency_hz", "rf.tx_frequency_hz"]);
    }

    #[test]
    fn credential_and_ysf_options_length_caps() {
        let ok = "a".repeat(256);
        let too_long = "a".repeat(257);
        let ysf_ok = "1;".repeat(MAX_YSF_OPTIONS_BYTES / 2); // 36 bytes
        let ysf_too_long = format!("{ysf_ok}1"); // 37 bytes

        let mut c = valid();
        c.dmr.networks[0].password = Some(ok.clone());
        c.ysf.options = Some(ysf_ok);
        c.mqtt = Mqtt::External {
            host: "broker.lan".into(),
            port: 1883,
            username: Some(ok.clone()),
            password: Some(ok),
            topic_prefix: None,
            tls: false,
            tls_port: None,
            ca_file: None,
        };
        assert_eq!(validate(&c), Vec::new());

        c.dmr.networks[0].password = Some(too_long.clone());
        c.ysf.options = Some(ysf_too_long);
        c.mqtt = Mqtt::External {
            host: "broker.lan".into(),
            port: 1883,
            username: Some(too_long.clone()),
            password: Some(too_long),
            topic_prefix: None,
            tls: false,
            tls_port: None,
            ca_file: None,
        };
        assert_eq!(
            paths(&c),
            [
                "dmr.networks[0].password",
                "ysf.options",
                "mqtt.username",
                "mqtt.password",
            ]
        );
    }

    /// `DMRGateway` copies `options` into a 300-byte buffer after an 8-byte
    /// header (#136): 291 bytes fit, 292 overflow, and bytes count, not
    /// characters.
    #[test]
    fn dmr_options_cap_is_291_bytes() {
        let e_acute = "\u{e9}"; // 2 bytes in UTF-8
        let cases = [
            ("a".repeat(291), true),
            ("a".repeat(292), false),
            // 145 two-byte letters and one ASCII letter: 146 characters, 291 bytes.
            (format!("{}a", e_acute.repeat(145)), true),
            // 146 characters, 292 bytes.
            (e_acute.repeat(146), false),
            // 291 characters but 582 bytes.
            (e_acute.repeat(291), false),
        ];
        for (options, ok) in cases {
            let mut c = valid();
            let bytes = options.len();
            c.dmr.networks[0].options = Some(options);
            let errors = validate(&c);
            if ok {
                assert_eq!(errors, Vec::new(), "{bytes} bytes");
            } else {
                assert_eq!(errors.len(), 1, "{bytes} bytes: {errors:?}");
                assert_eq!(errors[0].path, "dmr.networks[0].options");
                assert!(errors[0].message.contains("1-291 bytes"), "{errors:?}");
            }
        }
    }

    /// The hint for too-long options names the limit and says what to do.
    #[test]
    fn dmr_options_hint_names_the_limit() {
        let text = format!(
            "{}\n[[dmr.networks]]\nname = \"X\"\naddress = \"x.example\"\npassword = \"p\"\noptions = \"{}\"\n",
            include_str!("../../../examples/ferrospot.toml"),
            "a".repeat(292)
        );
        let err = crate::load_toml(&text).unwrap_err();
        let all = err.diagnostics(&text).errors;
        assert_eq!(all.len(), 1, "{all:?}");
        assert_eq!(all[0].path, "dmr.networks[0].options");
        assert_eq!(
            all[0].hint.as_deref(),
            Some(
                "Change `options`: it must be 1-291 bytes without control characters (letters with accents and emoji take 2 to 4 bytes each)."
            )
        );
    }

    #[test]
    fn tg_dyn_rewrite_checks_range_and_length() {
        let mut c = valid();
        let mut ok_rule = vec![2, 90, 4000, 5000, 9, 1];
        ok_rule.resize(MAX_TG_DYN_REWRITE_ELEMENTS, 9990);
        c.dmr.networks[0].tg_dyn_rewrite = vec![ok_rule.clone()];
        assert_eq!(validate(&c), Vec::new());

        // Range 0 rejected
        c.dmr.networks[0].tg_dyn_rewrite = vec![vec![2, 90, 4000, 5000, 9, 0]];
        assert_eq!(paths(&c), ["dmr.networks[0].tg_dyn_rewrite[0]"]);

        // Overlong rule rejected
        ok_rule.push(9991);
        c.dmr.networks[0].tg_dyn_rewrite = vec![ok_rule];
        assert_eq!(paths(&c), ["dmr.networks[0].tg_dyn_rewrite[0]"]);
    }

    fn messages(c: &Config) -> Vec<String> {
        validate(c).into_iter().map(|e| e.message).collect()
    }

    // The pinned DMRGateway (upstream/DMRGateway, Conf.h and the Rewrite*.h
    // classes) keeps every rewrite start and range as `unsigned int` and works
    // out the end as start + range - 1 in that type, so an end past u32::MAX
    // wraps. TGRewrite, PCRewrite and TypeRewrite span both the from and the to
    // side; SrcRewrite and TGDynRewrite span only the from side (their to TG is
    // a single TG). These tests pin each spanned side at the 24-bit boundary.
    const TOP: u32 = DMR_ID_MAX - 15; // 16777200: 16 IDs left including itself

    #[test]
    fn fixed_rewrite_ranges_stay_in_dmr_id_space() {
        for (kind, from, to) in [
            ("tg_rewrite", "from TG", Some("to TG")),
            ("pc_rewrite", "from ID", Some("to ID")),
            ("type_rewrite", "from TG", Some("to ID")),
            ("src_rewrite", "from ID", None),
        ] {
            let set = |c: &mut Config, rule: [u32; 5]| {
                let n = &mut c.dmr.networks[0];
                match kind {
                    "tg_rewrite" => n.tg_rewrite = vec![rule],
                    "pc_rewrite" => n.pc_rewrite = vec![rule],
                    "type_rewrite" => n.type_rewrite = vec![rule],
                    _ => n.src_rewrite = vec![rule],
                }
            };
            let path = format!("dmr.networks[0].{kind}[0]");
            let mut c = valid();

            // From side: exactly fits, one over, then a huge range.
            set(&mut c, [2, TOP, 2, 9, 16]);
            assert_eq!(validate(&c), Vec::new(), "{kind} fits");
            set(&mut c, [2, TOP, 2, 9, 17]);
            assert_eq!(paths(&c), [path], "{kind} one over");
            assert_eq!(
                messages(&c),
                [format!(
                    "range 17 takes {from} 16777200 past the largest DMR ID 16777215; use at most 16"
                )]
            );
            set(&mut c, [2, TOP, 2, 9, u32::MAX]);
            assert_eq!(
                messages(&c),
                [format!(
                    "range 4294967295 takes {from} 16777200 past the largest DMR ID 16777215; use at most 16"
                )]
            );
            // A start past the ID space is named on its own.
            set(&mut c, [2, u32::MAX, 2, 9, 1]);
            assert_eq!(
                messages(&c),
                [format!(
                    "{from} 4294967295 is past the largest DMR ID 16777215"
                )]
            );

            // To side: spanned for TG/PC/Type, ignored for Src.
            set(&mut c, [2, 9, 2, TOP, 16]);
            assert_eq!(validate(&c), Vec::new(), "{kind} to fits");
            set(&mut c, [2, 9, 2, TOP, 17]);
            match to {
                Some(to) => assert_eq!(
                    messages(&c),
                    [format!(
                        "range 17 takes {to} 16777200 past the largest DMR ID 16777215; use at most 16"
                    )]
                ),
                None => assert_eq!(validate(&c), Vec::new(), "{kind} to is one TG"),
            }
            // A huge range runs every side past the end without wrapping; the
            // advice still uses the tightest side.
            set(&mut c, [2, 9, 2, TOP, u32::MAX]);
            let allowed = if to.is_some() { 16 } else { DMR_ID_MAX - 8 };
            assert_eq!(
                messages(&c),
                [format!(
                    "range 4294967295 takes {from} 9 past the largest DMR ID 16777215; use at most {allowed}"
                )]
            );
        }
    }

    #[test]
    fn rewrite_limit_names_the_tightest_side() {
        let mut c = valid();
        // From side overflows first; the to side leaves less room, so the
        // advice uses the to side's limit.
        c.dmr.networks[0].tg_rewrite = vec![[2, DMR_ID_MAX - 9, 2, DMR_ID_MAX - 1, 20]];
        assert_eq!(
            messages(&c),
            ["range 20 takes from TG 16777206 past the largest DMR ID 16777215; use at most 2"]
        );
    }

    #[test]
    fn tg_dyn_rewrite_range_stays_in_dmr_id_space() {
        let mut c = valid();
        let set = |c: &mut Config, from: u32, to: u32, range: u32| {
            c.dmr.networks[0].tg_dyn_rewrite = vec![vec![2, from, 4000, 5000, to, range]];
        };
        set(&mut c, TOP, 9, 16);
        assert_eq!(validate(&c), Vec::new());
        set(&mut c, TOP, 9, 17);
        assert_eq!(paths(&c), ["dmr.networks[0].tg_dyn_rewrite[0]"]);
        assert_eq!(
            messages(&c),
            ["range 17 takes from TG 16777200 past the largest DMR ID 16777215; use at most 16"]
        );
        set(&mut c, TOP, 9, u32::MAX);
        assert_eq!(paths(&c), ["dmr.networks[0].tg_dyn_rewrite[0]"]);
        set(&mut c, DMR_ID_MAX + 1, 9, 1);
        assert_eq!(
            messages(&c),
            ["from TG 16777216 is past the largest DMR ID 16777215"]
        );
        // The to TG is a single TG, so a large range doesn't span it.
        set(&mut c, 9, TOP, 17);
        assert_eq!(validate(&c), Vec::new());
    }

    #[test]
    fn collection_length_caps_are_enforced() {
        let mut c = valid();
        c.dmr.networks = (0..16).map(|i| network(&format!("Net{i}"))).collect();
        c.dmr.networks[0].tg_rewrite = vec![[2, 9, 2, 9, 1]; 128];
        c.dmr.networks[0].id_rewrite = vec![[1, 2]; 128];
        assert_eq!(validate(&c), Vec::new());

        c.dmr.networks.push(network("Net16"));
        c.dmr.networks[0].tg_rewrite.push([2, 9, 2, 9, 1]);
        c.dmr.networks[0].id_rewrite.push([1, 2]);
        assert_eq!(
            paths(&c),
            [
                "dmr.networks",
                "dmr.networks[0].tg_rewrite",
                "dmr.networks[0].id_rewrite",
            ]
        );
    }

    /// `YSFGateway` treats a startup that begins with `FCS` as an FCS room, and
    /// one in another form never links (#139): only `FCS` and 5 digits pass.
    #[test]
    fn fcs_startup_must_be_fcs_and_5_digits() {
        let fcs_message = "must be FCS followed by 5 digits for an FCS room, e.g. FCS00290";
        let case_message = "must start with FCS in upper case for an FCS room, e.g. FCS00290";
        let cases = [
            // Valid rooms, including the lowest and highest numbers.
            ("FCS00290", None),
            ("FCS00100", None),
            ("FCS00000", None),
            ("FCS99999", None),
            // Too short: `FCS12` never links (or aborts the gateway on a
            // resolver that answers every name); 6 and 7 bytes overread.
            ("FCS", Some(fcs_message)),
            ("FCS12", Some(fcs_message)),
            ("FCS002", Some(fcs_message)),
            ("FCS0029", Some(fcs_message)),
            // Too long.
            ("FCS002900", Some(fcs_message)),
            ("FCS00290 ", Some(fcs_message)),
            // Not digits, or a separator people copy from the gateway's log.
            ("FCS0029A", Some(fcs_message)),
            ("FCSABCDE", Some(fcs_message)),
            ("FCS002-90", Some(fcs_message)),
            ("FCS 00290", Some(fcs_message)),
            // Non-ASCII digits are not digits to the gateway: 8 bytes, so
            // the digit check refuses it, and 9 bytes, refused for length.
            ("FCS000\u{0663}", Some(fcs_message)),
            ("FCS0029\u{0663}", Some(fcs_message)),
            // Another case never links (with a rooms file loaded it is tried
            // as a YSF reflector with no address): write it in upper case.
            ("fcs00290", Some(case_message)),
            ("Fcs12", Some(case_message)),
            ("fcs12", Some(case_message)),
            ("fCS00290", Some(case_message)),
            ("fcs", Some(case_message)),
            // Other startups are unchanged.
            ("America-Link", None),
            ("00006", None),
            ("FC", None),
            (
                "",
                Some("must be a YSF reflector name or an FCS room, without control characters"),
            ),
        ];
        for (startup, want) in cases {
            let mut c = valid();
            c.ysf.enabled = true;
            c.ysf.startup = Some(startup.into());
            let got = validate(&c);
            match want {
                None => assert_eq!(got, Vec::new(), "{startup:?}"),
                Some(message) => assert_eq!(
                    got,
                    [ValidationError::new("ysf.startup", message)],
                    "{startup:?}"
                ),
            }
        }
    }

    /// With YSF off, YSFGateway isn't rendered, so a leftover FCS startup in
    /// any form, or an empty one, doesn't block the config (NFR-12, #356).
    /// Control characters and the length cap still do: they guard the file.
    #[test]
    fn ysf_startup_is_checked_only_for_the_file_when_ysf_is_off() {
        let startup_err = || {
            vec![ValidationError::new(
                "ysf.startup",
                "must be a YSF reflector name or an FCS room, without control characters",
            )]
        };
        let check = |enabled: bool, startup: &str| {
            let mut c = valid();
            c.ysf.enabled = enabled;
            c.dmr.enabled = true;
            c.ysf.startup = Some(startup.into());
            validate(&c)
        };
        for startup in ["FCS12", "fcs00290", "FCS002900", ""] {
            assert_eq!(check(false, startup), Vec::new(), "{startup:?}");
        }
        assert_eq!(check(true, ""), startup_err(), "empty, YSF on");
        let long = "A".repeat(65);
        for bad in ["Room\u{7}", "Line\nbreak", long.as_str()] {
            assert_eq!(check(false, bad), startup_err(), "{bad:?}, YSF off");
            assert_eq!(check(true, bad), startup_err(), "{bad:?}, YSF on");
        }
    }

    /// With DMR off, DMRGateway isn't rendered, so a network's fields are
    /// checked only for what guards the stored file (#356): control
    /// characters and the length and count caps. Turning DMR on brings back
    /// every check.
    #[test]
    fn dmr_networks_are_checked_only_for_the_file_when_dmr_is_off() {
        let base = || {
            let mut c = valid();
            c.ysf.enabled = true;
            c.dmr.networks.truncate(1);
            c
        };
        let paths =
            |c: &Config| -> Vec<String> { validate(c).into_iter().map(|e| e.path).collect() };
        // Wrong for DMRGateway, harmless in the stored file.
        let mut c = base();
        let net = &mut c.dmr.networks[0];
        net.name = String::new();
        net.address = "not a host!".into();
        net.port = 0;
        net.id = Some(0);
        net.password = Some(String::new());
        net.options = Some(String::new());
        net.tg_rewrite = vec![[3, 9, 3, 9, 0]];
        net.tg_dyn_rewrite = vec![vec![3, 1]];
        net.pass_all_tg = vec![3];
        let dup = c.dmr.networks[0].clone();
        c.dmr.networks.push(dup);
        c.dmr.enabled = false;
        assert_eq!(paths(&c), Vec::<String>::new());
        c.dmr.enabled = true;
        let on = paths(&c);
        for field in [
            "name",
            "address",
            "port",
            "id",
            "password",
            "options",
            "tg_rewrite[0]",
            "tg_dyn_rewrite[0]",
            "pass_all_tg",
        ] {
            assert!(
                on.contains(&format!("dmr.networks[0].{field}")),
                "{field} checked with DMR on: {on:?}"
            );
        }
        assert!(
            on.contains(&"dmr.networks[1].name".to_owned()),
            "unique names"
        );

        // What guards the file is refused with DMR off too.
        let mut c = base();
        c.dmr.enabled = false;
        let net = &mut c.dmr.networks[0];
        net.name = "Bad\u{1b}name".into();
        net.address = "a".repeat(254);
        net.password = Some("pass\nword".into());
        net.options = Some("x".repeat(MAX_DMR_OPTIONS_BYTES + 1));
        net.tg_rewrite = vec![[1, 9, 1, 9, 1]; MAX_REWRITE_RULES + 1];
        net.tg_dyn_rewrite = vec![vec![1; MAX_TG_DYN_REWRITE_ELEMENTS + 1]];
        assert_eq!(
            paths(&c),
            [
                "dmr.networks[0].name",
                "dmr.networks[0].address",
                "dmr.networks[0].password",
                "dmr.networks[0].options",
                "dmr.networks[0].tg_rewrite",
                "dmr.networks[0].tg_dyn_rewrite[0]",
            ]
        );
        // The network count cap holds whatever the mode.
        let mut c = base();
        c.dmr.enabled = false;
        let one = c.dmr.networks[0].clone();
        c.dmr.networks = vec![one; MAX_DMR_NETWORKS + 1];
        assert_eq!(paths(&c), ["dmr.networks"]);
    }

    /// NFR-12: loosening only. The shipped example, and that example with
    /// each mode switched off, still validates.
    #[test]
    fn switching_a_mode_off_never_adds_errors() {
        let mut c = valid();
        c.dmr.enabled = true;
        c.ysf.enabled = true;
        assert_eq!(validate(&c), Vec::new());
        for (dmr, ysf) in [(false, true), (true, false)] {
            let mut c = valid();
            c.dmr.enabled = dmr;
            c.ysf.enabled = ysf;
            assert_eq!(validate(&c), Vec::new(), "dmr={dmr} ysf={ysf}");
        }
    }

    /// The JSON Schema tells editors the FCS room format, and that the
    /// startup is a reflector name.
    #[test]
    fn schema_documents_the_fcs_room_format() {
        let schema = crate::json_schema().to_string();
        assert!(
            schema.contains("`FCS` (upper case) followed by 5 digits"),
            "{schema}"
        );
        assert!(schema.contains("`FCS00290`"), "{schema}");
        // At start YSFGateway looks the startup up by name only.
        assert!(
            schema.contains("a YSF reflector as `YSFGateway` names it"),
            "{schema}"
        );
        assert!(!schema.contains("name or ID from"), "{schema}");
        assert!(
            schema.contains("`<country>-<name>` such as `US-KCWide`"),
            "{schema}"
        );
    }

    /// The config mistake for a bad FCS room names the format and an example,
    /// and doesn't quote the value.
    #[test]
    fn fcs_startup_hint_names_the_format() {
        let example = include_str!("../../../examples/ferrospot.toml");
        let text = example.replacen("# startup = \"FCS00120\"", "startup = \"FCS12\"", 1);
        assert_ne!(text, example);
        let err = crate::load_toml(&text).unwrap_err();
        let all = err.diagnostics(&text).errors;
        assert_eq!(all.len(), 1, "{all:?}");
        assert_eq!(all[0].path, "ysf.startup");
        assert_eq!(all[0].kind, crate::diagnostic::Kind::InvalidValue);
        assert!(!all[0].message.contains("FCS12"), "{all:?}");
        assert_eq!(
            all[0].hint.as_deref(),
            Some(
                "Change `startup`: it must be FCS followed by 5 digits for an FCS room, e.g. FCS00290."
            )
        );
    }

    /// A wrong-case FCS room gets a hint to write it in upper case, without
    /// quoting the value.
    #[test]
    fn fcs_startup_hint_asks_for_upper_case() {
        let example = include_str!("../../../examples/ferrospot.toml");
        let text = example.replacen("# startup = \"FCS00120\"", "startup = \"fcs00290\"", 1);
        assert_ne!(text, example);
        let err = crate::load_toml(&text).unwrap_err();
        let all = err.diagnostics(&text).errors;
        assert_eq!(all.len(), 1, "{all:?}");
        assert_eq!(all[0].path, "ysf.startup");
        assert_eq!(all[0].kind, crate::diagnostic::Kind::InvalidValue);
        assert!(!all[0].message.contains("fcs00290"), "{all:?}");
        assert_eq!(
            all[0].hint.as_deref(),
            Some(
                "Change `startup`: it must start with FCS in upper case for an FCS room, e.g. FCS00290."
            )
        );
    }

    /// A DMR-only config with a leftover bad FCS startup still loads, so
    /// reconcile and the feed broker keep working (NFR-12).
    #[test]
    fn fcs_startup_left_over_with_ysf_off_still_loads() {
        let example = include_str!("../../../examples/ferrospot.toml");
        let text = example
            .replacen("[ysf]\nenabled = true", "[ysf]\nenabled = false", 1)
            .replacen("# startup = \"FCS00120\"", "startup = \"FCS12\"", 1);
        assert!(
            text.contains("enabled = false\nstartup = \"FCS12\""),
            "{text}"
        );
        let config = crate::load_toml(&text).expect("loads");
        assert_eq!(config.ysf.startup.as_deref(), Some("FCS12"));
    }
}
