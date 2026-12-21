//! The probe's parser and speed loop, with a fake port.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use super::*;

/// A version reply as the modem sends it.
pub(super) fn wire(payload: &[u8]) -> Vec<u8> {
    let mut out = vec![START, u8::try_from(payload.len() + 3).unwrap(), GET_VERSION];
    out.extend_from_slice(payload);
    out
}

/// A protocol 2 payload: version, capabilities, CPU, chip ID, description.
pub(super) fn v2(description: &[u8]) -> Vec<u8> {
    [&[2, 0x5F, 0x01, 2][..], &[0xAB; 16], description].concat()
}

fn found(speed: u32, protocol: u8, description: &str) -> Outcome {
    let description = description.into();
    Outcome::Found {
        speed,
        protocol,
        description,
    }
}

#[test]
fn reads_version_replies() {
    let unknown = Outcome::UnknownProtocol {
        speed: 1,
        protocol: 3,
        message: UNKNOWN_PROTOCOL,
    };
    let cases: [(&[u8], _); 8] = [
        (b"\x01MMDVM_HS_Hat", Some(found(1, 1, "MMDVM_HS_Hat"))),
        // Protocol 1 firmware may send its chip ID after a NUL.
        (b"\x01ZUMspot \x00ABC", Some(found(1, 1, "ZUMspot"))),
        (&v2(b"HS_Dual"), Some(found(1, 2, "HS_Dual"))),
        (&v2(b""), Some(found(1, 2, ""))),
        (b"\x01", Some(found(1, 1, ""))),
        // Our own request read back, and protocol 2 without its header.
        (b"", None),
        (&v2(b"")[..19], None),
        (b"\x03anything", Some(unknown)),
    ];
    for (payload, want) in cases {
        assert_eq!(reply(1, payload), want, "{payload:02X?}");
    }
    assert_eq!(description(b"  a\x07b\r\n "), "ab");
    assert_eq!(description(b"\xFFok"), "\u{FFFD}ok");
    assert_eq!(description(&[b'x'; 300]).len(), MAX_DESCRIPTION);
}

fn frames(bytes: &[u8]) -> Vec<(u8, Vec<u8>)> {
    let mut buf = bytes.to_vec();
    std::iter::from_fn(|| take_frame(&mut buf))
        .map(|f| (f.kind, f.payload))
        .collect()
}

#[test]
fn finds_frames_in_noise_and_waits_for_the_rest() {
    // Noise, then start bytes with lengths no frame can have.
    let bytes = [
        &[0x55, 0xAA, START, 1, START, 2][..],
        &wire(b"\x01ok"),
        &[START, 4, 0x7F, 0],
    ];
    let want = [(GET_VERSION, b"\x01ok".to_vec()), (0x7F, vec![0])];
    assert_eq!(frames(&bytes.concat()), want);
    // A long frame: length byte 0, then the length minus 255.
    let long = [&[START, 0, 49, 0x42][..], &[b'x'; 300]].concat();
    assert_eq!(frames(&long), [(0x42, vec![b'x'; 300])]);
    // Noise alone is dropped, not kept.
    let mut noise = vec![0x55; 600];
    assert_eq!(take_frame(&mut noise), None);
    assert_eq!(noise, [0u8; 0]);
    // Part of a frame is kept until the rest comes.
    for partial in [&[START][..], &[START, 0], &[START, 5, 0], &[START, 0, 1, 0]] {
        let mut buf = partial.to_vec();
        assert_eq!(take_frame(&mut buf), None, "{partial:?}");
        assert_eq!(buf, partial);
    }
}

/// What a fake port does besides answering.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) enum Mode {
    #[default]
    Plain,
    /// Refuses to be set to this speed.
    NoSpeed(u32),
    /// Sends line noise as fast as it is read, or slowly.
    Flood,
    Trickle,
    SendFails,
    /// Can't be opened.
    Fails(Unavailable),
}

/// A fake port, and how it opens: it answers `reply` to a version request
/// at `answers_at`, and notes what it saw in `log`.
#[derive(Debug, Clone, Default)]
pub(super) struct Script {
    pub answers_at: Option<u32>,
    pub reply: Vec<u8>,
    pub mode: Mode,
    pub log: Arc<Mutex<Log>>,
}

pub(super) fn answers(speed: u32, payload: &[u8]) -> Script {
    let reply = wire(payload);
    let answers_at = Some(speed);
    Script {
        answers_at,
        reply,
        ..Script::default()
    }
}

fn acts(mode: Mode) -> Script {
    Script {
        mode,
        ..Script::default()
    }
}

#[derive(Debug)]
struct FakePort {
    script: Script,
    speed: u32,
    inbox: VecDeque<u8>,
}

/// What the fake ports saw: the speeds set, and the bytes delivered at the
/// last one.
#[derive(Debug, Default)]
pub(super) struct Log {
    pub speeds: Vec<u32>,
    delivered: usize,
}

impl Port for FakePort {
    fn set_speed(&mut self, speed: u32) -> io::Result<()> {
        if self.script.mode == Mode::NoSpeed(speed) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        self.speed = speed;
        self.inbox.clear();
        let mut log = self.script.log.lock().unwrap();
        log.speeds.push(speed);
        log.delivered = 0;
        Ok(())
    }

    fn send(&mut self, bytes: &[u8]) -> io::Result<()> {
        if self.script.mode == Mode::SendFails {
            return Err(io::ErrorKind::BrokenPipe.into());
        }
        assert_eq!(bytes, VERSION_REQUEST, "only the version request");
        if self.script.answers_at == Some(self.speed) {
            self.inbox.extend(&self.script.reply);
        }
        Ok(())
    }

    fn receive(&mut self, buf: &mut [u8], _wait: Duration) -> io::Result<usize> {
        // A few bytes at a time, as a UART delivers them.
        let n = match self.script.mode {
            Mode::Flood => buf.len(),
            Mode::Trickle => {
                std::thread::sleep(Duration::from_millis(2));
                1
            }
            _ => self.inbox.len().min(buf.len()).min(4),
        };
        let noise = std::iter::repeat(0x55);
        let bytes = self.inbox.drain(..n.min(self.inbox.len())).chain(noise);
        buf.iter_mut().take(n).zip(bytes).for_each(|(b, v)| *b = v);
        self.script.log.lock().unwrap().delivered += n;
        Ok(n)
    }
}

impl Opener for Script {
    fn open(&self, _path: &Path) -> Result<Box<dyn Port>, Unavailable> {
        if let Mode::Fails(why) = self.mode {
            return Err(why);
        }
        let (script, inbox) = (self.clone(), VecDeque::new());
        Ok(Box::new(FakePort {
            script,
            speed: 0,
            inbox,
        }))
    }
}

pub(super) const FAST: Timing = Timing {
    settle: Duration::ZERO,
    reply_wait: Duration::from_millis(30),
    limit: Duration::from_secs(5),
};

fn run(script: &Script, timing: &Timing) -> (Outcome, Vec<u32>, usize) {
    let outcome = probe(script, Path::new("/dev/ttyACM0"), timing);
    let log = script.log.lock().unwrap();
    (outcome, log.speeds.clone(), log.delivered)
}

fn no_answer(tried: &[u32]) -> Outcome {
    let tried = tried.to_vec();
    let message = NO_ANSWER;
    Outcome::NoAnswer { tried, message }
}

#[test]
fn tries_the_speeds_in_order_until_one_answers() {
    let unknown = Outcome::UnknownProtocol {
        speed: 115_200,
        protocol: 7,
        message: UNKNOWN_PROTOCOL,
    };
    let without_460k = [115_200, 230_400, 57_600, 38_400];
    // The first frame decides: another type is no answer at that speed.
    let other_frame = Script {
        reply: [&[START, 4, 0x7F, 0][..], &wire(b"\x01late")].concat(),
        ..answers(115_200, b"")
    };
    // A port that echoes: our own request comes back before the reply.
    let echo = Script {
        reply: [&VERSION_REQUEST[..], &wire(b"\x01Hat")].concat(),
        ..answers(115_200, b"")
    };
    let cases = [
        (
            answers(230_400, b"\x01Hat"),
            found(230_400, 1, "Hat"),
            &SPEEDS[..3],
        ),
        (Script::default(), no_answer(&SPEEDS), &SPEEDS[..]),
        (
            acts(Mode::NoSpeed(460_800)),
            no_answer(&without_460k),
            &without_460k[..],
        ),
        (answers(115_200, b"\x07new"), unknown, &SPEEDS[..1]),
        (other_frame, no_answer(&SPEEDS), &SPEEDS[..]),
        (echo, found(115_200, 1, "Hat"), &SPEEDS[..1]),
    ];
    for (script, outcome, speeds) in cases {
        let (got, tried, _) = run(&script, &FAST);
        assert_eq!((got, tried), (outcome, speeds.to_vec()), "{script:?}");
    }
}

#[test]
fn reads_noise_for_a_bounded_time_and_length() {
    let flooded = run(&acts(Mode::Flood), &FAST);
    assert_eq!(flooded, (no_answer(&SPEEDS), SPEEDS.to_vec(), READ_CAP));
    let started = Instant::now();
    assert_eq!(run(&acts(Mode::Trickle), &FAST).0, no_answer(&SPEEDS));
    assert!(
        started.elapsed() < FAST.reply_wait * 10,
        "{:?}",
        started.elapsed()
    );
}

#[test]
fn the_whole_probe_is_time_bound() {
    let none = Timing {
        limit: Duration::ZERO,
        ..FAST
    };
    assert_eq!(run(&Script::default(), &none).0, no_answer(&[]));
    // The default: settling and a reply wait at every speed fit the limit,
    // and the limit leaves room under the cap for the close.
    let t = Timing::default();
    assert_eq!(t.reply_wait, Duration::from_secs(1));
    assert!(t.settle + t.reply_wait * 5 <= t.limit, "{t:?}");
    assert!(t.limit + Duration::from_secs(1) <= PROBE_CAP, "{t:?}");
    assert_eq!(PROBE_CAP, Duration::from_secs(10));
}

#[test]
fn never_1200_baud() {
    // The "1200 bps touch": opening and closing an Arduino Due's
    // programming port at 1200 baud erases its flash.
    assert!(!SPEEDS.contains(&1200));
    assert_eq!(SPEEDS, [115_200, 460_800, 230_400, 57_600, 38_400]);
}

#[test]
fn failures_are_reported_in_words() {
    use Unavailable::{InUse, Io, Missing, NotSerial, Permission};
    for reason in [Permission, Missing, NotSerial, InUse, Io] {
        let outcome = run(&acts(Mode::Fails(reason)), &FAST).0;
        let message = reason.message();
        assert_eq!(outcome, Outcome::Unavailable { reason, message });
        assert!(
            message.ends_with('.') && !message.contains("/dev"),
            "{message}"
        );
    }
    assert_eq!(
        run(&acts(Mode::SendFails), &FAST).0,
        Outcome::unavailable(Io)
    );
}

#[test]
fn one_log_line_without_the_modems_words() {
    let unknown = Outcome::UnknownProtocol {
        speed: 57_600,
        protocol: 9,
        message: UNKNOWN_PROTOCOL,
    };
    let cases = [
        (found(115_200, 2, "secret"), "protocol 2 at 115200 baud"),
        (unknown, "unknown protocol 9 at 57600 baud"),
        (no_answer(&[115_200]), "no answer at [115200] baud"),
        (Outcome::unavailable(Unavailable::Io), "unavailable (Io)"),
    ];
    for (outcome, result) in cases {
        let line = log_line(Path::new("/dev/ttyACM0"), &outcome);
        assert_eq!(line, format!("modem probe on /dev/ttyACM0: {result}"));
    }
}
