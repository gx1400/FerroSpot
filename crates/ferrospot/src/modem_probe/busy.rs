//! The busy rule (decision 93): which ports the station uses, so the probe
//! never writes to one.
//!
//! - **The modem's port**, while MMDVM-Host may hold it: the `[Modem]
//!   UARTPort` of the rendered `MMDVM-Host.ini`, in every run state but
//!   `stopped`, `off` and `waiting_for_config`. `unknown` counts as held
//!   under a supervisor (its state couldn't be read), and as free without
//!   one (a development run, where FerroSpot starts no services). While
//!   MMDVM-Host may hold its port and the rendered file can't be read or
//!   names no port, every port is refused (fails closed, #516): the probe
//!   can't know which one the modem uses.
//! - **A port the config gives to something else**, always: a Nextion
//!   screen's own `[display] port`, and the `[gps] device` while `[gps]` is
//!   enabled. (The modem's own `port` is the rendered one above; the SX1255
//!   radio uses SPI, not a serial port.) They are read even from a config
//!   with mistakes, since the last good render may still be using them; a
//!   config file that can't be read or isn't TOML refuses every port (fails
//!   closed), with its own refusal. No config file yet (first run) assigns
//!   none.
//!
//! Ports are compared after symlinks, so `serial0` and `ttyAMA0` are the
//! same port. The rule is checked under the serial lock, which applies take
//! while they render and restart, so it can't change halfway through a
//! probe.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use super::Refusal;
use crate::app::State;
use crate::supervise::RunState;

/// What the busy rule reads: the s6 scan directory, the rendered files and
/// the config file.
#[derive(Debug, Clone)]
pub struct Station {
    scan_dir: Option<PathBuf>,
    rendered_dir: PathBuf,
    config: PathBuf,
}

/// The port MMDVM-Host may hold.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Held {
    /// None: MMDVM-Host is down, or its state is unknown without a
    /// supervisor.
    Nothing,
    /// This one, after symlinks.
    Port(PathBuf),
    /// One we can't name: the rendered file can't be read or names no
    /// port. Every port counts as held.
    Unknown,
}

/// The ports in use now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Taken {
    /// The modem's port, while MMDVM-Host may hold it.
    held: Held,
    /// Ports the config gives to the screen or the GPS; `None` when the
    /// config can't be read, which refuses every port.
    assigned: Option<Vec<PathBuf>>,
}

impl Taken {
    /// Why `target` (after symlinks) can't be probed now: a port known to
    /// be in use first, then a port we can't rule out.
    pub fn check(&self, target: &Path) -> Result<(), Refusal> {
        if matches!(&self.held, Held::Port(port) if port == target) {
            return Err(Refusal::InUse);
        }
        let assigned = self.assigned.as_ref();
        if assigned.is_some_and(|ports| ports.iter().any(|p| p == target)) {
            return Err(Refusal::Assigned);
        }
        if self.held == Held::Unknown {
            return Err(Refusal::ModemPortUnknown);
        }
        if assigned.is_none() {
            return Err(Refusal::ConfigUnreadable);
        }
        Ok(())
    }
}

/// `path` after symlinks, or as it is when it can't be resolved.
fn real(path: &str) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.into())
}

impl Station {
    pub fn of(state: &State) -> Self {
        Self {
            scan_dir: state.services.scan_dir().map(Path::to_path_buf),
            rendered_dir: state.paths.rendered_dir.clone(),
            config: state.paths.config.clone(),
        }
    }

    /// The modem port the applied settings use, after symlinks.
    pub fn modem_port(&self) -> Option<PathBuf> {
        let text = std::fs::read_to_string(self.rendered_dir.join("MMDVM-Host.ini")).ok()?;
        Some(real(ini_value(&text, "Modem", "UARTPort")?))
    }

    /// The ports in use now.
    pub fn taken(&self) -> Taken {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        let services =
            crate::supervise::read_all(self.scan_dir.as_deref(), &self.rendered_dir, now);
        let supervised = self.scan_dir.is_some();
        let host_up = services
            .iter()
            .any(|s| s.name == "mmdvm-host" && holds(s.state, supervised));
        let held = match (host_up, self.modem_port()) {
            (false, _) => Held::Nothing,
            (true, Some(port)) => Held::Port(port),
            (true, None) => {
                // The rendered file can't be read or has no `[Modem] UARTPort`.
                tracing::warn!("the modem probe can't read MMDVM-Host's port, so it tests none");
                Held::Unknown
            }
        };
        Taken {
            held,
            assigned: self.assigned(),
        }
    }

    /// The ports the config gives to the screen or the GPS, read leniently;
    /// `None` when the config file can't be read or isn't TOML.
    fn assigned(&self) -> Option<Vec<PathBuf>> {
        let text = match std::fs::read_to_string(&self.config) {
            Ok(text) => text,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Some(Vec::new()),
            Err(error) => {
                tracing::warn!(%error, "the modem probe can't read the config file, so it tests no port");
                return None;
            }
        };
        let Some(ports) = ferrospot_config::assigned_ports(&text) else {
            tracing::warn!("the config file isn't TOML, so the modem probe tests no port");
            return None;
        };
        Some(ports.iter().map(|p| real(p)).collect())
    }
}

/// Whether MMDVM-Host in `state` may have its port open.
fn holds(state: RunState, supervised: bool) -> bool {
    match state {
        RunState::Stopped | RunState::Off | RunState::WaitingForConfig => false,
        RunState::Unknown => supervised,
        RunState::Running
        | RunState::Starting
        | RunState::WaitingForNetwork
        | RunState::BackingOff
        | RunState::WaitingForReflector
        | RunState::Restarting
        | RunState::Stopping => true,
    }
}

/// `key`'s value in `[section]` of an INI text.
fn ini_value<'a>(text: &'a str, section: &str, key: &str) -> Option<&'a str> {
    let mut inside = false;
    for line in text.lines().map(str::trim) {
        if let Some(name) = line.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
            inside = name == section;
        } else if inside
            && let Some((k, v)) = line.split_once('=')
            && k.trim() == key
        {
            return Some(v.trim()).filter(|v| !v.is_empty());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::apply::tests::TempLayout;

    #[test]
    fn reads_one_key_of_one_section() {
        let ini = "[General]\nUARTPort=/dev/wrong\n[Modem]\nx\n UARTPort = /dev/ttyAMA0 \n[Other]\nUARTPort=/dev/x\n";
        assert_eq!(ini_value(ini, "Modem", "UARTPort"), Some("/dev/ttyAMA0"));
        assert_eq!(ini_value(ini, "Modem", "Missing"), None);
        assert_eq!(ini_value("[Modem]\nUARTPort=\n", "Modem", "UARTPort"), None);
    }

    #[test]
    fn which_states_hold_the_port() {
        use RunState::*;
        for state in [Running, Starting, WaitingForNetwork, Restarting, Stopping] {
            assert!(holds(state, false), "{state:?}");
        }
        for state in [Stopped, Off, WaitingForConfig] {
            assert!(!holds(state, true), "{state:?}");
        }
        assert!(holds(Unknown, true));
        assert!(!holds(Unknown, false));
    }

    /// The modem by both its names while MMDVM-Host is up, and the screen's
    /// and the GPS's ports always.
    #[test]
    fn the_station_holds_its_ports() {
        crate::app::security_tests::capture_logs();
        let t = TempLayout::new("busy");
        let dev = t.root.join("dev");
        std::fs::create_dir_all(&dev).unwrap();
        std::fs::create_dir_all(&t.paths.rendered_dir).unwrap();
        std::fs::create_dir_all(t.paths.config.parent().unwrap()).unwrap();
        std::fs::write(dev.join("ttyAMA0"), "").unwrap();
        std::os::unix::fs::symlink("ttyAMA0", dev.join("serial0")).unwrap();
        let port = |name: &str| real(&dev.join(name).display().to_string());
        let mut station = Station {
            scan_dir: None,
            rendered_dir: t.paths.rendered_dir.clone(),
            config: t.paths.config.clone(),
        };
        // Nothing rendered or configured yet.
        assert_eq!(
            (station.modem_port(), station.taken()),
            (
                None,
                Taken {
                    held: Held::Nothing,
                    assigned: Some(Vec::new())
                }
            )
        );

        let ini = format!("[Modem]\nUARTPort={}\n", dev.join("serial0").display());
        std::fs::write(t.paths.rendered_dir.join("MMDVM-Host.ini"), ini).unwrap();
        let example = include_str!("../../../../examples/ferrospot.toml");
        // The config takes only clean paths under /dev, which needn't exist.
        let config = format!(
            "{example}\n[display]\ntype = \"nextion\"\nport = \"/dev/fsp-screen\"\n\n[gps]\nenabled = true\nhost = \"127.0.0.1\"\ndevice = \"/dev/fsp-gps\"\n",
        );
        std::fs::write(&t.paths.config, config).unwrap();
        // Without a supervisor, MMDVM-Host's state is unknown: free.
        assert_eq!(station.modem_port(), Some(port("ttyAMA0")));
        let taken = station.taken();
        assert_eq!(taken.check(&port("ttyAMA0")), Ok(()));
        for assigned in ["/dev/fsp-screen", "/dev/fsp-gps"] {
            assert_eq!(taken.check(Path::new(assigned)), Err(Refusal::Assigned));
        }
        // Supervised, with no state to read: held.
        station.scan_dir = Some(t.root.join("scan"));
        assert_eq!(station.taken().check(&port("serial0")), Err(Refusal::InUse));

        // A screen on the modem's header, and GPS off, take no port.
        std::fs::write(
            &t.paths.config,
            format!("{example}\n[display]\ntype = \"nextion\"\n"),
        )
        .unwrap();
        assert_eq!(station.taken().assigned, Some(Vec::new()));

        // A mistake elsewhere (#472 review): the last good render may still
        // run gpsd on its port, so it stays taken.
        std::fs::write(
            &t.paths.config,
            "[station]\ncallsign = 5\n\n[gps]\nenabled = true\ndevice = \"/dev/fsp-gps\"\n",
        )
        .unwrap();
        assert!(
            ferrospot_config::load_stored_toml(&std::fs::read_to_string(&t.paths.config).unwrap())
                .is_err()
        );
        assert_eq!(
            station.taken().check(Path::new("/dev/fsp-gps")),
            Err(Refusal::Assigned)
        );
        assert_eq!(station.taken().check(&port("ttyUSB9")), Ok(()));

        // Not TOML, or unreadable: every port is refused, in its own words
        // (#516), and the modem's own port still as in use.
        std::fs::write(&t.paths.config, "not toml").unwrap();
        assert_eq!(station.taken().assigned, None);
        assert_eq!(
            station.taken().check(&port("ttyUSB9")),
            Err(Refusal::ConfigUnreadable)
        );
        assert_eq!(station.taken().check(&port("ttyAMA0")), Err(Refusal::InUse));
        std::fs::remove_file(&t.paths.config).unwrap();
        std::fs::create_dir(&t.paths.config).unwrap();
        assert_eq!(station.taken().assigned, None);
        let logs = crate::app::security_tests::take_logs();
        for why in ["config file isn't TOML", "can't read the config file"] {
            assert!(logs.contains(why), "{logs}");
        }
    }

    /// While MMDVM-Host may hold a port we can't name, every port is
    /// refused (#516); while it is down, a missing render refuses nothing.
    #[test]
    fn an_unknown_modem_port_fails_closed() {
        crate::app::security_tests::capture_logs();
        let t = TempLayout::new("busy-unknown");
        std::fs::create_dir_all(&t.paths.rendered_dir).unwrap();
        let ini = t.paths.rendered_dir.join("MMDVM-Host.ini");
        let mut station = Station {
            scan_dir: None,
            rendered_dir: t.paths.rendered_dir.clone(),
            config: t.paths.config.clone(),
        };
        let free = Path::new("/dev/ttyUSB9");
        // A development run: MMDVM-Host isn't started, nothing is held.
        assert_eq!(station.taken().check(free), Ok(()));
        // Supervised, with no state to read: MMDVM-Host may be up.
        station.scan_dir = Some(t.root.join("scan"));
        let unknown = Taken {
            held: Held::Unknown,
            assigned: Some(Vec::new()),
        };
        // No render, a render without the port, and one that can't be read
        // (a directory: unreadable to root too).
        assert_eq!(station.taken(), unknown);
        std::fs::write(&ini, "[Modem]\nProtocol=uart\n").unwrap();
        assert_eq!(station.taken(), unknown);
        std::fs::remove_file(&ini).unwrap();
        std::fs::create_dir(&ini).unwrap();
        assert_eq!(station.taken(), unknown);
        assert_eq!(unknown.check(free), Err(Refusal::ModemPortUnknown));
        let logs = crate::app::security_tests::take_logs();
        assert!(
            logs.contains("WARN") && logs.contains("can't read MMDVM-Host's port"),
            "{logs}"
        );
        // A port the config gives away says so first; an unreadable config
        // comes after the modem.
        let gps = Taken {
            assigned: Some(vec![free.to_path_buf()]),
            ..unknown.clone()
        };
        assert_eq!(gps.check(free), Err(Refusal::Assigned));
        let neither = Taken {
            assigned: None,
            ..unknown
        };
        assert_eq!(neither.check(free), Err(Refusal::ModemPortUnknown));
    }

    /// An s6 status file: `pid` (0: down), wanted up or not.
    fn s6_status(pid: u64, want_up: bool) -> [u8; 35] {
        let mut b = [0u8; 35];
        b[0..8].copy_from_slice(&((1u64 << 62) + 1_797_563_000).to_be_bytes());
        b[24..32].copy_from_slice(&pid.to_be_bytes());
        b[34] = if want_up { 0x04 } else { 0 };
        b
    }

    /// With MMDVM-Host stopped, off or waiting for its config, a missing
    /// render refuses nothing: the first run works.
    #[test]
    fn a_stopped_modem_holds_no_port() {
        let t = TempLayout::new("busy-stopped");
        std::fs::create_dir_all(&t.paths.rendered_dir).unwrap();
        let status = t.root.join("scan/mmdvm-host/supervise/status");
        std::fs::create_dir_all(status.parent().unwrap()).unwrap();
        let station = Station {
            scan_dir: Some(t.root.join("scan")),
            rendered_dir: t.paths.rendered_dir.clone(),
            config: t.paths.config.clone(),
        };
        // Up, with nothing rendered: waiting for its config.
        std::fs::write(&status, s6_status(42, true)).unwrap();
        assert_eq!(station.taken().held, Held::Nothing);
        assert_eq!(station.taken().check(Path::new("/dev/ttyAMA0")), Ok(()));
        // Down and not wanted up: stopped.
        std::fs::write(&status, s6_status(0, false)).unwrap();
        assert_eq!(station.taken().held, Held::Nothing);
    }
}
