//! The client against a fake APRS-IS server on loopback. Nothing here
//! reaches the real network.

use std::time::Duration;

use tokio::io::{AsyncBufReadExt as _, AsyncWriteExt as _, BufReader};
use tokio::net::TcpListener;
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
use tokio::sync::{mpsc, watch};
use tokio::time::{Instant, timeout};

use super::{
    BEACON_INTERVAL, DEV_TOCALL, MAX_LINE, Settings, Timing, doubled, packet_ok, printable, run,
    verified,
};

const WAIT: Duration = Duration::from_secs(5);
const LOGRESP: &[u8] = b"# logresp N0CALL verified, server FAKE\r\n";

fn timing() -> Timing {
    Timing {
        connect: WAIT,
        login: Duration::from_millis(300),
        idle: Duration::from_millis(300),
        keepalive: Duration::from_secs(60),
        backoff_min: Duration::from_millis(50),
        backoff_max: Duration::from_millis(200),
        stable: Duration::from_secs(60),
        beacon: Duration::from_secs(60),
    }
}

const BEACON: &str = "N0CALL>APZFSP,TCPIP*:!3836.25N\\09012.50W&438.800MHz DMR CC1";

fn settings(port: u16) -> Settings {
    Settings {
        callsign: "N0CALL".into(),
        passcode: Some(13023),
        server: "127.0.0.1".into(),
        port,
        tls: false,
        filter: "r/38.6/-90.2/50".into(),
        ca_file: None,
        beacon: None,
    }
}

/// A fake server, and the client started against it with `timing`. The
/// returned senders keep the client running and take its packets.
async fn client(
    passcode: Option<u16>,
    timing: Timing,
) -> (
    TcpListener,
    watch::Sender<Option<Settings>>,
    mpsc::Sender<String>,
) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut s = settings(listener.local_addr().unwrap().port());
    s.passcode = passcode;
    let (config, config_rx) = watch::channel(Some(s));
    let (packets, outbound) = mpsc::channel(4);
    tokio::spawn(run(config_rx, outbound, timing));
    (listener, config, packets)
}

struct Conn {
    lines: BufReader<OwnedReadHalf>,
    writer: OwnedWriteHalf,
}

impl Conn {
    async fn accept(listener: &TcpListener) -> Self {
        let (tcp, _) = timeout(WAIT, listener.accept()).await.unwrap().unwrap();
        let (r, writer) = tcp.into_split();
        Self {
            lines: BufReader::new(r),
            writer,
        }
    }

    /// The next line, `None` once the client has closed (a reset too: it
    /// may close before reading all we sent).
    async fn line(&mut self) -> Option<String> {
        let mut line = String::new();
        let n = timeout(WAIT, self.lines.read_line(&mut line))
            .await
            .unwrap();
        n.is_ok_and(|n| n > 0).then_some(line)
    }

    /// Accept the client's login.
    async fn login(listener: &TcpListener) -> Self {
        let mut conn = Self::accept(listener).await;
        assert!(conn.line().await.unwrap().starts_with("user N0CALL pass "));
        conn.writer
            .write_all(b"# aprsc 2.1.19 fake\r\n")
            .await
            .unwrap();
        conn.writer.write_all(LOGRESP).await.unwrap();
        conn
    }
}

#[test]
fn login_line_names_the_call_passcode_version_and_filter() {
    let version = env!("CARGO_PKG_VERSION");
    let mut s = settings(14580);
    assert_eq!(
        s.login_line(),
        format!("user N0CALL pass 13023 vers FerroSpot {version} filter r/38.6/-90.2/50\r\n")
    );
    s.passcode = None;
    s.filter.clear();
    assert_eq!(
        s.login_line(),
        format!("user N0CALL pass -1 vers FerroSpot {version}\r\n")
    );
}

#[test]
fn settings_follow_aprs_and_log_in_receive_only() {
    let example = include_str!("../../../../examples/ferrospot.toml");
    let mut config = ferrospot_config::load_toml(example).unwrap();
    assert_eq!(Settings::from_config(&config), None, "off by default");
    config.aprs.enabled = true;
    let s = Settings::from_config(&config).unwrap();
    assert_eq!(s.callsign, config.station.callsign);
    assert_eq!((s.server.as_str(), s.port), ("rotate.aprs2.net", 14580));
    assert_eq!((s.tls, s.passcode), (false, None));
}

#[test]
fn backoff_doubles_from_5_s_up_to_5_min() {
    let d = Timing::default();
    let s = Duration::from_secs;
    assert_eq!((d.backoff_min, d.backoff_max), (s(5), s(300)));
    assert_eq!(doubled(s(5), d.backoff_max), s(10));
    assert_eq!(doubled(s(160), d.backoff_max), s(300));
}

#[test]
fn packets_may_not_carry_a_line_of_their_own() {
    assert!(packet_ok(&format!(
        "N0CALL>{DEV_TOCALL},TCPIP*:>FerroSpot test"
    )));
    assert!(!packet_ok("N0CALL>APZFSP:>a\r\nuser X pass 1"));
    assert!(!packet_ok("N0CALL>APZFSP:>a\0"));
    assert!(!packet_ok("# not a packet"));
    assert!(!packet_ok(""));
    assert!(!packet_ok(&"x".repeat(MAX_LINE + 1)));
}

#[tokio::test]
async fn sends_valid_packets_after_a_verified_login() {
    let (listener, _config, packets) = client(Some(13023), timing()).await;
    let mut conn = Conn::login(&listener).await;
    packets
        .send("N0CALL>APZFSP:>a\r\nuser X".into())
        .await
        .unwrap();
    packets
        .send("N0CALL>APZFSP,TCPIP*:>test".into())
        .await
        .unwrap();
    assert_eq!(conn.line().await.unwrap(), "N0CALL>APZFSP,TCPIP*:>test\r\n");
}

/// Without a passcode it logs in with `pass -1`: packets go nowhere,
/// keepalives still do.
#[tokio::test]
async fn receive_only_sends_only_keepalives() {
    let mut t = timing();
    t.keepalive = Duration::from_millis(100);
    t.idle = WAIT;
    let (listener, _config, packets) = client(None, t).await;
    let mut conn = Conn::accept(&listener).await;
    assert!(
        conn.line()
            .await
            .unwrap()
            .starts_with("user N0CALL pass -1 vers FerroSpot ")
    );
    conn.writer
        .write_all(b"# logresp N0CALL unverified, server FAKE\r\n")
        .await
        .unwrap();
    packets.send("N0CALL>APZFSP:>test".into()).await.unwrap();
    // Nothing left to send: the connection stays.
    drop(packets);
    assert_eq!(conn.line().await.unwrap(), "# keepalive\r\n");
    assert_eq!(conn.line().await.unwrap(), "# keepalive\r\n");
}

#[tokio::test]
async fn reconnects_with_backoff_when_the_server_closes() {
    let (listener, _config, _packets) = client(Some(13023), timing()).await;
    drop(Conn::login(&listener).await);
    let closed = Instant::now();
    drop(Conn::login(&listener).await);
    assert!(closed.elapsed() >= Duration::from_millis(50));
    let closed = Instant::now();
    drop(Conn::login(&listener).await);
    assert!(closed.elapsed() >= Duration::from_millis(100), "doubled");
}

#[tokio::test]
async fn reconnects_when_the_server_goes_silent() {
    let mut t = timing();
    // The 300 ms connection counts as stable: the backoff starts afresh.
    t.stable = Duration::from_millis(100);
    let (listener, _config, _packets) = client(Some(13023), t).await;
    let mut first = Conn::login(&listener).await;
    let _second = Conn::login(&listener).await;
    assert_eq!(first.line().await, None, "the silent connection is closed");
}

#[tokio::test]
async fn server_comments_keep_the_connection() {
    let (listener, _config, _packets) = client(Some(13023), timing()).await;
    let mut conn = Conn::login(&listener).await;
    for _ in 0..8 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        conn.writer
            .write_all(b"# aprsc keepalive\r\n")
            .await
            .unwrap();
    }
    // 800 ms with a 300 ms idle limit, and no second connection.
    assert!(
        timeout(Duration::from_millis(100), listener.accept())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn reconnects_without_a_login_reply_or_after_a_too_long_line() {
    let (listener, _config, _packets) = client(Some(13023), timing()).await;
    let mut conn = Conn::accept(&listener).await;
    conn.line().await.unwrap();
    // No logresp: after 300 ms the client tries again.
    let mut conn = Conn::login(&listener).await;
    conn.writer
        .write_all(&vec![b'x'; MAX_LINE + 3])
        .await
        .unwrap();
    assert_eq!(conn.line().await, None);
    Conn::login(&listener).await;
}

#[tokio::test]
async fn tries_again_after_a_refused_connect_or_a_reset() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    drop(listener);
    let (_config, config_rx) = watch::channel(Some(settings(port)));
    let (_packets, outbound) = mpsc::channel(1);
    tokio::spawn(run(config_rx, outbound, timing()));
    // Refused at 0 and 50 ms; the listener is back before the third try.
    tokio::time::sleep(Duration::from_millis(80)).await;
    let listener = TcpListener::bind(("127.0.0.1", port)).await.unwrap();
    let (mut tcp, _) = timeout(WAIT, listener.accept()).await.unwrap().unwrap();
    // A reset while the client waits for the login reply.
    let mut login = String::new();
    BufReader::new(&mut tcp)
        .read_line(&mut login)
        .await
        .unwrap();
    assert!(login.starts_with("user N0CALL pass "));
    tcp.set_zero_linger().unwrap();
    drop(tcp);
    Conn::login(&listener).await;
}

#[tokio::test]
async fn stops_when_the_settings_go_away() {
    let (config, config_rx) = watch::channel(None);
    let (_packets, outbound) = mpsc::channel(1);
    let task = tokio::spawn(run(config_rx, outbound, timing()));
    drop(config);
    timeout(WAIT, task).await.unwrap().unwrap();
}

#[tokio::test]
async fn follows_the_config_on_and_off() {
    let (listener, config, _packets) = client(Some(13023), timing()).await;
    let mut conn = Conn::login(&listener).await;
    config.send_replace(None);
    assert_eq!(conn.line().await, None, "off: disconnected");
    assert!(
        timeout(Duration::from_millis(200), listener.accept())
            .await
            .is_err()
    );
    config.send_replace(Some(settings(listener.local_addr().unwrap().port())));
    Conn::login(&listener).await;
}

#[tokio::test]
async fn logs_in_over_tls_with_the_server_certificate_checked() {
    use crate::feed::tls_tests::{Ca, CaFile};
    let ca = Ca::new();
    let (logins, mut login_rx) = mpsc::unbounded_channel();
    let port = ca
        .serve("localhost", "127.0.0.1:0", move |stream| {
            let logins = logins.clone();
            async move {
                let (r, mut w) = tokio::io::split(stream);
                let mut line = String::new();
                BufReader::new(r).read_line(&mut line).await.unwrap();
                logins.send(line).unwrap();
                w.write_all(LOGRESP).await.unwrap();
            }
        })
        .await;
    let ca_file = CaFile::new(&ca.pem);
    let mut s = settings(port);
    s.server = "localhost".into();
    s.tls = true;
    s.ca_file = Some(ca_file.0.clone());
    let (first, config_rx) = watch::channel(Some(s.clone()));
    let (_packets, outbound) = mpsc::channel(1);
    let first_run = tokio::spawn(run(config_rx, outbound, timing()));
    let login = timeout(WAIT, login_rx.recv()).await.unwrap().unwrap();
    assert_eq!(login, s.login_line());
    drop(first);
    timeout(WAIT, first_run).await.unwrap().unwrap();

    // A CA that didn't sign the server's certificate: no login is sent.
    let other = CaFile::new(&Ca::new().pem);
    s.ca_file = Some(other.0.clone());
    let (_config, config_rx) = watch::channel(Some(s));
    let (_packets, outbound) = mpsc::channel(1);
    tokio::time::sleep(Duration::from_millis(50)).await;
    while login_rx.try_recv().is_ok() {}
    tokio::spawn(run(config_rx, outbound, timing()));
    assert!(
        timeout(Duration::from_millis(500), login_rx.recv())
            .await
            .is_err()
    );
}

/// The passcode never shows in `{:?}` (fs-qa on #561), nor does the
/// beacon's position.
#[test]
fn debug_leaves_the_passcode_and_the_position_out() {
    let mut s = settings(14580);
    s.beacon = Some(BEACON.into());
    let debug = format!("{s:?}");
    assert!(!debug.contains("13023"), "{debug}");
    assert!(!debug.contains("3836"), "{debug}");
    assert!(debug.contains("passcode: Some(\"[redacted]\")"), "{debug}");
    assert!(
        debug.contains("N0CALL") && debug.contains("127.0.0.1"),
        "{debug}"
    );
    s.passcode = None;
    assert!(format!("{s:?}").contains("passcode: None"));
}

#[test]
fn settings_take_the_passcode_and_the_beacon_from_the_config() {
    let example = include_str!("../../../../examples/ferrospot.toml");
    let mut config = ferrospot_config::load_toml(example).unwrap();
    config.aprs.enabled = true;
    config.aprs.passcode = Some("13023".into());
    let s = Settings::from_config(&config).unwrap();
    assert_eq!((s.passcode, s.beacon.as_deref()), (Some(13023), None));
    config.aprs.beacon.enabled = true;
    config.station.latitude = 38.6;
    config.station.longitude = -90.2;
    let s = Settings::from_config(&config).unwrap();
    let beacon = s.beacon.unwrap();
    assert!(
        beacon.starts_with(&format!("{}>{DEV_TOCALL},TCPIP*:!", s.callsign)),
        "{beacon}"
    );
    assert!(packet_ok(&beacon));
}

#[test]
fn server_text_is_cleaned_for_the_log() {
    assert_eq!(
        printable("N0CALL verified, server T2FAKE"),
        "N0CALL verified, server T2FAKE"
    );
    assert_eq!(
        printable("N0CALL \x1b[2Jverified\x07\0"),
        "N0CALL ?[2Jverified??"
    );
    assert_eq!(printable(&"x".repeat(500)).len(), 120);
}

#[test]
fn only_a_verified_logresp_counts() {
    assert!(verified("N0CALL verified, server T2FAKE"));
    assert!(verified("N0CALL verified"));
    for no in [
        "N0CALL unverified, server T2FAKE",
        "verified",
        "",
        "N0CALL unverified, server verified",
    ] {
        assert!(!verified(no), "{no}");
    }
}

#[test]
fn beacons_are_30_minutes_apart() {
    assert_eq!(BEACON_INTERVAL.as_secs(), 1800);
    assert_eq!(Timing::default().beacon, BEACON_INTERVAL);
}

/// A fake server and a client with a beacon, `interval` apart.
async fn beaconing(
    interval: Duration,
    passcode: Option<u16>,
) -> (
    TcpListener,
    watch::Sender<Option<Settings>>,
    mpsc::Sender<String>,
) {
    let mut t = timing();
    t.beacon = interval;
    t.idle = WAIT;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut s = settings(listener.local_addr().unwrap().port());
    s.beacon = Some(BEACON.into());
    s.passcode = passcode;
    let (config, config_rx) = watch::channel(Some(s));
    let (packets, outbound) = mpsc::channel(4);
    tokio::spawn(run(config_rx, outbound, t));
    (listener, config, packets)
}

/// One beacon after a verified login, the next one an interval later.
#[tokio::test]
async fn beacons_after_a_verified_login_and_again_after_the_interval() {
    let interval = Duration::from_millis(300);
    let (listener, _config, _packets) = beaconing(interval, Some(13023)).await;
    let mut conn = Conn::login(&listener).await;
    assert_eq!(conn.line().await.unwrap(), format!("{BEACON}\r\n"));
    let first = Instant::now();
    assert_eq!(conn.line().await.unwrap(), format!("{BEACON}\r\n"));
    assert!(first.elapsed() >= interval.saturating_sub(Duration::from_millis(50)));
}

/// A reconnect or a config apply never brings the next beacon forward:
/// the new connection waits out the interval since the last one.
#[tokio::test]
async fn a_reconnect_or_an_apply_does_not_beacon_sooner() {
    let interval = Duration::from_millis(600);
    let (listener, config, _packets) = beaconing(interval, Some(13023)).await;
    let mut conn = Conn::login(&listener).await;
    assert_eq!(conn.line().await.unwrap(), format!("{BEACON}\r\n"));
    let first = Instant::now();
    // The server closes: logged in again within the backoff, no beacon.
    drop(conn);
    let conn = Conn::login(&listener).await;
    // An apply that changes the settings: a new login, still no beacon.
    config.send_modify(|s| s.as_mut().unwrap().filter = "r/1/2/3".into());
    let mut conn2 = Conn::login(&listener).await;
    drop(conn);
    assert!(
        first.elapsed() < interval,
        "both logins came before the beacon was due"
    );
    assert_eq!(conn2.line().await.unwrap(), format!("{BEACON}\r\n"));
    assert!(first.elapsed() >= interval.saturating_sub(Duration::from_millis(50)));
}

/// A login the server doesn't verify, or one without a passcode, sends no
/// beacon and no packet.
#[tokio::test]
async fn an_unverified_login_sends_no_beacon_and_no_packet() {
    for (passcode, login) in [(Some(13023), "pass 13023 "), (None, "pass -1 ")] {
        let (listener, _config, packets) = beaconing(Duration::from_millis(50), passcode).await;
        let mut conn = Conn::accept(&listener).await;
        assert!(conn.line().await.unwrap().contains(login));
        conn.writer
            .write_all(b"# logresp N0CALL unverified, server FAKE\x1b[2J\r\n")
            .await
            .unwrap();
        packets
            .send("N0CALL>APZFSP,TCPIP*:>test".into())
            .await
            .unwrap();
        let mut line = String::new();
        assert!(
            timeout(Duration::from_millis(400), conn.lines.read_line(&mut line))
                .await
                .is_err(),
            "eight beacon intervals, and it sent {line:?}"
        );
    }
}
