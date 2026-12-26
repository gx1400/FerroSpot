//! Tests for the clock-sync check (#442), on a scripted source.

use std::collections::VecDeque;
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;

use super::*;
use crate::stream::Kind;

#[test]
fn sixteen_seconds_of_error_is_not_synchronised() {
    use Clock::{Synced, Unknown, Unsynced};
    assert_eq!(Clock::of(Some(0)), Synced);
    assert_eq!(Clock::of(Some(15_999_999)), Synced);
    assert_eq!(Clock::of(Some(16_000_000)), Unsynced);
    assert_eq!(Clock::of(Some(i64::MAX)), Unsynced);
    // Unreadable, or a value the kernel never gives: no guess.
    assert_eq!(Clock::of(None), Unknown);
    assert_eq!(Clock::of(Some(-1)), Unknown);
    assert_eq!(Clock::of(Some(i64::MIN)), Unknown);
    assert_eq!(
        [Unknown.wire(), Synced.wire(), Unsynced.wire()],
        [None, Some(true), Some(false)]
    );
}

/// The real call: whatever this machine's clock says, the answer is one the
/// rule can use. In a sandbox that refuses `adjtimex` it is `None`.
#[test]
fn the_kernel_answers_or_says_nothing() {
    let reading = Kernel.max_error_us();
    if let Some(e) = reading {
        assert!(e >= 0, "{e}");
    }
    #[cfg(not(target_os = "linux"))]
    assert_eq!(reading, None);
    // Asking changes nothing: a second answer is as usable as the first.
    assert_eq!(
        Clock::of(Kernel.max_error_us()) == Clock::Unknown,
        reading.is_none()
    );
}

/// The server's own watch asks the real kernel, and stops with the server.
#[tokio::test(start_paused = true)]
async fn the_server_watches_the_kernel() {
    use crate::apply::tests::{Recorder, TempLayout};
    let t = TempLayout::new("clock-start");
    let state = crate::app::State::new(t.paths.clone(), Arc::new(Recorder::default()));
    start(&state);
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(
        state.feed.hub().clock() == Clock::Unknown,
        Kernel.max_error_us().is_none()
    );
}

/// A scripted [`Source`]: one reading per call, then unreadable.
struct Script(VecDeque<Option<i64>>);

impl Source for Script {
    fn max_error_us(&mut self) -> Option<i64> {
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

/// Unsynced, then synced, then unreadable: one `health` event per change,
/// and the field is left out once the kernel can't be asked.
#[tokio::test(start_paused = true)]
async fn the_watch_reports_each_change_and_clears_by_itself() {
    let feed = Arc::new(Feed::default());
    let mut rx = feed.hub().subscribe();
    let (stop, shutdown) = watch::channel(false);
    let script = Script(
        [
            Some(16_000_000),
            Some(16_000_000),
            Some(120_000),
            Some(120_500),
            None,
        ]
        .into(),
    );
    let done = tokio::spawn(watch(
        script,
        Arc::clone(&feed),
        Duration::from_secs(30),
        shutdown,
    ));
    // The first reading is taken at once.
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(feed.hub().clock(), Clock::Unsynced);
    tokio::time::sleep(Duration::from_secs(30)).await;
    assert_eq!(feed.hub().clock(), Clock::Unsynced);
    tokio::time::sleep(Duration::from_secs(30)).await;
    assert_eq!(feed.hub().clock(), Clock::Synced);
    tokio::time::sleep(Duration::from_secs(60)).await;
    assert_eq!(feed.hub().clock(), Clock::Unknown);
    let events = health_events(&mut rx);
    assert_eq!(events.len(), 3, "{events:?}");
    assert_eq!(events[0]["clock_synced"], false);
    assert_eq!(events[0]["broker_connected"], false);
    assert_eq!(events[1]["clock_synced"], true);
    assert!(events[2].get("clock_synced").is_none(), "{}", events[2]);

    stop.send(true).expect("the watch listens");
    done.await.expect("the watch ends on shutdown");
}

/// Where the kernel can't be asked there is never an event.
#[tokio::test(start_paused = true)]
async fn an_unreadable_clock_says_nothing() {
    let feed = Arc::new(Feed::default());
    let mut rx = feed.hub().subscribe();
    let (stop, shutdown) = watch::channel(false);
    let done = tokio::spawn(watch(
        Script(VecDeque::new()),
        Arc::clone(&feed),
        Duration::from_secs(30),
        shutdown,
    ));
    tokio::time::sleep(Duration::from_secs(95)).await;
    assert_eq!(feed.hub().clock(), Clock::Unknown);
    assert_eq!(health_events(&mut rx), [] as [Value; 0]);
    stop.send(true).expect("the watch listens");
    done.await.expect("the watch ends on shutdown");
}
