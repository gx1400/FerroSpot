//! How the host reaches the modem: a pseudo-terminal in place of the UART,
//! or UDP.

use std::ffi::OsStr;
use std::fs::File;
use std::io::{self, ErrorKind, Read as _, Write as _};
use std::net::{IpAddr, SocketAddr, UdpSocket};
use std::os::fd::OwnedFd;
use std::os::unix::ffi::OsStrExt as _;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use rustix::fs::{Mode, OFlags};
use rustix::pty::{OpenptFlags, grantpt, openpt, ptsname, unlockpt};
use rustix::termios::{OptionalActions, tcgetattr, tcsetattr};

use super::device::Device;
use super::frame::{Decoder, Frame};
use super::recording::{Recorder, Replay};
use crate::capture::Direction;

/// What answers the host: the simulated modem, or a recording.
#[derive(Debug)]
pub enum Responder {
    Device(Box<Device>),
    Replay(Replay),
}

impl Responder {
    fn handle(&mut self, frame: &Frame, now: Duration) -> Vec<Frame> {
        match self {
            Self::Device(device) => device.handle(frame, now).into_iter().collect(),
            Self::Replay(replay) => replay.handle(frame),
        }
    }
}

impl From<Device> for Responder {
    fn from(device: Device) -> Self {
        Self::Device(Box::new(device))
    }
}

impl From<Replay> for Responder {
    fn from(replay: Replay) -> Self {
        Self::Replay(replay)
    }
}

/// The host writes whole frames, so a frame still incomplete after this long
/// will never be finished (the host was restarted halfway).
const PARTIAL_FRAME_TIMEOUT: Duration = Duration::from_millis(500);

/// A pseudo-terminal with the modem on the controlling side.
#[derive(Debug)]
pub struct Pty {
    controller: File,
    /// Path the host opens, such as `/dev/pts/3`.
    path: PathBuf,
    /// Kept open so that reads keep working while no host is connected.
    _user: OwnedFd,
}

impl Pty {
    pub fn open() -> io::Result<Self> {
        let controller = openpt(OpenptFlags::RDWR | OpenptFlags::NOCTTY)?;
        grantpt(&controller)?;
        unlockpt(&controller)?;
        let name = ptsname(&controller, Vec::new())?;
        let path = PathBuf::from(OsStr::from_bytes(name.as_bytes()));
        let user = rustix::fs::open(&path, OFlags::RDWR | OFlags::NOCTTY, Mode::empty())?;
        // Raw before the host opens it: a terminal echoes by default, which
        // would send the modem's replies back to it.
        let mut attrs = tcgetattr(&user)?;
        attrs.make_raw();
        tcsetattr(&user, OptionalActions::Now, &attrs)?;
        Ok(Self {
            controller: controller.into(),
            path,
            _user: user,
        })
    }

    #[must_use]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Point a symlink at the terminal, as its number changes on every run.
    /// Replaces an old symlink but never another kind of file.
    pub fn link_at(&self, link: &Path) -> io::Result<()> {
        if link.is_symlink() {
            std::fs::remove_file(link)?;
        }
        std::os::unix::fs::symlink(&self.path, link)
    }

    /// Answer the host until reading (or recording) fails.
    pub fn serve(
        mut self,
        responder: impl Into<Responder>,
        recorder: Option<Recorder>,
    ) -> io::Result<()> {
        let mut session = Session::new(responder.into(), recorder);
        let mut buf = [0; 1024];
        loop {
            let n = match self.controller.read(&mut buf) {
                Ok(0) => return Err(ErrorKind::UnexpectedEof.into()),
                Ok(n) => n,
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Err(e) => return Err(e),
            };
            for reply in session.receive(&buf[..n])? {
                self.controller.write_all(&reply)?;
            }
        }
    }
}

/// The only host a UDP modem answers: an address, with or without a port.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Peer {
    ip: IpAddr,
    port: Option<u16>,
}

impl Peer {
    /// Whether a datagram from `from` comes from this host. An IPv4 address
    /// matches its IPv4-mapped IPv6 form, as a dual-stack socket reports it.
    #[must_use]
    pub fn matches(&self, from: SocketAddr) -> bool {
        from.ip().to_canonical() == self.ip.to_canonical()
            && self.port.is_none_or(|port| port == from.port())
    }
}

impl std::str::FromStr for Peer {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        if let Ok(addr) = s.parse::<SocketAddr>() {
            return Ok(Self {
                ip: addr.ip(),
                port: Some(addr.port()),
            });
        }
        s.parse::<IpAddr>()
            .map(|ip| Self { ip, port: None })
            .map_err(|_| "expected an IP address, or ADDR:PORT".to_owned())
    }
}

impl std::fmt::Display for Peer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.port {
            Some(port) => SocketAddr::new(self.ip, port).fmt(f),
            None => self.ip.fmt(f),
        }
    }
}

/// Answer frames arriving on a UDP socket until reading (or recording)
/// fails. Each reply goes to the address its request came from. With
/// `only`, datagrams from any other sender are dropped without an answer.
pub fn serve_udp(
    socket: &UdpSocket,
    responder: impl Into<Responder>,
    only: Option<Peer>,
    recorder: Option<Recorder>,
) -> io::Result<()> {
    let mut session = Session::new(responder.into(), recorder);
    let mut buf = [0; 2048];
    let mut warned = false;
    loop {
        let (n, peer) = match socket.recv_from(&mut buf) {
            Ok(received) => received,
            // A reply sent to a host that has gone away can surface here.
            Err(e)
                if matches!(
                    e.kind(),
                    ErrorKind::Interrupted
                        | ErrorKind::ConnectionRefused
                        | ErrorKind::ConnectionReset
                ) =>
            {
                continue;
            }
            Err(e) => return Err(e),
        };
        if only.is_some_and(|p| !p.matches(peer)) {
            // Once at warn, so a flood from elsewhere can't flood the log.
            if warned {
                tracing::debug!(%peer, "datagram from another host dropped");
            } else {
                tracing::warn!(%peer, "datagram from a host other than --peer dropped");
                warned = true;
            }
            continue;
        }
        for reply in session.receive(&buf[..n])? {
            if let Err(error) = socket.send_to(&reply, peer) {
                tracing::warn!(%peer, %error, "reply not sent");
            }
        }
    }
}

/// Bytes in, bytes out: the decoder, the modem, the clock and the recorder.
#[derive(Debug)]
struct Session {
    responder: Responder,
    decoder: Decoder,
    started: Instant,
    last_read: Instant,
    recorder: Option<Recorder>,
}

impl Session {
    fn new(responder: Responder, recorder: Option<Recorder>) -> Self {
        let now = Instant::now();
        Self {
            responder,
            decoder: Decoder::default(),
            started: now,
            last_read: now,
            recorder,
        }
    }

    fn receive(&mut self, bytes: &[u8]) -> io::Result<Vec<Vec<u8>>> {
        self.receive_at(bytes, Instant::now())
    }

    fn receive_at(&mut self, bytes: &[u8], now: Instant) -> io::Result<Vec<Vec<u8>>> {
        if now.duration_since(self.last_read) > PARTIAL_FRAME_TIMEOUT {
            self.decoder.reset();
        }
        self.last_read = now;
        self.decoder.push(bytes);
        let t = now.duration_since(self.started);
        let mut replies = Vec::new();
        while let Some(frame) = self.decoder.next_frame() {
            tracing::debug!(?frame, "from host");
            self.record(t, Direction::ToModem, &frame)?;
            for reply in self.responder.handle(&frame, t) {
                let Some(wire) = encode(&reply) else { continue };
                self.record(t, Direction::FromModem, &reply)?;
                replies.push(wire);
            }
        }
        if let Some(recorder) = &mut self.recorder {
            recorder.flush()?;
        }
        Ok(replies)
    }

    fn record(&mut self, t: Duration, dir: Direction, frame: &Frame) -> io::Result<()> {
        self.recorder
            .as_mut()
            .map_or(Ok(()), |r| r.frame(t, dir, frame))
    }
}

fn encode(reply: &Frame) -> Option<Vec<u8>> {
    reply
        .encode()
        .inspect_err(|error| tracing::error!(%error, "reply not sent"))
        .ok()
}

#[cfg(test)]
mod tests {
    use super::super::device::Settings;
    use super::*;

    const GET_VERSION: [u8; 3] = [0xE0, 3, 0x00];
    /// Version reply of a protocol 1 modem without a description.
    const VERSION: [u8; 4] = [0xE0, 4, 0x00, 1];

    fn device() -> Device {
        Device::new(Settings::default())
    }

    #[test]
    fn answers_over_udp() {
        let modem = UdpSocket::bind("127.0.0.1:0").unwrap();
        let addr = modem.local_addr().unwrap();
        std::thread::spawn(move || serve_udp(&modem, device(), None, None));

        // Two hosts: each gets its own reply.
        for _ in 0..2 {
            let host = UdpSocket::bind("127.0.0.1:0").unwrap();
            host.set_read_timeout(Some(Duration::from_secs(10)))
                .unwrap();
            host.send_to(&GET_VERSION, addr).unwrap();
            let mut buf = [0; 64];
            let (n, from) = host.recv_from(&mut buf).unwrap();
            assert_eq!((&buf[..n], from), (&VERSION[..], addr));
        }
    }

    #[test]
    fn peer_filter_drops_other_senders() {
        let host = UdpSocket::bind("127.0.0.1:0").unwrap();
        host.set_read_timeout(Some(Duration::from_millis(300)))
            .unwrap();
        let stranger = UdpSocket::bind("127.0.0.1:0").unwrap();
        stranger
            .set_read_timeout(Some(Duration::from_millis(300)))
            .unwrap();

        let modem = UdpSocket::bind("127.0.0.1:0").unwrap();
        let addr = modem.local_addr().unwrap();
        let only: Peer = host.local_addr().unwrap().to_string().parse().unwrap();
        std::thread::spawn(move || serve_udp(&modem, device(), Some(only), None));

        let mut buf = [0; 64];
        // Twice: the first drop is logged at warn, later ones at debug.
        for _ in 0..2 {
            stranger.send_to(&GET_VERSION, addr).unwrap();
            let err = stranger.recv_from(&mut buf).unwrap_err();
            assert!(
                matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut),
                "{err:?}"
            );
        }

        host.set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        host.send_to(&GET_VERSION, addr).unwrap();
        let (n, from) = host.recv_from(&mut buf).unwrap();
        assert_eq!((&buf[..n], from), (&VERSION[..], addr));
    }

    #[test]
    fn peer_parses_and_matches() {
        let from: SocketAddr = "192.0.2.7:3335".parse().unwrap();
        let any_port: Peer = "192.0.2.7".parse().unwrap();
        assert!(any_port.matches(from));
        assert!(any_port.matches("[::ffff:192.0.2.7]:1".parse().unwrap()));
        assert!(!any_port.matches("192.0.2.8:3335".parse().unwrap()));
        assert_eq!(any_port.to_string(), "192.0.2.7");

        let exact: Peer = "192.0.2.7:3335".parse().unwrap();
        assert!(exact.matches(from));
        assert!(!exact.matches("192.0.2.7:3336".parse().unwrap()));
        assert_eq!(exact.to_string(), "192.0.2.7:3335");

        let v6: Peer = "[::1]:3335".parse().unwrap();
        assert!(v6.matches("[::1]:3335".parse().unwrap()));
        for bad in ["", "localhost", "192.0.2.7:", "192.0.2.300"] {
            assert!(bad.parse::<Peer>().is_err(), "{bad:?}");
        }
    }

    #[test]
    fn answers_over_a_pty_and_survives_a_host_restart() {
        let pty = Pty::open().unwrap();
        let path = pty.path().to_owned();
        std::thread::spawn(move || pty.serve(device(), None));

        for _ in 0..2 {
            let mut host = File::options().read(true).write(true).open(&path).unwrap();
            host.write_all(&GET_VERSION).unwrap();
            let mut buf = [0; 4];
            host.read_exact(&mut buf).unwrap();
            assert_eq!(buf, VERSION);
        }
    }

    #[test]
    fn link_replaces_a_symlink_but_not_a_file() {
        let dir = std::env::temp_dir().join(format!("ferrospot-sim-link-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let pty = Pty::open().unwrap();

        let link = dir.join("modem");
        std::os::unix::fs::symlink("/nonexistent", &link).unwrap();
        pty.link_at(&link).unwrap();
        assert_eq!(std::fs::read_link(&link).unwrap(), pty.path());

        let file = dir.join("file");
        std::fs::write(&file, "keep").unwrap();
        assert_eq!(
            pty.link_at(&file).unwrap_err().kind(),
            ErrorKind::AlreadyExists
        );
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "keep");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_stale_partial_frame_does_not_swallow_the_next_one() {
        let mut s = Session::new(device().into(), None);
        let t = s.started;
        assert_eq!(s.receive_at(&[0xE0, 200, 0x18], t).unwrap().len(), 0);
        // Still within the timeout: taken as part of that frame.
        let soon = t + Duration::from_millis(100);
        assert_eq!(s.receive_at(&GET_VERSION, soon).unwrap().len(), 0);
        let later = t + Duration::from_secs(2);
        assert_eq!(s.receive_at(&GET_VERSION, later).unwrap(), [VERSION]);
    }

    #[test]
    fn records_each_request_and_its_replies_as_sent() {
        use super::super::recording::tests::Shared;
        use crate::capture::Event;
        use Direction::{FromModem, ToModem};
        const SET_MODE_DMR: [u8; 4] = [0xE0, 4, 0x03, 2];
        const DMR_START: [u8; 4] = [0xE0, 4, 0x1D, 1];
        let out = Shared::default();
        let mut s = Session::new(device().into(), Some(Recorder::new(out.clone())));
        let mut sent = Vec::new();
        // Two frames in one read; DMR_START gets no answer.
        let both = [&GET_VERSION[..], &DMR_START].concat();
        for request in [&both[..], &SET_MODE_DMR] {
            sent.extend(s.receive(request).unwrap());
        }
        let text = out.0.lock().unwrap().clone();
        let records = crate::capture::read(text.as_slice()).unwrap();
        let events: Vec<_> = records.into_iter().map(|r| r.event).collect();
        let serial = |dir, frame: &[u8]| Event::Serial {
            dir,
            frame: frame.to_vec(),
        };
        assert_eq!(
            events,
            [
                serial(ToModem, &GET_VERSION),
                serial(FromModem, &sent[0]),
                serial(ToModem, &DMR_START),
                serial(ToModem, &SET_MODE_DMR),
                serial(FromModem, &sent[1]),
            ]
        );
    }

    #[test]
    fn a_recorded_session_replays_byte_for_byte() {
        use super::super::recording::tests::Shared;
        const GET_STATUS: [u8; 3] = [0xE0, 3, 0x01];
        const SET_MODE_DMR: [u8; 4] = [0xE0, 4, 0x03, 2];
        let requests = [&GET_VERSION[..], &SET_MODE_DMR, &GET_STATUS];
        let out = Shared::default();
        let mut live = Session::new(device().into(), Some(Recorder::new(out.clone())));
        let answers: Vec<_> = requests.map(|r| live.receive(r).unwrap()).into();
        let text = out.0.lock().unwrap().clone();
        let records = crate::capture::read(text.as_slice()).unwrap();

        let mut replayed = Session::new(Replay::new(&records).unwrap().into(), None);
        for (request, answer) in requests.into_iter().zip(&answers) {
            assert_eq!(&replayed.receive(request).unwrap(), answer);
        }
    }

    struct Broken;

    impl io::Write for Broken {
        fn write(&mut self, _: &[u8]) -> io::Result<usize> {
            Err(ErrorKind::StorageFull.into())
        }
        fn flush(&mut self) -> io::Result<()> {
            Err(ErrorKind::StorageFull.into())
        }
    }

    #[test]
    fn a_failing_recorder_stops_the_link() {
        let mut s = Session::new(device().into(), Some(Recorder::new(Broken)));
        assert!(s.receive(&GET_VERSION).is_err());
        // Nothing decoded: only the flush fails.
        assert!(s.receive(&[0x55]).is_err());

        let modem = UdpSocket::bind("127.0.0.1:0").unwrap();
        let addr = modem.local_addr().unwrap();
        let served = std::thread::spawn(move || {
            serve_udp(&modem, device(), None, Some(Recorder::new(Broken)))
        });
        let host = UdpSocket::bind("127.0.0.1:0").unwrap();
        host.send_to(&GET_VERSION, addr).unwrap();
        assert!(served.join().unwrap().is_err());

        let pty = Pty::open().unwrap();
        let path = pty.path().to_owned();
        let served = std::thread::spawn(move || pty.serve(device(), Some(Recorder::new(Broken))));
        let mut host = File::options().read(true).write(true).open(&path).unwrap();
        host.write_all(&GET_VERSION).unwrap();
        assert!(served.join().unwrap().is_err());
    }
}
