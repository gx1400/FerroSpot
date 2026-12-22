//! Simulator, layer 2: a fake MMDVM modem.
//!
//! Speaks the MMDVM serial protocol on a pseudo-terminal or over UDP, so
//! MMDVM-Host runs its real modem path (opening, configuration, status
//! polling, transmitting) without radio hardware. It can also misbehave, to
//! reproduce the modem problems MMDVM-Host reports. It receives nothing from
//! the air: there are no RF calls yet.
//!
//! Written from the protocol as the pinned `upstream/MMDVMHost` uses it.

pub mod device;
pub mod frame;
pub mod link;
pub mod recording;

use std::net::{SocketAddr, UdpSocket};
use std::path::PathBuf;
use std::time::Duration;

use anyhow::Context as _;

use device::{Device, Fault, Outage, Protocol, Settings};
use link::{Peer, Pty, Responder};
use recording::{Recorder, Replay};

/// Longest `--description`. With [`SIM_SUFFIX`] it still fits a short
/// version reply of either protocol.
const MAX_DESCRIPTION: usize = 200;

/// The description the modem reports unless `--description` says otherwise.
const DEFAULT_DESCRIPTION: &str = "FerroSpot simulated modem";

/// Appended to a `--description`, so logs and the dashboard still show the
/// modem is simulated: the version 1 reply carries no chip ID to tell it by.
/// At the end, so MMDVM-Host's checks on the description's start
/// (`DVMEGA`) and contents (` ModeOffsets`, ` Lights`) work unchanged.
const SIM_SUFFIX: &str = " (sim)";

// A short frame is at most 255 bytes; a version 2 reply has 23 before the
// description.
const _: () = assert!(MAX_DESCRIPTION + SIM_SUFFIX.len() <= 255 - 23);

/// Options of `ferrospot-sim modem`.
#[derive(Debug, clap::Args)]
pub struct Options {
    /// Serve UDP on this address instead of a pseudo-terminal. MMDVM-Host:
    /// `[Modem] Protocol=udp`, with this as `ModemAddress` and `ModemPort`.
    /// Without `--peer` it answers anyone who can reach that address, so
    /// keep it on loopback.
    #[arg(long, value_name = "ADDR:PORT", conflicts_with = "link")]
    udp: Option<SocketAddr>,
    /// With `--udp`, answer only this host (`ADDR`, or `ADDR:PORT` for its
    /// `LocalPort` too) and drop datagrams from anyone else.
    #[arg(long, value_name = "ADDR[:PORT]", requires = "udp")]
    peer: Option<Peer>,
    /// Create a symlink to the pseudo-terminal here, for a fixed `UARTPort`.
    #[arg(long, value_name = "PATH")]
    link: Option<PathBuf>,
    /// Serial protocol version.
    #[arg(long, value_enum, default_value_t)]
    protocol: Protocol,
    /// Firmware description the modem reports. Any other than the default
    /// gets ` (sim)` appended.
    #[arg(long, default_value = DEFAULT_DESCRIPTION, value_parser = description)]
    description: String,
    /// Reproduce a modem problem.
    #[arg(long, value_enum)]
    fault: Option<Fault>,
    /// Stop answering this many seconds after the start.
    #[arg(long, value_name = "SECONDS", value_parser = seconds)]
    silent_after: Option<Duration>,
    /// Answer again after this many seconds of silence (default: never).
    #[arg(long, value_name = "SECONDS", value_parser = seconds, requires = "silent_after")]
    silent_for: Option<Duration>,
    /// Write every frame to and from the host to this new capture file
    /// (`serial` records; an existing file is never overwritten).
    #[arg(long, value_name = "FILE")]
    record: Option<PathBuf>,
    /// Answer with the replies recorded in this capture instead of
    /// simulating a modem: each request gets what followed the same kind of
    /// request in the recording, in order.
    #[arg(long, value_name = "FILE", conflicts_with_all = ["protocol", "description", "fault", "silent_after"])]
    replay: Option<PathBuf>,
}

fn seconds(arg: &str) -> Result<Duration, String> {
    let value: f64 = arg.parse().map_err(|_| "not a number".to_owned())?;
    Duration::try_from_secs_f64(value).map_err(|e| e.to_string())
}

fn description(arg: &str) -> Result<String, String> {
    if arg.len() > MAX_DESCRIPTION {
        return Err(format!("longer than {MAX_DESCRIPTION} bytes"));
    }
    if arg.chars().any(char::is_control) {
        return Err("contains control characters".to_owned());
    }
    Ok(arg.to_owned())
}

/// The description as reported: marked as simulated if it isn't already.
fn mark_simulated(description: String) -> String {
    if description == DEFAULT_DESCRIPTION || description.ends_with(SIM_SUFFIX) {
        description
    } else {
        description + SIM_SUFFIX
    }
}

/// The modem's settings from the command line.
fn settings(options: &Options) -> Settings {
    Settings {
        protocol: options.protocol,
        description: mark_simulated(options.description.clone()),
        fault: options.fault,
        outage: options.silent_after.map(|from| Outage {
            from,
            length: options.silent_for,
        }),
    }
}

/// Why a UDP modem on `addr` is reachable by more than the host it is for.
fn exposure(addr: SocketAddr, peer: Option<Peer>) -> Option<&'static str> {
    if addr.ip().to_canonical().is_loopback() || peer.is_some() {
        return None;
    }
    Some("UDP modem bound beyond loopback answers any sender; set --peer to the MMDVM-Host address")
}

/// Run the modem. Only returns if the link fails.
pub fn run(options: &Options) -> anyhow::Result<()> {
    let responder: Responder = match &options.replay {
        Some(path) => Replay::load(path)?.into(),
        None => Device::new(settings(options)).into(),
    };
    let recorder = match &options.record {
        Some(path) => {
            Some(Recorder::create(path).with_context(|| format!("creating {}", path.display()))?)
        }
        None => None,
    };
    if let Some(addr) = options.udp {
        let socket = UdpSocket::bind(addr).with_context(|| format!("binding UDP {addr}"))?;
        if let Some(warning) = exposure(addr, options.peer) {
            tracing::warn!(%addr, "{warning}");
        }
        let peer = options
            .peer
            .map_or_else(|| "any".to_owned(), |p| p.to_string());
        tracing::info!(addr = %socket.local_addr()?, %peer, "modem listening on UDP");
        return link::serve_udp(&socket, responder, options.peer, recorder)
            .context("modem UDP link");
    }
    let pty = Pty::open().context("opening a pseudo-terminal")?;
    if let Some(path) = &options.link {
        pty.link_at(path)
            .with_context(|| format!("linking {}", path.display()))?;
    }
    tracing::info!(port = %pty.path().display(), "modem listening on a pseudo-terminal");
    pty.serve(responder, recorder)
        .context("modem pseudo-terminal")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seconds_rejects_what_a_duration_cannot_hold() {
        assert_eq!(seconds("1.5"), Ok(Duration::from_millis(1500)));
        for bad in ["-1", "NaN", "inf", "1e300", "soon", ""] {
            assert!(seconds(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn description_is_bounded_printable_text() {
        assert!(description("MMDVM_HS_Hat-v1.6.1").is_ok());
        assert!(description(&"x".repeat(MAX_DESCRIPTION)).is_ok());
        assert!(description(&"x".repeat(MAX_DESCRIPTION + 1)).is_err());
        // MMDVM-Host ends the description at a NUL and reads a chip ID.
        assert!(description("a\0b").is_err());
    }

    #[test]
    fn an_overridden_description_is_marked_as_simulated() {
        assert_eq!(
            mark_simulated(DEFAULT_DESCRIPTION.into()),
            DEFAULT_DESCRIPTION
        );
        assert_eq!(
            mark_simulated("MMDVM_HS_Hat-v1.6.1 ModeOffsets Lights".into()),
            "MMDVM_HS_Hat-v1.6.1 ModeOffsets Lights (sim)"
        );
        assert_eq!(mark_simulated("DVMEGA (sim)".into()), "DVMEGA (sim)");
        // The longest description still fits a version 2 reply.
        let longest = mark_simulated("x".repeat(MAX_DESCRIPTION));
        let mut payload = vec![0; 20];
        payload.extend(longest.bytes());
        assert!(frame::Frame::new(0, payload).encode().unwrap()[1] != 0);
    }

    #[test]
    fn udp_beyond_loopback_without_a_peer_is_flagged() {
        let addr = |s: &str| s.parse::<SocketAddr>().unwrap();
        let peer = "192.0.2.7".parse::<Peer>().ok();
        assert_eq!(exposure(addr("127.0.0.1:3334"), None), None);
        assert_eq!(exposure(addr("[::1]:3334"), None), None);
        assert_eq!(exposure(addr("[::ffff:127.0.0.1]:3334"), None), None);
        assert!(exposure(addr("0.0.0.0:3334"), None).is_some());
        assert!(exposure(addr("[::]:3334"), None).is_some());
        assert!(exposure(addr("192.0.2.1:3334"), None).is_some());
        assert_eq!(exposure(addr("0.0.0.0:3334"), peer), None);
    }

    #[derive(Debug, clap::Parser)]
    struct Cli {
        #[command(flatten)]
        options: Options,
    }

    fn parse(args: &[&str]) -> Result<Options, clap::Error> {
        use clap::Parser as _;
        Cli::try_parse_from(std::iter::once("modem").chain(args.iter().copied()))
            .map(|cli| cli.options)
    }

    /// The description in the version reply of a modem started with `args`.
    fn reported_description(args: &[&str]) -> Vec<u8> {
        let mut device = Device::new(settings(&parse(args).unwrap()));
        let reply = device
            .handle(
                &frame::Frame::new(device::kind::GET_VERSION, []),
                Duration::ZERO,
            )
            .unwrap();
        // Protocol 1: the version byte, then the description.
        reply.payload[1..].to_vec()
    }

    #[test]
    fn the_command_line_description_reaches_the_version_reply() {
        assert_eq!(reported_description(&[]), DEFAULT_DESCRIPTION.as_bytes());
        assert_eq!(
            reported_description(&["--description", "MMDVM_HS_Hat-v1.6.1 Lights"]),
            b"MMDVM_HS_Hat-v1.6.1 Lights (sim)"
        );
        assert_eq!(
            reported_description(&["--description", "DVMEGA (sim)"]),
            b"DVMEGA (sim)"
        );
        // Already marked and at the limit: left alone, not grown past it.
        let full = format!(
            "{}{SIM_SUFFIX}",
            "x".repeat(MAX_DESCRIPTION - SIM_SUFFIX.len())
        );
        assert_eq!(
            reported_description(&["--description", &full]),
            full.as_bytes()
        );
        // Too long is refused before anything is appended.
        let long = "x".repeat(MAX_DESCRIPTION + 1);
        assert!(parse(&["--description", &long]).is_err());
        assert!(parse(&["--description", "a\tb"]).is_err());
    }

    /// Start `run` with `args` plus `--udp 0.0.0.0:<free port>` and ask the
    /// modem for its version over loopback.
    fn version_over_udp(args: &[&str]) -> Vec<u8> {
        // A free port: bound once, released, then given to the modem.
        let port = UdpSocket::bind("0.0.0.0:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let udp = format!("0.0.0.0:{port}");
        let mut all = vec!["--udp", udp.as_str()];
        all.extend_from_slice(args);
        let options = parse(&all).unwrap();
        std::thread::spawn(move || run(&options));

        let host = UdpSocket::bind("127.0.0.1:0").unwrap();
        host.set_read_timeout(Some(Duration::from_millis(200)))
            .unwrap();
        let mut buf = [0; 300];
        // The modem thread may not have bound yet: ask until it answers.
        let n = (0..50)
            .find_map(|_| {
                host.send_to(&[0xE0, 3, device::kind::GET_VERSION], ("127.0.0.1", port))
                    .unwrap();
                host.recv_from(&mut buf).ok().map(|(n, _)| n)
            })
            .expect("a version reply from the UDP modem");
        buf[..n].to_vec()
    }

    #[test]
    fn run_serves_udp_with_and_without_a_peer() {
        // Beyond loopback without --peer: warns, answers anyone.
        let reply = version_over_udp(&["--description", "DVMEGA"]);
        assert!(reply.ends_with(b"DVMEGA (sim)"), "{reply:?}");
        // With --peer: answers that host only.
        let reply = version_over_udp(&["--peer", "127.0.0.1"]);
        assert!(reply.ends_with(DEFAULT_DESCRIPTION.as_bytes()), "{reply:?}");
        // A bind that fails is reported, not served.
        let options = parse(&["--udp", "192.0.2.1:3334"]).unwrap();
        assert!(run(&options).is_err());
    }

    #[test]
    fn run_records_the_frames_it_serves() {
        let dir =
            std::env::temp_dir().join(format!("ferrospot-sim-run-rec-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("serial.jsonl");
        let reply = version_over_udp(&["--record", path.to_str().unwrap()]);
        let file = std::io::BufReader::new(std::fs::File::open(&path).unwrap());
        let records = crate::capture::read(file).unwrap();
        // Written before the reply went out, so it ends with that reply.
        let last = records.last().unwrap();
        assert_eq!(
            last.event,
            crate::capture::Event::Serial {
                dir: crate::capture::Direction::FromModem,
                frame: reply,
            }
        );
        // The capture now exists: a second run refuses to overwrite it.
        let again = parse(&["--record", path.to_str().unwrap()]).unwrap();
        let err = run(&again).unwrap_err();
        assert!(format!("{err:#}").starts_with("creating "), "{err:#}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn run_records_a_pty_session_at_the_link_path() {
        use std::io::{Read as _, Write as _};
        let dir =
            std::env::temp_dir().join(format!("ferrospot-sim-run-pty-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (link, path) = (dir.join("modem"), dir.join("serial.jsonl"));
        let options = parse(&[
            "--link",
            link.to_str().unwrap(),
            "--record",
            path.to_str().unwrap(),
        ])
        .unwrap();
        std::thread::spawn(move || run(&options));
        for _ in 0..500 {
            if link.exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let mut host = std::fs::File::options()
            .read(true)
            .write(true)
            .open(&link)
            .unwrap();
        host.write_all(&[0xE0, 3, device::kind::GET_VERSION])
            .unwrap();
        let mut reply = vec![0; 4 + DEFAULT_DESCRIPTION.len()];
        host.read_exact(&mut reply).unwrap();
        // Flushed before the reply was written.
        let file = std::io::BufReader::new(std::fs::File::open(&path).unwrap());
        assert_eq!(crate::capture::read(file).unwrap().len(), 2);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn peer_needs_udp() {
        assert!(parse(&["--peer", "127.0.0.1"]).is_err());
        assert!(parse(&["--udp", "127.0.0.1:3334", "--peer", "localhost"]).is_err());
        let options = parse(&["--udp", "0.0.0.0:3334", "--peer", "192.0.2.7"]).unwrap();
        assert_eq!(options.peer, "192.0.2.7".parse().ok());
        assert_eq!(exposure(options.udp.unwrap(), options.peer), None);
        let options = parse(&["--udp", "0.0.0.0:3334"]).unwrap();
        assert!(exposure(options.udp.unwrap(), options.peer).is_some());
    }
}
