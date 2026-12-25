//! M17 through m17-gateway (jancona/m17, decision 51, #273): the `[m17]` and
//! `[modem] kind = "sx1255"` checks, the `m17-gateway.ini` renderer and the
//! reflector list it links from (`M17Hosts.txt`).
//!
//! Key names and ranges follow m17-gateway's configuration reference
//! (`docs/m17-gateway-configuration.md` in the pinned upstream).
//! m17-gateway has no command topic (#280), so the reflector and module are
//! config settings: changing them re-renders this file and restarts the
//! gateway when idle.

use crate::ini::{Ini, IniError};
use crate::model::{Config, Display, Modem, NEXTION_PORT_MODEM, Sx1255};
use crate::render::Runtime;
use crate::validate::ValidationError;

/// The rendered file's name; m17-gateway reads it with `-config`.
pub const M17_GATEWAY_INI: &str = "m17-gateway.ini";

/// The reflector list in the host-file directory (bundled from `DVRef` by
/// dvHostFileGeneration, decision 12), in m17-gateway's `NAME ADDRESS PORT`
/// format.
pub const M17_HOSTS_FILE: &str = "M17Hosts.txt";

/// m17-gateway's voice clips for link announcements and `/INFO`, from the
/// pinned upstream. The directory must exist, or the gateway won't start.
pub const M17_AUDIO_DIR: &str = "/usr/local/share/m17-gateway/audio";

/// The SX1255's range (its datasheet), which m17-gateway enforces too.
pub const SX1255_MIN_HZ: u64 = 400_000_000;
/// See [`SX1255_MIN_HZ`].
pub const SX1255_MAX_HZ: u64 = 510_000_000;

const LNA_GAINS: [u8; 6] = [0, 12, 24, 36, 42, 48];
const DAC_GAINS: [i8; 4] = [0, -3, -6, -9];
const MAX_NAME: usize = 16;
const MAX_CALLSIGN: usize = 9;
const MAX_DEVICE: usize = 256;

/// Whether this config runs m17-gateway.
#[must_use]
pub fn enabled(config: &Config) -> bool {
    config.m17.enabled && matches!(config.modem, Modem::Sx1255(_))
}

/// The callsign m17-gateway uses: `[m17] callsign`, else the station's.
#[must_use]
pub fn callsign(config: &Config) -> &str {
    config
        .m17
        .callsign
        .as_deref()
        .unwrap_or(&config.station.callsign)
}

/// A callsign as m17-gateway takes it: at most 9 characters, upper-case
/// letters and digits with one `/` prefix separator, or a suffix after a
/// space, `-`, `/` or `.` (`EA/N1ADJ`, `N1ADJ G`, `N1ADJ-1`), with a digit
/// and a letter.
fn is_m17_callsign(s: &str) -> bool {
    let separators = s.chars().filter(|c| " -/.".contains(*c)).count();
    (3..=MAX_CALLSIGN).contains(&s.len())
        && separators <= 1
        && !s.starts_with([' ', '-', '/', '.'])
        && !s.ends_with([' ', '-', '/', '.'])
        && s.chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || " -/.".contains(c))
        && s.chars().any(|c| c.is_ascii_digit())
        && s.chars().any(|c| c.is_ascii_uppercase())
}

/// A reflector name as the host file lists it: one word, `M17-M17` style.
#[must_use]
pub fn is_reflector_name(s: &str) -> bool {
    (1..=MAX_NAME).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
}

/// A module letter, `A` to `Z`.
#[must_use]
pub fn is_module(s: &str) -> bool {
    s.len() == 1 && s.bytes().all(|b| b.is_ascii_uppercase())
}

/// An ALSA device: `hw:CARD,DEVICE`, a `/dev/snd/` node or a device name,
/// without spaces or control characters.
fn is_alsa_device(s: &str) -> bool {
    (1..=MAX_DEVICE).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b":,/_-.".contains(&b))
}

fn is_device_path(s: &str, prefix: &str) -> bool {
    s.len() <= MAX_DEVICE
        && s.strip_prefix(prefix).is_some_and(|rest| {
            !rest.is_empty()
                && rest
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
}

/// Whether `mixer` is one of the mixer's steps, -37.5 to -7.5 in 2 dB.
fn is_mixer_step(mixer: f64) -> bool {
    if !mixer.is_finite() || !(-37.5..=-7.5).contains(&mixer) {
        return false;
    }
    let steps = mixer * 0.5 + 18.75;
    (steps - steps.round()).abs() < 1e-9
}

/// The `[m17]` and SX1255 checks of [`crate::validate()`].
pub(crate) fn validate(config: &Config, errors: &mut Vec<ValidationError>) {
    let sx1255 = matches!(config.modem, Modem::Sx1255(_));
    if let Modem::Sx1255(radio) = &config.modem {
        validate_radio(radio, errors);
        for (path, on) in [
            ("dmr.enabled", config.dmr.enabled),
            ("ysf.enabled", config.ysf.enabled),
        ] {
            if on {
                errors.push(ValidationError::new(
                    path,
                    "must be false: the SX1255 radio runs M17 only (m17-gateway)",
                ));
            }
        }
        for (path, hz) in [
            ("rf.rx_frequency_hz", config.rf.rx_frequency_hz),
            ("rf.tx_frequency_hz", config.rf.tx_frequency_hz),
        ] {
            if !(SX1255_MIN_HZ..=SX1255_MAX_HZ).contains(&hz) {
                errors.push(ValidationError::new(
                    path,
                    "must be 400 to 510 MHz (400000000 to 510000000), the SX1255's range",
                ));
            }
        }
        if matches!(&config.display, Display::Nextion { port, .. } if port == NEXTION_PORT_MODEM) {
            errors.push(ValidationError::new(
                "display.port",
                "can't be \"modem\": the SX1255 radio has no Nextion header",
            ));
        }
    }
    let m17 = &config.m17;
    if m17.enabled && !sx1255 {
        errors.push(ValidationError::new(
            "m17.enabled",
            "needs [modem] kind = \"sx1255\": M17 runs on the SX1255 radio only so far",
        ));
    }
    if m17.callsign.as_deref().is_some_and(|c| !is_m17_callsign(c)) {
        errors.push(ValidationError::new(
            "m17.callsign",
            "must be 3-9 upper-case letters and digits, with at most one prefix or suffix \
             separator (space, -, / or .), e.g. N0CALL H",
        ));
    }
    match (&m17.reflector, &m17.module) {
        (Some(r), _) if !is_reflector_name(r) => errors.push(ValidationError::new(
            "m17.reflector",
            "must be a reflector name from M17Hosts.txt, e.g. M17-M17 (1-16 upper-case \
             letters, digits, - and _)",
        )),
        (Some(_), None) => errors.push(ValidationError::new(
            "m17.module",
            "is needed with reflector: one letter A to Z",
        )),
        _ => {}
    }
    if m17.module.as_deref().is_some_and(|m| !is_module(m)) {
        errors.push(ValidationError::new(
            "m17.module",
            "must be one letter A to Z",
        ));
    }
}

fn validate_radio(radio: &Sx1255, errors: &mut Vec<ValidationError>) {
    if !is_device_path(&radio.spi_device, "/dev/") {
        errors.push(ValidationError::new(
            "modem.spi_device",
            "must be a device under /dev/, e.g. /dev/spidev0.0",
        ));
    }
    if !is_device_path(&format!("/{}", radio.gpio_chip), "/") || radio.gpio_chip.contains('/') {
        errors.push(ValidationError::new(
            "modem.gpio_chip",
            "must be a GPIO chip name, e.g. gpiochip0",
        ));
    }
    if radio.reset_gpio > 63 {
        errors.push(ValidationError::new(
            "modem.reset_gpio",
            "must be a GPIO line number, 0 to 63",
        ));
    }
    for (path, device) in [
        ("modem.alsa_capture_device", &radio.alsa_capture_device),
        ("modem.alsa_playback_device", &radio.alsa_playback_device),
    ] {
        if device.as_deref().is_some_and(|d| !is_alsa_device(d)) {
            errors.push(ValidationError::new(
                path,
                "must be an ALSA device such as hw:SX1255,0 or /dev/snd/pcmC1D0c",
            ));
        }
    }
    if !LNA_GAINS.contains(&radio.lna_gain_db) {
        errors.push(ValidationError::new(
            "modem.lna_gain_db",
            "must be 0, 12, 24, 36, 42 or 48 (dB)",
        ));
    }
    if radio.pga_gain_db > 30 || !radio.pga_gain_db.is_multiple_of(2) {
        errors.push(ValidationError::new(
            "modem.pga_gain_db",
            "must be 0 to 30 in 2 dB steps",
        ));
    }
    if !DAC_GAINS.contains(&radio.dac_gain_db) {
        errors.push(ValidationError::new(
            "modem.dac_gain_db",
            "must be 0, -3, -6 or -9 (dB)",
        ));
    }
    if !is_mixer_step(radio.mixer_gain_db) {
        errors.push(ValidationError::new(
            "modem.mixer_gain_db",
            "must be -37.5 to -7.5 in 2 dB steps (-37.5, -35.5, ... -7.5)",
        ));
    }
    if i16::try_from(radio.frequency_correction_hz).is_err() {
        errors.push(ValidationError::new(
            "modem.frequency_correction_hz",
            "must be -32768 to 32767 (Hz)",
        ));
    }
}

/// Render `m17-gateway.ini`, or `None` when the config doesn't run M17.
/// The config must already be validated.
pub fn m17_gateway_ini(config: &Config, rt: &Runtime) -> Result<Option<String>, IniError> {
    let Modem::Sx1255(radio) = &config.modem else {
        return Ok(None);
    };
    if !config.m17.enabled {
        return Ok(None);
    }
    let m17 = &config.m17;
    let mut ini = Ini::new();
    ini.section("General")
        .set("Callsign", callsign(config))
        .set("AudioDir", M17_AUDIO_DIR);
    ini.section("Radio")
        .set("RXFrequency", config.rf.rx_frequency_hz)
        .set("TXFrequency", config.rf.tx_frequency_hz)
        .set("FrequencyCorr", radio.frequency_correction_hz)
        .set("Duplex", config.station.duplex);
    // `Name` empty runs RF only, with no network.
    let reflector = ini.section("Reflector");
    reflector
        .set("Name", m17.reflector.as_deref().unwrap_or(""))
        .set("Module", m17.module.as_deref().unwrap_or(""))
        .set("AnnounceLinks", m17.announce_links)
        .set("HostFile", format!("{}/{M17_HOSTS_FILE}", rt.hostfiles_dir));
    // Your own reflectors (#740), looked up before `HostFile`. Only named
    // when the file is rendered: m17-gateway won't start without it.
    if crate::own_hosts::m17_own_hosts_file(config).is_some() {
        let own = crate::own_hosts::M17_OWN_HOSTS_FILE;
        reflector.set("OverrideHostFile", format!("{}/{own}", rt.rendered_dir));
    }
    // Standard error goes to the s6 log; status and log lines to MQTT.
    ini.section("Log").set("Level", "INFO");
    crate::render::m17_mqtt_section(&mut ini, config, rt);
    let section = ini.section("Modem");
    section
        .set("Type", "sx1255")
        .set("SPIDevice", &radio.spi_device)
        .set("GPIOChip", &radio.gpio_chip)
        .set("ResetPin", radio.reset_gpio);
    if let Some(device) = &radio.alsa_capture_device {
        section.set("ALSACaptureDevice", device);
    }
    if let Some(device) = &radio.alsa_playback_device {
        section.set("ALSAPlaybackDevice", device);
    }
    section
        .set("LNAGain", radio.lna_gain_db)
        .set("PGAGain", radio.pga_gain_db)
        .set("DACGain", radio.dac_gain_db)
        .set("MixerGain", format!("{:.1}", radio.mixer_gain_db));
    ini.render().map(Some)
}

/// One reflector of `M17Hosts.txt`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct M17Reflector {
    pub name: String,
    pub address: String,
    pub port: u16,
}

/// Parse `M17Hosts.txt` as m17-gateway does: `NAME ADDRESS PORT` per line,
/// separated by spaces or tabs, `#` starts a comment, anything after the port
/// is ignored, and a line without all three or with a bad port is skipped.
/// Names FerroSpot can't store in `[m17] reflector` are skipped too. The
/// first entry of a name wins.
#[must_use]
pub fn parse_hosts(text: &str) -> Vec<M17Reflector> {
    let mut out: Vec<M17Reflector> = Vec::new();
    for line in text.lines() {
        let line = line.split('#').next().unwrap_or("");
        let mut parts = line.split_whitespace();
        let (Some(name), Some(address), Some(port)) = (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        let Ok(port) = port.parse::<u16>() else {
            continue;
        };
        if port == 0 || !is_reflector_name(name) || out.iter().any(|r| r.name == name) {
            continue;
        }
        out.push(M17Reflector {
            name: name.to_owned(),
            address: address.to_owned(),
            port,
        });
    }
    out
}

/// `text` with `[m17] reflector` and `module` set to `link`, or both removed
/// for `None` (RF only): what M17 link control applies, since m17-gateway
/// has no live command (#280). Every other value stays as it is; comments
/// are dropped, as with `PUT /api/v1/config`. `None` when `text` isn't TOML.
#[must_use]
pub fn with_link(text: &str, link: Option<(&str, &str)>) -> Option<String> {
    let mut doc: toml::Table = text.parse().ok()?;
    let entry = doc
        .entry("m17")
        .or_insert_with(|| toml::Value::Table(toml::Table::new()));
    let m17 = entry.as_table_mut()?;
    if let Some((reflector, module)) = link {
        m17.insert("reflector".into(), reflector.into());
        m17.insert("module".into(), module.into());
    } else {
        m17.remove("reflector");
        m17.remove("module");
    }
    toml::to_string(&doc).ok()
}

#[cfg(test)]
mod tests;
