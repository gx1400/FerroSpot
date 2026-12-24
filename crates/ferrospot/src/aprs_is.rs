//! FerroSpot's own APRS-IS client (#236, Option B, decision 110).
//!
//! One TCP connection to the server in `[aprs]` (TLS if the user turns it
//! on), never through a proxy or a FerroSpot server. It logs in with
//! `user <CALL> pass <passcode> vers FerroSpot <version> filter ...`, waits
//! for the server's `# logresp`, then keeps the connection: a comment line
//! when it has sent nothing for a while, and a new connection when the
//! server has sent nothing (APRS-IS servers send a comment every 20 s or
//! so). Lost connections are tried again after 5 s, doubling to 5 min.
//!
//! Without `[aprs] passcode` it logs in receive-only (`pass -1`), and every
//! packet handed to it is dropped, so the only lines it sends are the login
//! line and keepalive comments. The same holds after a login the server
//! didn't verify. With a verified login it sends the station beacon
//! ([`beacon`]) when `[aprs.beacon]` is on: once after login, then every
//! 30 minutes, and never sooner than 30 minutes after the last one, across
//! reconnects and config applies.
//!
//! The passcode is a secret: it is in the login line and nowhere else, and
//! neither is ever logged ([`Settings`]' `Debug` leaves it out).

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use ferrospot_config::Config;
use tokio::io::{
    AsyncBufReadExt as _, AsyncRead, AsyncReadExt as _, AsyncWrite, AsyncWriteExt as _,
};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, watch};
use tokio::time::{Instant, sleep, sleep_until, timeout};
use tokio_rustls::TlsConnector;
use tokio_rustls::rustls::pki_types::ServerName;

pub mod beacon;
#[cfg(test)]
mod tests;

/// The device ID (tocall) FerroSpot's packets go to while `APFSP?` waits
/// for allocation (aprsorg/aprs-deviceid#469). Only the generic `APZ*`
/// "Experimental" entry of `tocalls.yaml` matches it (checked 2026-12-21).
pub const DEV_TOCALL: &str = "APZFSP";

/// Longest line either way, without CR LF (the APRS-IS limit is 512 bytes
/// with them).
pub const MAX_LINE: usize = 510;

/// Packets waiting to be sent; more wait for room.
const OUTBOUND_QUEUE: usize = 16;

/// The time between station beacons: the APRS-IS minimum for a fixed
/// station.
pub const BEACON_INTERVAL: Duration = Duration::from_mins(30);

/// Longest part of a server's line that is logged.
const LOG_CHARS: usize = 120;

/// What the client connects with, from `[aprs]` and `[station]`.
#[derive(Clone, PartialEq, Eq)]
pub struct Settings {
    pub callsign: String,
    /// `None`: a receive-only login (`pass -1`), which sends no packets.
    pub passcode: Option<u16>,
    pub server: String,
    pub port: u16,
    pub tls: bool,
    pub filter: String,
    /// The CAs to check the server's certificate against; `None`: the
    /// system's. Only tests set it.
    pub ca_file: Option<PathBuf>,
    /// The station beacon's packet ([`beacon::packet`]); `None`: no beacon.
    pub beacon: Option<String>,
}

/// The passcode is a secret: `{:?}` says only whether there is one.
impl std::fmt::Debug for Settings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Settings")
            .field("callsign", &self.callsign)
            .field("passcode", &self.passcode.map(|_| "[redacted]"))
            .field("server", &self.server)
            .field("port", &self.port)
            .field("tls", &self.tls)
            .field("filter", &self.filter)
            .field("ca_file", &self.ca_file)
            .field("beacon", &self.beacon.is_some())
            .finish()
    }
}

impl Settings {
    /// `None` while `[aprs]` is off. Receive-only without a passcode.
    pub fn from_config(config: &Config) -> Option<Self> {
        let aprs = &config.aprs;
        aprs.enabled.then(|| Self {
            callsign: config.station.callsign.clone(),
            passcode: aprs.passcode_number(),
            server: aprs.server.clone(),
            port: aprs.port,
            tls: aprs.tls,
            filter: aprs.filter.clone(),
            ca_file: None,
            beacon: beacon::packet(config),
        })
    }

    /// The login line, with CR LF. It holds the passcode: never log it.
    pub fn login_line(&self) -> String {
        let pass = self
            .passcode
            .map_or_else(|| "-1".to_owned(), |p| p.to_string());
        let mut line = format!(
            "user {} pass {pass} vers FerroSpot {}",
            self.callsign,
            env!("CARGO_PKG_VERSION")
        );
        if !self.filter.is_empty() {
            line.push_str(" filter ");
            line.push_str(&self.filter);
        }
        line.push_str("\r\n");
        line
    }
}

/// How long the client waits, and how often it tries again.
#[derive(Debug, Clone, Copy)]
pub struct Timing {
    /// For the TCP connection and TLS handshake, and for each write.
    pub connect: Duration,
    /// For the server's `# logresp` after the login line.
    pub login: Duration,
    /// Silence from the server after which the connection counts as dead.
    pub idle: Duration,
    /// Silence from us after which a comment line is sent.
    pub keepalive: Duration,
    pub backoff_min: Duration,
    pub backoff_max: Duration,
    /// A connection that lasted this long starts the backoff afresh.
    pub stable: Duration,
    /// Between station beacons ([`BEACON_INTERVAL`]; shorter in tests).
    pub beacon: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            connect: Duration::from_secs(15),
            login: Duration::from_secs(30),
            idle: Duration::from_secs(90),
            keepalive: Duration::from_secs(240),
            backoff_min: Duration::from_secs(5),
            backoff_max: Duration::from_secs(300),
            stable: Duration::from_secs(60),
            beacon: BEACON_INTERVAL,
        }
    }
}

/// The wait after `wait` between tries: doubled, at most `max`.
pub fn doubled(wait: Duration, max: Duration) -> Duration {
    (wait * 2).min(max)
}

/// A packet line FerroSpot may send: no control characters, so it can't
/// add a line of its own, and not too long.
pub fn packet_ok(line: &str) -> bool {
    !line.is_empty()
        && line.len() <= MAX_LINE
        && !line.starts_with('#')
        && line.bytes().all(|b| b >= b' ' && b != 0x7f)
}

/// What a server's line says, fit for the log: control characters (a
/// terminal's escape sequences among them) replaced, and not too long.
pub fn printable(line: &str) -> String {
    line.chars()
        .take(LOG_CHARS)
        .map(|c| if c.is_control() { '?' } else { c })
        .collect()
}

/// Whether a `# logresp` line (after those words) says the server verified
/// the login: `<call> verified, server <name>`. Anything else, `unverified`
/// included, sends nothing.
pub fn verified(logresp: &str) -> bool {
    logresp
        .split_whitespace()
        .nth(1)
        .map(|w| w.trim_end_matches(','))
        == Some("verified")
}

/// Start the client: idle until `[aprs] enabled`.
pub fn start(state: &crate::app::State) {
    // The position relay (#236 part 3) will take the sender.
    let (_packets, outbound) = mpsc::channel(OUTBOUND_QUEUE);
    tokio::spawn(run(state.aprs.subscribe(), outbound, Timing::default()));
}

/// Run for as long as `settings` has a sender: connected while they are
/// `Some`, started afresh on every change (a config apply).
pub async fn run(
    mut settings: watch::Receiver<Option<Settings>>,
    mut outbound: mpsc::Receiver<String>,
    timing: Timing,
) {
    // When the last station beacon went out: kept across reconnects and
    // settings changes, so nothing makes them come faster.
    let mut beaconed = None;
    loop {
        let current = settings.borrow_and_update().clone();
        if let Some(s) = current {
            tokio::select! {
                () = connect_forever(&s, &mut outbound, timing, &mut beaconed) => {}
                changed = settings.changed() => if changed.is_err() { return },
            }
        } else if settings.changed().await.is_err() {
            return;
        }
    }
}

async fn connect_forever(
    s: &Settings,
    outbound: &mut mpsc::Receiver<String>,
    timing: Timing,
    beaconed: &mut Option<Instant>,
) {
    let mut wait = timing.backoff_min;
    loop {
        let started = Instant::now();
        let error = match session(s, outbound, timing, beaconed).await {
            Ok(never) => match never {},
            Err(e) => e,
        };
        if started.elapsed() >= timing.stable {
            wait = timing.backoff_min;
        }
        let msg = format!(
            "APRS-IS connection to {}:{} lost: {error}; trying again in {} s",
            s.server,
            s.port,
            wait.as_secs()
        );
        tracing::warn!("{msg}");
        sleep(wait).await;
        wait = doubled(wait, timing.backoff_max);
    }
}

async fn session(
    s: &Settings,
    outbound: &mut mpsc::Receiver<String>,
    timing: Timing,
    beaconed: &mut Option<Instant>,
) -> Result<std::convert::Infallible, String> {
    // A plain connect: no proxy (AGENTS.md, no vendor proxy).
    let tcp = timeout(
        timing.connect,
        TcpStream::connect((s.server.as_str(), s.port)),
    )
    .await
    .map_err(|_| "connect timed out".to_owned())? // coverage: ignore needs an address that never answers
    .map_err(|e| format!("connecting: {e}"))?;
    if !s.tls {
        return talk(tcp, s, outbound, timing, beaconed).await;
    }
    let config = crate::feed::tls::client_config(s.ca_file.as_deref()).await?;
    let name = ServerName::try_from(s.server.clone())
        .map_err(|_| "the server is not a name a certificate can match".to_owned())?; // coverage: ignore validation allows only host names and addresses
    let tls = timeout(
        timing.connect,
        TlsConnector::from(Arc::new(config)).connect(name, tcp),
    )
    .await
    .map_err(|_| "TLS handshake timed out".to_owned())? // coverage: ignore needs a server that stalls mid-handshake
    .map_err(|e| format!("TLS handshake: {e}"))?;
    talk(tls, s, outbound, timing, beaconed).await
}

/// Log in, then keep the connection until it fails.
async fn talk<S>(
    stream: S,
    s: &Settings,
    outbound: &mut mpsc::Receiver<String>,
    timing: Timing,
    beaconed: &mut Option<Instant>,
) -> Result<std::convert::Infallible, String>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let (reader, mut writer) = tokio::io::split(stream);
    let mut lines = Lines::new(reader);
    send(&mut writer, &s.login_line(), timing).await?;
    let logresp = timeout(timing.login, async {
        loop {
            let line = lines.next().await?;
            if let Some(rest) = line.strip_prefix("# logresp ") {
                return Ok::<_, String>(rest.to_owned());
            }
        }
    })
    .await
    .map_err(|_| "no login reply".to_owned())??;
    // `<call> verified|unverified, server <name>`: an unverified login
    // sends nothing, as nothing of it would reach APRS-IS. The server's
    // words are cleaned before they are logged.
    let may_send = s.passcode.is_some() && verified(&logresp);
    let msg = format!("APRS-IS logged in at {}: {}", s.server, printable(&logresp));
    tracing::info!("{msg}");
    if s.passcode.is_some() && !may_send {
        let msg = format!(
            "APRS-IS at {} did not verify the login for {}: check the passcode. Nothing is sent",
            s.server, s.callsign
        );
        tracing::warn!("{msg}");
    }
    let beacon = s.beacon.as_deref().filter(|_| may_send);
    let mut beacon_due = beaconed.map_or_else(Instant::now, |at| at + timing.beacon);
    let mut heard = Instant::now();
    let mut said = Instant::now();
    let mut open = true;
    loop {
        tokio::select! {
            line = lines.next() => {
                line?;
                heard = Instant::now();
            }
            packet = outbound.recv(), if open => match packet {
                None => open = false,
                Some(p) if !may_send => {
                    tracing::debug!(len = p.len(), "receive-only APRS-IS login: packet dropped");
                }
                Some(p) if !packet_ok(&p) => {
                    tracing::warn!(len = p.len(), "APRS-IS packet with control characters dropped");
                }
                Some(p) => {
                    send(&mut writer, &format!("{p}\r\n"), timing).await?;
                    said = Instant::now();
                }
            },
            // The position is in the packet: it is never logged.
            () = sleep_until(beacon_due), if beacon.is_some() => {
                let packet = beacon.unwrap_or_default();
                send(&mut writer, &format!("{packet}\r\n"), timing).await?;
                said = Instant::now();
                *beaconed = Some(said);
                beacon_due = said + timing.beacon;
                tracing::info!("APRS-IS station beacon sent");
            }
            () = sleep_until(said + timing.keepalive) => {
                send(&mut writer, "# keepalive\r\n", timing).await?;
                said = Instant::now();
            }
            () = sleep_until(heard + timing.idle) => {
                return Err(format!("server silent for {} s", timing.idle.as_secs()));
            }
        }
    }
}

async fn send<W: AsyncWrite + Unpin>(w: &mut W, line: &str, timing: Timing) -> Result<(), String> {
    timeout(timing.connect, async {
        w.write_all(line.as_bytes()).await?;
        w.flush().await
    })
    .await
    .map_err(|_| "write timed out".to_owned())? // coverage: ignore needs a server that stops reading with full buffers
    .map_err(|e| format!("writing: {e}")) // coverage: ignore the peer's reset shows up on the read side first
}

/// The server's lines, each at most [`MAX_LINE`] bytes. Safe to cancel: a
/// partly read line stays in the buffer for the next call.
struct Lines<R> {
    reader: tokio::io::BufReader<R>,
    buf: Vec<u8>,
}

impl<R: AsyncRead + Unpin> Lines<R> {
    fn new(reader: R) -> Self {
        Self {
            reader: tokio::io::BufReader::new(reader),
            buf: Vec::new(),
        }
    }

    async fn next(&mut self) -> Result<String, String> {
        loop {
            let room = (MAX_LINE + 2).saturating_sub(self.buf.len());
            if room == 0 {
                return Err("line too long".into());
            }
            let n = (&mut self.reader)
                .take(room as u64)
                .read_until(b'\n', &mut self.buf)
                .await
                .map_err(|e| format!("reading: {e}"))?;
            if self.buf.ends_with(b"\n") {
                let line = String::from_utf8_lossy(&self.buf).trim_end().to_owned();
                self.buf.clear();
                return Ok(line);
            }
            if n == 0 {
                return Err("closed by the server".into());
            }
        }
    }
}
