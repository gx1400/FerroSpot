//! The station beacon (#236 part 2): one APRS position packet for the
//! hotspot itself.
//!
//! `N0CALL>APZFSP,TCPIP*:!3836.25N\09012.50W&438.800MHz +500 DMR CC1 YSF`
//!
//! - A position without a timestamp (`!`), from `[station]` latitude and
//!   longitude, with the alternate-table gateway symbol (`\&`).
//! - **Privacy:** `[gps] location_precision` applies. `exact` sends
//!   hundredths of a minute. `grid6` and `grid4` take the centre of the
//!   locator square and blank the minutes' last three digits, or all of
//!   them (APRS position ambiguity), so the packet holds nothing the
//!   locator doesn't. `off` sends no beacon (validation refuses it).
//! - The comment starts with the frequency radios listen on, as APRS
//!   writes it (`438.800MHz`), then the offset to transmit on in units of
//!   10 kHz (`+500`: 5 MHz up), then each mode that is on, with DMR's
//!   colour code.

use std::fmt::Write as _;

use ferrospot_config::Config;
use ferrospot_config::model::LocationPrecision;

use super::{DEV_TOCALL, packet_ok};
use crate::gps::locator;

/// The beacon for `config`: `None` unless `[aprs.beacon]` is on and the
/// config has all it needs (see `ferrospot_config::aprs::validate_beacon`).
pub fn packet(config: &Config) -> Option<String> {
    let aprs = &config.aprs;
    if !(aprs.enabled && aprs.beacon.enabled) || aprs.passcode_number().is_none() {
        return None;
    }
    let source = aprs.beacon_source(&config.station.callsign)?;
    let st = &config.station;
    if st.latitude == 0.0 && st.longitude == 0.0 {
        return None;
    }
    let position = position(st.latitude, st.longitude, config.gps.location_precision)?;
    let line = format!(
        "{source}>{DEV_TOCALL},TCPIP*:!{position}{}",
        comment(config)
    );
    packet_ok(&line).then_some(line)
}

/// `DDMM.hhN\DDDMM.hhW&`, as precise as `precision` allows.
fn position(lat: f64, lon: f64, precision: LocationPrecision) -> Option<String> {
    let (lat, lon, blank) = match precision {
        LocationPrecision::Exact => (lat, lon, 0),
        LocationPrecision::Grid6 => square(lat, lon, 3, 3)?,
        LocationPrecision::Grid4 => square(lat, lon, 2, 4)?,
        LocationPrecision::Off => return None,
    };
    if !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lon) {
        return None;
    }
    let (ns, ew) = (
        if lat < 0.0 { 'S' } else { 'N' },
        if lon < 0.0 { 'W' } else { 'E' },
    );
    let lat = ambiguous(&minutes(lat, 2), blank);
    let lon = ambiguous(&minutes(lon, 3), blank);
    Some(format!("{lat}{ns}\\{lon}{ew}&"))
}

/// The centre of the locator square with `pairs` pairs, and how many
/// digits to blank.
fn square(lat: f64, lon: f64, pairs: usize, blank: usize) -> Option<(f64, f64, usize)> {
    let (lat, lon) = locator::centre(&locator::locator(lat, lon, pairs)?)?;
    Some((lat, lon, blank))
}

/// Degrees (`width` digits) and minutes to two places: `3836.25`.
fn minutes(degrees: f64, width: usize) -> String {
    // At most 180 x 6000: fits, and the sign is taken off first.
    #[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let hundredths = (degrees.abs() * 6000.0).round() as u32;
    let (deg, min) = (hundredths / 6000, hundredths % 6000);
    format!("{deg:0width$}{:02}.{:02}", min / 100, min % 100)
}

/// APRS position ambiguity: the last `blank` digits as spaces.
fn ambiguous(text: &str, blank: usize) -> String {
    let mut left = blank;
    let mut out: Vec<char> = text.chars().collect();
    for c in out.iter_mut().rev() {
        if left > 0 && c.is_ascii_digit() {
            *c = ' ';
            left -= 1;
        }
    }
    out.into_iter().collect()
}

/// `438.800MHz +500 DMR CC1 YSF`: the frequency, the offset and the modes
/// that are on.
fn comment(config: &Config) -> String {
    let (rx, tx) = (config.rf.rx_frequency_hz, config.rf.tx_frequency_hz);
    let khz = tx / 1000;
    let mut out = format!("{:03}.{:03}MHz", khz / 1000, khz % 1000);
    // The offset in units of 10 kHz, when it is a whole number of them
    // and fits three digits; anything else is left out.
    let (sign, offset) = if rx >= tx {
        ('+', rx - tx)
    } else {
        ('-', tx - rx)
    };
    if offset != 0 && offset.is_multiple_of(10_000) && offset < 10_000_000 {
        let _ = write!(out, " {sign}{:03}", offset / 10_000);
    }
    if config.dmr.enabled {
        let _ = write!(out, " DMR CC{}", config.dmr.color_code);
    }
    for (on, name) in [
        (config.ysf.enabled, "YSF"),
        (config.dstar.enabled, "D-Star"),
        (config.m17.enabled, "M17"),
    ] {
        if on {
            out.push(' ');
            out.push_str(name);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> Config {
        let example = include_str!("../../../../examples/ferrospot.toml");
        let mut c = ferrospot_config::load_toml(example).unwrap();
        c.aprs.enabled = true;
        c.aprs.passcode = Some("13023".into());
        c.aprs.beacon.enabled = true;
        c.station.callsign = "N0CALL".into();
        c.station.latitude = 38.604_2;
        c.station.longitude = -90.208_4;
        c.gps.location_precision = LocationPrecision::Exact;
        c.rf.tx_frequency_hz = 438_800_000;
        c.rf.rx_frequency_hz = 438_800_000;
        c.dmr.enabled = true;
        c.dmr.color_code = 1;
        c.ysf.enabled = true;
        c.dstar.enabled = false;
        c.m17.enabled = false;
        c
    }

    #[test]
    fn the_beacon_names_the_position_frequency_and_modes() {
        let mut c = config();
        assert_eq!(
            packet(&c).unwrap(),
            "N0CALL>APZFSP,TCPIP*:!3836.25N\\09012.50W&438.800MHz DMR CC1 YSF"
        );
        c.aprs.beacon.ssid = "10".into();
        c.rf.rx_frequency_hz = 443_800_000;
        c.rf.tx_frequency_hz = 438_812_500;
        c.dmr.enabled = false;
        c.dstar.enabled = true;
        c.m17.enabled = true;
        c.station.latitude = -33.9;
        c.station.longitude = 151.2;
        assert_eq!(
            packet(&c).unwrap(),
            "N0CALL-10>APZFSP,TCPIP*:!3354.00S\\15112.00E&438.812MHz YSF D-Star M17",
            "an offset that is no whole number of 10 kHz is left out"
        );
        c.rf.tx_frequency_hz = 438_800_000;
        assert!(
            packet(&c)
                .unwrap()
                .ends_with("&438.800MHz +500 YSF D-Star M17")
        );
        c.rf.rx_frequency_hz = 431_200_000;
        assert!(packet(&c).unwrap().contains("MHz -760 "));
        c.rf.rx_frequency_hz = 145_000_000;
        assert!(
            packet(&c).unwrap().contains("438.800MHz YSF"),
            "too far for three digits"
        );
    }

    /// `location_precision` decides how much of the position goes out: a
    /// coarser setting sends only what the locator square says.
    #[test]
    fn the_position_is_no_more_precise_than_the_setting() {
        let mut c = config();
        c.gps.location_precision = LocationPrecision::Grid6;
        let grid6 = packet(&c).unwrap();
        assert!(grid6.contains(":!383 .  N\\0901 .  W&"), "{grid6}");
        c.gps.location_precision = LocationPrecision::Grid4;
        let grid4 = packet(&c).unwrap();
        assert!(grid4.contains(":!38  .  N\\091  .  W&"), "{grid4}");
        // Anywhere else in the same squares gives the same packets.
        c.station.latitude = 38.99;
        c.station.longitude = -90.01;
        assert_eq!(packet(&c).unwrap(), grid4);
        c.station.latitude = 38.61;
        c.station.longitude = -90.17;
        c.gps.location_precision = LocationPrecision::Grid6;
        assert_eq!(packet(&c).unwrap(), grid6);
        c.gps.location_precision = LocationPrecision::Off;
        assert_eq!(packet(&c), None);
    }

    #[test]
    fn no_beacon_without_everything_it_needs() {
        assert!(packet(&config()).is_some());
        let without = |change: fn(&mut Config)| {
            let mut c = config();
            change(&mut c);
            packet(&c)
        };
        assert_eq!(without(|c| c.aprs.enabled = false), None);
        assert_eq!(without(|c| c.aprs.beacon.enabled = false), None);
        assert_eq!(without(|c| c.aprs.passcode = None), None);
        assert_eq!(without(|c| c.aprs.passcode = Some("nope".into())), None);
        assert_eq!(without(|c| c.aprs.beacon.ssid = "100".into()), None);
        assert_eq!(
            without(|c| (c.station.latitude, c.station.longitude) = (0.0, 0.0)),
            None
        );
        assert_eq!(without(|c| c.station.latitude = 91.0), None);
    }
}
