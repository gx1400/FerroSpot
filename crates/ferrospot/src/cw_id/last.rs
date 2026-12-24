//! The time of the last whole CW ID, kept across FerroSpot's restarts
//! (#654): without it a new timer can't know when the last ID went out, and
//! on a channel with no gap a restart just before an ID was due would allow
//! close to two intervals between IDs.
//!
//! The file ([`FILE`], beside the radio id in the data directory) holds one
//! line: the ID's UTC wall-clock time in milliseconds since the Unix epoch.
//! It is written atomically (a temporary file in the same directory, synced,
//! then renamed over it) only when an ID counts as whole, so about six
//! times an hour on a busy channel. No secret.

use std::io::Read;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// The file's name, in the data directory.
pub const FILE: &str = "cw-id-last";
/// How far in the future a stored time may be and still count (as just
/// now): a clock stepped back a little. Beyond that it is not trusted.
pub const SKEW: Duration = Duration::from_secs(2);
/// The longest file read: a valid one is 14 bytes.
const MAX_LEN: u64 = 64;

/// What the file says at a start.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stored {
    /// The last whole ID went out this long ago, within the interval.
    Within(Duration),
    /// No file, as on the first start.
    Missing,
    /// It couldn't be read, or holds no time.
    Unreadable,
    /// It is later than now (by more than [`SKEW`]): the clock went back.
    Future,
    /// It is older than the interval.
    Stale,
}

/// The wall clock, injectable for tests.
pub type Clock = Arc<dyn Fn() -> SystemTime + Send + Sync>;

/// Where the timer keeps the time of the last whole ID, and the clock it
/// reads; with no path nothing is kept.
#[derive(Clone)]
pub struct Store {
    path: Option<PathBuf>,
    clock: Clock,
}

impl Default for Store {
    /// Keeps nothing (tests of the timer that don't restart).
    fn default() -> Self {
        Self {
            path: None,
            clock: Arc::new(SystemTime::now),
        }
    }
}

impl Store {
    /// The file at `path` and the system clock.
    pub fn new(path: PathBuf) -> Self {
        Self::with_clock(path, Arc::new(SystemTime::now))
    }

    pub fn with_clock(path: PathBuf, clock: Clock) -> Self {
        Self {
            path: Some(path),
            clock,
        }
    }

    /// The wall clock now.
    pub fn now(&self) -> SystemTime {
        (self.clock)()
    }

    /// The stored time, checked against now and `interval`.
    pub fn load(&self, interval: Duration) -> Stored {
        let Some(path) = &self.path else {
            return Stored::Missing;
        };
        let mut text = String::new();
        let read = std::fs::File::open(path)
            .and_then(|f| f.take(MAX_LEN).read_to_string(&mut text).map(drop));
        match read {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Stored::Missing,
            Err(_) => Stored::Unreadable,
            Ok(()) => parse(&text).map_or(Stored::Unreadable, |at| check(at, self.now(), interval)),
        }
    }

    /// Store `at`, the wall-clock time of an ID that went out whole.
    pub fn save(&self, at: SystemTime) -> Result<(), String> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        let ms = at
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        crate::apply::write_private(path, format!("{ms}\n").as_bytes()).map_err(|e| e.to_string())
    }
}

/// The time in `text`: milliseconds since the Unix epoch, on one line.
fn parse(text: &str) -> Option<SystemTime> {
    let text = text.strip_suffix('\n').unwrap_or(text);
    if text.is_empty() || !text.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    UNIX_EPOCH.checked_add(Duration::from_millis(text.parse().ok()?))
}

/// What a stored time `at` means at `now`.
fn check(at: SystemTime, now: SystemTime, interval: Duration) -> Stored {
    match now.duration_since(at) {
        Ok(age) if age < interval => Stored::Within(age),
        Ok(_) => Stored::Stale,
        Err(e) if e.duration() <= SKEW => Stored::Within(Duration::ZERO),
        Err(_) => Stored::Future,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIN: Duration = Duration::from_mins(1);
    const T: Duration = Duration::from_secs(1_766_480_000);

    fn at(d: Duration) -> SystemTime {
        UNIX_EPOCH + d
    }

    /// A store in a fresh directory, its clock at `now`; and the directory.
    fn store(tag: &str, now: SystemTime) -> (Store, crate::apply::tests::TempLayout) {
        let dir = crate::apply::tests::TempLayout::new(tag);
        let s = Store::with_clock(dir.root.join("data").join(FILE), Arc::new(move || now));
        (s, dir)
    }

    #[test]
    fn the_time_is_milliseconds_on_one_line() {
        assert_eq!(
            parse("1766480000123\n"),
            Some(at(T + Duration::from_millis(123)))
        );
        assert_eq!(parse("0"), Some(UNIX_EPOCH));
        for bad in [
            "",
            "\n",
            " 1\n",
            "-1",
            "1.5",
            "1\n\n",
            "12x",
            "99999999999999999999999",
        ] {
            assert_eq!(parse(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn a_stored_time_counts_only_within_the_interval_and_not_in_the_future() {
        let now = at(T);
        let seen = |d: SystemTime| check(d, now, 10 * MIN);
        assert_eq!(seen(now), Stored::Within(Duration::ZERO));
        let ago = Duration::from_secs(590);
        assert_eq!(seen(now - ago), Stored::Within(ago));
        assert_eq!(seen(now - 10 * MIN), Stored::Stale);
        assert_eq!(seen(now - 600 * MIN), Stored::Stale);
        assert_eq!(
            seen(now + SKEW),
            Stored::Within(Duration::ZERO),
            "a small step back"
        );
        assert_eq!(seen(now + SKEW + Duration::from_millis(1)), Stored::Future);
    }

    #[test]
    fn it_is_saved_and_loaded_and_the_file_is_documented() {
        let now = at(T);
        let (s, _dir) = store("cw-last-save", now);
        assert_eq!(s.load(10 * MIN), Stored::Missing, "the first start");
        let id = now - Duration::from_millis(590_250);
        s.save(id).expect("saved");
        let path = s.path.clone().expect("a path");
        assert_eq!(
            std::fs::read_to_string(&path).expect("read"),
            "1766479409750\n"
        );
        assert_eq!(
            s.load(10 * MIN),
            Stored::Within(Duration::from_millis(590_250))
        );
        assert_eq!(s.load(9 * MIN), Stored::Stale);
        // Only the file is left: no temporary file beside it.
        let names = std::fs::read_dir(path.parent().expect("a dir")).expect("listed");
        let names: Vec<_> = names.map(|e| e.expect("an entry").file_name()).collect();
        assert_eq!(names, [FILE]);
    }

    #[test]
    fn a_corrupt_unreadable_or_future_file_is_not_trusted() {
        let now = at(T);
        let (s, _dir) = store("cw-last-bad", now);
        let path = s.path.clone().expect("a path");
        std::fs::create_dir_all(path.parent().expect("a dir")).expect("mkdir");
        std::fs::write(&path, "garbage\n").expect("written");
        assert_eq!(s.load(10 * MIN), Stored::Unreadable);
        std::fs::write(&path, [0xff, 0xfe]).expect("written");
        assert_eq!(s.load(10 * MIN), Stored::Unreadable, "not UTF-8");
        // Long junk is read only up to the limit, and not trusted.
        std::fs::write(&path, "1".repeat(1 << 20)).expect("written");
        assert_eq!(s.load(10 * MIN), Stored::Unreadable);
        std::fs::write(&path, "1766480060000\n").expect("written");
        assert_eq!(s.load(10 * MIN), Stored::Future);
        std::fs::remove_file(&path).expect("removed");
        std::fs::create_dir(&path).expect("a directory in its place");
        assert_eq!(s.load(10 * MIN), Stored::Unreadable);
    }

    #[test]
    fn a_failed_write_leaves_the_old_time_and_no_temporary_file() {
        use std::os::unix::fs::PermissionsExt;
        let now = at(T);
        let (s, _dir) = store("cw-last-fail", now);
        let path = s.path.clone().expect("a path");
        let data = path.parent().expect("a dir").to_owned();
        let files = || {
            let names = std::fs::read_dir(&data).expect("listed");
            names
                .map(|e| e.expect("an entry").file_name())
                .collect::<Vec<_>>()
        };
        s.save(now).expect("saved");
        // No temporary file can be made (root may anyway): the old time stays.
        let mode = |m| std::fs::set_permissions(&data, std::fs::Permissions::from_mode(m));
        mode(0o500).expect("read-only");
        let failed = s.save(now + MIN).is_err();
        mode(0o700).expect("writable");
        let kept = s.load(10 * MIN) == Stored::Within(Duration::ZERO);
        assert!(kept || !failed, "a failed write left the old time");
        // The rename fails (a directory in the file's place): the temporary
        // file, written and synced, is removed again.
        std::fs::remove_file(&path).expect("removed");
        std::fs::create_dir(&path).expect("a directory in its place");
        assert!(s.save(now).is_err());
        assert_eq!(files(), [FILE], "no temporary file left");
    }

    #[test]
    fn with_no_path_nothing_is_kept_and_the_server_reads_the_system_clock() {
        let s = Store::default();
        assert_eq!(s.load(10 * MIN), Stored::Missing);
        assert_eq!(s.save(s.now()), Ok(()));
        let dir = crate::apply::tests::TempLayout::new("cw-last-new");
        let s = Store::new(dir.root.join(FILE));
        let (ours, sys) = (s.now(), SystemTime::now());
        let ahead = sys.duration_since(ours).unwrap_or_default();
        let behind = ours.duration_since(sys).unwrap_or_default();
        assert!(ahead < MIN && behind < MIN, "the system clock");
        assert_eq!(s.load(10 * MIN), Stored::Missing);
    }
}
