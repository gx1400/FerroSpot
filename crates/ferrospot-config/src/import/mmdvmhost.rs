//! The legacy `mmdvmhost` file of a Pi-Star or WPSD Classic backup (#494):
//! station, frequencies, CW ID, modem and modes, mapped onto a
//! draft [`Config`].
//!
//! Every key of the file ends up in the [`Report`]: mapped (with the config
//! field), ignored (with a reason), or unknown (a section FerroSpot doesn't
//! know). A config field with no usable key gets FerroSpot's default and is
//! listed as "default used". `[rf] region` is never guessed, so the band
//! check (FR-20) asks for it after the import. The draft is not validated
//! here: the preview (#498) runs [`crate::validate`] on it.
//!
//! The display (`[General] Display`, `[OLED]`, `[Nextion]` …), `[DMR] Id`
//! and a direct `[DMR Network]` are mapped in #494's part B; until then
//! they stay unknown in the report. `[DMR] Id` overrides `[General] Id`
//! for DMR in MMDVM-Host, so part B reads it by the `[General] Id` rule and
//! refuses one whose first 7 digits aren't the station's DMR ID.
//!
//! The key names are the G4KLX `MMDVM.ini` ones as Pi-Star and WPSD Classic
//! write them (clean room, AGENTS.md); the meaning of each value follows
//! FerroSpot's own renderer ([`crate::render`]), read backwards.

use std::fmt;
use std::str::FromStr;

use super::reader::{Entry, IniFile};
use super::report::{Outcome, Report};
use crate::model::{
    Aprs, AuthSettings, BandCheck, BeaconMode, Config, CwId, DEFAULT_CW_ID_INTERVAL_MIN, Display,
    Dmr, Dstar, Gps, Hostfiles, M17, Metrics, Modem, Mqtt, OffsetMode, Rf, Station, Updates, Web,
    Ysf,
};

/// The file's name in both backups.
pub const FILE: &str = "mmdvmhost";

/// A reason a key was left out: a code and the reason in plain words.
type Reason = (&'static str, &'static str);

const INVALID: Reason = (
    "invalid_value",
    "not a value FerroSpot can read, so the default is used",
);
const NOT_USED: Reason = ("not_used", "FerroSpot sets this itself");
const UNSUPPORTED_MODE: Reason = ("mode_not_supported", "mode not supported yet");
const VIA_GATEWAY: Reason = (
    "networks_from_gateway",
    "networks come from the mode's gateway file",
);

/// Sections of modes FerroSpot doesn't run.
const UNSUPPORTED: [&str; 11] = [
    "P25",
    "P25 Network",
    "NXDN",
    "NXDN Network",
    "NXDN Id Lookup",
    "POCSAG",
    "POCSAG Network",
    "FM",
    "FM Network",
    "AX.25",
    "AX.25 Network",
];

/// Sections whose remaining keys FerroSpot sets itself: logging, the lock
/// file, transparent data, UMP and the rest of the sections it maps from.
const MANAGED: [&str; 14] = [
    "General",
    "Info",
    "Log",
    "CW Id",
    "DMR Id Lookup",
    "Modem",
    "Transparent Data",
    "UMP",
    "D-Star",
    "DMR",
    "System Fusion",
    "M17",
    "Lock File",
    "Remote Control",
];

/// A value FerroSpot can't import, with the field, the value and the reason.
/// Only for values that aren't secret (the DMR ID).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refused {
    pub field: &'static str,
    pub value: String,
    pub reason: &'static str,
}

impl fmt::Display for Refused {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let Self {
            field,
            value,
            reason,
        } = self;
        write!(f, "{field}: {value:?} can't be imported: {reason}")
    }
}

impl std::error::Error for Refused {}

/// The draft config, and what the import found that has no field of its own.
#[derive(Debug, Clone, PartialEq)]
pub struct Draft {
    pub config: Config,
    /// The suffix of a 9-digit `[General] Id` (`123456701` → 1): the
    /// hotspot's login suffix on a network. A direct `[DMR Network]` gets it
    /// as its `essid`; with `DMRGateway`, its networks' import uses it (#495).
    pub login_suffix: Option<u8>,
}

/// Map `file`, the backup's `mmdvmhost`, filling in `report` (made from a
/// list that holds `file`).
///
/// # Errors
/// `[General] Id` isn't a DMR ID, or is 9 digits that can't be split into a
/// 7-digit ID and a suffix from 01 to 99.
pub fn map(file: &IniFile, report: &mut Report) -> Result<Draft, Refused> {
    let mut m = Map { file, report };
    let (dmr_id, login_suffix) = station_id(&mut m)?;
    let station = Station {
        callsign: m.take("General", &["Callsign"], "station.callsign", text),
        dmr_id,
        duplex: m.take("General", &["Duplex"], "station.duplex", flag),
        location: m.take("Info", &["Location"], "station.location", text),
        description: m.take("Info", &["Description"], "station.description", text),
        url: m.take("Info", &["URL"], "station.url", text),
        latitude: m.take("Info", &["Latitude"], "station.latitude", num),
        longitude: m.take("Info", &["Longitude"], "station.longitude", num),
        height_m: m.take("Info", &["Height"], "station.height_m", num),
        cw_id: CwId {
            enabled: m.take("CW Id", &["Enable"], "station.cw_id.enabled", flag),
            interval_min: m
                .get("CW Id", &["Time"], "station.cw_id.interval_min", num)
                .unwrap_or(DEFAULT_CW_ID_INTERVAL_MIN),
            callsign: m.take("CW Id", &["Callsign"], "station.cw_id.callsign", optional),
        },
    };
    let rf = Rf {
        rx_frequency_hz: m.take("Info", &["RXFrequency"], "rf.rx_frequency_hz", num),
        tx_frequency_hz: m.take("Info", &["TXFrequency"], "rf.tx_frequency_hz", num),
        region: None,
        offset: OffsetMode::default(),
        band_check: BandCheck::default(),
    };
    m.report.default_used("rf.region");
    let modem = modem(&mut m);

    let mut config = Config {
        station,
        modem,
        rf,
        dmr: Dmr::default(),
        ysf: Ysf::default(),
        dstar: Dstar::default(),
        m17: M17::default(),
        mqtt: Mqtt::default(),
        hostfiles: Hostfiles::default(),
        display: Display::None,
        auth: AuthSettings::default(),
        web: Web::default(),
        updates: Updates::default(),
        gps: Gps::default(),
        metrics: Metrics::default(),
        aprs: Aprs::default(),
    };
    let dmr = &mut config.dmr;
    dmr.enabled = m.take("DMR", &["Enable"], "dmr.enabled", flag);
    dmr.color_code = m
        .get("DMR", &["ColorCode"], "dmr.color_code", num)
        .unwrap_or(dmr.color_code);
    let beacons = &mut dmr.beacons;
    let on = m.take("DMR", &["Beacons"], "dmr.beacons.mode", flag);
    let interval = m.get("DMR", &["BeaconInterval"], "dmr.beacons.interval_s", num);
    // As MMDVM-Host reads them: `Beacons=1` is network mode, and an
    // interval after it switches to timed mode.
    beacons.mode = match (on, interval) {
        (false, _) => BeaconMode::Off,
        (true, None) => BeaconMode::Network,
        (true, Some(_)) => BeaconMode::Timed,
    };
    beacons.interval_s = interval.unwrap_or(beacons.interval_s);
    beacons.duration_s = m
        .get("DMR", &["BeaconDuration"], "dmr.beacons.duration_s", num)
        .unwrap_or(beacons.duration_s);
    config.ysf.enabled = m.take("System Fusion", &["Enable"], "ysf.enabled", flag);
    config.dstar.enabled = m.take("D-Star", &["Enable"], "dstar.enabled", flag);
    if let Some(module) = m.get("D-Star", &["Module"], "dstar.module", text) {
        config.dstar.module = module;
    }
    config.m17.enabled = m.take("M17", &["Enable"], "m17.enabled", flag);

    for name in ["D-Star Network", "System Fusion Network", "M17 Network"] {
        m.ignore(name, VIA_GATEWAY);
    }
    for name in UNSUPPORTED {
        m.ignore(name, UNSUPPORTED_MODE);
    }
    for name in MANAGED.iter().filter_map(|name| file.section(Some(name))) {
        for entry in name.entries() {
            // The display, `[DMR] Id` and `[DMR Network]` are #494's part B.
            let part_b = matches!(
                (name.name(), entry.key()),
                (Some("General"), "Display") | (Some("DMR"), "Id")
            );
            if !part_b && m.report.outcome(file, entry) == Some(&Outcome::Unknown) {
                m.report.ignore(file, entry, NOT_USED.0, NOT_USED.1);
            }
        }
    }
    Ok(Draft {
        config,
        login_suffix,
    })
}

/// `[General] Id`: a DMR ID, or one with a 2-digit hotspot suffix.
fn station_id(m: &mut Map<'_>) -> Result<(u32, Option<u8>), Refused> {
    const FIELD: &str = "station.dmr_id";
    let Some(entry) = m.entry("General", &["Id"]) else {
        m.report.default_used(FIELD);
        return Ok((0, None));
    };
    let value = entry.value();
    let refuse = |reason| Refused {
        field: FIELD,
        value: value.to_owned(),
        reason,
    };
    if value.is_empty() {
        m.invalid(entry, FIELD);
        return Ok((0, None));
    }
    if !value.bytes().all(|b| b.is_ascii_digit()) {
        return Err(refuse("a DMR ID has digits only"));
    }
    let id = match value.len() {
        ..=8 => (value.parse().map_err(|_| refuse("not a DMR ID"))?, None),
        9 => {
            let (id, suffix) = value.split_at(7);
            if id.starts_with('0') {
                return Err(refuse("the first 7 digits aren't a DMR ID"));
            }
            let suffix: u8 = suffix.parse().map_err(|_| refuse("not a DMR ID"))?;
            if suffix == 0 {
                return Err(refuse(
                    "a 9-digit ID is a 7-digit DMR ID and a suffix from 01 to 99",
                ));
            }
            let id = id.parse().map_err(|_| refuse("not a DMR ID"))?;
            m.report.map(m.file, entry, "station.dmr_id + login suffix");
            return Ok((id, Some(suffix)));
        }
        _ => return Err(refuse("a DMR ID has at most 9 digits")),
    };
    m.report.map(m.file, entry, FIELD);
    Ok(id)
}

/// `[Modem]`: a serial port, or no modem when the file names none.
fn modem(m: &mut Map<'_>) -> Modem {
    // Newer files have `UARTPort`, older ones `Port`.
    let Some(port) = m.get("Modem", &["UARTPort", "Port"], "modem.port", non_empty) else {
        // No port: the null modem, which transmits nothing.
        return Modem::Null;
    };
    Modem::Serial {
        port,
        // MMDVM-Host's and FerroSpot's default speed.
        speed: m
            .get("Modem", &["UARTSpeed"], "modem.speed", num)
            .unwrap_or(115_200),
        rx_offset_hz: m.take("Modem", &["RXOffset"], "modem.rx_offset_hz", num),
        tx_offset_hz: m.take("Modem", &["TXOffset"], "modem.tx_offset_hz", num),
    }
}

/// The file being mapped and its report.
struct Map<'a> {
    file: &'a IniFile,
    report: &'a mut Report,
}

impl<'a> Map<'a> {
    /// The first of `keys` that `section` has.
    fn entry(&self, section: &str, keys: &[&str]) -> Option<&'a Entry> {
        let section = self.file.section(Some(section))?;
        keys.iter().find_map(|key| section.get(key))
    }

    /// The value of the first of `keys` in `section`, mapped to `field`;
    /// `None` (and "default used") when it is missing or can't be read.
    fn get<T>(
        &mut self,
        section: &str,
        keys: &[&str],
        field: &str,
        parse: fn(&str) -> Option<T>,
    ) -> Option<T> {
        let Some(entry) = self.entry(section, keys) else {
            self.report.default_used(field);
            return None;
        };
        let value = parse(entry.value());
        if value.is_some() {
            self.report.map(self.file, entry, field);
        } else {
            self.invalid(entry, field);
        }
        value
    }

    /// [`Self::get`], or the type's default (FerroSpot's for these fields).
    fn take<T: Default>(
        &mut self,
        section: &str,
        keys: &[&str],
        field: &str,
        parse: fn(&str) -> Option<T>,
    ) -> T {
        self.get(section, keys, field, parse).unwrap_or_default()
    }

    fn invalid(&mut self, entry: &Entry, field: &str) {
        self.report.ignore(self.file, entry, INVALID.0, INVALID.1);
        self.report.default_used(field);
    }

    /// Every still-unknown key of `section`, if the file has it.
    fn ignore(&mut self, section: &str, (code, reason): Reason) {
        if let Some(section) = self.file.section(Some(section)) {
            self.report.ignore_section(self.file, section, code, reason);
        }
    }
}

/// A G4KLX flag: a number, on only when it is 1 (`atoi(value) == 1`).
/// The gateways read theirs the same way.
pub(super) fn flag(value: &str) -> Option<bool> {
    value.parse::<i64>().ok().map(|n| n == 1)
}

fn num<T: FromStr>(value: &str) -> Option<T> {
    value.parse().ok()
}

#[allow(clippy::unnecessary_wraps)] // the shape every parser has
fn text(value: &str) -> Option<String> {
    Some(value.to_owned())
}

/// Empty is not set: `Some(None)`, a value read, but no value.
#[allow(clippy::unnecessary_wraps, clippy::option_option)]
fn optional(value: &str) -> Option<Option<String>> {
    Some((!value.is_empty()).then(|| value.to_owned()))
}

fn non_empty(value: &str) -> Option<String> {
    (!value.is_empty()).then(|| value.to_owned())
}

#[cfg(test)]
mod tests;
