//! Positions that stations send (#176), read from the log
//! lines of the pinned upstreams, which have no JSON message for them:
//!
//! - MMDVM-Host logs a DMR call's embedded GPS (`DMRSlot.cpp`,
//!   `logGPSPosition`) as `GPS position [<lat>,<lon>] (Position error …)` at
//!   Message level, right after the Debug line `DMR Slot <n>, Embedded GPS
//!   Info` that names the slot (with `DumpTAData` on, its default). The
//!   position goes to the call on air on that slot.
//! - YSFGateway logs a Yaesu radio's GPS (`YSFGateway/GPS.cpp`, only with its
//!   APRS feature on) as `GPS Position from <callsign, 10 characters> of
//!   radio=<model> lat=<lat> long=<lon>`. It goes to the YSF call on air
//!   from that callsign.
//!
//! No position, no pin: a call without one never gets one from a callsign
//! or ID lookup. Each line is checked by a fixed prefix before anything else
//! is parsed, so the cost per log line is a few byte compares. Coordinates
//! are never logged.

use serde::Serialize;

use super::{Call, Snapshot};

/// A position a station sent, in degrees (WGS 84).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Position {
    pub lat: f64,
    pub lon: f64,
}

impl Position {
    /// A position, if it is one: finite, latitude within ±90°, longitude
    /// within ±180°, and not exactly 0, 0 (what a radio without a fix
    /// sends, and FerroSpot's own "not set" for `[station]`).
    pub fn new(lat: f64, lon: f64) -> Option<Self> {
        let ok = lat.is_finite()
            && lon.is_finite()
            && lat.abs() <= 90.0
            && lon.abs() <= 180.0
            && (lat != 0.0 || lon != 0.0);
        ok.then_some(Self { lat, lon })
    }
}

/// What a log line says about a position.
#[derive(Debug, Clone, PartialEq)]
pub enum Line {
    /// MMDVM-Host is about to log the GPS of this DMR slot's call.
    DmrSlot(u8),
    /// MMDVM-Host's DMR GPS position.
    Dmr(Position),
    /// YSFGateway's position from a callsign.
    Ysf(String, Position),
}

/// MMDVM-Host's DMR position: `[<lat>,<lon>] (Position error …)` after
/// the prefix.
const DMR_PREFIX: &str = "GPS position [";
const DMR_SLOT_PREFIX: &str = "DMR Slot ";
const DMR_SLOT_SUFFIX: &str = ", Embedded GPS Info";
/// YSFGateway's: `%10.10s of radio=%s lat=%f long=%f` after the prefix.
const YSF_PREFIX: &str = "GPS Position from ";
/// The callsign field's width (`%10.10s`).
const YSF_CALLSIGN_LEN: usize = 10;

fn coord(text: &str) -> Option<f64> {
    text.trim().parse().ok()
}

fn dmr(msg: &str) -> Option<Line> {
    if let Some(rest) = msg.strip_prefix(DMR_PREFIX) {
        let (pair, tail) = rest.split_once(']')?;
        if !tail.starts_with(" (Position error ") {
            return None;
        }
        let (lat, lon) = pair.split_once(',')?;
        return Position::new(coord(lat)?, coord(lon)?).map(Line::Dmr);
    }
    let slot = msg
        .strip_prefix(DMR_SLOT_PREFIX)?
        .strip_suffix(DMR_SLOT_SUFFIX)?;
    match slot {
        "1" => Some(Line::DmrSlot(1)),
        "2" => Some(Line::DmrSlot(2)),
        _ => None,
    }
}

fn ysf(msg: &str) -> Option<Line> {
    let rest = msg.strip_prefix(YSF_PREFIX)?;
    let callsign = rest.get(..YSF_CALLSIGN_LEN)?;
    let rest = rest[YSF_CALLSIGN_LEN..].strip_prefix(" of radio=")?;
    let (head, lon) = rest.rsplit_once(" long=")?;
    let (_, lat) = head.rsplit_once(" lat=")?;
    let callsign = callsign.trim();
    if callsign.is_empty() || !callsign.bytes().all(|b| b.is_ascii_graphic()) {
        return None;
    }
    let at = Position::new(coord(lat)?, coord(lon)?)?;
    Some(Line::Ysf(callsign.to_owned(), at))
}

/// Read one `<service>/log` payload (`M: 2026-12-19 16:40:00.123 text`).
pub fn parse(service: &str, payload: &[u8]) -> Option<Line> {
    let read: fn(&str) -> Option<Line> = match service {
        "mmdvm-host" => dmr,
        "ysf-gateway" => ysf,
        _ => return None,
    };
    let text = std::str::from_utf8(payload).ok()?;
    let rest = text.strip_prefix(|c: char| c.is_ascii_uppercase())?;
    let msg = crate::stream::log::strip_timestamp(rest.strip_prefix(": ")?);
    read(msg)
}

fn set(call: &mut Call, at: Position) -> bool {
    let changed = call.position != Some(at);
    call.position = Some(at);
    changed
}

impl Snapshot {
    /// Give a DMR position to the call on air on `slot`. Without a slot
    /// (MMDVM-Host's Debug lines not published), only to the one DMR call
    /// on air, never a guess between two. Returns whether a call changed.
    pub(crate) fn dmr_position(&mut self, slot: Option<u8>, at: Position) -> bool {
        let mut on_air = self
            .last_heard
            .iter_mut()
            .filter(|c| c.mode == "DMR" && c.state == "start");
        let call = match slot {
            Some(slot) => on_air.find(|c| c.slot == Some(slot)),
            None => on_air.next().filter(|_| on_air.next().is_none()),
        };
        call.is_some_and(|c| set(c, at))
    }

    /// Give a YSF position to the YSF call on air from `callsign`. Returns
    /// whether a call changed.
    pub(crate) fn ysf_position(&mut self, callsign: &str, at: Position) -> bool {
        self.last_heard
            .iter_mut()
            .find(|c| {
                c.mode == "YSF" && c.state == "start" && c.from.eq_ignore_ascii_case(callsign)
            })
            .is_some_and(|c| set(c, at))
    }
}

#[cfg(test)]
mod tests;
