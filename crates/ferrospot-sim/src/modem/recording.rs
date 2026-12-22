//! Serial captures: recording the frames on the link between the host and
//! the modem.

use std::fs::File;
use std::io::{self, BufWriter, Write};
use std::path::Path;
use std::time::Duration;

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

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    fn ask(kind: u8) -> Frame {
        Frame::new(kind, [])
    }

    /// A writer that keeps what it is given, for reading back.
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
        let file = io::BufReader::new(File::open(&path).unwrap());
        assert_eq!(capture::read(file).unwrap().len(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
