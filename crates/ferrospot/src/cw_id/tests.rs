//! Tests of the CW ID timer (decision 92): the state machine on a fake
//! clock, the task, the simulator's traffic end to end, and the remote
//! command over MQTT.

use std::sync::{Arc, Mutex};

use super::*;

const MIN: Duration = Duration::from_mins(1);
const INTERVAL: Duration = Duration::from_mins(10);
const CW_ID_JSON: &[u8] = br#"{"MMDVM":{"timestamp":"t","message":"Sending CW ID"}}"#;

/// One line of a [`play`] script.
#[derive(Debug, Clone, Copy)]
enum Ev {
    Call,
    End,
    /// MMDVM-Host's mode; `""` for none reported.
    Mode(&'static str),
    /// MMDVM-Host reported a CW ID.
    Id,
    /// The command could not be sent.
    Fail,
    /// What the timer decides then.
    Is(Step),
}
use Ev::{Call, End, Fail, Id, Is, Mode};
const WAIT: Ev = Is(Step::Wait);
const SEND: Ev = Is(Step::Send);

/// Play `script` (seconds after the start, event) on a timer with the
/// default timings: a 10 s hang, 15 s quiet grace, 5 s to confirm, 30 s retry.
fn play(script: &[(u64, Ev)]) {
    let t0 = Instant::now();
    let mut t = Timer::new(INTERVAL, Pacing::default(), t0);
    let mut air = Air {
        connected: true,
        in_call: false,
        mode: Some("idle".into()),
    };
    for (s, ev) in script {
        let now = t0 + Duration::from_secs(*s);
        match ev {
            Call => air.in_call = true,
            End => air.in_call = false,
            Mode(m) => air.mode = Some((*m).to_owned()).filter(|m| !m.is_empty()),
            Id => t.cw_id_seen(now),
            Fail => t.failed(now),
            Is(step) => assert_eq!(t.poll(now), *step, "at {s} s"),
        }
        t.observe(now, &air);
    }
}

#[test]
fn sends_after_the_interval_at_the_first_gap_never_in_a_call_or_its_hang() {
    play(&[
        (60, Call),
        (60, Mode("DMR")),
        (120, End),
        (130, Mode("idle")),
        (150, Call),
        (150, Mode("DMR")),
        (599, WAIT),
        (600, WAIT), // a call on air
        (720, End),
        (729, WAIT), // the hang time
        (730, WAIT), // MMDVM-Host still in DMR
        (731, Mode("idle")),
        (731, SEND),
        (732, WAIT),
    ]);
}

#[test]
fn without_a_mode_it_goes_by_the_calls() {
    play(&[
        (0, Mode("")),
        (60, Call),
        (599, End),
        (608, WAIT),
        (609, SEND),
    ]);
}

#[test]
fn waits_while_mmdvm_host_is_in_another_mode() {
    play(&[
        (60, Mode("lockout")),
        (1200, WAIT),
        (1201, Mode("idle")),
        (1201, SEND),
    ]);
}

#[test]
fn every_cw_id_starts_the_interval_again() {
    play(&[
        (60, Call),
        (70, End),
        (240, Id), // MMDVM-Host's own idle ID
        (300, Call),
        (310, End),
        (839, WAIT),
        (840, SEND),
        (841, Id), // the one asked for, reported
        (846, WAIT),
        (900, Call),
        (910, End),
        (1440, WAIT),
        (1441, SEND),
    ]);
}

#[test]
fn a_stale_mode_after_an_id_still_holds_the_timer_off() {
    // MMDVM-Host's `idle` was lost: the feed still says DMR after the ID.
    play(&[
        (60, Mode("DMR")),
        (240, Id),
        (900, WAIT),
        (1200, WAIT),
        (1201, Mode("idle")),
        (1201, SEND),
    ]);
}

#[test]
fn an_id_reported_during_a_call_leaves_no_quiet_grace() {
    play(&[(60, Call), (60, Id), (120, End), (660, SEND)]);
}

#[test]
fn an_idle_hotspot_is_left_to_mmdvm_host_unless_its_id_is_late() {
    play(&[(600, WAIT), (614, WAIT), (615, SEND)]);
}

#[test]
fn a_call_that_lost_its_end_stops_counting() {
    play(&[(60, Call), (600, WAIT), (959, WAIT), (960, SEND)]);
}

#[test]
fn a_busy_modem_is_tried_again_at_the_next_gap() {
    play(&[
        (60, Call),
        (70, End),
        (600, SEND),
        (604, WAIT),
        (605, Is(Step::Unconfirmed)),
        (606, WAIT),
        (610, Call),
        (630, End),
        (639, WAIT),
        (640, SEND),
    ]);
}

#[test]
fn a_failed_send_is_tried_again_after_the_retry_time_never_mid_call() {
    play(&[
        (60, Call),
        (70, End),
        (600, SEND),
        (600, Fail),
        (629, WAIT),
        (630, SEND),
    ]);
    play(&[
        (60, Call),
        (70, End),
        (600, SEND),
        (600, Fail),
        (660, Call),
        (700, WAIT),
    ]);
}

#[test]
fn settings_carry_only_a_checked_callsign() {
    let s = Settings::new("N0CALL/P", INTERVAL).expect("a valid callsign");
    assert_eq!(s.command(), "cw N0CALL/P");
    for bad in [
        "",
        "n0call",
        "N0CALL X",
        "N0CALL\nmode idle",
        &"A".repeat(17),
    ] {
        assert_eq!(Settings::new(bad, INTERVAL), None, "{bad:?}");
    }
}

#[test]
fn settings_follow_the_config() {
    let load = |extra: &str| {
        let text = format!("{}\n{extra}", crate::apply::tests::EXAMPLE);
        ferrospot_config::load_toml(&text).expect("a valid config")
    };
    let mut c = load("");
    assert_eq!(Settings::from_config(&c), Settings::new("N0CALL", INTERVAL));
    c.station.cw_id.callsign = Some("N0CALL/P".into());
    c.station.cw_id.interval_min = 5;
    assert_eq!(
        Settings::from_config(&c),
        Settings::new("N0CALL/P", 5 * MIN)
    );
    c.station.cw_id.callsign = Some("bad call".into());
    assert_eq!(
        Settings::from_config(&c),
        None,
        "never an unchecked callsign"
    );
    let mut off = [load(""), load(""), load("")];
    off[0].station.cw_id.enabled = false;
    off[1].modem = Modem::Null; // nothing transmits
    off[2].mqtt = serde_json::from_str(r#"{"mode":"external","host":"broker.lan"}"#)
        .expect("an external broker"); // no remote commands
    for c in off {
        assert_eq!(Settings::from_config(&c), None);
    }
}

#[test]
fn the_hang_and_the_cw_id_message() {
    use ferrospot_config::render::NET_MODE_HANG_S;
    assert_eq!(
        HANG.as_secs(),
        u64::from(RF_MODE_HANG_S.max(NET_MODE_HANG_S))
    );
    assert!(is_cw_id(CW_ID_JSON));
    for not in [
        &br#"{"MMDVM":{"mode":"idle"}}"#[..],
        br#"{"MMDVM":{"message":"Sending CW ID soon"}}"#,
        br#"{"DMR":{"message":"Sending CW ID"}}"#,
        b"Sending CW ID",
    ] {
        assert!(!is_cw_id(not));
    }
}

// --- The task -------------------------------------------------------------

#[test]
fn apply_reads_the_settings_from_disk() {
    let t = crate::apply::tests::TempLayout::new("cw-id");
    std::fs::create_dir_all(t.paths.config.parent().expect("a parent")).expect("mkdir");
    std::fs::write(&t.paths.config, crate::apply::tests::EXAMPLE).expect("write");
    assert!(crate::apply::cw_id_settings(&t.paths).is_some());
    std::fs::write(&t.paths.config, "x").expect("write");
    assert_eq!(crate::apply::cw_id_settings(&t.paths), None);
}

#[test]
fn log_lines_name_the_reason() {
    let s = Settings::new("N0CALL", INTERVAL).expect("valid");
    assert_eq!(
        sending_note(&s),
        "cw_id: no CW ID for 10 min; sending N0CALL in this gap between calls"
    );
    assert!(failed_note("NotConnected").contains("(NotConnected)"));
    let mut failing = false;
    report(&mut failing, "first");
    report(&mut failing, "again");
    assert!(failing);
}

/// A remote that records when it is sent what, and answers `answer`.
#[derive(Debug)]
struct Recorder {
    sent: Mutex<Vec<(Instant, String)>>,
    answer: Result<(), CommandError>,
}

impl Remote for Recorder {
    fn send(&self, command: &str) -> Result<(), CommandError> {
        let mut sent = self.sent.lock().expect("not poisoned");
        sent.push((Instant::now(), command.to_owned()));
        self.answer
    }
}

impl Recorder {
    fn times(&self) -> Vec<Instant> {
        let sent = self.sent.lock().expect("not poisoned");
        sent.iter().map(|(t, _)| *t).collect()
    }
}

/// A connected feed with a call on air, and the timer on it.
fn spawn(
    answer: Result<(), CommandError>,
    settings: Option<Settings>,
) -> (
    Arc<Feed>,
    Arc<Recorder>,
    watch::Sender<Option<Settings>>,
    tokio::task::JoinHandle<()>,
) {
    let feed = Arc::new(Feed::default());
    feed.set_connected(true);
    call(&feed, "start");
    let remote = Arc::new(Recorder {
        sent: Mutex::new(Vec::new()),
        answer,
    });
    let (tx, rx) = watch::channel(settings);
    let task = tokio::spawn(run(
        Arc::clone(&feed),
        Arc::clone(&remote),
        rx,
        Pacing::default(),
    ));
    (feed, remote, tx, task)
}

fn call(feed: &Feed, action: &str) {
    let json = format!(
        r#"{{"DMR":{{"action":"{action}","slot":2,"src_id":7,"dst_id":91,"group":"yes"}}}}"#
    );
    feed.apply("mmdvm-host", json.as_bytes(), "t");
}

#[tokio::test(start_paused = true)]
async fn off_does_nothing_and_an_apply_turns_it_on_and_off() {
    let (feed, remote, tx, task) = spawn(Ok(()), None);
    call(&feed, "end");
    tokio::time::sleep(30 * MIN).await;
    assert_eq!(remote.times(), Vec::<Instant>::new(), "off: nothing sent");

    let on = Instant::now();
    tx.send_replace(Settings::new("N0CALL", INTERVAL));
    call(&feed, "start");
    tokio::time::sleep(MIN).await;
    call(&feed, "end");
    tokio::time::sleep(INTERVAL).await;
    let sent = remote.sent.lock().expect("not poisoned").clone();
    assert_eq!(sent[0].1, "cw N0CALL");
    assert!(sent[0].0 - on >= INTERVAL, "counted from the apply");

    tx.send_replace(None);
    let before = remote.times().len();
    tokio::time::sleep(60 * MIN).await;
    assert_eq!(remote.times().len(), before, "off: nothing more");
    drop(tx);
    task.await.expect("ends with the sender");
}

#[tokio::test(start_paused = true)]
async fn ends_when_the_settings_go_while_on() {
    let (_feed, _remote, tx, task) = spawn(Ok(()), Settings::new("N0CALL", INTERVAL));
    tokio::time::sleep(MIN).await;
    drop(tx);
    task.await.expect("ends with the sender");
}

#[tokio::test(start_paused = true)]
async fn nothing_is_sent_while_the_feed_is_disconnected() {
    let (feed, remote, _tx, _task) = spawn(Ok(()), Settings::new("N0CALL", INTERVAL));
    call(&feed, "end");
    feed.set_connected(false);
    tokio::time::sleep(30 * MIN).await;
    assert_eq!(remote.times(), Vec::<Instant>::new());
}

#[tokio::test(start_paused = true)]
async fn a_failed_send_is_tried_again() {
    let failed = Err(CommandError::Failed);
    let (feed, remote, _tx, _task) = spawn(failed, Settings::new("N0CALL", INTERVAL));
    tokio::time::sleep(TICK).await;
    call(&feed, "end");
    tokio::time::sleep(INTERVAL + RETRY + TICK).await;
    let at = remote.times();
    assert_eq!(at.len(), 2, "{at:?}");
    assert!(at[1] - at[0] >= RETRY, "{at:?}");
}

#[tokio::test(start_paused = true)]
async fn an_unreported_id_is_tried_again_and_a_report_resets() {
    let (feed, remote, _tx, _task) = spawn(Ok(()), Settings::new("N0CALL", INTERVAL));
    tokio::time::sleep(TICK).await;
    call(&feed, "end");
    // Two tries, neither reported (MMDVM-Host stopped).
    tokio::time::sleep(INTERVAL + CONFIRM + RETRY + TICK).await;
    assert_eq!(remote.times().len(), 2);
    // MMDVM-Host's own idle ID: the next one is 10 minutes from it.
    feed.apply("mmdvm-host", CW_ID_JSON, "t");
    let seen = Instant::now();
    call(&feed, "start");
    tokio::time::sleep(Duration::from_millis(1500)).await;
    call(&feed, "end");
    tokio::time::sleep(INTERVAL + 2 * TICK).await;
    let at = remote.times();
    assert_eq!(at.len(), 3, "{at:?}");
    assert!(at[2] - seen >= INTERVAL);
}

// --- End to end: the simulator's traffic ---------------------------------

/// A fake MMDVM-Host remote control. It fails the test if a `cw` lands
/// while the simulator has a call on air or MMDVM-Host in its mode hang
/// (a mode other than idle), and reports each ID on its JSON topic as
/// MMDVM-Host does, except the first, dropped as by a busy modem.
struct FakeHost {
    feed: Arc<Feed>,
    records: Vec<ferrospot_sim::capture::Record>,
    t0: Instant,
    sent: Mutex<Vec<f64>>,
}

impl FakeHost {
    fn busy_at(&self, t: f64) -> bool {
        let (mut idle, mut calls) = (true, 0);
        for r in self.records.iter().take_while(|r| r.t <= t) {
            let ferrospot_sim::capture::Event::Mqtt { payload, .. } = &r.event;
            if let Some(mode) = payload["MMDVM"]["mode"].as_str() {
                idle = mode == "idle";
            }
            for m in ["DMR", "YSF"] {
                match payload[m]["action"].as_str() {
                    Some("start") => calls += 1,
                    Some("end" | "lost") => calls -= 1,
                    _ => {}
                }
            }
        }
        calls > 0 || !idle
    }
}

impl Remote for FakeHost {
    fn send(&self, command: &str) -> Result<(), CommandError> {
        assert_eq!(command, "cw N0CALL");
        let t = (Instant::now() - self.t0).as_secs_f64();
        assert!(
            !self.busy_at(t),
            "a cw at {t} s cut a call or its hang time"
        );
        let mut sent = self.sent.lock().expect("not poisoned");
        sent.push(t);
        if sent.len() > 1 {
            self.feed.apply("mmdvm-host", CW_ID_JSON, "t");
        }
        Ok(())
    }
}

#[tokio::test(start_paused = true)]
async fn simulated_traffic_never_has_a_cw_cut_into_a_call() {
    let feed = Arc::new(Feed::default());
    feed.set_connected(true);
    let records = ferrospot_sim::scenario::generate(7, 3.0 * 3600.0);
    let t0 = Instant::now();
    let host = Arc::new(FakeHost {
        feed: Arc::clone(&feed),
        records: records.clone(),
        t0,
        sent: Mutex::new(Vec::new()),
    });
    let (_tx, rx) = watch::channel(Settings::new("N0CALL", INTERVAL));
    let timer = tokio::spawn(run(
        Arc::clone(&feed),
        Arc::clone(&host),
        rx,
        Pacing::default(),
    ));
    for rec in records {
        tokio::time::sleep_until(t0 + Duration::from_secs_f64(rec.t)).await;
        let ferrospot_sim::capture::Event::Mqtt { topic, payload } = rec.event;
        let service = topic.strip_suffix("/json").unwrap_or(&topic);
        feed.apply(service, &serde_json::to_vec(&payload).expect("JSON"), "now");
    }
    timer.abort();
    let sent = host.sent.lock().expect("not poisoned").clone();
    // Three busy hours: an ID about every 10 minutes, the one after the
    // dropped one at a later gap, and from the first reported one on, gaps
    // of the interval plus at most a call and its hang time.
    assert!(sent.len() >= 15 && sent[1] > sent[0], "{sent:?}");
    let longest = sent[1..]
        .windows(2)
        .map(|w| w[1] - w[0])
        .fold(0.0, f64::max);
    assert!(longest <= (INTERVAL + 3 * MIN).as_secs_f64(), "{sent:?}");
}

// --- The remote command over MQTT ----------------------------------------

#[tokio::test]
async fn the_command_goes_to_mmdvm_host_over_the_embedded_broker() {
    use crate::feed::BrokerTarget;
    use crate::feed::coverage_tests::{FakeBroker, Seen};
    let mut broker = FakeBroker::start().await;
    let feed = Arc::new(Feed::default());
    let target = BrokerTarget::from_config(&Mqtt::Embedded, broker.port, None);
    let (_target_tx, target_rx) = watch::channel(Some(target));
    tokio::spawn(crate::feed::run(Arc::clone(&feed), target_rx));
    let command = |p: &[u8]| Seen::Publish(COMMAND_TOPIC.into(), p.to_vec());
    broker.expect(|s| *s == command(b"modem")).await;
    let fast = Pacing {
        tick: Duration::from_millis(20),
        hang: Duration::from_millis(50),
        quiet_grace: Duration::ZERO,
        ..Pacing::default()
    };
    let (_tx, rx) = watch::channel(Settings::new("N0CALL/P", Duration::from_millis(200)));
    let mut ids = feed.cw_ids();
    tokio::spawn(run(Arc::clone(&feed), Arc::clone(&feed), rx, fast));
    broker.expect(|s| *s == command(b"cw N0CALL/P")).await;
    // MMDVM-Host's report of it reaches the timer through the feed.
    broker.publish("mmdvm-host/json", CW_ID_JSON);
    let changed = tokio::time::timeout(Duration::from_secs(10), ids.changed()).await;
    assert!(changed.is_ok_and(|r| r.is_ok()), "the report arrived");
}
