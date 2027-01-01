//! The M17 link test's probe against fake reflectors on loopback, with a
//! fake resolver: no test here does real DNS.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use tokio::net::UdpSocket;
use tokio::task::JoinHandle;

use super::*;

/// `N0CALL`, the callsign the tests send.
const CALL: [u8; 6] = [0, 0, 0x4B, 0x13, 0xD1, 0x06];

/// What a fake reflector answers a `CONN` with.
#[derive(Clone, Copy)]
pub(crate) enum Reply {
    Ackn,
    Nack,
    Silent,
    Other,
    PingThenAckn,
}

/// A fake reflector at `at`: its port, and the datagrams it got within a
/// second (after any answer but a `NACK`, up to the `DISC`).
async fn reflector_on(at: SocketAddr, reply: Reply) -> (u16, JoinHandle<Vec<Vec<u8>>>) {
    listening(at, reply, Duration::from_secs(1)).await
}

/// [`reflector_on`], waiting up to `wait` for each datagram.
async fn listening(
    at: SocketAddr,
    reply: Reply,
    wait: Duration,
) -> (u16, JoinHandle<Vec<Vec<u8>>>) {
    let socket = UdpSocket::bind(at).await.unwrap();
    let port = socket.local_addr().unwrap().port();
    let task = tokio::spawn(async move {
        let mut got = Vec::new();
        let mut buf = [0; 64];
        let Ok(Ok((n, from))) = tokio::time::timeout(wait, socket.recv_from(&mut buf)).await else {
            return got;
        };
        got.push(buf[..n].to_vec());
        let answers: &[&[u8]] = match reply {
            Reply::Ackn => &[b"ACKN"],
            Reply::Nack => &[b"NACK"],
            Reply::Silent => &[],
            Reply::Other => &[b"HTTP/1.1 400"],
            Reply::PingThenAckn => &[b"PINGM17-TST", b"ACKN"],
        };
        for a in answers {
            socket.send_to(a, from).await.unwrap();
        }
        if !matches!(reply, Reply::Nack)
            && let Ok(Ok((n, _))) = tokio::time::timeout(wait, socket.recv_from(&mut buf)).await
        {
            got.push(buf[..n].to_vec());
        }
        got
    });
    (port, task)
}

pub(crate) async fn reflector(reply: Reply) -> (u16, JoinHandle<Vec<Vec<u8>>>) {
    reflector_on(([127, 0, 0, 1], 0).into(), reply).await
}

fn test(host: &str, port: u16, wait: Duration) -> Probe<'_> {
    Probe {
        host,
        port,
        callsign: CALL,
        module: b'C',
        reach: Reach::PublicOrLoopback,
        current: None,
        wait,
        resolve: Resolve::Fake(&[]),
    }
}

const V4: IpAddr = IpAddr::V4(Ipv4Addr::LOCALHOST);
const V6: IpAddr = IpAddr::V6(Ipv6Addr::LOCALHOST);

/// A name the fake resolver knows: its addresses, given after `after`
/// (none: it doesn't resolve, after `after`), and how often it was asked.
#[derive(Debug)]
pub struct Name {
    host: &'static str,
    ips: &'static [IpAddr],
    after: Duration,
    asked: AtomicUsize,
}

impl Name {
    const fn new(host: &'static str, ips: &'static [IpAddr], after_ms: u64) -> Self {
        Self {
            host,
            ips,
            after: Duration::from_millis(after_ms),
            asked: AtomicUsize::new(0),
        }
    }

    fn asked(&self) -> usize {
        self.asked.load(Ordering::SeqCst)
    }
}

/// [`Resolve::Fake`]'s lookup: an IP address at once, as the system's
/// resolver does, a name in `names` after its delay, any other name fails
/// at once.
pub(super) async fn lookup(
    names: &[Name],
    host: &str,
    port: u16,
) -> std::io::Result<Vec<SocketAddr>> {
    if let Ok(ip) = host.parse::<IpAddr>() {
        return Ok(vec![SocketAddr::new(ip, port)]);
    }
    let Some(n) = names.iter().find(|n| n.host.eq_ignore_ascii_case(host)) else {
        return Err(std::io::Error::other("no such name"));
    };
    n.asked.fetch_add(1, Ordering::SeqCst);
    tokio::time::sleep(n.after).await;
    if n.ips.is_empty() {
        return Err(std::io::Error::other("no such name"));
    }
    Ok(n.ips.iter().map(|&ip| SocketAddr::new(ip, port)).collect())
}

fn entry(address: &str, port: u16) -> M17Reflector {
    M17Reflector {
        name: "M17-CUR".into(),
        address: address.into(),
        port,
    }
}

async fn run(host: &str, port: u16, wait: Duration) -> Outcome {
    probe(test(host, port, wait)).await
}

#[test]
fn callsigns_are_base_40_with_the_first_character_lowest() {
    // The M17 spec's own example: AB1CD is 0x9FDD51.
    assert_eq!(encode_callsign("AB1CD"), Some([0, 0, 0, 0x9F, 0xDD, 0x51]));
    assert_eq!(encode_callsign("ab1cd"), encode_callsign("AB1CD"));
    assert_eq!(encode_callsign("N0CALL"), Some(CALL));
    assert!(encode_callsign("N1ADJ-123").is_some());
    for bad in ["", "N1ADJ-1234", "N0CALL!"] {
        assert_eq!(encode_callsign(bad), None, "{bad}");
    }
}

#[tokio::test]
async fn ackn_is_reachable_and_the_test_disconnects() {
    for (host, reply) in [
        ("127.0.0.1", Reply::Ackn),
        ("127.0.0.1", Reply::PingThenAckn),
        ("::1", Reply::Ackn),
    ] {
        let ip: IpAddr = host.parse().unwrap();
        let (port, fake) = reflector_on(SocketAddr::new(ip, 0), reply).await;
        // The system's resolver, which takes an IP address without DNS.
        let out = probe(Probe {
            resolve: Resolve::System,
            ..test(host, port, Duration::from_secs(2))
        })
        .await;
        assert_eq!(out.kind, Kind::Ok, "{host}");
        assert!(out.ms.is_some());
        assert_eq!(out.resolved, [ip]);
        let got = fake.await.unwrap();
        assert_eq!(got[0], [b"CONN".as_slice(), &CALL, b"C"].concat());
        assert_eq!(got[1], [b"DISC".as_slice(), &CALL].concat());
    }
}

#[tokio::test]
async fn every_other_answer_has_its_kind() {
    // A NACK took no client, so nothing follows it; after no answer, or an
    // answer that isn't M17, a best-effort DISC goes in case an ACKN was late.
    for (reply, want, disc) in [
        (Reply::Nack, Kind::Refused, false),
        (Reply::Other, Kind::WrongProtocol, true),
        (Reply::Silent, Kind::Timeout, true),
    ] {
        let (port, fake) = reflector(reply).await;
        let out = run("127.0.0.1", port, Duration::from_millis(300)).await;
        assert_eq!((out.kind, out.ms), (want, None));
        let got = fake.await.unwrap();
        if disc {
            assert_eq!(got.len(), 2, "{want:?}");
            assert_eq!(got[1], [b"DISC".as_slice(), &CALL].concat());
        } else {
            assert_eq!(got.len(), 1, "no DISC after a NACK");
        }
    }
}

#[tokio::test]
async fn a_closed_port_and_a_name_that_does_not_resolve() {
    let port = crate::test_ports::free_port();
    let out = run("127.0.0.1", port, Duration::from_secs(2)).await;
    assert_eq!(out.kind, Kind::Closed);
    let out = run("nope.example.invalid", 17000, Duration::from_secs(5)).await;
    assert_eq!((out.kind, out.resolved), (Kind::Unresolved, Vec::new()));
}

#[test]
fn a_socket_error_other_than_refused_is_no_answer() {
    let refused = std::io::Error::from(std::io::ErrorKind::ConnectionRefused);
    assert_eq!(failed(&refused), Kind::Closed);
    assert_eq!(failed(&std::io::Error::other("no route")), Kind::Timeout);
}

#[tokio::test]
async fn the_current_link_is_never_sent_to() {
    static NAMES: [Name; 1] = [Name::new("localhost", &[V4], 0)];
    // By the address as written (any case), and by what either resolves to.
    for (typed, current) in [
        ("LOCALHOST", "localhost"),
        ("localhost", "127.0.0.1"),
        ("127.0.0.1", "localhost"),
    ] {
        let (port, fake) = reflector(Reply::Ackn).await;
        let cur = entry(current, port);
        let out = probe(Probe {
            current: Some(&cur),
            resolve: Resolve::Fake(&NAMES),
            ..test(typed, port, Duration::from_secs(2))
        })
        .await;
        assert_eq!((out.kind, out.ms), (Kind::Linked, None), "{typed}");
        assert_eq!(fake.await.unwrap(), Vec::<Vec<u8>>::new(), "nothing sent");
    }
    // Another port, or a current link whose name doesn't resolve and isn't
    // what was typed: tested as usual.
    for unresolvable in [false, true] {
        let (port, fake) = reflector(Reply::Ackn).await;
        let cur = if unresolvable {
            entry("cur.example.invalid", port)
        } else {
            entry("127.0.0.1", 1)
        };
        let out = probe(Probe {
            current: Some(&cur),
            ..test("127.0.0.1", port, Duration::from_secs(2))
        })
        .await;
        assert_eq!(out.kind, Kind::Ok, "{}", cur.address);
        assert_eq!(fake.await.unwrap().len(), 2);
    }
}

/// A host with several addresses: if any one the policy allows is the
/// current link, nothing goes to any of them.
#[tokio::test]
async fn a_host_with_several_addresses_never_reaches_the_current_link() {
    // The typed name answers last, so the current link's lookup is back
    // first; the test would go to 127.0.0.1 (IPv4 first).
    static NAMES: [Name; 2] = [
        Name::new("several.example", &[V6, V4], 100),
        Name::new("v6.example", &[V6], 0),
    ];
    for current in ["::1", "v6.example"] {
        let (port, fake) = reflector(Reply::Ackn).await;
        let cur = entry(current, port);
        let out = probe(Probe {
            current: Some(&cur),
            resolve: Resolve::Fake(&NAMES),
            ..test("several.example", port, Duration::from_secs(2))
        })
        .await;
        assert_eq!(out.kind, Kind::Linked, "{current}");
        assert_eq!(out.resolved, [V6, V4]);
        assert_eq!(fake.await.unwrap(), Vec::<Vec<u8>>::new(), "nothing sent");
    }
}

/// The current link's name is looked up alongside the typed one, not after
/// it: two slow lookups that together take longer than the test may still
/// leave the exchange its time (#860).
#[tokio::test]
async fn a_slow_lookup_of_the_current_link_leaves_the_exchange_its_time() {
    // A slow answer for the typed name, and a slow "no such name" for the
    // current link's, which ends 2.2 s into a 3 s test.
    static NAMES: [Name; 2] = [
        Name::new("slow.example", &[V4], 1200),
        Name::new("cur.example", &[], 2200),
    ];
    let wait = Duration::from_secs(3);
    let (port, fake) = listening(([127, 0, 0, 1], 0).into(), Reply::Ackn, wait).await;
    let cur = entry("cur.example", port);
    let started = Instant::now();
    let out = probe(Probe {
        current: Some(&cur),
        resolve: Resolve::Fake(&NAMES),
        ..test("slow.example", port, wait)
    })
    .await;
    assert_eq!(out.kind, Kind::Ok);
    assert!(started.elapsed() <= wait, "{:?}", started.elapsed());
    assert_eq!(fake.await.unwrap().len(), 2, "CONN and DISC");
}

/// While the current link's lookup isn't back, the address the test would
/// go to might be the current link's: at the deadline nothing was sent.
#[tokio::test]
async fn a_current_link_not_looked_up_in_time_is_never_sent_to() {
    static NAMES: [Name; 1] = [Name::new("stuck.example", &[V4], 10_000)];
    let (port, fake) = reflector(Reply::Ackn).await;
    let cur = entry("stuck.example", port);
    let wait = Duration::from_millis(300);
    let started = Instant::now();
    let out = probe(Probe {
        current: Some(&cur),
        resolve: Resolve::Fake(&NAMES),
        ..test("127.0.0.1", port, wait)
    })
    .await;
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "the deadline holds"
    );
    assert_eq!((out.kind, out.ms), (Kind::Timeout, None));
    assert_eq!(fake.await.unwrap(), Vec::<Vec<u8>>::new(), "nothing sent");
}

/// The current link's name is looked up only when it could matter: not
/// without a current link, at another port, or when it is what was typed.
#[tokio::test]
async fn the_current_link_is_looked_up_only_when_needed() {
    static NAMES: [Name; 2] = [
        Name::new("cur.example", &[V4], 10_000),
        Name::new("same.example", &[V4], 0),
    ];
    for at_other_port in [false, true] {
        let (port, fake) = reflector(Reply::Ackn).await;
        let cur = entry("cur.example", 1);
        let out = probe(Probe {
            current: at_other_port.then_some(&cur),
            resolve: Resolve::Fake(&NAMES),
            ..test("127.0.0.1", port, Duration::from_millis(500))
        })
        .await;
        assert_eq!(out.kind, Kind::Ok, "{at_other_port}");
        assert_eq!(fake.await.unwrap().len(), 2);
    }
    assert_eq!(NAMES[0].asked(), 0);
    let (port, _fake) = reflector(Reply::Ackn).await;
    let cur = entry("same.example", port);
    let out = probe(Probe {
        current: Some(&cur),
        resolve: Resolve::Fake(&NAMES),
        ..test("SAME.example", port, Duration::from_millis(500))
    })
    .await;
    assert_eq!(out.kind, Kind::Linked);
    assert_eq!(NAMES[1].asked(), 1, "the typed name only");
}

#[tokio::test]
async fn refused_addresses_are_never_sent_to() {
    for (host, want) in [
        ("192.168.1.10", Kind::Private),
        ("100.64.0.1", Kind::Private),
        ("169.254.169.254", Kind::NeverAllowed),
        ("fe80::1", Kind::NeverAllowed),
        ("192.0.2.1", Kind::NeverAllowed),
    ] {
        let out = probe(Probe {
            reach: Reach::PublicOnly,
            ..test(host, 17000, Duration::ZERO)
        })
        .await;
        assert_eq!(out.kind, want, "{host}");
    }
}

#[test]
fn the_policy_never_admits_this_machine() {
    let ip = |s: &str| s.parse::<IpAddr>().unwrap();
    assert_eq!(admit(Reach::OwnNetwork, ip("10.1.2.3")), Ok(()));
    assert_eq!(admit(Reach::PublicOnly, ip("1.1.1.1")), Ok(()));
    // Every `Reach` a production build has; `OwnNetwork` is the widest. No
    // `Reach` means "any", so nothing can widen this further.
    for reach in [Reach::PublicOnly, Reach::OwnNetwork] {
        for never in [
            "127.0.0.1",
            "::1",
            "169.254.169.254",
            "fe80::1",
            "192.0.2.1",
        ] {
            assert_eq!(
                admit(reach, ip(never)),
                Err(Kind::NeverAllowed),
                "{reach:?} {never}"
            );
        }
    }
    // This machine's own outward address, which it can bind: refused even
    // where its range is allowed (connecting UDP sends nothing).
    let s = std::net::UdpSocket::bind("0.0.0.0:0").unwrap();
    s.connect("192.0.2.1:9")
        .expect("a route to pick an address by");
    let own = s.local_addr().unwrap().ip();
    assert_eq!(admit(Reach::OwnNetwork, own), Err(Kind::NeverAllowed));
}

#[test]
fn a_listed_reflector_is_found_by_address_and_port() {
    let r = |name: &str, address: &str, port| M17Reflector {
        name: name.into(),
        address: address.into(),
        port,
    };
    let list = [
        r("M17-OWN", "m17.example.org", 17000),
        r("M17-M17", "192.0.2.10", 17000),
    ];
    let ip = vec!["192.0.2.10".parse().unwrap()];
    let found = |typed, port, resolved: &[IpAddr]| listed_as(&list, typed, port, resolved);
    assert_eq!(
        found("M17.Example.org", 17000, &[]).as_deref(),
        Some("M17-OWN")
    );
    assert_eq!(
        found("ref.example.org", 17000, &ip).as_deref(),
        Some("M17-M17")
    );
    assert_eq!(found("192.0.2.10", 17001, &ip), None);
    assert_eq!(found("other.example.org", 17000, &[]), None);
}
