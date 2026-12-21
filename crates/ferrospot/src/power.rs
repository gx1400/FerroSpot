//! Under-voltage on a Raspberry Pi (#443): System health's *Power* row.
//!
//! The kernel's `raspberrypi-hwmon` driver (hwmon `name` `rpi_volt`) asks the
//! firmware for its throttling flags every 2 s and exposes the "under-voltage
//! occurred" flag as `in0_lcrit_alarm`, a world-readable (0444) sysfs file.
//! The driver clears the flag in the firmware at every poll, so the file says
//! only whether the supply dipped in the last 2 s window. FerroSpot reads it
//! every [`POLL_INTERVAL`] (shorter than the window, so no window is missed)
//! and latches it: once seen, the row stays until FerroSpot restarts.
//!
//! `/sys` is mounted read-only in every unprivileged container (rootless
//! Podman, Docker) and `/sys/class/hwmon` isn't among the masked paths, so
//! this needs no device, capability or privilege (NFR-2). Elsewhere (not a
//! Pi, or a kernel without the driver) there is no such hwmon and the row is
//! absent. Each read is one small file; once seen, polling stops.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::watch;

use crate::feed::Feed;

#[cfg(test)]
mod tests;

/// Where the kernel lists its hardware monitors.
pub const HWMON_DIR: &str = "/sys/class/hwmon";
/// The `raspberrypi-hwmon` driver's hwmon name.
pub const RPI_HWMON: &str = "rpi_volt";
/// Its under-voltage flag.
pub const ALARM_FILE: &str = "in0_lcrit_alarm";
/// How often the flag is read: within the driver's 2 s window.
pub const POLL_INTERVAL: Duration = Duration::from_secs(1);
/// How often to look again for the hwmon while there is none (not a Pi, or
/// the driver's module still loading).
pub const DISCOVER_INTERVAL: Duration = Duration::from_secs(60);

/// What System health knows about the supply.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Power {
    /// No `rpi_volt` hwmon, or its file can't be read: no row.
    #[default]
    Unknown,
    /// Readable, and no under-voltage since FerroSpot started.
    Ok,
    /// Under-voltage seen since FerroSpot started (latched).
    Seen,
}

impl Power {
    /// The health object's `under_voltage` value; `None` leaves it out.
    pub const fn wire(self) -> Option<&'static str> {
        match self {
            Self::Unknown => None,
            Self::Ok => Some("ok"),
            Self::Seen => Some("seen"),
        }
    }

    /// The state after a reading (`None`: unreadable). [`Self::Seen`] stays.
    #[must_use]
    pub const fn after(self, reading: Option<bool>) -> Self {
        match (self, reading) {
            (Self::Seen, _) | (_, Some(true)) => Self::Seen,
            (_, Some(false)) => Self::Ok,
            (_, None) => Self::Unknown,
        }
    }
}

/// A source of the under-voltage flag: `None` when there is none or it
/// can't be read.
pub trait Alarm: Send {
    fn read(&mut self) -> Option<bool>;
}

/// The flag from sysfs under `root` (normally [`HWMON_DIR`]; a fixture
/// directory in tests). Remembers which `hwmonN` is the Pi's and looks again
/// after a failed read, since the numbers can change when modules reload.
#[derive(Debug)]
pub struct Hwmon {
    root: PathBuf,
    found: Option<PathBuf>,
}

impl Hwmon {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self {
            root: root.into(),
            found: None,
        }
    }
}

/// The `hwmonN` directory under `root` whose `name` is [`RPI_HWMON`].
pub fn find(root: &Path) -> Option<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::fs::read_dir(root)
        .ok()?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .collect();
    dirs.sort();
    dirs.into_iter()
        .find(|d| std::fs::read_to_string(d.join("name")).is_ok_and(|n| n.trim() == RPI_HWMON))
}

/// The flag in `dir`: `0` or `1`, anything else is unreadable.
pub fn read_alarm(dir: &Path) -> Option<bool> {
    match std::fs::read_to_string(dir.join(ALARM_FILE)).ok()?.trim() {
        "0" => Some(false),
        "1" => Some(true),
        _ => None,
    }
}

impl Alarm for Hwmon {
    fn read(&mut self) -> Option<bool> {
        if self.found.is_none() {
            self.found = find(&self.root);
        }
        let value = read_alarm(self.found.as_deref()?);
        if value.is_none() {
            self.found = None;
        }
        value
    }
}

/// Read `alarm` for as long as the server runs: every `every` while it
/// answers, every `rediscover` while it doesn't, and not at all once
/// under-voltage was seen. Each change goes to the stream's health.
pub async fn watch(
    mut alarm: impl Alarm,
    feed: Arc<Feed>,
    every: Duration,
    rediscover: Duration,
    mut shutdown: watch::Receiver<bool>,
) {
    let mut power = Power::Unknown;
    loop {
        let reading = alarm.read();
        power = power.after(reading);
        feed.hub().set_power(power);
        if power == Power::Seen {
            tracing::warn!("the Raspberry Pi reported under-voltage: check its supply");
            return;
        }
        let wait = if reading.is_some() { every } else { rediscover };
        tokio::select! {
            () = tokio::time::sleep(wait) => {}
            _ = shutdown.wait_for(|stop| *stop) => return,
        }
    }
}
