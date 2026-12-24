//! The modem probe (#127 part A): what answers on a serial port, for the
//! guided first-run setup.
//!
//! [`probe`] opens a port, asks the modem for its version at each of
//! [`SPEEDS`], and says at which speed it replied, its protocol version and
//! its description, or that nothing answered ([`Outcome`]). It sends the
//! version request and nothing else: no mode, configuration, calibration or
//! transmit frame.
//!
//! The protocol facts (a frame is `0xE0`, a length that counts the whole
//! frame, a type, then the payload; type `0x00` asks for the version, and
//! the reply's layout for protocols 1 and 2) are from the MMDVM firmware's
//! protocol as the pinned `upstream/MMDVMHost` uses it. The parser is our
//! own; no upstream code is copied (AGENTS.md, clean room).
//!
//! [`run`] probes a port only when it is on the allowlist ([`ports`]) and
//! the station doesn't use it ([`busy`]), holding the serial lock that
//! applies take too (decision 93).

use std::fmt;
use std::io;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;
use tokio::sync::OwnedMutexGuard;

pub mod busy;
pub mod http;
pub mod ports;
pub mod serial;

#[cfg(test)]
mod tests;

/// First byte of every frame.
const START: u8 = 0xE0;

/// Frame type of the version request and its reply.
const GET_VERSION: u8 = 0x00;

/// The version request: start, length 3, type. The only bytes a probe sends.
const VERSION_REQUEST: [u8; 3] = [START, 3, GET_VERSION];

/// Longest frame: a length byte of zero means a second byte follows that
/// holds the length minus 255.
const MAX_FRAME: usize = 255 + 255;

/// Most bytes read at one speed: one longest frame, and as much noise
/// before it. A speed that sends more without a frame has no answer.
const READ_CAP: usize = 2 * MAX_FRAME;

/// Bytes of a protocol 2 reply before the description: capabilities, CPU
/// type and the chip's unique ID.
const V2_HEADER: usize = 19;

/// Longest description kept, in characters.
const MAX_DESCRIPTION: usize = 255;

/// The speeds tried, in order: the usual 115200 first, then the speeds
/// other boards ship with.
///
/// **Never 1200 baud**, here or later: opening and closing an Arduino Due's
/// programming port at 1200 baud is the "1200 bps touch" that erases its
/// flash, and a Due is an MMDVM board. A test keeps it out.
pub const SPEEDS: [u32; 5] = [115_200, 460_800, 230_400, 57_600, 38_400];

/// The longest a whole probe may take, from opening the port to closing it.
pub const PROBE_CAP: Duration = Duration::from_secs(10);

/// How long each step of a probe may take.
#[derive(Debug, Clone, Copy)]
pub struct Timing {
    /// Wait after opening the port. Some boards restart when the port opens
    /// (a USB adapter's DTR wired to the reset pin) and their bootloader
    /// runs before the firmware answers; MMDVM-Host waits 2 s after opening
    /// for the same reason.
    pub settle: Duration,
    /// Wait for a reply at each speed.
    pub reply_wait: Duration,
    /// The whole probe, from opening the port; speeds not reached by then
    /// are not tried.
    pub limit: Duration,
}

impl Default for Timing {
    /// 2 s to settle and 1 s at each of the five speeds is 7 s, inside the
    /// 8 s limit, which leaves room under [`PROBE_CAP`] for the last send
    /// and the close.
    fn default() -> Self {
        Self {
            settle: Duration::from_secs(2),
            reply_wait: Duration::from_secs(1),
            limit: PROBE_CAP.saturating_sub(Duration::from_secs(2)),
        }
    }
}

/// An open serial port, as the probe uses it.
pub trait Port {
    /// Switch to `speed` and drop whatever was received before.
    fn set_speed(&mut self, speed: u32) -> io::Result<()>;
    /// Send all of `bytes`.
    fn send(&mut self, bytes: &[u8]) -> io::Result<()>;
    /// Read what arrives within `wait` into `buf`; `0` when nothing did.
    fn receive(&mut self, buf: &mut [u8], wait: Duration) -> io::Result<usize>;
}

/// Opens a port for the probe: the real serial port on a hotspot, a fake in
/// tests.
pub trait Opener: Send + Sync + fmt::Debug {
    fn open(&self, path: &Path) -> Result<Box<dyn Port>, Unavailable>;
}

/// Why a port couldn't be probed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Unavailable {
    /// Not allowed to open it (the container lacks the device or its group).
    Permission,
    /// The device has gone (unplugged).
    Missing,
    /// It isn't a serial port.
    NotSerial,
    /// Another program has it open exclusively.
    InUse,
    /// Reading or writing failed.
    Io,
}

impl Unavailable {
    fn message(self) -> &'static str {
        match self {
            Self::Permission => {
                "FerroSpot isn't allowed to open this port. Check that the device is passed to the container, then try again."
            }
            Self::Missing => {
                "This port has gone away. Check the cable, then choose the port again."
            }
            Self::NotSerial => "This isn't a serial port. Choose another port.",
            Self::InUse => {
                "Another program is using this port. Choose another port, or stop that program first."
            }
            Self::Io => {
                "The port stopped working during the test. Check the cable, then try again."
            }
        }
    }
}

/// The outcome for the payload of a version reply at `speed`, or `None`
/// when it is too short to be one (also our own request, read back from a
/// port that echoes).
fn reply(speed: u32, payload: &[u8]) -> Option<Outcome> {
    let (&protocol, rest) = payload.split_first()?;
    let text = match protocol {
        1 => rest,
        2 => rest.get(V2_HEADER..)?,
        _ => {
            return Some(Outcome::UnknownProtocol {
                speed,
                protocol,
                message: UNKNOWN_PROTOCOL,
            });
        }
    };
    Some(Outcome::Found {
        speed,
        protocol,
        description: description(text),
    })
}

/// The description as text: up to the first NUL (protocol 1 firmware may
/// send its chip ID after one), without control characters, trimmed and
/// bounded.
fn description(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    String::from_utf8_lossy(&bytes[..end])
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_DESCRIPTION)
        .collect::<String>()
        .trim()
        .to_owned()
}

/// One received frame.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Frame {
    kind: u8,
    payload: Vec<u8>,
}

/// Take the first complete frame from `buf`. Bytes before a start byte, and
/// a start byte whose length can't be a frame's, are dropped, so noise at a
/// wrong speed can't hold a frame back. `None` until a frame is complete.
fn take_frame(buf: &mut Vec<u8>) -> Option<Frame> {
    loop {
        let Some(start) = buf.iter().position(|&b| b == START) else {
            buf.clear();
            return None;
        };
        buf.drain(..start);
        let (header, length) = match (buf.get(1).copied(), buf.get(2).copied()) {
            (Some(0), Some(extra)) => (4, 255 + usize::from(extra)),
            (Some(0) | None, _) => return None,
            (Some(n), _) => (3, usize::from(n)),
        };
        if length < header {
            buf.remove(0);
            continue;
        }
        if buf.len() < length {
            return None;
        }
        let frame = Frame {
            kind: buf[header - 1],
            payload: buf[header..length].to_vec(),
        };
        buf.drain(..length);
        return Some(frame);
    }
}

/// Ask once at `speed`, then read at most one frame, at most [`READ_CAP`]
/// bytes and for at most `wait`. Our own request read back (a port that
/// echoes) is skipped; the first other whole frame decides: a version
/// reply, or no answer at this speed.
fn ask(port: &mut dyn Port, speed: u32, wait: Duration) -> io::Result<Option<Outcome>> {
    port.send(&VERSION_REQUEST)?;
    let until = Instant::now() + wait;
    let mut pending = Vec::with_capacity(READ_CAP);
    let mut chunk = [0; 256];
    let mut read = 0;
    while read < READ_CAP {
        let room = chunk.len().min(READ_CAP - read);
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            break;
        }
        let n = port.receive(&mut chunk[..room], left)?;
        if n == 0 {
            break;
        }
        read += n;
        pending.extend_from_slice(&chunk[..n]);
        while let Some(frame) = take_frame(&mut pending) {
            if frame.kind != GET_VERSION {
                return Ok(None);
            }
            // `None` is a frame too short to be a reply, such as our own
            // request read back: the reply may follow it.
            if let Some(outcome) = reply(speed, &frame.payload) {
                return Ok(Some(outcome));
            }
        }
    }
    Ok(None)
}

/// Try each of [`SPEEDS`] until the modem answers or `deadline` passes. A
/// speed the port can't be set to is skipped.
fn try_speeds(port: &mut dyn Port, reply_wait: Duration, deadline: Instant) -> io::Result<Outcome> {
    let mut tried = Vec::with_capacity(SPEEDS.len());
    for speed in SPEEDS {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            break;
        }
        if let Err(error) = port.set_speed(speed) {
            tracing::debug!(speed, %error, "speed not available on this port");
            continue;
        }
        tried.push(speed);
        if let Some(outcome) = ask(port, speed, reply_wait.min(left))? {
            return Ok(outcome);
        }
    }
    Ok(Outcome::NoAnswer {
        tried,
        message: NO_ANSWER,
    })
}

/// The probe's answer for one port.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum Outcome {
    /// The modem answered.
    Found {
        speed: u32,
        protocol: u8,
        description: String,
    },
    /// Something answered with a protocol version MMDVM-Host doesn't speak.
    UnknownProtocol {
        speed: u32,
        protocol: u8,
        message: &'static str,
    },
    /// Nothing answered at the speeds in `tried`.
    NoAnswer {
        tried: Vec<u32>,
        message: &'static str,
    },
    /// The port couldn't be opened or stopped working.
    Unavailable {
        reason: Unavailable,
        message: &'static str,
    },
}

const NO_ANSWER: &str = "The modem didn't answer at any of the usual speeds. Check that it is seated on the pins or plugged in, then try again.";
const UNKNOWN_PROTOCOL: &str = "The modem answered, but with a protocol version FerroSpot doesn't know. Update the modem's firmware, then try again.";

impl Outcome {
    #[must_use]
    pub fn unavailable(reason: Unavailable) -> Self {
        Self::Unavailable {
            reason,
            message: reason.message(),
        }
    }
}

/// The probe's one log line: the port, the speed and the result, never the
/// bytes the modem sent (nor its description).
fn log_line(port: &Path, outcome: &Outcome) -> String {
    let result = match outcome {
        Outcome::Found {
            speed, protocol, ..
        } => format!("protocol {protocol} at {speed} baud"),
        Outcome::UnknownProtocol {
            speed, protocol, ..
        } => {
            format!("unknown protocol {protocol} at {speed} baud")
        }
        Outcome::NoAnswer { tried, .. } => format!("no answer at {tried:?} baud"),
        Outcome::Unavailable { reason, .. } => format!("unavailable ({reason:?})"),
    };
    format!("modem probe on {}: {result}", port.display())
}

/// Open `path` with `opener` and find the speed and version of the modem
/// on it, within `timing.limit`. Blocks: run it off the async runtime.
pub fn probe(opener: &dyn Opener, path: &Path, timing: &Timing) -> Outcome {
    let outcome = probe_port(opener, path, timing);
    tracing::info!("{}", log_line(path, &outcome));
    outcome
}

fn probe_port(opener: &dyn Opener, path: &Path, timing: &Timing) -> Outcome {
    let deadline = Instant::now() + timing.limit;
    let mut port = match opener.open(path) {
        Ok(port) => port,
        Err(reason) => return Outcome::unavailable(reason),
    };
    std::thread::sleep(timing.settle.min(timing.limit));
    try_speeds(port.as_mut(), timing.reply_wait, deadline).unwrap_or_else(|error| {
        tracing::debug!(%error, "modem probe: the port failed");
        Outcome::unavailable(Unavailable::Io)
    })
}

/// Why a probe wasn't started.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// Not a port [`ports::Devices`] lists.
    UnknownPort,
    /// MMDVM-Host may hold it.
    InUse,
    /// The config gives it to the screen or the GPS.
    Assigned,
    /// MMDVM-Host may hold a port, but the rendered settings don't say
    /// which: every port is refused.
    ModemPortUnknown,
    /// The config file can't be read or isn't TOML, so the ports it gives
    /// away are unknown: every port is refused.
    ConfigUnreadable,
}

impl Refusal {
    /// The `code` of the refusal's reply, and a port's `reason` in the
    /// list.
    #[must_use]
    pub fn code(self) -> &'static str {
        match self {
            Self::UnknownPort => "unknown_port",
            Self::InUse => "in_use",
            Self::Assigned => "assigned",
            Self::ModemPortUnknown => "modem_port_unknown",
            Self::ConfigUnreadable => "config_unreadable",
        }
    }
}

/// The probe's parts in the app state: where the ports are, how they are
/// opened, and the timing.
#[derive(Debug, Clone)]
pub struct Prober {
    pub devices: ports::Devices,
    pub opener: Arc<dyn Opener>,
    pub timing: Timing,
}

impl Default for Prober {
    fn default() -> Self {
        Self {
            devices: ports::Devices::new("/dev"),
            opener: Arc::new(serial::Serial),
            timing: Timing::default(),
        }
    }
}

/// Check `port` against the allowlist and the busy rule, then probe it.
/// `serial` is the station's serial lock (`State::serial_lock`), held until
/// the port is closed: an apply waits for it before it renders and
/// restarts, so MMDVM-Host can't start on the port halfway through. Blocks.
pub fn run(
    prober: &Prober,
    station: &busy::Station,
    port: &str,
    serial: OwnedMutexGuard<()>,
) -> Result<Outcome, Refusal> {
    let device = prober.devices.get(port).ok_or(Refusal::UnknownPort)?;
    station.taken().check(&device.target)?;
    let outcome = probe(prober.opener.as_ref(), &device.target, &prober.timing);
    drop(serial);
    Ok(outcome)
}
