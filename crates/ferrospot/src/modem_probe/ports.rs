//! The serial ports the probe may open: a fixed allowlist of device names
//! in one directory (`/dev` on a hotspot, a temporary one in tests).
//!
//! Allowed: `serial0` and `serial1` (the Pi's names for its GPIO UARTs),
//! `ttyAMA<n>`, `ttyS<n>` (UARTs), `ttyACM<n>` and `ttyUSB<n>` (USB), where
//! `<n>` is 0 to 999 without leading zeros. Nothing else is listed or
//! opened. A request names a port by its full path, which must be exactly
//! the directory, a slash and an allowed name: no other path is ever looked
//! at. A name that is a symlink (`serial0` → `ttyAMA0`) counts only when it
//! points at another allowed name in the same directory.

use std::path::{Path, PathBuf};

use serde::Serialize;

/// How the port is attached.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    /// A UART: on the GPIO header on a Pi, or the board's own.
    Uart,
    /// A USB serial device.
    Usb,
}

/// Allowed name families in the order they are listed: the GPIO header's
/// UART first, USB last.
const FAMILIES: [(&str, Kind); 5] = [
    ("serial", Kind::Uart),
    ("ttyAMA", Kind::Uart),
    ("ttyS", Kind::Uart),
    ("ttyACM", Kind::Usb),
    ("ttyUSB", Kind::Usb),
];

/// Where `name` sorts and how it is attached, when it is an allowed name.
fn allowed(name: &str) -> Option<((usize, u16), Kind)> {
    FAMILIES
        .iter()
        .enumerate()
        .find_map(|(rank, &(prefix, kind))| {
            let digits = name.strip_prefix(prefix)?;
            let plain = (1..=3).contains(&digits.len())
                && digits.bytes().all(|b| b.is_ascii_digit())
                && (digits.len() == 1 || !digits.starts_with('0'));
            let number: u16 = digits.parse().ok().filter(|_| plain)?;
            // `serial0` and `serial1` only.
            (rank != 0 || number <= 1).then_some(((rank, number), kind))
        })
}

/// One port that exists.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Device {
    /// As listed and requested: the directory and the name.
    pub path: PathBuf,
    pub kind: Kind,
    /// The device itself, after symlinks: what is opened and compared.
    pub target: PathBuf,
    /// The device `path` is another name for (`serial0` → `ttyAMA0`), in
    /// the same directory.
    pub alias_of: Option<PathBuf>,
    order: (usize, u16),
}

/// The directory the ports are in.
#[derive(Debug, Clone)]
pub struct Devices {
    dir: PathBuf,
}

impl Devices {
    #[must_use]
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into() }
    }

    /// Every allowed port that exists, in [`FAMILIES`] order, then by
    /// number.
    #[must_use]
    pub fn list(&self) -> Vec<Device> {
        let (Ok(real_dir), Ok(entries)) = (
            std::fs::canonicalize(&self.dir),
            std::fs::read_dir(&self.dir),
        ) else {
            return Vec::new();
        };
        let mut out: Vec<Device> = entries
            .filter_map(Result::ok)
            .filter_map(|e| self.device(&real_dir, e.file_name().to_str()?))
            .collect();
        out.sort_by_key(|d| d.order);
        out
    }

    /// The port at `path`, when it is one [`list`](Self::list) gives.
    #[must_use]
    pub fn get(&self, path: &str) -> Option<Device> {
        let name = path.strip_prefix(self.dir.to_str()?)?.strip_prefix('/')?;
        allowed(name)?;
        self.device(&std::fs::canonicalize(&self.dir).ok()?, name)
    }

    /// `name` in the directory, when it is allowed, exists, isn't a
    /// directory and, after symlinks, is an allowed name in the same
    /// directory (`real_dir`, the directory after symlinks).
    fn device(&self, real_dir: &Path, name: &str) -> Option<Device> {
        let (order, kind) = allowed(name)?;
        let path = self.dir.join(name);
        let target = std::fs::canonicalize(&path).ok()?;
        let target_name = target.file_name()?.to_str()?;
        if target.parent() != Some(real_dir) || allowed(target_name).is_none() || target.is_dir() {
            return None;
        }
        let alias_of = (target_name != name).then(|| self.dir.join(target_name));
        Some(Device {
            path,
            kind,
            target,
            alias_of,
            order,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Dir(PathBuf);

    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn dir(tag: &str) -> Dir {
        let d = std::env::temp_dir().join(format!("fsp-ports-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).expect("temp dir");
        Dir(d)
    }

    fn touch(d: &Path, name: &str) {
        std::fs::write(d.join(name), "").expect("write");
    }

    fn link(d: &Path, name: &str, to: impl AsRef<Path>) {
        std::os::unix::fs::symlink(to, d.join(name)).expect("symlink");
    }

    #[test]
    fn only_allowed_names() {
        for good in [
            "serial0", "serial1", "ttyAMA0", "ttyAMA10", "ttyS0", "ttyS999", "ttyACM0", "ttyUSB3",
        ] {
            assert!(allowed(good).is_some(), "{good}");
        }
        for bad in [
            "serial2",
            "serial",
            "ttyS",
            "ttyS1000",
            "ttyS01",
            "ttyS-1",
            "ttyS1a",
            "ttyAMA",
            "tty0",
            "ttyUSB0/",
            "../ttyS0",
            "passwd",
            "ttyACM",
            "ttyGS0",
            "ttys0",
            "",
            "ttyS\u{0}0",
        ] {
            assert!(allowed(bad).is_none(), "{bad:?}");
        }
        assert_eq!(allowed("ttyACM2").map(|a| a.1), Some(Kind::Usb));
        assert_eq!(allowed("serial1").map(|a| a.1), Some(Kind::Uart));
    }

    #[test]
    fn lists_what_exists_in_order() {
        let d = dir("list");
        for name in [
            "ttyUSB0", "ttyS10", "ttyS2", "ttyAMA0", "ttyACM0", "tty0", "passwd",
        ] {
            touch(&d.0, name);
        }
        link(&d.0, "serial0", "ttyAMA0");
        std::fs::create_dir(d.0.join("ttyS3")).expect("dir");
        let devices = Devices::new(&d.0);
        let names: Vec<_> = devices
            .list()
            .iter()
            .map(|p| p.path.file_name().unwrap().to_str().unwrap().to_owned())
            .collect();
        assert_eq!(
            names,
            [
                "serial0", "ttyAMA0", "ttyS2", "ttyS10", "ttyACM0", "ttyUSB0"
            ]
        );
        let serial0 = devices
            .get(&format!("{}/serial0", d.0.display()))
            .expect("serial0");
        assert_eq!(serial0.alias_of, Some(d.0.join("ttyAMA0")));
        assert_eq!(serial0.kind, Kind::Uart);
        let usb = devices
            .get(&format!("{}/ttyUSB0", d.0.display()))
            .expect("usb");
        assert_eq!((usb.alias_of, usb.kind), (None, Kind::Usb));
        assert_eq!(usb.target.file_name().unwrap(), "ttyUSB0");
    }

    #[test]
    fn a_missing_directory_lists_nothing() {
        assert_eq!(Devices::new("/nonexistent/fsp-dev").list(), []);
        assert!(
            Devices::new("/nonexistent/fsp-dev")
                .get("/nonexistent/fsp-dev/ttyS0")
                .is_none()
        );
    }

    #[test]
    fn refuses_every_other_path() {
        let d = dir("refuse");
        touch(&d.0, "ttyACM0");
        touch(&d.0, "secret");
        link(&d.0, "ttyUSB0", "/etc/passwd");
        link(&d.0, "ttyUSB1", "secret");
        link(&d.0, "ttyUSB2", "missing");
        link(&d.0, "serial1", "/dev/null");
        let devices = Devices::new(&d.0);
        let base = d.0.display().to_string();
        assert!(devices.get(&format!("{base}/ttyACM0")).is_some());
        for bad in [
            "/etc/passwd".to_owned(),
            format!("{base}/../etc/passwd"),
            format!("{base}/./ttyACM0"),
            format!("{base}//ttyACM0"),
            format!("{base}/ttyACM0/"),
            format!("{base}ttyACM0"),
            format!("{base}/secret"),
            // Symlinks out of the directory, to a name that isn't allowed,
            // or to nothing.
            format!("{base}/ttyUSB0"),
            format!("{base}/ttyUSB1"),
            format!("{base}/ttyUSB2"),
            format!("{base}/serial1"),
            // Allowed, but not there.
            format!("{base}/ttyACM1"),
            "ttyACM0".to_owned(),
            String::new(),
        ] {
            assert!(devices.get(&bad).is_none(), "{bad}");
        }
        let listed: Vec<_> = devices.list().into_iter().map(|p| p.path).collect();
        assert_eq!(listed, [d.0.join("ttyACM0")]);
    }
}
