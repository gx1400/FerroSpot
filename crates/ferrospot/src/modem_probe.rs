//! The modem probe (#127 part A): which serial ports the hotspot has, and
//! what answers on one of them, for the guided first-run setup.
//!
//! - `GET /api/v1/modem/ports`: the serial devices that exist, from a fixed
//!   allowlist of names ([`ports`]), never a path from the request.
//! - `POST /api/v1/modem/probe` with `{"port": "/dev/ttyACM0"}`: opens that
//!   port and asks the modem for its version at each of [`SPEEDS`], and
//!   answers with the speed it replied at, its protocol version and its
//!   description, or that nothing answered ([`Outcome`]).
//!
//! Both need a session ([`crate::auth::policy::ROUTES`]). A port the running
//! station holds is never opened (`409`), and one probe runs at a time.
//!
//! The protocol facts (a frame is `0xE0`, a length that counts the whole
//! frame, a type, then the payload; type `0x00` asks for the version, and
//! the reply's layout for protocols 1 and 2) are from the MMDVM firmware's
//! protocol as the pinned `upstream/MMDVMHost` uses it. The parser is our
//! own; no upstream code is copied (AGENTS.md, clean room).

use std::fmt;
use std::io;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;

pub mod http;
pub mod ports;
pub mod serial;

#[cfg(test)]
mod tests;

/// First byte of every frame.
const START: u8 = 0xE0;

/// Frame type of the version request and its reply.
const GET_VERSION: u8 = 0x00;

/// The version request: start, length 3, type.
const VERSION_REQUEST: [u8; 3] = [START, 3, GET_VERSION];

/// Longest frame: a length byte of zero means a second byte follows that
/// holds the length minus 255.
const MAX_FRAME: usize = 255 + 255;

/// Bytes of a protocol 2 reply before the description: capabilities (2),
/// CPU type (1) and the chip's unique ID (16).
const V2_HEADER: usize = 19;

/// Longest description kept, in characters.
const MAX_DESCRIPTION: usize = 255;

/// The speeds tried, in order: the usual 115200 first, then the speeds
/// other boards ship with.
pub const SPEEDS: [u32; 5] = [115_200, 460_800, 230_400, 57_600, 38_400];

/// How long each step of a probe may take.
#[derive(Debug, Clone, Copy)]
pub struct Timing {
    /// Wait after opening the port: some boards restart when it opens and
    /// answer about two seconds later (MMDVM-Host waits as long).
    pub settle: Duration,
    /// Wait for a reply at each speed.
    pub reply_wait: Duration,
    /// The whole probe, from opening the port; speeds not reached by then
    /// are not tried.
    pub limit: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            settle: Duration::from_secs(2),
            reply_wait: Duration::from_millis(300),
            limit: Duration::from_secs(4),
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

/// Opens a port for the probe. [`serial::Serial`] on a hotspot; a fake in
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

/// The modem's CPU, from a protocol 2 reply: each an ARM chip.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Cpu {
    Atmel,
    Nxp,
    StMicro,
}

impl Cpu {
    fn from_byte(b: u8) -> Option<Self> {
        match b {
            0 => Some(Self::Atmel),
            1 => Some(Self::Nxp),
            2 => Some(Self::StMicro),
            _ => None,
        }
    }
}

/// What a version reply says.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reply {
    /// Protocol 1 or 2, which MMDVM-Host speaks.
    Version {
        protocol: u8,
        description: String,
        cpu: Option<Cpu>,
    },
    /// A protocol MMDVM-Host doesn't speak.
    UnknownProtocol(u8),
}

/// The payload of a version reply, or `None` when it is too short to be one
/// (also our own request, read back from a port that echoes).
#[must_use]
pub fn parse_version(payload: &[u8]) -> Option<Reply> {
    let (&protocol, rest) = payload.split_first()?;
    match protocol {
        1 => Some(Reply::Version {
            protocol,
            description: description(rest),
            cpu: None,
        }),
        2 => {
            let text = rest.get(V2_HEADER..)?;
            Some(Reply::Version {
                protocol,
                description: description(text),
                cpu: Cpu::from_byte(rest[2]),
            })
        }
        other => Some(Reply::UnknownProtocol(other)),
    }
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

/// Ask once and wait up to `wait` for a version reply. Other frames, and
/// version frames too short to be a reply, are skipped.
fn ask(port: &mut dyn Port, wait: Duration) -> io::Result<Option<Reply>> {
    port.send(&VERSION_REQUEST)?;
    let until = Instant::now() + wait;
    let mut pending = Vec::with_capacity(MAX_FRAME);
    let mut chunk = [0; 256];
    loop {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Ok(None);
        }
        let n = port.receive(&mut chunk, left)?;
        if n == 0 {
            return Ok(None);
        }
        pending.extend_from_slice(&chunk[..n]);
        while let Some(frame) = take_frame(&mut pending) {
            if frame.kind == GET_VERSION
                && let Some(reply) = parse_version(&frame.payload)
            {
                return Ok(Some(reply));
            }
        }
    }
}

/// What the speeds found.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Answer {
    Replied { speed: u32, reply: Reply },
    Silent { tried: Vec<u32> },
}

/// Try each of [`SPEEDS`] until the modem answers or `deadline` passes. A
/// speed the port can't be set to is skipped.
fn try_speeds(port: &mut dyn Port, reply_wait: Duration, deadline: Instant) -> io::Result<Answer> {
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
        if let Some(reply) = ask(port, reply_wait.min(left))? {
            return Ok(Answer::Replied { speed, reply });
        }
    }
    Ok(Answer::Silent { tried })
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
        #[serde(skip_serializing_if = "Option::is_none")]
        cpu: Option<Cpu>,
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

/// Open `path` with `opener` and find the speed and version of the modem
/// on it, within `timing.limit`. Blocks: run it off the async runtime.
pub fn probe(opener: &dyn Opener, path: &Path, timing: &Timing) -> Outcome {
    let deadline = Instant::now() + timing.limit;
    let mut port = match opener.open(path) {
        Ok(port) => port,
        Err(reason) => return Outcome::unavailable(reason),
    };
    std::thread::sleep(timing.settle.min(timing.limit));
    match try_speeds(port.as_mut(), timing.reply_wait, deadline) {
        Ok(Answer::Replied {
            speed,
            reply:
                Reply::Version {
                    protocol,
                    description,
                    cpu,
                },
        }) => Outcome::Found {
            speed,
            protocol,
            description,
            cpu,
        },
        Ok(Answer::Replied {
            speed,
            reply: Reply::UnknownProtocol(protocol),
        }) => Outcome::UnknownProtocol {
            speed,
            protocol,
            message: UNKNOWN_PROTOCOL,
        },
        Ok(Answer::Silent { tried }) => Outcome::NoAnswer {
            tried,
            message: NO_ANSWER,
        },
        Err(error) => {
            tracing::warn!(port = %path.display(), %error, "modem probe failed");
            Outcome::unavailable(Unavailable::Io)
        }
    }
}

/// The probe's parts in the app state: where the ports are, how they are
/// opened, the timing, and the lock that lets one probe run at a time.
#[derive(Debug, Clone)]
pub struct Prober {
    pub devices: ports::Devices,
    pub opener: Arc<dyn Opener>,
    pub timing: Timing,
    pub running: Arc<tokio::sync::Mutex<()>>,
}

impl Default for Prober {
    fn default() -> Self {
        Self {
            devices: ports::Devices::new("/dev"),
            opener: Arc::new(serial::Serial),
            timing: Timing::default(),
            running: Arc::default(),
        }
    }
}
