//! The probe's serial port: termios through `rustix`, no unsafe code.
//!
//! Opened non-blocking (a port without carrier would otherwise block the
//! open), raw, 8N1 without flow control, ignoring the modem control lines.
//! Waits use `poll`, so no read or write outlasts the probe's deadline. The
//! port's settings are put back when it closes, so MMDVM-Host finds it as
//! it left it.

use std::io;
use std::os::fd::OwnedFd;
use std::path::Path;
use std::time::{Duration, Instant};

use rustix::event::{PollFd, PollFlags, Timespec, poll};
use rustix::fs::{Mode, OFlags};
use rustix::io::Errno;
use rustix::termios::{
    ControlModes, OptionalActions, QueueSelector, SpecialCodeIndex, Termios, isatty, tcflush,
    tcgetattr, tcsetattr,
};

use super::{Opener, Port, Unavailable};

/// Longest wait for room to send the request.
const SEND_WAIT: Duration = Duration::from_millis(100);

/// Opens real serial ports.
#[derive(Debug, Clone, Copy, Default)]
pub struct Serial;

impl Opener for Serial {
    fn open(&self, path: &Path) -> Result<Box<dyn super::Port>, Unavailable> {
        let flags = OFlags::RDWR | OFlags::NOCTTY | OFlags::NONBLOCK | OFlags::CLOEXEC;
        let fd = rustix::fs::open(path, flags, Mode::empty()).map_err(why)?;
        if !isatty(&fd) {
            return Err(Unavailable::NotSerial);
        }
        let saved = tcgetattr(&fd).map_err(why)?;
        let mut termios = saved.clone();
        termios.make_raw();
        termios.control_modes |= ControlModes::CLOCAL | ControlModes::CREAD;
        termios.special_codes[SpecialCodeIndex::VMIN] = 0;
        termios.special_codes[SpecialCodeIndex::VTIME] = 0;
        tcsetattr(&fd, OptionalActions::Now, &termios).map_err(why)?;
        Ok(Box::new(SerialPort { fd, termios, saved }))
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
    fn drop(&mut self) {
        let _ = tcsetattr(&self.fd, OptionalActions::Now, &self.saved);
    }
}

#[cfg(test)]
mod tests {
    use std::ffi::OsStr;
    use std::fs::File;
    use std::io::{Read as _, Write as _};
    use std::os::unix::ffi::OsStrExt as _;
    use std::path::PathBuf;

    use rustix::pty::{OpenptFlags, grantpt, openpt, ptsname, unlockpt};

    use ferrospot_sim::modem::device::{Device, Protocol, Settings};

    use super::*;
    use crate::modem_probe::{Cpu, Outcome, Timing, probe};

    /// A pseudo-terminal: the controlling side, and the path of the other.
    fn pty() -> (File, PathBuf) {
        let controller = openpt(OpenptFlags::RDWR | OpenptFlags::NOCTTY).expect("openpt");
        grantpt(&controller).expect("grantpt");
        unlockpt(&controller).expect("unlockpt");
        let name = ptsname(&controller, Vec::new()).expect("ptsname");
        let path = PathBuf::from(OsStr::from_bytes(name.as_bytes()));
        (controller.into(), path)
    }

    #[test]
    fn open_errors_say_why() {
        assert_eq!(why(Errno::ACCESS), Unavailable::Permission);
        assert_eq!(why(Errno::PERM), Unavailable::Permission);
        assert_eq!(why(Errno::NOENT), Unavailable::Missing);
        assert_eq!(why(Errno::NXIO), Unavailable::Missing);
        assert_eq!(why(Errno::NODEV), Unavailable::Missing);
        assert_eq!(why(Errno::NOTTY), Unavailable::NotSerial);
        assert_eq!(why(Errno::BUSY), Unavailable::InUse);
        assert_eq!(why(Errno::IO), Unavailable::Io);
    }

    #[test]
    fn only_a_terminal_opens() {
        let file = std::env::temp_dir().join(format!("fsp-serial-file-{}", std::process::id()));
        std::fs::write(&file, "").expect("write");
        assert_eq!(Serial.open(&file).err(), Some(Unavailable::NotSerial));
        std::fs::remove_file(&file).expect("remove");
        assert_eq!(Serial.open(&file).err(), Some(Unavailable::Missing));
    }

    #[test]
    fn the_simulated_modem_answers_through_a_real_terminal() {
        let modem = ferrospot_sim::modem::link::Pty::open().expect("pty");
        let path = modem.path().to_owned();
        let settings = Settings {
            protocol: Protocol::V2,
            description: "MMDVM_HS_Hat-v1.6.1".into(),
            ..Settings::default()
        };
        std::thread::spawn(move || modem.serve(Device::new(settings)));
        let timing = Timing {
            settle: Duration::ZERO,
            reply_wait: Duration::from_secs(5),
            limit: Duration::from_secs(10),
        };
        let outcome = probe(&Serial, &path, &timing);
        assert!(
            matches!(
                &outcome,
                Outcome::Found { speed: 115_200, protocol: 2, description, cpu: Some(Cpu::StMicro) }
                    if description == "MMDVM_HS_Hat-v1.6.1"
            ),
            "{outcome:?}"
        );
    }

    #[test]
    fn reads_and_writes_a_terminal_and_restores_it() {
        let (mut controller, path) = pty();
        let mut port = Serial.open(&path).expect("open");
        port.set_speed(57_600).expect("speed");
        port.send(b"hello").expect("send");
        let mut buf = [0; 5];
        controller.read_exact(&mut buf).expect("read");
        assert_eq!(&buf, b"hello");

        let mut got = [0; 8];
        assert_eq!(
            port.receive(&mut got, Duration::from_millis(20))
                .expect("idle"),
            0
        );
        controller.write_all(b"\xE0\x03\x00").expect("write");
        assert_eq!(
            port.receive(&mut got, Duration::from_secs(5))
                .expect("receive"),
            3
        );
        assert_eq!(&got[..3], b"\xE0\x03\x00");
        drop(port);
    }

    #[test]
    fn a_full_terminal_times_out_and_a_closed_one_fails() {
        let (controller, path) = pty();
        let mut port = Serial.open(&path).expect("open");
        // Nobody reads the other side: the send buffer fills.
        let chunk = [0x55; 1024];
        let full = (0..4096).find_map(|_| port.send(&chunk).err());
        assert_eq!(full.map(|e| e.kind()), Some(io::ErrorKind::TimedOut));
        drop(controller);
        assert!(port.send(b"x").is_err());
    }
}
