#![allow(clippy::unwrap_used)] // test helper outside #[test]

//! `ferrospot-sim modem --replay` answers MMDVM-Host's open sequence from a
//! serial capture, over a real pseudo-terminal.

use std::fs::File;
use std::io::{BufReader, Read as _, Write as _};
use std::path::PathBuf;
use std::time::Duration;

use clap::Parser as _;
use ferrospot_sim::capture::{self, Direction, Event};
use ferrospot_sim::modem;

/// Recorded from `ferrospot-sim modem --record` while a host opened it the
/// way MMDVM-Host does (version, frequency, configuration, mode, status).
const FIXTURE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/modem-open.jsonl"
);

#[derive(clap::Parser)]
struct Cli {
    #[command(flatten)]
    options: modem::Options,
}

/// Each request in the fixture with the bytes the modem sent after it.
fn exchanges() -> Vec<(Vec<u8>, Vec<u8>)> {
    let records = capture::read(BufReader::new(File::open(FIXTURE).unwrap())).unwrap();
    let mut out: Vec<(Vec<u8>, Vec<u8>)> = Vec::new();
    for record in records {
        let Event::Serial { dir, frame } = record.event else {
            panic!("only serial records in the fixture"); // coverage: ignore assertion arm, the fixture holds serial records only
        };
        match (dir, out.last_mut()) {
            (Direction::FromModem, Some((_, answer))) => answer.extend(frame),
            _ => out.push((frame, Vec::new())),
        }
    }
    out
}

#[test]
fn the_fixture_answers_the_open_sequence_in_order() {
    let exchanges = exchanges();
    // GET_VERSION, SET_FREQ, SET_CONFIG, SET_MODE, then GET_STATUS polls.
    let kinds: Vec<u8> = exchanges.iter().map(|(request, _)| request[2]).collect();
    assert_eq!(kinds, [0x00, 0x04, 0x02, 0x03, 0x01, 0x01]);
    assert!(exchanges.iter().all(|(_, answer)| !answer.is_empty()));

    let dir = std::env::temp_dir().join(format!("ferrospot-sim-replay-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let link: PathBuf = dir.join("modem");
    let cli = Cli::try_parse_from([
        "modem",
        "--replay",
        FIXTURE,
        "--link",
        link.to_str().unwrap(),
    ])
    .unwrap();
    std::thread::spawn(move || modem::run(&cli.options));
    for _ in 0..500 {
        if link.exists() {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }

    let mut host = File::options().read(true).write(true).open(&link).unwrap();
    // A host that keeps polling past the recording gets the last status again.
    let last = exchanges.last().cloned().unwrap();
    for (request, answer) in exchanges.iter().chain([&last, &last]) {
        host.write_all(request).unwrap();
        let mut got = vec![0; answer.len()];
        host.read_exact(&mut got).unwrap();
        assert_eq!(&got, answer, "answer to {request:02x?}");
    }
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn replay_refuses_simulation_options_and_bad_captures() {
    for conflict in [["--fault", "no-answer"], ["--protocol", "2"]] {
        let args = ["modem", "--replay", FIXTURE, conflict[0], conflict[1]];
        assert!(Cli::try_parse_from(args).is_err(), "{conflict:?}");
    }
    let missing = Cli::try_parse_from(["modem", "--replay", "/nonexistent.jsonl"]).unwrap();
    assert!(modem::run(&missing.options).is_err());
}
