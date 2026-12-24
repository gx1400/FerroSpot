//! RF D-Star headers MMDVM-Host ignores (#633), read from its log lines,
//! which are the only trace of them (`DStarControl.cpp`, at Message level):
//!
//! - `D-Star, received RF header for wrong repeater (%8.8s) from %8.8s`:
//!   RPT1 isn't this hotspot's callsign padded to 7 plus its module, byte
//!   for byte;
//! - `D-Star, non repeater RF header received from %8.8s`: the radio sent a
//!   plain DV (simplex) header, not a DR (repeater) one.
//!
//! The dashboard shows the newest one on the Now card, with what the radio
//! sent and what the hotspot needs. The callsign and RPT1 come from the
//! radio's own header, so they are public on air already (decision 53).

use serde::Serialize;

use super::{Snapshot, sanitize_str};

/// How long a repeat of the same header (same kind, callsign and RPT1)
/// only moves the time, quietly: at most one announcement per kind per
/// callsign in this window (#633 UI criteria line 15).
pub const REPEAT_WINDOW: std::time::Duration = std::time::Duration::from_secs(120);

const WRONG_PREFIX: &str = "D-Star, received RF header for wrong repeater (";
const WRONG_SEP: &str = ") from ";
const NOT_REPEATER_PREFIX: &str = "D-Star, non repeater RF header received from ";
/// The widest field MMDVM-Host prints (`%8.8s`); anything longer isn't one
/// of its lines.
const FIELD_MAX: usize = 8;

/// Why MMDVM-Host ignored the header.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum IgnoredKind {
    /// RPT1 doesn't match this hotspot.
    WrongRepeater,
    /// A plain DV (simplex) header.
    NotRepeater,
}

/// A header MMDVM-Host ignored, as its log line names it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Header {
    pub kind: IgnoredKind,
    /// The radio's callsign (MY), trimmed.
    pub call: String,
    /// RPT1 exactly as received, spaces kept (wrong repeater only).
    pub rpt1: Option<String>,
}

/// The newest ignored header, for the dashboard's notice.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DstarIgnored {
    pub kind: IgnoredKind,
    pub call: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rpt1: Option<String>,
    /// When the newest such header came (RFC 3339).
    pub at: String,
}

impl DstarIgnored {
    /// Whether `header` is a repeat of this one: same kind, callsign and
    /// sent value.
    pub fn same(&self, header: &Header) -> bool {
        self.kind == header.kind && self.call == header.call && self.rpt1 == header.rpt1
    }
}

/// A callsign field: trimmed, printable ASCII, 1 to 8 characters.
fn call(field: &str) -> Option<String> {
    let call = field.trim_end();
    let ok = !call.is_empty()
        && field.len() <= FIELD_MAX
        && call.bytes().all(|b| b.is_ascii_graphic() || b == b' ');
    ok.then(|| call.to_owned())
}

fn read(msg: &str) -> Option<Header> {
    if let Some(rest) = msg.strip_prefix(NOT_REPEATER_PREFIX) {
        return Some(Header {
            kind: IgnoredKind::NotRepeater,
            call: call(rest)?,
            rpt1: None,
        });
    }
    let rest = msg.strip_prefix(WRONG_PREFIX)?;
    // Split at the last `) from `: a MY holding `) from ` leaves an RPT1
    // longer than 8, so the line is dropped below, not misread.
    let (rpt1, from) = rest.rsplit_once(WRONG_SEP)?;
    if rpt1.is_empty()
        || rpt1.len() > FIELD_MAX
        || !rpt1.bytes().all(|b| (b' '..=b'~').contains(&b))
    {
        return None;
    }
    Some(Header {
        kind: IgnoredKind::WrongRepeater,
        call: call(from)?,
        rpt1: Some(sanitize_str(rpt1)),
    })
}

/// Read one `mmdvm-host/log` payload (`M: 2026-12-22 18:36:55.123 text`):
/// the header and when MMDVM-Host logged it (UTC, as RFC 3339).
pub fn parse(service: &str, payload: &[u8]) -> Option<(Header, String)> {
    if service != "mmdvm-host" {
        return None;
    }
    let text = std::str::from_utf8(payload).ok()?;
    let rest = text.strip_prefix(|c: char| c.is_ascii_uppercase())?;
    let stamped = rest.strip_prefix(": ")?;
    let msg = crate::stream::log::strip_timestamp(stamped);
    // No time, no notice: G4KLX's prefix always has one.
    let stamp = stamped.get(..stamped.len() - msg.len())?.trim_end();
    let (day, time) = stamp.split_once(' ')?;
    let header = read(msg.trim_end_matches(['\r', '\n']))?;
    Some((header, format!("{day}T{time}Z")))
}

impl Snapshot {
    /// Show `header` as the D-Star notice, at `at`. Nothing while D-Star is
    /// off (#633 line 16). Returns whether anything changed.
    pub(crate) fn dstar_ignore(&mut self, header: Header, at: &str) -> bool {
        if !self.modes.get("D-Star").is_some_and(|m| m.enabled) {
            return false;
        }
        let next = DstarIgnored {
            kind: header.kind,
            call: header.call,
            rpt1: header.rpt1,
            at: sanitize_str(at),
        };
        let changed = self.dstar_ignored.as_ref() != Some(&next);
        self.dstar_ignored = Some(next);
        changed
    }

    /// A D-Star call from `call` (MYCALL as sent, `/` and all) got through
    /// on RF: its notice goes. Both sides are trimmed the same way.
    pub(crate) fn dstar_accepted(&mut self, call: &str) -> bool {
        let from = call.trim();
        if self
            .dstar_ignored
            .as_ref()
            .is_some_and(|d| d.call.trim().eq_ignore_ascii_case(from))
        {
            self.dstar_ignored = None;
            return true;
        }
        false
    }
}

#[cfg(test)]
mod tests;
