//! The schedule of the reflector lists' download: the slot, the hourly rule
//! and the waits worked out from the status file, and the task end to end
//! against a scripted server on loopback (no real network).

use std::time::Duration;

use ferrospot_config::dstar_hosts::REFLECTORS_FILE;
use tokio::sync::watch;
use tokio::time::Instant;

use super::{State, Timing, Updater, next_slot};
use crate::dmrid::tests::fetch_tests::{Server, ok, status};
use crate::reflectors::render::GENERATED_AT_FILE;
use crate::reflectors::render::tests::doc;
use crate::reflectors::tests::{TempDir, downloader, snapshot, source};
use crate::reflectors::{Rejected, Source, Status, Why, write_status};
use crate::talkgroups::unix_now;

const HOUR: u64 = 3600;
const PERIOD: u64 = 6 * HOUR;
const SEEDED_AT: &str = "2026-12-01T00:00:00Z";

/// Quick delays, and no hourly rule unless a test sets `gap`.
fn timing() -> Timing {
    Timing {
        first: (Duration::from_millis(5), Duration::from_millis(15)),
        period: PERIOD,
        gap: Duration::ZERO,
        retry: Duration::from_millis(30),
        retry_max: Duration::from_millis(60),
        asked_max: Duration::from_hours(24),
        wake: Duration::from_millis(50),
    }
}

fn state() -> State {
    State {
        started: Instant::now(),
        slot: 0,
        next: None,
        failures: 0,
        asked: Vec::new(),
    }
}

/// A copy downloaded from `url` and last checked at `checked`, with a slot
/// three hours from now.
fn seed(dir: &TempDir, url: &str, checked: u64) -> Status {
    std::fs::write(dir.0.join(REFLECTORS_FILE), "the last good copy").unwrap();
    std::fs::write(dir.0.join(GENERATED_AT_FILE), format!("{SEEDED_AT}\n")).unwrap();
    let status = Status {
        url: url.into(),
        etag: Some("\"v1\"".into()),
        generated_at: Some(SEEDED_AT.into()),
        fetched: checked,
        checked,
        slot: Some((unix_now() + 3 * HOUR) % PERIOD),
        ..Status::default()
    };
    write_status(&dir.0, &status).unwrap();
    status
}

struct Rig {
    dir: TempDir,
    tx: watch::Sender<Option<Source>>,
    task: Option<tokio::task::JoinHandle<()>>,
}

impl Rig {
    fn start(dir: TempDir, timing: Timing, src: Option<Source>) -> Self {
        let (tx, rx) = watch::channel(src);
        let updater = Updater::new(dir.0.clone()).with(timing, downloader(&dir));
        let task = Some(tokio::spawn(updater.run(rx)));
        Self { dir, tx, task }
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        if let Some(task) = &self.task {
            task.abort();
        }
    }
}

async fn until(what: &str, mut f: impl FnMut() -> bool) {
    for _ in 0..400 {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("timed out waiting for {what}");
}

fn minutes(range: std::ops::Range<u64>, got: Duration) {
    let range = range.start * 60..=range.end * 60;
    assert!(range.contains(&got.as_secs()), "{got:?} not in {range:?} s");
}

// --- the schedule, worked out ------------------------------------------------

#[test]
fn the_slot_is_the_next_one_after_the_last_check() {
    let day = 10 * PERIOD;
    assert_eq!(next_slot(day + 100, 200, PERIOD), day + 200);
    // At or after the slot: the next period's.
    assert_eq!(next_slot(day + 200, 200, PERIOD), day + PERIOD + 200);
    assert_eq!(next_slot(day + 300, 200, PERIOD), day + PERIOD + 200);
    // A slot from a damaged status file wraps into the period.
    assert_eq!(next_slot(day, PERIOD + 7, PERIOD), day + 7);
    // Never checked: the first slot.
    assert_eq!(next_slot(0, 200, PERIOD), 200);
    for (checked, slot) in [(day, 0), (day + 1, 0), (day + PERIOD - 1, PERIOD - 1)] {
        let wait = next_slot(checked, slot, PERIOD) - checked;
        assert!((1..=PERIOD).contains(&wait), "{checked} {slot}: {wait}");
    }
}

/// Acceptance 2, with the real delays: the same URL is not asked again
/// within the hour, by this process or (the status file) one before it,
/// and a `Retry-After` kept in the status file is honoured.
#[tokio::test]
async fn the_same_url_is_asked_at_most_hourly_whatever_is_due() {
    let dir = TempDir::new("sched-due");
    let updater = Updater::new(dir.0.clone());
    let src = source("https://hosts.example.org/reflectors.json");
    let other = source("https://hosts.example.org/mine.json");
    let now = unix_now();
    let tried = |at: u64| Status {
        tried: at,
        tried_url: src.url.clone(),
        ..Status::default()
    };
    // A retry is due now.
    let mut st = state();
    st.next = Some(Instant::now());
    assert!(updater.due_in(&src, &Status::default(), &st).is_zero());

    // This process asked just now: an hour, for this URL only.
    st.asked.push((src.url.clone(), Instant::now()));
    minutes(59..60, updater.due_in(&src, &Status::default(), &st));
    assert!(updater.due_in(&other, &Status::default(), &st).is_zero());
    st.asked.clear();

    // A process before this one asked 10 minutes ago: 50 minutes more.
    minutes(49..50, updater.due_in(&src, &tried(now - 600), &st));
    assert!(updater.due_in(&other, &tried(now - 600), &st).is_zero());
    assert!(updater.due_in(&src, &tried(now - HOUR), &st).is_zero());
    // The clock is behind that request's (not set yet): an hour from the
    // start, not until the clock catches up.
    minutes(59..60, updater.due_in(&src, &tried(now + 90 * 86_400), &st));

    // The server asked for three hours, 10 minutes ago.
    let asked = |retry_at: u64| Status {
        rejected: Some(Rejected {
            at: now - 600,
            why: Why::Status,
            reason: String::new(),
            retry_at: Some(retry_at),
        }),
        ..tried(now - 600)
    };
    minutes(
        169..170,
        updater.due_in(&src, &asked(now - 600 + 3 * HOUR), &st),
    );
    assert!(
        updater
            .due_in(&other, &asked(now + 3 * HOUR), &st)
            .is_zero()
    );
    // A time from a clock that was wrong holds for a day at most.
    let day = updater.due_in(&src, &asked(now + 90 * 86_400), &st);
    assert_eq!(day, Duration::from_hours(24));

    // Nothing owed: the next download is at the slot, within six hours.
    st.next = None;
    st.slot = (now + 3 * HOUR) % PERIOD;
    let current = Status {
        checked: now,
        ..Status::default()
    };
    minutes(179..180, updater.due_in(&src, &current, &st));
    // Retries start at an hour and stop growing at six.
    minutes(48..72, updater.backoff(0));
    minutes(96..144, updater.backoff(1));
    minutes(288..432, updater.backoff(9));
}

// --- the task ----------------------------------------------------------------

/// Acceptance 5: the config every CI container, the screenshots and the demo
/// run with (`examples/simulator.toml`) asks no real server for the lists.
#[test]
fn the_simulator_config_downloads_nothing() {
    let text = include_str!("../../../../../examples/simulator.toml");
    let config = ferrospot_config::load_toml(text).unwrap();
    assert!(!Source::from_config(&config).enabled);
}

/// Acceptance 1: with the source on, a hotspot that has only the image's
/// copy downloads soon after it starts and renders the four gateway files.
#[tokio::test]
async fn the_first_download_comes_soon_and_renders_the_gateway_files() {
    let body = doc().to_string();
    let server = Server::always(ok(&body, "\"v1\"")).await;
    let url = server.url("/reflectors.json");
    let dir = TempDir::new("sched-first");
    snapshot(&dir);
    let hourly = Timing {
        gap: Duration::from_hours(1),
        ..timing()
    };
    let rig = Rig::start(dir, hourly, Some(source(&url)));
    until("the status", || rig.dir.status().url == url).await;
    assert_eq!(rig.dir.file().as_deref(), Some(body.as_str()));
    for name in [
        "YSFHosts.json",
        "P25Hosts.json",
        "NXDNHosts.json",
        "M17Hosts.txt",
    ] {
        assert!(rig.dir.0.join(name).is_file(), "{name}");
    }
    let kept = rig.dir.status();
    assert!(kept.slot.is_some_and(|slot| slot < PERIOD), "{kept:?}");
    assert_eq!(kept.tried_url, url);
    assert!(kept.tried > 0 && kept.tried <= kept.checked);
    assert!(!server.request(0).contains("if-none-match"));
    // Done until its slot.
    tokio::time::sleep(Duration::from_millis(250)).await;
    assert_eq!(server.count(), 1);
    assert_eq!(rig.dir.status().slot, kept.slot);
}

#[tokio::test]
async fn a_current_copy_waits_for_its_slot_and_is_then_checked_with_its_validators() {
    let server = Server::always(status(304, "")).await;
    let url = server.url("/reflectors.json");
    let dir = TempDir::new("sched-current");
    seed(&dir, &url, unix_now());
    let rig = Rig::start(dir, timing(), Some(source(&url)));
    tokio::time::sleep(Duration::from_millis(250)).await;
    assert_eq!(server.count(), 0);
    drop(rig);

    // Last checked seven hours ago: the slot has passed.
    let dir = TempDir::new("sched-overdue");
    let seeded = seed(&dir, &url, unix_now() - 7 * HOUR);
    let rig = Rig::start(dir, timing(), Some(source(&url)));
    until("the check", || rig.dir.status().checked > seeded.checked).await;
    assert!(server.request(0).contains("if-none-match: \"v1\""));
    let kept = rig.dir.status();
    assert_eq!((kept.slot, kept.fetched), (seeded.slot, seeded.fetched));
    assert_eq!(rig.dir.file().as_deref(), Some("the last good copy"));
}

/// Acceptance 2 and 3: a failed download keeps the files in use and is
/// retried, but not within the gap, however short the backoff.
#[tokio::test]
async fn a_failure_keeps_the_copy_and_is_not_retried_within_the_gap() {
    let server = Server::always(status(500, "")).await;
    let url = server.url("/reflectors.json");
    let dir = TempDir::new("sched-fail");
    snapshot(&dir);
    let slow = Timing {
        gap: Duration::from_millis(1200),
        ..timing()
    };
    let rig = Rig::start(dir, slow, Some(source(&url)));
    until("the first try", || server.count() == 1).await;
    // The backoff alone would have retried within 50 ms, several times.
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert_eq!(server.count(), 1);
    until("the retry", || server.count() == 2).await;
    assert_eq!(rig.dir.file().as_deref(), Some("the last good copy"));
    assert_eq!(rig.dir.status().rejected.unwrap().why, Why::Status);
}

/// Acceptance 2: a restart doesn't ask the same URL again within the gap.
/// Another URL is asked at once.
#[tokio::test]
async fn a_restart_does_not_ask_the_same_url_again_within_the_gap() {
    let server = Server::always(ok(&doc().to_string(), "\"v1\"")).await;
    let url = server.url("/reflectors.json");
    let asked_before = |tag: &str| {
        let dir = TempDir::new(tag);
        let status = Status {
            tried: unix_now(),
            tried_url: url.clone(),
            ..Status::default()
        };
        write_status(&dir.0, &status).unwrap();
        dir
    };
    let slow = Timing {
        gap: Duration::from_secs(2),
        ..timing()
    };
    let rig = Rig::start(asked_before("sched-restart"), slow, Some(source(&url)));
    tokio::time::sleep(Duration::from_millis(700)).await;
    assert_eq!(server.count(), 0);
    until("the download", || rig.dir.status().url == url).await;
    assert_eq!(server.count(), 1);

    let mine = server.url("/mine.json");
    let rig = Rig::start(asked_before("sched-other"), slow, Some(source(&mine)));
    until("the other URL", || rig.dir.status().url == mine).await;
}

/// Acceptance 2: `Retry-After` wins over a shorter backoff, and is kept in
/// the status file for a restart.
#[tokio::test]
async fn retry_after_is_honoured_and_kept() {
    let body = doc().to_string();
    let server = Server::start(move |n, _| match n {
        0 => status(429, "Retry-After: 2\r\n"),
        _ => ok(&body, "\"v1\""),
    })
    .await;
    let url = server.url("/reflectors.json");
    let rig = Rig::start(TempDir::new("sched-429"), timing(), Some(source(&url)));
    until("the first try", || server.count() == 1).await;
    until("the reason", || rig.dir.status().rejected.is_some()).await;
    let rejected = rig.dir.status().rejected.unwrap();
    assert_eq!(rejected.retry_at, Some(rejected.at + 2));
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert_eq!(server.count(), 1);
    until("the retry", || rig.dir.status().url == url).await;
    assert_eq!(rig.dir.status().rejected, None);
}

/// Acceptance 4: nothing is downloaded without a config or with the source
/// off. Turning it on, or naming another URL, downloads soon; the task ends
/// with the config channel.
#[tokio::test]
async fn the_task_follows_the_config() {
    let server = Server::always(ok(&doc().to_string(), "\"v1\"")).await;
    let url = server.url("/reflectors.json");
    let mut rig = Rig::start(TempDir::new("sched-config"), timing(), None);
    tokio::time::sleep(Duration::from_millis(150)).await;
    let off = Source {
        enabled: false,
        ..source(&url)
    };
    rig.tx.send(Some(off)).unwrap();
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert_eq!(server.count(), 0);
    assert!(!rig.dir.0.join(crate::reflectors::STATUS_FILE).exists());

    rig.tx.send(Some(source(&url))).unwrap();
    until("the download", || rig.dir.status().url == url).await;
    let mine = server.url("/mine.json");
    rig.tx.send(Some(source(&mine))).unwrap();
    until("the other source", || rig.dir.status().url == mine).await;
    assert_eq!(server.count(), 2);
    let second = server.request(1);
    assert!(second.starts_with("get /mine.json "), "{second}");
    assert!(!second.contains("if-none-match"), "{second}");

    let (closed, _) = watch::channel(None);
    drop(std::mem::replace(&mut rig.tx, closed));
    let task = rig.task.take().unwrap();
    let ended = tokio::time::timeout(Duration::from_secs(2), task).await;
    ended.unwrap().unwrap();
}

/// `seed-hostfiles` put a newer image's snapshot over a downloaded copy:
/// the status no longer describes the files, so the next download is asked
/// for whole, soon, and not compared with the old counts.
#[tokio::test]
async fn a_snapshot_seeded_over_a_download_is_downloaded_whole() {
    let server = Server::always(ok(&doc().to_string(), "\"v1\"")).await;
    let url = server.url("/reflectors.json");
    let dir = TempDir::new("sched-seeded");
    let mut seeded = seed(&dir, &url, unix_now() - 100);
    seeded.counts.insert("ysf".into(), 1000);
    write_status(&dir.0, &seeded).unwrap();
    std::fs::write(dir.0.join(GENERATED_AT_FILE), "2026-12-20T00:00:00Z\n").unwrap();
    let rig = Rig::start(dir, timing(), Some(source(&url)));
    until("the download", || rig.dir.status().fetched > seeded.fetched).await;
    assert!(!server.request(0).contains("if-none-match"));
    let kept = rig.dir.status();
    assert_eq!(kept.generated_at.as_deref(), Some("2026-12-24T12:00:00Z"));
    assert_eq!((kept.slot, kept.rejected), (seeded.slot, None));
}
