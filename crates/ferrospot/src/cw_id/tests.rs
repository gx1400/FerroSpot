//! Tests of the CW ID timer (decision 92): the state machine on a fake
//! clock, the task, the simulator's traffic end to end, and the remote
//! command over MQTT.

use std::collections::{BTreeMap, BTreeSet};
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
    /// The feed's link to the broker went down (`false`) or came back.
    Link(bool),
    /// What the timer decides then.
    Is(Step),
    /// Whether it holds calls off, and whether it cut one, after that.
    Flags(bool, bool),
}
use Ev::{Call, End, Fail, Flags, Id, Is, Link, Mode};
const WAIT: Ev = Is(Step::Wait);
const SEND: Ev = Is(Step::Send);
const CUT: Ev = Is(Step::Cut);

/// Play `script` (seconds after the start, event) on a timer for `NZ0P`
/// (3.55 s of CW) with the default timings: a 10 s hang, 15 s quiet grace,
/// 5 s to confirm, 30 s retry. A complete ID went out at the start.
fn play(script: &[(u64, Ev)]) {
    play_from(script, true);
}

/// [`play`], on a timer that saw an ID at the start or (`false`) just
/// started with none seen. Part A's timer: no lead window, no forced ID.
fn play_from(script: &[(u64, Ev)], id_at_start: bool) {
    let part_a = Pacing {
        lead: None,
        ..Pacing::default()
    };
    play_with(script, id_at_start, part_a);
}

/// [`play`] with the default pacing, so with the lead window (#485 part B).
fn play_b(script: &[(u64, Ev)]) {
    play_with(script, true, Pacing::default());
}

fn play_with(script: &[(u64, Ev)], id_at_start: bool, pacing: Pacing) {
    let t0 = Instant::now();
    let s = Settings::new("NZ0P", INTERVAL).expect("a valid callsign");
    let mut t = Timer::new(&s, pacing, t0);
    t.last_id = id_at_start.then_some(t0);
    play_on(t, t0, script);
}

/// [`play_b`] on a timer started after a restart, the last whole ID stored
/// `age` before it (#654).
fn play_resumed(script: &[(u64, Ev)], age: Duration) {
    let t0 = Instant::now();
    let s = Settings::new("NZ0P", INTERVAL).expect("a valid callsign");
    let mut t = Timer::new(&s, Pacing::default(), t0);
    t.resume(age);
    play_on(t, t0, script);
}

fn play_on(mut t: Timer, t0: Instant, script: &[(u64, Ev)]) {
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
            Link(up) => air.connected = *up,
            Is(step) => assert_eq!(t.poll(now), *step, "at {s} s"),
            Flags(hold, cut) => assert_eq!((t.holdoff(), t.id_cut()), (*hold, *cut), "at {s} s"),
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

// --- Cut IDs and restarts (#485) -------------------------------------------

#[test]
fn an_id_counts_once_it_had_time_to_finish() {
    // NZ0P keys up for 3.55 s; with the 2 s margin it counts at 605.55 s.
    play(&[
        (60, Call),
        (70, End),
        (600, SEND),
        (600, Id),
        (605, WAIT),
        (606, WAIT),
        (606, Call), // after the ID: it went out whole
        (620, End),
        (1199, WAIT),
        (1200, SEND),
    ]);
}

#[test]
fn a_call_that_cuts_the_id_short_leaves_it_due_at_the_next_gap() {
    play(&[
        (60, Call),
        (70, End),
        (600, SEND),
        (600, Id),
        (601, Call), // a network call takes the transmitter
        (601, CUT),
        (602, WAIT),
        (630, End),
        (639, WAIT), // never in a call's hang
        (640, SEND),
    ]);
}

#[test]
fn repeated_cuts_keep_the_id_due_until_one_goes_out_whole() {
    play(&[
        (60, Call),
        (70, End),
        (600, SEND),
        (600, Id),
        (603, Call),
        (603, CUT),
        (630, End),
        (640, SEND),
        (640, Id),
        (645, Call), // cut again, 0.55 s before the margin's end
        (645, CUT),
        (660, End),
        (665, Call), // a 5 s turn between overs: no ID
        (680, End),
        (689, WAIT),
        (690, SEND),
        (690, Id),
        (696, WAIT), // whole this time
        (700, Call),
        (710, End),
        (1289, WAIT),
        (1290, SEND), // ten minutes from the whole one
    ]);
}

#[test]
fn another_mode_newly_reported_cuts_the_id_but_a_stale_one_does_not() {
    play(&[(615, SEND), (615, Id), (617, Mode("YSF")), (617, CUT)]);
    play(&[
        (60, Mode("DMR")), // its `idle` lost
        (240, Id),
        (241, WAIT),
        (246, WAIT),
        (300, Mode("idle")),
        (839, WAIT), // the ID at 240 counted: due at 840, not 600
        (840, SEND),
    ]);
}

#[test]
fn an_id_the_feed_could_not_follow_does_not_count() {
    play(&[
        (60, Call),
        (70, End),
        (600, SEND),
        (600, Id),
        (602, Link(false)),
        (603, Link(true)),
        (603, SEND), // not known to be whole: sent again, nothing logged
    ]);
}

#[test]
fn a_new_timer_treats_an_id_as_due_after_the_startup_wait() {
    play_from(&[(59, WAIT), (60, SEND)], false);
    play_from(&[(30, Call), (65, End), (74, WAIT), (75, SEND)], false);
}

#[test]
fn a_restart_loop_sends_no_id_storm() {
    // FerroSpot restarting every 45 s for an hour: never on air long
    // enough for its first ID, so none from the timer.
    let s = Settings::new("NZ0P", INTERVAL).expect("a valid callsign");
    let air = Air {
        connected: true,
        in_call: false,
        mode: Some("idle".into()),
    };
    let t0 = Instant::now();
    let mut sent = 0;
    for start in (0..3600).step_by(45) {
        let mut t = Timer::new(&s, Pacing::default(), t0 + Duration::from_secs(start));
        for s in start..start + 45 {
            let now = t0 + Duration::from_secs(s);
            t.observe(now, &air);
            sent += usize::from(t.poll(now) == Step::Send);
        }
    }
    assert_eq!(sent, 0);
}

// --- No gap at all: the lead window and the limit (#485 part B) ----------

const FORCE: Ev = Is(Step::Force);

#[test]
fn a_call_starting_in_the_lead_window_is_held_off_and_the_id_goes_in_the_gap() {
    // (b): from 1 min before the limit, the first moment with no call on
    // air holds new calls off (MMDVM-Host then drops them, see the end to
    // end tests); the ID goes at the next gap.
    play_b(&[
        (60, Call),
        (70, End),
        (500, Call),
        (539, WAIT),
        (540, WAIT),
        (540, Flags(false, false)), // a call from before: never cut early
        (545, End),
        (546, WAIT),
        (546, Flags(true, false)),
        (554, WAIT), // its hang
        (555, SEND),
        (555, Id),
        (560, WAIT),
        (560, Flags(true, false)),
        (561, WAIT),
        (561, Flags(false, false)), // whole: calls are let in again
    ]);
    // A channel quiet since the last ID still gets MMDVM-Host's own.
    play_b(&[
        (600, WAIT),
        (614, WAIT),
        (615, SEND),
        (615, Flags(false, false)),
    ]);
}

#[test]
fn a_call_still_on_air_at_the_limit_is_cut_and_the_next_id_is_due_ten_minutes_on() {
    play_b(&[
        (60, Call),
        (60, Mode("DMR")),
        (70, End),
        (500, Call),
        (595, WAIT),
        (595, Flags(false, false)),
        (596, FORCE), // (c): held off, then cut 4 s early: keyed by 600
        (596, Flags(true, true)),
        (596, Id),
        (597, End), // its frames dropped: lost
        (597, Mode("idle")),
        (601, WAIT),
        (601, Flags(true, true)),
        (602, WAIT),
        (602, Flags(false, false)), // (d): whole, calls are let in again
        (603, Call),
        (1135, WAIT),
        (1135, Flags(false, false)),
        (1191, WAIT),
        (1192, FORCE), // ten minutes after the ID, less the cut lead
    ]);
    // With no ID known since the start: the lead after the first is due
    // (#654), not ten minutes after the start.
    play_with(
        &[
            (30, Call),
            (115, WAIT),
            (115, Flags(false, false)),
            (116, FORCE),
        ],
        false,
        Pacing::default(),
    );
}

// --- Restarts: the last whole ID stored (#654) ---------------------------

#[test]
fn a_restart_just_before_the_limit_keeps_the_limit_of_the_stored_id() {
    // Restarted 9 min 50 s after the last whole ID, on a channel with no
    // gap: cut at 6 s, so the ID keys up by 10 s, 600 s after the stored one.
    play_resumed(
        &[
            (0, Call),
            (5, WAIT),
            (5, Flags(false, false)),
            (6, FORCE),
            (6, Flags(true, true)),
        ],
        Duration::from_secs(590),
    );
    // Restarted after the limit passed: at once.
    play_resumed(&[(0, Call), (0, FORCE)], Duration::from_millis(599_500));
}

#[test]
fn after_a_restart_the_limit_is_the_stored_id_plus_the_interval_also_on_a_quiet_channel() {
    // Nothing after the start: the channel may have been busy before it,
    // so the ID goes at the first gap a lead before the limit (600 s after
    // the stored ID), with no calls held off.
    play_resumed(&[(479, WAIT), (480, SEND), (480, Flags(false, false))], MIN);
    // Restarted in the lead window, or past the limit: at once, still with
    // no calls held off.
    for age in [Duration::from_secs(570), Duration::from_millis(599_500)] {
        play_resumed(&[(0, SEND), (0, Flags(false, false))], age);
    }
    // Not reported: held off for the next try, as a first ID.
    play_resumed(
        &[
            (480, SEND),
            (485, Is(Step::Unconfirmed)),
            (485, Flags(true, false)),
            (486, SEND),
        ],
        MIN,
    );
    // A call after the start: as within a run, held off in the lead window.
    play_resumed(
        &[
            (100, Call),
            (110, End),
            (479, WAIT),
            (480, SEND),
            (480, Flags(true, false)),
        ],
        MIN,
    );
    // MMDVM-Host's own ID first (its timer started again with it, a
    // quarter of the interval after its start): a channel quiet since that
    // one is left to MMDVM-Host again.
    play_resumed(
        &[
            (150, Id),
            (156, WAIT),
            (479, WAIT),
            (480, WAIT),
            (764, WAIT),
            (765, SEND),
        ],
        MIN,
    );
}

#[test]
fn with_no_id_known_a_quiet_start_is_unchanged_and_a_busy_one_is_held_off() {
    // Quiet: the first ID at 1 min, with no calls held off.
    play_with(
        &[(59, WAIT), (60, SEND), (60, Flags(false, false))],
        false,
        Pacing::default(),
    );
    // Calls: held off at the first moment none is on air from 1 min, and
    // the ID goes at the next gap.
    play_with(
        &[
            (30, Call),
            (65, End),
            (65, WAIT),
            (65, Flags(true, false)),
            (74, WAIT),
            (75, SEND),
        ],
        false,
        Pacing::default(),
    );
    // A first ID MMDVM-Host didn't report: held off for the next try.
    play_with(
        &[
            (60, SEND),
            (65, Is(Step::Unconfirmed)),
            (65, Flags(true, false)),
            (66, SEND),
        ],
        false,
        Pacing::default(),
    );
}

#[test]
fn a_whole_id_is_given_once_to_store_and_a_cut_one_never() {
    let s = Settings::new("NZ0P", INTERVAL).expect("a valid callsign");
    let t0 = Instant::now();
    let at = |secs: u64| t0 + Duration::from_secs(secs);
    let air = Air {
        connected: true,
        in_call: false,
        mode: Some("idle".into()),
    };
    let mut t = Timer::new(&s, Pacing::default(), t0);
    t.cw_id_seen(at(10));
    assert_eq!(t.poll(at(15)), Step::Wait);
    assert_eq!(t.take_whole(), None, "not yet whole");
    t.observe(at(16), &air);
    assert_eq!(t.take_whole(), Some(at(10)));
    assert_eq!(t.take_whole(), None, "once");
    t.cw_id_seen(at(20));
    let call = Air {
        in_call: true,
        ..air
    };
    t.observe(at(21), &call);
    assert_eq!(t.poll(at(30)), Step::Cut);
    assert_eq!(t.take_whole(), None, "cut short");
}

#[test]
fn at_the_limit_the_id_does_not_wait_for_the_hang() {
    play_b(&[
        (60, Call),
        (70, End),
        (500, Call),
        (590, End),
        (591, WAIT),
        (591, Flags(true, false)),
        (595, WAIT),
        (596, SEND), // the cut lead before the limit, in the hang
        (596, Flags(true, false)),
        (597, Is(Step::Unconfirmed)), // skipped: the modem still sending
        (598, SEND),
    ]);
}

#[test]
fn while_held_an_unreported_id_goes_again_and_a_lost_feed_lets_calls_in() {
    play_b(&[
        (60, Call),
        (70, End),
        (540, SEND), // quiet in the window: at once
        (540, Flags(true, false)),
        (545, Is(Step::Unconfirmed)),
        (546, SEND),
        (546, Id),
        (547, Link(false)),
        (547, Flags(false, false)),
        (548, Link(true)),
        (548, SEND),
        (548, Flags(true, false)),
    ]);
}

#[test]
fn a_hold_off_never_sticks() {
    // Locked out: no ID can go, never over it. After twice the lead, calls
    // are let in again, and no hold-off comes for an interval.
    play_b(&[
        (60, Call),
        (70, End),
        (300, Mode("lockout")),
        (540, WAIT),
        (540, Flags(true, false)),
        (600, WAIT),
        (659, WAIT),
        (660, Is(Step::GaveUp)),
        (660, Flags(false, false)),
        (1259, WAIT),
        (1259, Flags(false, false)),
        (1260, WAIT),
        (1260, Flags(true, false)),
    ]);
}

#[test]
fn the_cw_length_follows_the_callsign_at_24_wpm() {
    let ms = |t: &str| cw_length(t).as_millis();
    // 8 + N 8 + Z 14 + 0 22 + P 14 + 5 = 71 units of 50 ms: ~3.6 s on air.
    assert_eq!(ms("NZ0P"), 3550);
    assert_eq!(ms(""), 650, "the leading and trailing silence");
    assert_eq!(ms("E"), 650 + 200);
    assert_eq!(ms("T"), 650 + 300);
    assert_eq!(ms("/"), 650 + 800);
    // PARIS is 50 units with its 7-unit word gap, 4 more than a
    // character's 3: 1.2 s / WPM a unit.
    assert_eq!(ms("PARIS") + 4 * 50, 650 + 50 * 50);
    // Each letter and digit: the longest is 0, and the table as a whole.
    let all = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    let units: Vec<u128> = all.chars().map(|c| ms(&c.to_string()) / 50 - 13).collect();
    assert_eq!(units.iter().max(), Some(&22));
    assert_eq!(units.iter().sum::<u128>(), 462);
    // Anything else counts as long as six dashes.
    assert_eq!(ms("a"), 650 + 1300);
    assert_eq!(
        Settings::new("NZ0P", INTERVAL).map(|s| s.length),
        Some(cw_length("NZ0P"))
    );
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
    let with = |modes: &[&'static str], s: Option<Settings>| {
        s.map(|s| Settings {
            modes: modes.to_vec(),
            ..s
        })
    };
    assert_eq!(
        Settings::from_config(&c),
        with(&["dmr", "ysf"], Settings::new("N0CALL", INTERVAL))
    );
    c.station.cw_id.callsign = Some("N0CALL/P".into());
    c.station.cw_id.interval_min = 5;
    (c.dmr.enabled, c.ysf.enabled, c.dstar.enabled) = (false, false, true);
    assert_eq!(
        Settings::from_config(&c),
        with(&["dstar"], Settings::new("N0CALL/P", 5 * MIN))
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
    assert_eq!(
        CUT_NOTE,
        "cw_id: the CW ID was cut short by a call; trying again at the next gap"
    );
    assert_eq!(
        cut_call_note(&s, Pacing::default(), true),
        "cw_id: a call is still on air 10 min after the last CW ID; cutting it to send N0CALL"
    );
    assert_eq!(
        cut_call_note(&s, Pacing::default(), false),
        "cw_id: a call is still on air 2 min after the start with no CW ID known; \
         cutting it to send N0CALL"
    );
    assert!(HOLD_NOTE.contains("new network calls are dropped"));
    assert!(RELEASE_NOTE.contains("let in again"));
    assert!(gave_up_note(Pacing::default()).contains("in 120 s of holding"));
    assert!(late_note(&s).starts_with("cw_id: sending N0CALL at the limit"));
    assert!(SKIPPED_NOTE.contains("skipped"));
    let pacing = Pacing::default();
    assert_eq!(
        stored_note(last::Stored::Within(Duration::from_secs(590)), &s, pacing),
        "cw_id: the last CW ID went out 590 s ago; the next goes by 10 min after it"
    );
    for (stored, says) in [
        (last::Stored::Missing, "(none stored yet)"),
        (last::Stored::Stale, "over 10 min old"),
        (last::Stored::Unreadable, "can't be read"),
        (last::Stored::Future, "the clock went back"),
    ] {
        let msg = stored_note(stored, &s, pacing);
        assert!(
            msg.contains(says) && msg.ends_with("from 1 min, by 2 min"),
            "{msg}"
        );
    }
    // From the pacing: part A's has no lead, so no limit.
    let odd = Pacing {
        startup: Duration::from_secs(90),
        ..pacing
    };
    let none = last::Stored::Missing;
    assert!(stored_note(none, &s, odd).ends_with("from 90 s, by 150 s"));
    let part_a = Pacing {
        lead: None,
        ..pacing
    };
    assert!(stored_note(none, &s, part_a).ends_with("at the first gap from 1 min"));
    assert!(cut_call_note(&s, part_a, false).contains("on air 1 min after the start"));
    assert!(stalled_note().contains("could not be stored (no answer in 10 s)"));
    assert!(save_note("denied").contains("could not be stored (denied)"));
    assert_eq!(
        ["dmr", "ysf", "dstar"].map(shown_as),
        ["DMR", "YSF", "D-Star"],
        "as the feed names them"
    );
    let mut failing = false;
    report(&mut failing, "first");
    report(&mut failing, "again");
    assert!(failing);
}

/// A remote that records when it is sent what, and answers `answer`.
#[derive(Debug)]
struct Recorder {
    sent: Mutex<Vec<(Instant, String)>>,
    answer: Mutex<Result<(), CommandError>>,
}

impl Remote for Recorder {
    fn send(&self, command: &str) -> Result<(), CommandError> {
        let mut sent = self.sent.lock().expect("not poisoned");
        sent.push((Instant::now(), command.to_owned()));
        *self.answer.lock().expect("not poisoned")
    }
}

impl Recorder {
    fn times(&self) -> Vec<Instant> {
        let sent = self.sent.lock().expect("not poisoned");
        sent.iter().map(|(t, _)| *t).collect()
    }

    /// The commands sent since the last call, in one line.
    fn take(&self) -> String {
        let mut sent = self.sent.lock().expect("not poisoned");
        let sent: Vec<String> = sent.drain(..).map(|(_, c)| c).collect();
        sent.join("; ")
    }
}

/// A connected feed with a call on air, and part A's timer on it.
fn spawn(
    answer: Result<(), CommandError>,
    settings: Option<Settings>,
) -> (
    Arc<Feed>,
    Arc<Recorder>,
    watch::Sender<Option<Settings>>,
    tokio::task::JoinHandle<()>,
) {
    let part_a = Pacing {
        lead: None,
        ..Pacing::default()
    };
    spawn_with(answer, settings, part_a)
}

/// [`spawn`] with `pacing`.
fn spawn_with(
    answer: Result<(), CommandError>,
    settings: Option<Settings>,
    pacing: Pacing,
) -> (
    Arc<Feed>,
    Arc<Recorder>,
    watch::Sender<Option<Settings>>,
    tokio::task::JoinHandle<()>,
) {
    spawn_stored(answer, settings, pacing, Store::default())
}

/// [`spawn_with`], keeping the last ID in `store`.
fn spawn_stored(
    answer: Result<(), CommandError>,
    settings: Option<Settings>,
    pacing: Pacing,
    store: Store,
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
        answer: Mutex::new(answer),
    });
    let (tx, rx) = watch::channel(settings);
    let task = tokio::spawn(run(
        Arc::clone(&feed),
        Arc::clone(&remote),
        rx,
        pacing,
        store,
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
    let first = sent[0].0 - on;
    assert!(
        first >= STARTUP && first < INTERVAL,
        "due soon after the apply: {first:?}"
    );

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
    tokio::time::sleep(STARTUP + RETRY + TICK).await;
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
    tokio::time::sleep(STARTUP + CONFIRM + RETRY + TICK).await;
    assert_eq!(remote.times().len(), 2);
    // MMDVM-Host's own idle ID: the next one is 10 minutes from it.
    feed.apply("mmdvm-host", CW_ID_JSON, "t");
    let seen = Instant::now();
    tokio::time::sleep(cw_length("N0CALL") + MARGIN + TICK).await;
    call(&feed, "start");
    tokio::time::sleep(Duration::from_millis(1500)).await;
    call(&feed, "end");
    tokio::time::sleep(INTERVAL + 2 * TICK).await;
    let at = remote.times();
    assert_eq!(at.len(), 3, "{at:?}");
    assert!(at[2] - seen >= INTERVAL);
}

#[tokio::test(start_paused = true)]
async fn a_cut_id_is_tried_again_at_the_next_gap_not_ten_minutes_later() {
    let (feed, remote, _tx, _task) = spawn(Ok(()), Settings::new("N0CALL", INTERVAL));
    tokio::time::sleep(TICK).await;
    call(&feed, "end");
    tokio::time::sleep(STARTUP + TICK).await;
    assert_eq!(remote.times().len(), 1);
    // Reported, then a network call takes the transmitter 1 s in.
    feed.apply("mmdvm-host", CW_ID_JSON, "t");
    tokio::time::sleep(TICK).await;
    call(&feed, "start");
    tokio::time::sleep(30 * TICK).await;
    call(&feed, "end");
    let end = Instant::now();
    tokio::time::sleep(HANG + 2 * TICK).await;
    let at = remote.times();
    assert_eq!(at.len(), 2, "{at:?}");
    assert!(at[1] - end >= HANG && at[1] - end <= HANG + TICK, "{at:?}");
}

/// Settings for N0CALL with DMR and YSF on, so with a hold-off to send.
fn two_modes() -> Option<Settings> {
    Settings::new("N0CALL", INTERVAL).map(|s| Settings {
        modes: vec!["dmr", "ysf"],
        ..s
    })
}

const HOLD: &str = "disable dmr; disable ysf";
const LET_IN: &str = "enable dmr; enable ysf; mode idle";
/// After its own hold-off: the lockout resets the modes' controllers first.
const LET_IN_HELD: &str = "mode lockout; enable dmr; enable ysf; mode idle";

#[tokio::test(start_paused = true)]
async fn the_hold_off_is_let_go_at_start_when_held_too_long_on_an_apply_and_at_the_end() {
    let (feed, remote, tx, task) = spawn_with(Ok(()), two_modes(), Pacing::default());
    let flags = || {
        let s = feed.snapshot();
        (s.id_holdoff, s.id_cut)
    };
    // Between ticks, so the timer's tick and the test's never coincide.
    tokio::time::sleep(TICK / 2).await;
    // Any hold-off a run that died left is let go, once no call is on air.
    assert_eq!(remote.take(), "");
    call(&feed, "end");
    tokio::time::sleep(TICK).await;
    assert_eq!(remote.take(), LET_IN);
    // A call on air, never a reported ID: cut the cut lead before the
    // limit, and no longer listed on air.
    call(&feed, "start");
    tokio::time::sleep((STARTUP + LEAD).saturating_sub(CUT_LEAD + TICK)).await;
    assert_eq!(remote.take(), format!("{HOLD}; cw N0CALL"));
    assert_eq!(flags(), (true, true));
    assert!(!feed.air().in_call, "the cut call is ended");
    call(&feed, "end"); // its frames dropped
    // Skipped (no report): sent again every 2 s, let go after twice the lead.
    tokio::time::sleep(2 * LEAD).await;
    let sent = remote.take();
    assert!(sent.ends_with(&format!("N0CALL; {LET_IN_HELD}")), "{sent}");
    assert_eq!(sent.matches("cw N0CALL").count(), 59, "{sent}");
    assert_eq!(flags(), (false, false));
    // An interval later (tried at gaps meanwhile), held off again; then
    // an apply.
    tokio::time::sleep(INTERVAL).await;
    assert!(remote.take().contains(HOLD));
    assert!(flags().0);
    tx.send_replace(Settings::new("N0CALL", 5 * MIN).map(|s| Settings {
        modes: vec!["dmr", "ysf"],
        ..s
    }));
    tokio::time::sleep(TICK).await;
    let sent = remote.take();
    assert!(
        sent.ends_with(&format!("{LET_IN_HELD}; {LET_IN}")),
        "the old run's, the new one's: {sent}"
    );
    // None known to the new run: held off by its limit, 2 min.
    tokio::time::sleep(STARTUP + LEAD).await;
    assert!(remote.take().contains(HOLD));
    drop(tx);
    task.await.expect("ends with the sender");
    assert_eq!(remote.take(), LET_IN_HELD);
    assert_eq!(flags(), (false, false));
}

#[tokio::test(start_paused = true)]
async fn a_lost_feed_lets_calls_in_once_it_is_back() {
    let (feed, remote, _tx, _task) = spawn_with(Ok(()), two_modes(), Pacing::default());
    tokio::time::sleep((STARTUP + LEAD).saturating_sub(CUT_LEAD) + TICK / 2).await;
    assert_eq!(remote.take(), format!("{HOLD}; cw N0CALL"));
    call(&feed, "end"); // its frames dropped
    feed.set_connected(false);
    *remote.answer.lock().expect("not poisoned") = Err(CommandError::NotConnected);
    tokio::time::sleep(TICK).await;
    assert!(!feed.snapshot().id_holdoff);
    assert_eq!(remote.take(), "mode lockout", "tried at once");
    // Back: let in, and held off again once the last `cw` had its time.
    feed.set_connected(true);
    *remote.answer.lock().expect("not poisoned") = Ok(());
    tokio::time::sleep(TICK).await;
    assert_eq!(remote.take(), LET_IN_HELD);
    tokio::time::sleep(CONFIRM).await;
    assert!(remote.take().starts_with(&format!("{HOLD}; cw N0CALL")));
    assert!(feed.snapshot().id_holdoff);
}

/// The wall clock of a test: [`base`] at `t0`, then as tokio's (paused).
fn test_store(dir: &crate::apply::tests::TempLayout, t0: Instant) -> Store {
    let clock: last::Clock = Arc::new(move || base() + (Instant::now() - t0));
    Store::with_clock(dir.root.join("data").join(last::FILE), clock)
}

fn base() -> std::time::SystemTime {
    UNIX_EPOCH + Duration::from_secs(1_766_480_000)
}

#[tokio::test(start_paused = true)]
async fn a_run_resumes_from_the_stored_id_and_stores_each_whole_one() {
    let dir = crate::apply::tests::TempLayout::new("cw-id-run");
    let t0 = Instant::now();
    let store = test_store(&dir, t0);
    store
        .save(base() - Duration::from_secs(590))
        .expect("stored");
    let (feed, remote, _tx, _task) =
        spawn_stored(Ok(()), two_modes(), Pacing::default(), store.clone());
    // A call on air since the start (`spawn`'s): cut at 6 s, so the ID
    // keys up by 600 s after the stored one.
    tokio::time::sleep(Duration::from_secs(6) + TICK / 2).await;
    assert_eq!(remote.take(), format!("{HOLD}; cw N0CALL"));
    feed.apply("mmdvm-host", CW_ID_JSON, "t");
    tokio::time::sleep(cw_length("N0CALL") + MARGIN + TICK).await;
    assert_eq!(remote.take(), LET_IN_HELD);
    let stored = std::fs::read_to_string(dir.root.join("data").join(last::FILE));
    assert_eq!(stored.expect("read"), "1766480006500\n", "when it keyed up");
    let age = Instant::now().saturating_duration_since(t0 + Duration::from_millis(6500));
    assert_eq!(store.load(INTERVAL), last::Stored::Within(age));
}

#[tokio::test(start_paused = true)]
async fn a_failed_store_never_stops_the_timer() {
    let dir = crate::apply::tests::TempLayout::new("cw-id-blocked");
    // A file where the data directory should be: nothing reads or writes.
    std::fs::write(dir.root.join("data"), "not a directory").expect("written");
    let store = test_store(&dir, Instant::now());
    assert_eq!(store.load(INTERVAL), last::Stored::Unreadable);
    let (feed, remote, _tx, _task) = spawn_stored(Ok(()), two_modes(), Pacing::default(), store);
    // None known: a call on air since the start is cut the cut lead before
    // 2 min.
    tokio::time::sleep((STARTUP + LEAD).saturating_sub(CUT_LEAD) + TICK / 2).await;
    assert_eq!(remote.take(), format!("{HOLD}; cw N0CALL"));
    for _ in 0..2 {
        feed.apply("mmdvm-host", CW_ID_JSON, "t");
        tokio::time::sleep(cw_length("N0CALL") + MARGIN + TICK).await;
        assert_eq!(remote.take(), LET_IN_HELD, "whole, though not stored");
        // A call from then on: cut again by 10 min after the whole ID.
        call(&feed, "start");
        tokio::time::sleep(INTERVAL.saturating_sub(cw_length("N0CALL") + MARGIN + TICK)).await;
        let sent = remote.take();
        assert!(sent.starts_with(&format!("{HOLD}; cw N0CALL")), "{sent}");
    }
}

/// The log lines of this thread's tasks, from `tracing`, as text.
#[derive(Clone, Default)]
struct Logged(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for Logged {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().expect("not poisoned").extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl Logged {
    /// Log into this from here on, on this thread (a `tokio::test` runs
    /// its tasks on it).
    fn capture(&self) -> tracing::subscriber::DefaultGuard {
        let to = self.clone();
        let subscriber = tracing_subscriber::fmt()
            .with_max_level(tracing::Level::DEBUG)
            .with_ansi(false)
            .without_time()
            .with_writer(move || to.clone())
            .finish();
        tracing::subscriber::set_default(subscriber)
    }

    /// The lines logged since the last call.
    fn take(&self) -> Vec<String> {
        let text = std::mem::take(&mut *self.0.lock().expect("not poisoned"));
        String::from_utf8_lossy(&text)
            .lines()
            .map(str::to_owned)
            .collect()
    }
}

#[tokio::test(start_paused = true)]
async fn a_write_that_hangs_is_logged_and_the_latest_time_goes_after_it() {
    let log = Logged::default();
    let _guard = log.capture();
    let at = |s: u64| UNIX_EPOCH + Duration::from_secs(s);
    let asked = Arc::new(Mutex::new(Vec::new()));
    // Each write waits for a permit; the one of `at(4)` fails.
    let gate = Arc::new(tokio::sync::Semaphore::new(0));
    let (times, written) = watch::channel(UNIX_EPOCH);
    let write = {
        let (asked, gate) = (Arc::clone(&asked), Arc::clone(&gate));
        move |t| {
            asked.lock().expect("not poisoned").push(t);
            let gate = Arc::clone(&gate);
            async move {
                gate.acquire().await.expect("open").forget();
                if t == at(4) {
                    Err("denied".to_owned())
                } else {
                    Ok(())
                }
            }
        }
    };
    let task = tokio::spawn(keep(written, write));
    let asked = || asked.lock().expect("not poisoned").clone();
    times.send_replace(at(1));
    tokio::time::sleep(SAVE_TIMEOUT.saturating_sub(TICK)).await;
    assert_eq!(log.take(), Vec::<String>::new(), "not yet");
    // It hangs: logged once as a warning. Two more IDs meanwhile: the
    // latest is written once it is done, and nothing in between.
    tokio::time::sleep(2 * TICK).await;
    let lines = log.take();
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert!(lines[0].contains("WARN"), "{lines:?}");
    assert!(lines[0].ends_with(&stalled_note()), "{lines:?}");
    times.send_replace(at(2));
    times.send_replace(at(3));
    tokio::time::sleep(SAVE_TIMEOUT).await;
    assert_eq!(asked(), [at(1)], "one write at a time");
    assert_eq!(log.take(), Vec::<String>::new(), "logged once");
    gate.add_permits(1);
    tokio::time::sleep(TICK).await;
    assert_eq!(asked(), [at(1), at(3)], "the latest");
    // A write that fails after one that went through: a warning again,
    // and the next failure in a row at debug level.
    gate.add_permits(1);
    times.send_replace(at(4));
    gate.add_permits(1);
    tokio::time::sleep(TICK).await;
    let lines = log.take();
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert!(lines[0].contains("WARN") && lines[0].ends_with(&save_note("denied")));
    times.send_replace(at(4));
    tokio::time::sleep(SAVE_TIMEOUT + TICK).await;
    let lines = log.take();
    assert!(lines.len() == 1 && lines[0].contains("DEBUG"), "{lines:?}");
    gate.add_permits(1);
    tokio::time::sleep(TICK).await;
    // A time sent just before the run ends is still written.
    times.send_replace(at(5));
    drop(times);
    gate.add_permits(1);
    task.await.expect("ends with the sender");
    assert_eq!(asked(), [at(1), at(3), at(4), at(4), at(5)]);
}

// --- End to end: traffic played into the feed ----------------------------

/// What [`FakeHost`] saw.
#[derive(Debug, Default)]
struct Host {
    /// The modes are disabled: calls are held off.
    held: bool,
    /// The first `cw` is dropped, as by a busy modem.
    busy_first: bool,
    mode: Option<String>,
    /// The calls on air (mode, slot) and whether heard on RF, and those it
    /// dropped.
    on_air: BTreeMap<(String, u64), bool>,
    dropped: BTreeSet<(String, u64)>,
    /// Until when the modem still sends a network call cut by the hold-off.
    tx_until: f64,
    /// Every `cw`, and each ID reported: when, whether a call cut it, and
    /// whether a call or a mode came within its length and the margin.
    cws: Vec<f64>,
    ids: Vec<(f64, bool, bool)>,
    /// Each `enable` (calls let in again), and each `disable` (held off).
    lets_in: Vec<f64>,
    holds: Vec<f64>,
    /// The feed still lists a call on air at the end.
    listed_on_air: bool,
    /// A `cw` in a call or its hang time while calls were let in.
    bad: Vec<f64>,
    /// Calls that started while held off, and calls on air cut by it.
    refused: usize,
    cut: usize,
    /// FerroSpot's restarts.
    restarts: usize,
}

/// A fake MMDVM-Host. It plays MMDVM-Host's messages into the feed and
/// keeps its rules: with the modes disabled (the hold-off) a call that
/// starts is dropped, and a call on air loses its frames; only a network
/// one gets `lost` (from MMDVM-Host's network watchdog), and the modem
/// sends it for 1.75 s more (the watchdog and the `hasTX` poll), skipping
/// any `cw` meanwhile. A `cw` switches to idle and is reported. A call
/// starting within an ID's length cuts it, as on the air.
struct FakeHost {
    feed: Arc<Feed>,
    t0: Instant,
    host: Mutex<Host>,
}

impl FakeHost {
    fn now(&self) -> f64 {
        (Instant::now() - self.t0).as_secs_f64()
    }

    fn apply(&self, payload: &serde_json::Value) {
        let bytes = serde_json::to_vec(payload).expect("JSON");
        self.feed.apply("mmdvm-host", &bytes, "now");
    }

    /// Play one of MMDVM-Host's messages, unless it would have dropped it.
    fn play(&self, payload: &serde_json::Value) {
        let now = self.now();
        let mut h = self.host.lock().expect("not poisoned");
        for m in ["DMR", "YSF"] {
            let Some(action) = payload[m]["action"].as_str() else {
                continue;
            };
            let call = (m.to_owned(), payload[m]["slot"].as_u64().unwrap_or(0));
            if action == "start" && h.held {
                h.refused += 1;
                h.dropped.insert(call);
                return;
            } else if action == "start" {
                h.taken(now, true);
                h.on_air.insert(call, payload[m]["source"] == "rf");
            } else if h.on_air.remove(&call).is_none() && h.dropped.remove(&call) {
                return;
            }
        }
        if let Some(mode) = payload["MMDVM"]["mode"].as_str() {
            if h.held && mode != "idle" {
                return;
            }
            h.taken(now, mode != "idle");
            h.mode = Some(mode.to_owned());
        }
        drop(h);
        self.apply(payload);
    }
}

impl Host {
    /// A call starting or a mode other than idle (`taken`) at `now`: it cuts
    /// an ID within its length, and the timer sees it within the margin.
    fn taken(&mut self, now: f64, taken: bool) {
        let length = cw_length("N0CALL").as_secs_f64();
        if let Some(id) = self.ids.last_mut().filter(|_| taken) {
            id.1 |= now - id.0 < length;
            id.2 |= now - id.0 < length + MARGIN.as_secs_f64();
        }
    }
}

impl Remote for FakeHost {
    fn send(&self, command: &str) -> Result<(), CommandError> {
        let now = self.now();
        let mut h = self.host.lock().expect("not poisoned");
        let mut out = Vec::new();
        if command.starts_with("disable ") {
            h.held = true;
            h.holds.push(now);
            for ((m, slot), rf) in std::mem::take(&mut h.on_air) {
                h.cut += 1;
                if !rf {
                    out.push(serde_json::json!({ m.clone(): {"action": "lost", "slot": slot} }));
                    h.tx_until = now + 1.75;
                }
                h.dropped.insert((m, slot));
            }
        } else if command.starts_with("enable ") {
            h.held = false;
            h.lets_in.push(now);
        } else if let Some(mode) = command.strip_prefix("mode ") {
            h.mode = Some(mode.into());
            out.push(serde_json::json!({"MMDVM": {"mode": mode}}));
        } else {
            assert_eq!(command, "cw N0CALL");
            let busy = !h.on_air.is_empty() || h.mode.as_deref().is_some_and(|m| m != "idle");
            if busy && !h.held {
                h.bad.push(now);
            }
            h.cws.push(now);
            h.mode = Some("idle".into());
            out.push(serde_json::json!({"MMDVM": {"mode": "idle"}}));
            if h.cws.len() > usize::from(h.busy_first) && now >= h.tx_until {
                h.ids.push((now, false, false));
                out.push(serde_json::from_slice(CW_ID_JSON).expect("JSON"));
            }
        }
        drop(h);
        for p in &out {
            self.apply(p);
        }
        Ok(())
    }
}

/// Play `records` against the timer with DMR and YSF on and the default
/// pacing; what the fake MMDVM-Host saw. `busy_first`: it drops the first
/// `cw`, as a busy modem does.
async fn play_traffic(records: Vec<ferrospot_sim::capture::Record>, busy_first: bool) -> Host {
    play_restarting(records, busy_first, None).await
}

/// [`play_traffic`], the last ID kept in a file; with `restart`, FerroSpot
/// is restarted that many seconds after each whole ID (#654).
async fn play_restarting(
    records: Vec<ferrospot_sim::capture::Record>,
    busy_first: bool,
    restart: Option<f64>,
) -> Host {
    let feed = Arc::new(Feed::default());
    feed.set_connected(true);
    let t0 = Instant::now();
    let host = Arc::new(FakeHost {
        feed: Arc::clone(&feed),
        t0,
        host: Mutex::new(Host {
            busy_first,
            ..Host::default()
        }),
    });
    let dir = crate::apply::tests::TempLayout::new("cw-id-traffic");
    let store = test_store(&dir, t0);
    let (_tx, rx) = watch::channel(two_modes());
    let start = || {
        tokio::spawn(run(
            Arc::clone(&feed),
            Arc::clone(&host),
            rx.clone(),
            Pacing::default(),
            store.clone(),
        ))
    };
    let mut timer = start();
    let (mut restarts, mut restarted_after) = (0, 0.0);
    for rec in records {
        tokio::time::sleep_until(t0 + Duration::from_secs_f64(rec.t)).await;
        let whole = {
            let h = host.host.lock().expect("not poisoned");
            h.ids.iter().rev().find(|id| !id.1).map(|id| id.0)
        };
        if let (Some(after), Some(id)) = (restart, whole)
            && id > restarted_after
            && host.now() >= id + after
        {
            timer.abort();
            let _ = timer.await;
            timer = start();
            (restarts, restarted_after) = (restarts + 1, id);
        }
        let (topic, payload) = rec.event.into_mqtt().expect("MQTT record");
        match topic.strip_suffix("/json").unwrap_or(&topic) {
            "mmdvm-host" => host.play(&payload),
            service => feed.apply(service, &serde_json::to_vec(&payload).expect("JSON"), "now"),
        }
    }
    timer.abort();
    let mut h = std::mem::take(&mut *host.host.lock().expect("not poisoned"));
    h.listed_on_air = feed.air().in_call;
    h.restarts = restarts;
    h
}

/// Whole IDs (from `first`, or the start) at most `INTERVAL` apart, also
/// across FerroSpot's restarts (#654): each keyed up by its limit
/// (`FakeHost` reports an ID as it keys up, after any `cw` it skipped), so
/// on air whole by the limit plus its length. And no `cw` sooner than
/// `INTERVAL - LEAD` after an ID the timer saw go out whole: an ID storm is
/// worse than a late ID.
fn assert_ids_by_the_limit(h: &Host, at_least: usize, first: usize) {
    assert!(h.bad.is_empty(), "a cw in a call or its hang: {h:?}");
    let whole: Vec<f64> = h.ids.iter().filter(|id| !id.1).map(|id| id.0).collect();
    assert!(whole.len() >= at_least, "{h:?}");
    let from_start: Vec<f64> = [0.0].into_iter().chain(whole).skip(first).collect();
    let longest = from_start
        .windows(2)
        .map(|w| w[1] - w[0])
        .fold(0.0, f64::max);
    assert!(longest <= INTERVAL.as_secs_f64(), "{longest} s: {h:?}");
    let soonest = INTERVAL.saturating_sub(LEAD).as_secs_f64();
    for id in h.ids.iter().filter(|id| !id.2) {
        let next = h.cws.iter().find(|&&t| t > id.0);
        assert!(
            next.is_none_or(|t| t - id.0 >= soonest),
            "a cw at {next:?} s after the whole ID at {} s: {h:?}",
            id.0
        );
    }
}

#[tokio::test(start_paused = true)]
async fn simulated_traffic_never_has_a_cw_cut_into_a_call() {
    // Three busy hours with 2 to 15 s between calls: a `cw` lands in a call
    // or its hang only while calls are held off (at the limit), and every
    // whole ID comes within the interval of the one before.
    // The first ID is dropped as by a busy modem.
    let h = play_traffic(ferrospot_sim::scenario::generate(7, 3.0 * 3600.0), true).await;
    assert_ids_by_the_limit(&h, 17, 1);
    assert!(h.refused > 0, "{h:?}");
}

/// Back-to-back overs on one DMR timeslot, as on rig-pi5 on 2026-12-21
/// (#485): 20 to 155 s each, turns of 1 to 9 s, under the 10 s hang.
fn nonstop(seconds: f64) -> Vec<ferrospot_sim::capture::Record> {
    let overs = [20.0, 155.0, 48.0, 90.0, 33.0, 120.0, 75.0, 61.0, 140.0];
    let turns = [2.0, 7.0, 4.0, 9.0, 1.0, 5.0, 3.0];
    let record = |t: f64, payload| ferrospot_sim::capture::Record {
        t,
        event: ferrospot_sim::capture::Event::Mqtt {
            topic: "mmdvm-host/json".into(),
            payload,
        },
    };
    let (mut t, mut out) = (1.0, Vec::new());
    for i in 0.. {
        if t >= seconds {
            break;
        }
        out.push(record(t, serde_json::json!({"MMDVM": {"mode": "DMR"}})));
        let start = serde_json::json!({"action": "start", "slot": 1, "src_id": 3_100_000 + i,
            "dst_id": 313_136, "group": "yes"});
        out.push(record(t, serde_json::json!({ "DMR": start })));
        t += overs[i % overs.len()];
        out.push(record(
            t,
            serde_json::json!({"DMR": {"action": "end", "slot": 1}}),
        ));
        t += turns[i % turns.len()];
    }
    out
}

#[tokio::test(start_paused = true)]
async fn back_to_back_overs_still_get_a_whole_id_by_the_limit() {
    // (a): on main this trace held the ID off for 1063.7 s.
    let h = play_traffic(nonstop(3600.0), false).await;
    assert_ids_by_the_limit(&h, 6, 0);
    assert!(h.refused > 0 && h.cut > 0, "{h:?}");
}

/// An MMDVM-Host message at `t` s, for [`play_traffic`].
fn host_record(t: f64, payload: serde_json::Value) -> ferrospot_sim::capture::Record {
    ferrospot_sim::capture::Record {
        t,
        event: ferrospot_sim::capture::Event::Mqtt {
            topic: "mmdvm-host/json".into(),
            payload,
        },
    }
}

/// A looped talkgroup as rig-pi5 relayed it (2026-12-22): network bursts
/// `on` s long with `off` s between them, for `seconds`, each its own call.
/// The gaps are shorter than a tick, so the timer rarely or never sees one.
fn bursts(on: f64, off: f64, seconds: f64) -> Vec<ferrospot_sim::capture::Record> {
    let start = serde_json::json!({"DMR": {"action": "start", "source": "network",
        "slot": 2, "src_id": 3_100_000, "dst_id": 91, "group": "yes"}});
    let mut out = Vec::new();
    let mut t = 0.5;
    while t < seconds {
        out.push(host_record(
            t,
            serde_json::json!({"MMDVM": {"mode": "DMR"}}),
        ));
        out.push(host_record(t, start.clone()));
        out.push(host_record(
            t + on,
            serde_json::json!({"DMR": {"action": "end", "slot": 2}}),
        ));
        t += on + off;
    }
    out
}

#[tokio::test(start_paused = true)]
async fn network_bursts_with_no_gap_a_tick_sees_still_get_an_id_each_interval() {
    // 40 min, longer than twice the interval. 0.8 s on, 0.1 s off as on the
    // rig: a tick lands in a gap now and then, and the hold-off starts
    // there. 0.9 s on, 0.1 s off: every tick (on whole seconds) sees a
    // call, so the hold-off comes only with the cut, `CUT_LEAD` before the
    // limit.
    for (on, cuts) in [(0.8, false), (0.9, true)] {
        let h = play_traffic(bursts(on, 0.1, 2400.0), false).await;
        assert_ids_by_the_limit(&h, 4, 0);
        assert!(h.refused > 0 && (h.cut > 0) == cuts, "{on} s on: {h:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_restart_9_min_50_s_after_each_id_still_gets_the_next_by_the_limit() {
    // #654: on streams with no gap (0.9 s on, 0.1 s off: no tick sees one;
    // 0.8 s on: some do), FerroSpot restarted 590 s after each whole ID.
    // The stored ID keeps every gap, across each restart, within 600 s.
    for on in [0.8, 0.9] {
        let h = play_restarting(bursts(on, 0.1, 2400.0), false, Some(590.0)).await;
        assert_ids_by_the_limit(&h, 4, 0);
        assert!(h.restarts >= 3, "{on} s on: {h:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_restart_on_a_busy_channel_that_then_goes_quiet_still_gets_the_next_id_by_the_limit() {
    // #660: no gap a tick sees until 610 s, then quiet (MMDVM-Host idle),
    // and FerroSpot restarted 500 s after the first whole ID. The channel
    // was busy after the stored ID, so the next goes by 600 s after it
    // (not 615 s), at the first gap a lead before, with no calls held off.
    let mut records = bursts(0.9, 0.1, 610.0);
    let idle = serde_json::json!({"MMDVM": {"mode": "idle"}});
    records.extend((611..1000).map(|t| host_record(f64::from(t), idle.clone())));
    let h = play_restarting(records, false, Some(500.0)).await;
    assert_ids_by_the_limit(&h, 2, 0);
    assert_eq!(h.restarts, 1, "{h:?}");
    assert!(h.holds.iter().all(|&t| t < 611.0), "none once quiet: {h:?}");
}

#[tokio::test(start_paused = true)]
async fn an_rf_over_across_the_limit_is_ended_and_calls_are_let_in_after_the_id() {
    // The timer's first ID goes at 60 s, so the limit is 660 s. A local over
    // starts at 640 s and runs on: once DMR is disabled MMDVM-Host
    // publishes no end for it.
    let over = serde_json::json!({"DMR": {"action": "start", "source": "rf", "slot": 2,
        "src_id": 3_100_001, "dst_id": 91, "group": "yes"}});
    let h = play_traffic(
        vec![
            host_record(640.0, serde_json::json!({"MMDVM": {"mode": "DMR"}})),
            host_record(640.0, over),
            host_record(700.0, serde_json::json!({"MMDVM": {"mode": "idle"}})),
        ],
        false,
    )
    .await;
    assert_ids_by_the_limit(&h, 2, 0);
    assert_eq!(h.cut, 1, "{h:?}");
    let id = h.ids.last().expect("an ID").0;
    assert!((656.0..=660.0).contains(&id), "keyed by the limit: {h:?}");
    let let_in = *h.lets_in.last().expect("let in");
    let whole = (cw_length("N0CALL") + MARGIN + TICK).as_secs_f64();
    assert!(
        let_in > id && let_in - id <= whole,
        "right after the ID: {h:?}"
    );
    assert!(
        !h.listed_on_air,
        "the over is no longer listed on air: {h:?}"
    );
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
        startup: Duration::from_millis(200),
        ..Pacing::default()
    };
    let (_tx, rx) = watch::channel(Settings::new("N0CALL/P", Duration::from_millis(200)));
    let mut ids = feed.cw_ids();
    tokio::spawn(run(
        Arc::clone(&feed),
        Arc::clone(&feed),
        rx,
        fast,
        Store::default(),
    ));
    broker.expect(|s| *s == command(b"cw N0CALL/P")).await;
    // MMDVM-Host's report of it reaches the timer through the feed.
    broker.publish("mmdvm-host/json", CW_ID_JSON);
    let changed = tokio::time::timeout(Duration::from_secs(10), ids.changed()).await;
    assert!(changed.is_ok_and(|r| r.is_ok()), "the report arrived");
}
