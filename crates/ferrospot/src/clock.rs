//! Whether the host's clock is synchronised (#442): System health's *Clock*
//! row, without GPS.
//!
//! The kernel keeps the NTP state for whichever client the host runs
//! (systemd-timesyncd, chrony, ntpd). `adjtimex()` with `modes = 0` only
//! reads it: no capability is needed, Docker's and Podman's default seccomp
//! profiles allow the call, and a time namespace doesn't cover the realtime
//! clock, so the container reads the host's state (NFR-2). Nothing is
//! mounted and no process is spawned (NFR-1).
//!
//! The rule is systemd `timedated`'s, the one behind `timedatectl`'s *System
//! clock synchronized*: the clock is synchronised while the kernel's
//! `maxerror` is under 16 s. The `STA_UNSYNC` flag isn't used: timesyncd
//! leaves it set when the RTC runs in local time, and chrony clears it only
//! with `rtcsync`. `maxerror` starts at 16 s after a boot, an NTP client
//! lowers it, and it grows 500 µs each second once nothing disciplines the
//! clock, so the row comes back by itself about 9 hours after the client
//! stops.
//!
//! [`kernel_max_error_us`] is the workspace's one `unsafe` function
//! (decision 128): no crate in the tree offers a safe `adjtimex`.

use std::sync::Arc;
use std::time::Duration;

use tokio::sync::watch;

use crate::feed::Feed;

#[cfg(test)]
mod tests;

/// How often the kernel is asked. The answer changes over minutes.
pub const POLL_INTERVAL: Duration = Duration::from_secs(30);
/// The kernel's `maxerror`, in microseconds, from which the clock counts as
/// not synchronised: 16 s, the kernel's `NTP_PHASE_LIMIT`.
pub const UNSYNCED_FROM_US: i64 = 16_000_000;

/// What System health knows about the clock.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Clock {
    /// The kernel can't be asked (not Linux, or the call is refused): no row.
    #[default]
    Unknown,
    Synced,
    Unsynced,
}

impl Clock {
    /// The health object's `clock_synced` value; `None` leaves it out.
    pub const fn wire(self) -> Option<bool> {
        match self {
            Self::Unknown => None,
            Self::Synced => Some(true),
            Self::Unsynced => Some(false),
        }
    }

    /// The state for a `maxerror` reading in microseconds (`None`:
    /// unreadable). A negative value isn't one the kernel gives, so it is
    /// unknown, never a guess.
    pub const fn of(max_error_us: Option<i64>) -> Self {
        match max_error_us {
            Some(e) if e >= UNSYNCED_FROM_US => Self::Unsynced,
            Some(e) if e >= 0 => Self::Synced,
            _ => Self::Unknown,
        }
    }
}

/// A source of the kernel's `maxerror`, in microseconds: `None` when it
/// can't be read.
pub trait Source: Send {
    fn max_error_us(&mut self) -> Option<i64>;
}

/// The running kernel.
#[derive(Clone, Copy, Debug, Default)]
pub struct Kernel;

impl Source for Kernel {
    fn max_error_us(&mut self) -> Option<i64> {
        kernel_max_error_us()
    }
}

/// The kernel's `maxerror` from a read-only `adjtimex()`; `None` when the
/// call fails (a seccomp profile that refuses it).
///
/// The only `unsafe` in the workspace (decision 128). Keep it to this one
/// call: anything more needs its own decision.
#[cfg(target_os = "linux")]
#[allow(unsafe_code)]
fn kernel_max_error_us() -> Option<i64> {
    // SAFETY: `timex` is a C struct of integers (and padding), so all-zero
    // bytes are a valid value. `adjtimex` gets a pointer to that local,
    // valid and exclusive for the whole call, and writes nothing else. With
    // `modes == 0` (zeroed) the kernel changes no clock state: it only
    // fills the struct in.
    let (rc, timex) = unsafe {
        let mut timex: libc::timex = std::mem::zeroed();
        let rc = libc::adjtimex(&raw mut timex);
        (rc, timex)
    };
    // -1 is an error; the clock states (TIME_OK … TIME_ERROR) are 0 and up.
    (rc >= 0).then(|| micros(timex.maxerror))
}

/// Not Linux: no such call, so no row.
#[cfg(not(target_os = "linux"))]
fn kernel_max_error_us() -> Option<i64> {
    None
}

/// `c_long` is 32 or 64 bits by target; either way it fits.
#[cfg(target_os = "linux")]
fn micros(v: impl Into<i64>) -> i64 {
    v.into()
}

/// Start watching the running kernel's clock state for the server.
pub fn start(state: &crate::app::State) {
    tokio::spawn(watch(
        Kernel,
        Arc::clone(&state.feed),
        POLL_INTERVAL,
        state.shutdown.clone(),
    ));
}

/// Ask `source` every `every` for as long as the server runs. Each change
/// goes to the stream's health, and to the log.
pub async fn watch(
    mut source: impl Source,
    feed: Arc<Feed>,
    every: Duration,
    mut shutdown: watch::Receiver<bool>,
) {
    let mut last = Clock::Unknown;
    loop {
        let clock = Clock::of(source.max_error_us());
        if clock != last {
            let msg = match clock {
                Clock::Unsynced => {
                    "the host's clock is not synchronised yet; networks may refuse it"
                }
                Clock::Synced => "the host's clock is synchronised",
                Clock::Unknown => "the host's clock state can no longer be read",
            };
            if clock == Clock::Unsynced {
                tracing::warn!("{msg}");
            } else {
                tracing::info!("{msg}");
            }
            last = clock;
        }
        feed.hub().set_clock(clock);
        tokio::select! {
            () = tokio::time::sleep(every) => {}
            _ = shutdown.wait_for(|stop| *stop) => return,
        }
    }
}
