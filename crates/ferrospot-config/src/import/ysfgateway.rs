//! The legacy `ysfgateway` file of a Pi-Star or WPSD Classic backup (#495):
//! the start-up reflector and the gateway settings FerroSpot keeps, mapped
//! into the draft's `[ysf]`.
//!
//! `Startup`, `Options`, `InactivityTimeout` and `Revert` are read from
//! `[Network]`, where the G4KLX `YSFGateway` reads them, or, in the layout
//! before 2018, from `[YSF Network]`; a key in both is taken from
//! `[Network]`. `Suffix` and
//! `WiresXCommandPassthrough` are in `[General]`. Flags are on only at `1`,
//! as `YSFGateway` reads them. `Options` (DG-ID bookings) is imported only
//! as digits and `;`: the reader marks it secret, so nothing else is kept.
//!
//! Key names are the G4KLX `YSFGateway.ini` ones (clean room, AGENTS.md).

use super::dmrgateway::RENDERS_OWN;
use super::mmdvmhost::{Draft, flag};
use super::reader::{Entry, IniFile};
use super::report::Report;

/// The file's name in both backups.
pub const FILE: &str = "ysfgateway";

const INVALID: (&str, &str) = (
    "invalid_value",
    "not a value FerroSpot can read, so the default is used",
);
const SUPERSEDED: (&str, &str) = ("superseded", "the [Network] value is used");
const FCS_ON: (&str, &str) = ("fcs_always_on", "FerroSpot keeps FCS on (decision 31)");

/// Where the network keys are, current layout first.
const NETWORK: [&str; 2] = ["Network", "YSF Network"];

/// Sections whose other keys FerroSpot renders itself.
const OWN: [&str; 10] = [
    "General",
    "Info",
    "Log",
    "APRS",
    "GPSD",
    "MQTT",
    "Network",
    "YSF Network",
    "FCS Network",
    "Remote Commands",
];

/// Map `file`, the backup's `ysfgateway`, into `draft` (from the
/// `mmdvmhost` mapping, which set `ysf.enabled`), filling in `report`.
pub fn map(file: &IniFile, report: &mut Report, draft: &mut Draft) {
    let mut m = Map { file, report };
    let ysf = &mut draft.config.ysf;
    if let Some(startup) = m.get(&NETWORK, "Startup", "ysf.startup", |v| Some(non_empty(v))) {
        ysf.startup = startup;
    }
    if let Some(options) = m.get(&NETWORK, "Options", "ysf.options", dg_ids) {
        ysf.options = options;
    }
    let timeout = "ysf.inactivity_timeout_min";
    if let Some(min) = m.get(&NETWORK, "InactivityTimeout", timeout, |v| v.parse().ok()) {
        ysf.inactivity_timeout_min = min;
    }
    if let Some(revert) = m.get(&NETWORK, "Revert", "ysf.revert", flag) {
        ysf.revert = revert;
    }
    if let Some(suffix) = m.get(&["General"], "Suffix", "ysf.suffix", suffix) {
        ysf.suffix = suffix;
    }
    let wires_x = "ysf.wires_x_passthrough";
    if let Some(on) = m.get(&["General"], "WiresXCommandPassthrough", wires_x, flag) {
        ysf.wires_x_passthrough = on;
    }
    if let Some(enable) = m.entry("FCS Network", "Enable") {
        m.report.ignore(file, enable, FCS_ON.0, FCS_ON.1);
    }
    for section in OWN.iter().filter_map(|name| file.section(Some(name))) {
        m.report
            .ignore_section(file, section, RENDERS_OWN.0, RENDERS_OWN.1);
    }
}

/// The file being mapped and its report.
struct Map<'a> {
    file: &'a IniFile,
    report: &'a mut Report,
}

impl<'a> Map<'a> {
    fn entry(&self, section: &str, key: &str) -> Option<&'a Entry> {
        self.file.section(Some(section))?.get(key)
    }

    /// The value of `key` in the first of `sections` that has it, mapped
    /// to `field`; the same key in a later section is superseded. `None`
    /// (and "default used") when it is missing or can't be read.
    fn get<T>(
        &mut self,
        sections: &[&str],
        key: &str,
        field: &str,
        parse: fn(&str) -> Option<T>,
    ) -> Option<T> {
        let file = self.file;
        let mut found = sections
            .iter()
            .filter_map(|s| file.section(Some(s))?.get(key));
        let Some(entry) = found.next() else {
            self.report.default_used(field);
            return None;
        };
        for later in found {
            self.report
                .ignore(self.file, later, SUPERSEDED.0, SUPERSEDED.1);
        }
        let value = parse(entry.value());
        if value.is_some() {
            self.report.map(self.file, entry, field);
        } else {
            self.report.ignore(self.file, entry, INVALID.0, INVALID.1);
            self.report.default_used(field);
        }
        value
    }
}

/// `RPT` or `ND`, in any case (`YSFGateway` upper-cases it).
fn suffix(value: &str) -> Option<String> {
    let value = value.to_ascii_uppercase();
    matches!(value.as_str(), "RPT" | "ND").then_some(value)
}

/// DG-ID bookings: digits and `;` only (the length is the validation's);
/// empty is none.
#[allow(clippy::option_option)] // read, but no value
fn dg_ids(value: &str) -> Option<Option<String>> {
    let ok = value.bytes().all(|b| b.is_ascii_digit() || b == b';');
    ok.then(|| non_empty(value))
}

fn non_empty(value: &str) -> Option<String> {
    (!value.is_empty()).then(|| value.to_owned())
}

#[cfg(test)]
mod tests;
