//! Serial captures: recording the frames on the link, and answering the host
//! from a recording instead of simulating a modem.

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::fs::File;
use std::io::{self, BufReader, BufWriter, Write};
use std::path::Path;
use std::time::Duration;

use anyhow::Context as _;

use super::frame::Frame;
use crate::capture::{self, Direction, Event, Record};

/// Writes every frame to and from the host to a capture.
pub struct Recorder {
    out: Box<dyn Write + Send>,
    records: usize,
}

impl std::fmt::Debug for Recorder {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Recorder")
            .field("records", &self.records)
            .finish_non_exhaustive()
    }
}

impl Recorder {
    /// Record to a new file. An existing file is never overwritten, so a
    /// fixture can't be lost to a mistyped path.
    pub fn create(path: &Path) -> io::Result<Self> {
        let file = File::options().write(true).create_new(true).open(path)?;
        Ok(Self::new(BufWriter::new(file)))
    }

    pub fn new(out: impl Write + Send + 'static) -> Self {
        Self {
            out: Box::new(out),
            records: 0,
        }
    }

    /// Record `frame`, `t` after the modem started. Past
    /// [`capture::MAX_RECORDS`] frames are dropped, so the capture stays
    /// readable.
    pub fn frame(&mut self, t: Duration, dir: Direction, frame: &Frame) -> io::Result<()> {
        if self.records >= capture::MAX_RECORDS {
            if self.records == capture::MAX_RECORDS {
                let msg = format!("capture full at {} frames, recording stopped", self.records);
                tracing::warn!("{msg}");
                self.records += 1;
            }
            return Ok(());
        }
        let record = Record {
            // Microseconds are plenty for a serial link, and read cleanly.
            t: (t.as_secs_f64() * 1e6).round() / 1e6,
            event: Event::Serial {
                dir,
                frame: frame.encode().map_err(io::Error::other)?,
            },
        };
        capture::write(&mut self.out, std::slice::from_ref(&record))?;
        self.records += 1;
        Ok(())
    }

    /// Write out what is buffered, so a stopped modem leaves a whole capture.
    pub fn flush(&mut self) -> io::Result<()> {
        self.out.flush()
    }
}

/// Answers the host with recorded replies. Each request gets the frames the
/// modem sent after the same kind of request in the recording, in recorded
/// order; once those run out, the last ones are sent again (a host polls
/// status more often than any recording lasts). Timing isn't reproduced:
/// replies go out as soon as the request arrives.
#[derive(Debug)]
pub struct Replay {
    answers: BTreeMap<u8, VecDeque<Vec<Frame>>>,
    unanswered: BTreeSet<u8>,
}

impl Replay {
    /// Read the serial records of a capture file.
    pub fn load(path: &Path) -> anyhow::Result<Self> {
        let file = File::open(path).with_context(|| format!("opening {}", path.display()))?;
        let records = capture::read(BufReader::new(file))
            .with_context(|| format!("reading {}", path.display()))?;
        Self::new(&records).with_context(|| format!("replaying {}", path.display()))
    }

    pub fn new(records: &[Record]) -> anyhow::Result<Self> {
        let mut answers: BTreeMap<u8, VecDeque<Vec<Frame>>> = BTreeMap::new();
        let mut current = None;
        let (mut early, mut other) = (0_usize, 0_usize);
        for (i, record) in records.iter().enumerate() {
            let Event::Serial { dir, frame } = &record.event else {
                other += 1;
                continue;
            };
            let frame = Frame::from_wire(frame)
                .map_err(anyhow::Error::msg)
                .with_context(|| format!("record {}", i + 1))?;
            match dir {
                Direction::ToModem => {
                    answers.entry(frame.kind).or_default().push_back(Vec::new());
                    current = Some(frame.kind);
                }
                Direction::FromModem => {
                    match current.and_then(|k| answers.get_mut(&k)?.back_mut()) {
                        Some(reply) => reply.push(frame),
                        None => early += 1,
                    }
                }
            }
        }
        anyhow::ensure!(!answers.is_empty(), "no frames to the modem in the capture");
        if early + other > 0 {
            let msg = format!(
                "{early} modem frames before the first request and {other} non-serial records skipped"
            );
            tracing::warn!("{msg}");
        }
        Ok(Self {
            answers,
            unanswered: BTreeSet::new(),
        })
    }

    /// The recorded answer to `request`.
    pub fn handle(&mut self, request: &Frame) -> Vec<Frame> {
        let Some(queue) = self.answers.get_mut(&request.kind) else {
            if self.unanswered.insert(request.kind) {
                let msg = format!("no {:#04x} request in the recording", request.kind);
                tracing::warn!("{msg}");
            }
            return Vec::new();
        };
        if queue.len() > 1 {
            queue.pop_front().unwrap_or_default()
        } else {
            queue.front().cloned().unwrap_or_default()
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    fn serial(t: f64, dir: Direction, frame: &Frame) -> Record {
        Record {
            t,
            event: Event::Serial {
                dir,
                frame: frame.encode().unwrap(),
            },
        }
    }

    fn ask(kind: u8) -> Frame {
        Frame::new(kind, [])
    }

    fn reply(kind: u8, byte: u8) -> Frame {
        Frame::new(kind, [byte])
    }

    #[test]
    fn answers_each_kind_in_recorded_order_then_repeats_the_last() {
        use Direction::{FromModem, ToModem};
        let records = [
            // Unsolicited before any request: skipped.
            serial(0.0, FromModem, &reply(0x01, 9)),
            Record {
                t: 0.0,
                event: Event::Mqtt {
                    topic: "mmdvm-host/json".into(),
                    payload: serde_json::json!({}),
                },
            },
            serial(0.1, ToModem, &ask(0x00)),
            serial(0.1, FromModem, &reply(0x00, 1)),
            serial(0.2, ToModem, &ask(0x01)),
            serial(0.2, FromModem, &reply(0x01, 1)),
            serial(0.3, ToModem, &ask(0x18)),
            serial(0.4, ToModem, &ask(0x01)),
            serial(0.4, FromModem, &reply(0x01, 2)),
            serial(0.4, FromModem, &reply(0x18, 7)),
        ];
        let mut replay = Replay::new(&records).unwrap();
        assert_eq!(replay.handle(&ask(0x00)), [reply(0x00, 1)]);
        assert_eq!(replay.handle(&ask(0x18)), []);
        assert_eq!(replay.handle(&ask(0x01)), [reply(0x01, 1)]);
        let last = [reply(0x01, 2), reply(0x18, 7)];
        assert_eq!(replay.handle(&ask(0x01)), last);
        assert_eq!(replay.handle(&ask(0x01)), last);
        assert_eq!(replay.handle(&ask(0x00)), [reply(0x00, 1)]);
        // Never recorded: no answer, warned once.
        assert_eq!(replay.handle(&ask(0x03)), []);
        assert_eq!(replay.handle(&ask(0x03)), []);
        assert_eq!(replay.unanswered.len(), 1);
    }

    #[test]
    fn a_capture_without_requests_or_with_a_bad_frame_is_refused() {
        let only_replies = [serial(0.0, Direction::FromModem, &reply(0x00, 1))];
        assert!(Replay::new(&only_replies).is_err());
        let bad = [Record {
            t: 0.0,
            event: Event::Serial {
                dir: Direction::ToModem,
                frame: vec![0xE0, 9],
            },
        }];
        let err = Replay::new(&bad).unwrap_err();
        assert!(format!("{err:#}").starts_with("record 1: "), "{err:#}");
        let missing = Path::new("/nonexistent/capture.jsonl");
        assert!(Replay::load(missing).is_err());
    }

    #[derive(Clone, Default)]
    pub(crate) struct Shared(pub(crate) std::sync::Arc<std::sync::Mutex<Vec<u8>>>);

    impl Write for Shared {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn records_frames_until_the_capture_is_full() {
        let out = Shared::default();
        let mut recorder = Recorder::new(out.clone());
        assert!(format!("{recorder:?}").contains("records: 0"));
        let t = Duration::from_nanos(250_000_400);
        recorder.frame(t, Direction::ToModem, &ask(0x01)).unwrap();
        recorder.flush().unwrap();
        let text = String::from_utf8(out.0.lock().unwrap().clone()).unwrap();
        assert_eq!(
            text,
            "{\"t\":0.25,\"kind\":\"serial\",\"dir\":\"to_modem\",\"frame\":\"e00301\"}\n"
        );

        recorder.records = capture::MAX_RECORDS;
        for _ in 0..3 {
            recorder.frame(t, Direction::ToModem, &ask(0x01)).unwrap();
        }
        assert_eq!(out.0.lock().unwrap().len(), text.len());
        let huge = Frame::new(0x00, vec![0; 600]);
        recorder.records = 0;
        assert!(recorder.frame(t, Direction::ToModem, &huge).is_err());
    }

    #[test]
    fn create_never_overwrites_a_file() {
        let dir = std::env::temp_dir().join(format!("ferrospot-sim-rec-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("serial.jsonl");
        let mut recorder = Recorder::create(&path).unwrap();
        recorder
            .frame(Duration::ZERO, Direction::ToModem, &ask(0))
            .unwrap();
        recorder.flush().unwrap();
        assert_eq!(
            Recorder::create(&path).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        let replay = Replay::load(&path).unwrap();
        assert_eq!(replay.answers.len(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn load_names_the_file_and_line_of_a_truncated_record() {
        let dir = std::env::temp_dir().join(format!("ferrospot-sim-load-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("cut.jsonl");
        // A whole record, then one cut off mid-line.
        let good = "{\"t\":0,\"kind\":\"serial\",\"dir\":\"to_modem\",\"frame\":\"e00300\"}\n";
        std::fs::write(&path, format!("{good}{}", &good[..30])).unwrap();
        let err = format!("{:#}", Replay::load(&path).unwrap_err());
        assert!(err.starts_with("reading "), "{err}");
        assert!(err.contains("cut.jsonl: line 2: "), "{err}");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
