//! Tests for the under-voltage reader (#443), on fixture `hwmon` trees.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;

use super::*;
use crate::stream::Kind;

/// A fixture `/sys/class/hwmon`, removed when dropped.
struct Fixture(PathBuf);

impl Fixture {
    fn new(tag: &str) -> Self {
        static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("fsp-power-{tag}-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create the fixture root");
        Self(dir)
    }

    /// `hwmonN` named `name`, with `alarm` as its flag file's text if given.
    fn hwmon(&self, n: u32, name: &str, alarm: Option<&str>) -> PathBuf {
        let dir = self.0.join(format!("hwmon{n}"));
        std::fs::create_dir_all(&dir).expect("create a hwmon directory");
        std::fs::write(dir.join("name"), format!("{name}\n")).expect("write the hwmon name");
        if let Some(a) = alarm {
            set(&dir, a);
        }
        dir
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn set(dir: &Path, alarm: &str) {
    std::fs::write(dir.join(ALARM_FILE), alarm).expect("write the alarm file");
}

#[test]
fn the_alarm_reads_as_set_or_clear() {
    let f = Fixture::new("values");
    let dir = f.hwmon(0, RPI_HWMON, Some("1\n"));
    assert_eq!(Hwmon::new(&f.0).read(), Some(true));
    set(&dir, "0\n");
    assert_eq!(Hwmon::new(&f.0).read(), Some(false));
}

#[test]
fn only_the_rpi_volt_hwmon_counts() {
    let f = Fixture::new("several");
    f.hwmon(0, "cpu_thermal", Some("1\n"));
    f.hwmon(1, "rpi_volt_not", Some("1\n"));
    let pi = f.hwmon(2, RPI_HWMON, Some("0\n"));
    f.hwmon(3, "rp1_adc", Some("1\n"));
    // A stray file next to the directories is skipped too.
    std::fs::write(f.0.join("README"), "x").expect("write a stray file");
    assert_eq!(find(&f.0), Some(pi));
    assert_eq!(Hwmon::new(&f.0).read(), Some(false));
}

#[test]
fn no_rpi_volt_hwmon_is_unknown() {
    let f = Fixture::new("missing");
    f.hwmon(0, "cpu_thermal", None);
    assert_eq!(find(&f.0), None);
    assert_eq!(Hwmon::new(&f.0).read(), None);
    // No hwmon class at all (not Linux, or /sys not mounted).
    assert_eq!(Hwmon::new(f.0.join("absent")).read(), None);
}

#[test]
fn an_unreadable_or_garbage_flag_is_unknown() {
    let f = Fixture::new("garbage");
    let dir = f.hwmon(0, RPI_HWMON, None);
    // No flag file (an older driver).
    assert_eq!(read_alarm(&dir), None);
    for text in ["", "2\n", "yes", "-1", "1 1"] {
        set(&dir, text);
        assert_eq!(read_alarm(&dir), None, "{text:?}");
    }
    // A flag that can't be read as a file.
    std::fs::remove_file(dir.join(ALARM_FILE)).expect("remove the alarm file");
    std::fs::create_dir(dir.join(ALARM_FILE)).expect("make the alarm a directory");
    assert_eq!(Hwmon::new(&f.0).read(), None);
}

#[test]
fn a_failed_read_looks_for_the_hwmon_again() {
    let f = Fixture::new("renumbered");
    let old = f.hwmon(0, RPI_HWMON, Some("0\n"));
    let mut hwmon = Hwmon::new(&f.0);
    assert_eq!(hwmon.read(), Some(false));
    // The module reloaded as hwmon5.
    std::fs::remove_dir_all(&old).expect("remove the old hwmon");
    assert_eq!(hwmon.read(), None);
    f.hwmon(5, RPI_HWMON, Some("1\n"));
    assert_eq!(hwmon.read(), Some(true));
}

#[test]
fn under_voltage_latches() {
    use Power::{Ok, Seen, Unknown};
    assert_eq!(Unknown.after(None), Unknown);
    assert_eq!(Unknown.after(Some(false)), Ok);
    assert_eq!(Ok.after(None), Unknown);
    assert_eq!(Ok.after(Some(true)), Seen);
    // Once seen, it stays: the driver's flag covers only its last 2 s.
    assert_eq!(Seen.after(Some(false)), Seen);
    assert_eq!(Seen.after(None), Seen);
    assert_eq!(
        [Unknown.wire(), Ok.wire(), Seen.wire()],
        [None, Some("ok"), Some("seen")]
    );
}

/// A scripted [`Alarm`]: one reading per call, then `None`.
struct Script(std::collections::VecDeque<Option<bool>>);

impl Alarm for Script {
    fn read(&mut self) -> Option<bool> {
        self.0.pop_front().flatten()
    }
}

fn health_events(
    rx: &mut tokio::sync::broadcast::Receiver<Arc<crate::stream::Event>>,
) -> Vec<Value> {
    let mut out = Vec::new();
    while let Ok(e) = rx.try_recv() {
        assert_eq!(e.kind, Kind::Health);
        out.push(serde_json::from_str(&e.data).expect("health data is JSON"));
    }
    out
}

#[tokio::test(start_paused = true)]
async fn the_watch_reports_changes_and_stops_once_seen() {
    let feed = Arc::new(Feed::default());
    let mut rx = feed.hub().subscribe();
    let (_stop, shutdown) = watch::channel(false);
    let script = Script([None, Some(false), Some(false), Some(true), Some(false)].into());
    let done = tokio::spawn(watch(
        script,
        Arc::clone(&feed),
        Duration::from_secs(1),
        Duration::from_secs(60),
        shutdown,
    ));
    done.await.expect("the watch ends once seen");
    let events = health_events(&mut rx);
    let states: Vec<&Value> = events.iter().map(|e| &e["under_voltage"]).collect();
    assert_eq!(states, [&Value::from("ok"), &Value::from("seen")]);
    assert_eq!(events[1]["broker_connected"], false);
    assert_eq!(feed.hub().power(), Power::Seen);
}

#[tokio::test(start_paused = true)]
async fn the_watch_waits_longer_without_a_hwmon_and_stops_on_shutdown() {
    let feed = Arc::new(Feed::default());
    let (stop, shutdown) = watch::channel(false);
    let start = tokio::time::Instant::now();
    let f = Fixture::new("watch");
    let done = tokio::spawn(watch(
        Hwmon::new(&f.0),
        Arc::clone(&feed),
        Duration::from_secs(1),
        Duration::from_secs(60),
        shutdown,
    ));
    // Nothing to read: no event, and the next look is a minute away.
    tokio::time::sleep(Duration::from_secs(30)).await;
    assert_eq!(feed.hub().power(), Power::Unknown);
    let dir = f.hwmon(0, RPI_HWMON, Some("0\n"));
    tokio::time::sleep(Duration::from_millis(30_500)).await;
    assert_eq!(feed.hub().power(), Power::Ok);
    set(&dir, "1\n");
    stop.send(true).expect("the watch listens");
    done.await.expect("the watch ends on shutdown");
    assert_eq!(
        feed.hub().power(),
        Power::Ok,
        "stopped before the next read"
    );
    assert!(start.elapsed() >= Duration::from_secs(60));
}
