//! The probe's serial port: termios through `rustix`, no unsafe code.
//!
//! - Opened `O_NOCTTY | O_NONBLOCK` (a port without carrier would otherwise
//!   block the open), then made exclusive with `TIOCEXCL`: while the probe
//!   holds the port, another open of it fails with `EBUSY`. MMDVM-Host
//!   doesn't take the port exclusively, so this also keeps it out if s6
//!   brings it back halfway through a probe.
//! - Raw, 8N1, `CLOCAL`, without flow control. Waits use `poll`, so no read
//!   or write outlasts the probe's deadline.
//! - On close: pending input and output are dropped, the settings are put
//!   back as they were found, and the port is made shared again.
//!
//! **DTR and RTS.** The probe never sets or clears a modem control line.
//! Opening a terminal raises DTR and RTS, and the settings put back are the
//! port's own, `HUPCL` included: if it is set, the close drops DTR. That is
//! what MMDVM-Host's own open and close do, as it leaves `HUPCL` as it finds
//! it.

use std::io;
use std::os::fd::OwnedFd;
use std::path::Path;
use std::time::{Duration, Instant};

use rustix::event::{PollFd, PollFlags, Timespec, poll};
use rustix::fs::{Mode, OFlags};
use rustix::io::Errno;
use rustix::termios::{
    ControlModes, OptionalActions, QueueSelector, SpecialCodeIndex, Termios, ioctl_tiocexcl,
    ioctl_tiocnxcl, isatty, tcflush, tcgetattr, tcsetattr,
};

use super::{Opener, Port, Unavailable};

/// Longest wait for room to send the request.
pub const SEND_WAIT: Duration = Duration::from_millis(100);

/// Opens real serial ports.
#[derive(Debug, Clone, Copy, Default)]
pub struct Serial;

impl Opener for Serial {
    fn open(&self, path: &Path) -> Result<Box<dyn Port>, Unavailable> {
        let flags = OFlags::RDWR | OFlags::NOCTTY | OFlags::NONBLOCK | OFlags::CLOEXEC;
        let fd = rustix::fs::open(path, flags, Mode::empty()).map_err(why)?;
        if !isatty(&fd) {
            return Err(Unavailable::NotSerial);
        }
        ioctl_tiocexcl(&fd).map_err(why)?;
        let saved = tcgetattr(&fd).map_err(why)?;
        let mut termios = saved.clone();
        termios.make_raw();
        termios.control_modes |= ControlModes::CLOCAL | ControlModes::CREAD;
        termios.control_modes -= ControlModes::CRTSCTS;
        termios.special_codes[SpecialCodeIndex::VMIN] = 0;
        termios.special_codes[SpecialCodeIndex::VTIME] = 0;
        // Dropped from here on, the port is put back as it was found.
        let port = SerialPort { fd, termios, saved };
        tcsetattr(&port.fd, OptionalActions::Now, &port.termios).map_err(why)?;
        Ok(Box::new(port))
    }
}

/// Why opening failed, from the error.
fn why(error: Errno) -> Unavailable {
    match error {
        Errno::ACCESS | Errno::PERM => Unavailable::Permission,
        Errno::NOENT | Errno::NXIO | Errno::NODEV => Unavailable::Missing,
        Errno::NOTTY => Unavailable::NotSerial,
        Errno::BUSY => Unavailable::InUse,
        _ => Unavailable::Io,
    }
}

#[derive(Debug)]
struct SerialPort {
    fd: OwnedFd,
    termios: Termios,
    /// The settings before the probe, restored on close.
    saved: Termios,
}

impl SerialPort {
    /// Wait up to `wait` for the port to be ready for `flags`.
    fn ready(&self, flags: PollFlags, wait: Duration) -> io::Result<bool> {
        let timeout = Timespec {
            tv_sec: i64::try_from(wait.as_secs()).unwrap_or(i64::MAX),
            tv_nsec: wait.subsec_nanos().into(),
        };
        let mut fds = [PollFd::new(&self.fd, flags)];
        Ok(poll(&mut fds, Some(&timeout))? > 0)
    }
}

impl Port for SerialPort {
    fn set_speed(&mut self, speed: u32) -> io::Result<()> {
        self.termios.set_speed(speed)?;
        tcsetattr(&self.fd, OptionalActions::Now, &self.termios)?;
        tcflush(&self.fd, QueueSelector::IFlush)?;
        Ok(())
    }

    fn send(&mut self, mut bytes: &[u8]) -> io::Result<()> {
        let until = Instant::now() + SEND_WAIT;
        while !bytes.is_empty() {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(io::ErrorKind::TimedOut.into());
            }
            match rustix::io::write(&self.fd, bytes) {
                Ok(n) => bytes = &bytes[n..],
                Err(Errno::AGAIN) => {
                    self.ready(PollFlags::OUT, left)?;
                }
                Err(e) => return Err(e.into()),
            }
        }
        Ok(())
    }

    fn receive(&mut self, buf: &mut [u8], wait: Duration) -> io::Result<usize> {
        if !self.ready(PollFlags::IN, wait)? {
            return Ok(0);
        }
        Ok(rustix::io::read(&self.fd, buf)?)
    }
}

impl Drop for SerialPort {
    /// Errors are ignored: the port may have gone. Unsent output is dropped
    /// first, so the close can't wait for it to drain.
    fn drop(&mut self) {
        let _ = tcflush(&self.fd, QueueSelector::IOFlush);
        let _ = tcsetattr(&self.fd, OptionalActions::Now, &self.saved);
        let _ = ioctl_tiocnxcl(&self.fd);
    }
}

#[cfg(test)]
mod tests {
    use ferrospot_sim::modem::device::{Device, Protocol, Settings};
    use ferrospot_sim::modem::link::Pty;

    use super::*;
    use crate::modem_probe::{Outcome, Timing, probe};

    #[test]
    fn open_errors_say_why() {
        let cases = [
            (Errno::ACCESS, Unavailable::Permission),
            (Errno::PERM, Unavailable::Permission),
            (Errno::NOENT, Unavailable::Missing),
            (Errno::NXIO, Unavailable::Missing),
            (Errno::NODEV, Unavailable::Missing),
            (Errno::NOTTY, Unavailable::NotSerial),
            (Errno::BUSY, Unavailable::InUse),
            (Errno::IO, Unavailable::Io),
        ];
        for (errno, reason) in cases {
            assert_eq!(why(errno), reason, "{errno:?}");
        }
        assert_eq!(
            Serial.open(Path::new("/dev/null")).err(),
            Some(Unavailable::NotSerial)
        );
        let missing = Path::new("/nonexistent/fsp-ttyACM0");
        assert_eq!(Serial.open(missing).err(), Some(Unavailable::Missing));
    }

    #[test]
    fn the_simulated_modem_answers_through_a_real_terminal() {
        let modem = Pty::open().expect("pty");
        let path = modem.path().to_owned();
        let before = tcgetattr(
            rustix::fs::open(&path, OFlags::RDWR | OFlags::NOCTTY, Mode::empty()).expect("open"),
        )
        .expect("termios");
        let settings = Settings {
            protocol: Protocol::V2,
            description: "MMDVM_HS_Hat-v1.6.1".into(),
            ..Settings::default()
        };
        std::thread::spawn(move || modem.serve(Device::new(settings), None));
        let timing = Timing {
            settle: Duration::ZERO,
            reply_wait: Duration::from_secs(5),
            limit: Duration::from_secs(10),
        };
        let found = Outcome::Found {
            speed: 115_200,
            protocol: 2,
            description: "MMDVM_HS_Hat-v1.6.1".into(),
        };
        assert_eq!(probe(&Serial, &path, &timing), found);
        // Put back as it was found, and shared again.
        let fd =
            rustix::fs::open(&path, OFlags::RDWR | OFlags::NOCTTY, Mode::empty()).expect("reopen");
        let after = tcgetattr(&fd).expect("termios");
        assert_eq!(
            (after.control_modes, after.input_speed()),
            (before.control_modes, before.input_speed())
        );
    }

    /// What Linux checks before letting a second open through `TIOCEXCL`:
    /// `CAP_SYS_ADMIN` (bit 21 of `CapEff`) in the initial user namespace
    /// (an identity `uid_map`). Root in a rootless container has euid 0 but
    /// neither, and root in an ordinary container lacks the capability (#483).
    fn may_break_exclusive() -> bool {
        let read = |path| std::fs::read_to_string(path).unwrap_or_default();
        initial_namespace(&read("/proc/self/uid_map")) && has_sys_admin(&read("/proc/self/status"))
    }

    fn initial_namespace(uid_map: &str) -> bool {
        uid_map.split_whitespace().eq(["0", "0", "4294967295"])
    }

    fn has_sys_admin(status: &str) -> bool {
        status
            .lines()
            .find_map(|line| line.strip_prefix("CapEff:"))
            .and_then(|caps| u64::from_str_radix(caps.trim(), 16).ok())
            .is_some_and(|caps| caps & (1 << 21) != 0)
    }

    #[test]
    fn only_initial_namespace_sys_admin_breaks_exclusive() {
        assert!(initial_namespace("         0          0 4294967295\n"));
        // Rootless Podman: container root is a host user.
        assert!(!initial_namespace("         0         99          1\n"));
        assert!(!initial_namespace(""));
        assert!(has_sys_admin("Name:\tx\nCapEff:\t000001ffffffffff\n"));
        // Docker's default set: root without CAP_SYS_ADMIN.
        assert!(!has_sys_admin("CapEff:\t00000000a80425fb\n"));
        assert!(!has_sys_admin("CapEff:\tnot hex\n"));
        assert!(!has_sys_admin(""));
    }

    #[test]
    fn holds_the_port_alone_and_never_waits_past_the_deadline() {
        // Nobody serves the other side, so the send buffer fills.
        let pty = Pty::open().expect("pty");
        let mut port = Serial.open(pty.path()).expect("open");
        // TIOCEXCL: another open is refused while the probe holds the port.
        // macOS ignores it on a pseudo-terminal, and Linux lets the open
        // through only with CAP_SYS_ADMIN in the initial user namespace.
        let exclusive = cfg!(target_os = "linux") && !may_break_exclusive();
        let again = Serial.open(pty.path()).err();
        assert_eq!(again, exclusive.then_some(Unavailable::InUse));
        port.set_speed(57_600).expect("speed");
        let mut buf = [0; 8];
        let idle = port.receive(&mut buf, Duration::from_millis(20));
        assert_eq!(idle.expect("idle"), 0);
        let chunk = [0x55; 1024];
        let full = (0..4096).find_map(|_| port.send(&chunk).err());
        assert_eq!(full.map(|e| e.kind()), Some(io::ErrorKind::TimedOut));
        drop(port);
        assert!(
            Serial.open(pty.path()).is_ok(),
            "shared again after the close"
        );
        let mut port = Serial.open(pty.path()).expect("open");
        drop(pty);
        assert!(port.send(b"x").is_err());
    }
}
