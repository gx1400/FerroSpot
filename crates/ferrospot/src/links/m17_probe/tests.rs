//! The M17 link test's probe against fake reflectors on loopback.

use std::net::IpAddr;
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
/// second (after an `ACKN`, up to the `DISC`).
async fn reflector_on(at: SocketAddr, reply: Reply) -> (u16, JoinHandle<Vec<Vec<u8>>>) {
    let socket = UdpSocket::bind(at).await.unwrap();
    let port = socket.local_addr().unwrap().port();
    let task = tokio::spawn(async move {
        let mut got = Vec::new();
        let mut buf = [0; 64];
        let wait = Duration::from_secs(1);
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
        if answers.last() == Some(&b"ACKN".as_slice())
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
        policy: AddressPolicy::PublicOrLoopback,
        current: None,
        wait,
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
        let out = run(host, port, Duration::from_secs(2)).await;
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
    for (reply, want) in [
        (Reply::Nack, Kind::Refused),
        (Reply::Other, Kind::WrongProtocol),
        (Reply::Silent, Kind::Timeout),
    ] {
        let (port, fake) = reflector(reply).await;
        let out = run("127.0.0.1", port, Duration::from_millis(300)).await;
        assert_eq!((out.kind, out.ms), (want, None));
        assert_eq!(fake.await.unwrap().len(), 1, "no DISC without an ACKN");
    }
}

#[tokio::test]
async fn a_closed_port_and_a_name_that_does_not_resolve() {
    let closed = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    let port = closed.local_addr().unwrap().port();
    drop(closed);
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
    let entry = |address: &str, port| M17Reflector {
        name: "M17-CUR".into(),
        address: address.into(),
        port,
    };
    // By the address as written (any case), and by what each resolves to.
    for (typed, current) in [("LOCALHOST", "localhost"), ("localhost", "127.0.0.1")] {
        let (port, fake) = reflector(Reply::Ackn).await;
        let cur = entry(current, port);
        let out = probe(Probe {
            current: Some(&cur),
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
            policy: AddressPolicy::PublicOnly,
            ..test(host, 17000, Duration::ZERO)
        })
        .await;
        assert_eq!(out.kind, want, "{host}");
    }
}

#[test]
fn the_policy_never_admits_this_machine() {
    let ip = |s: &str| s.parse::<IpAddr>().unwrap();
    assert_eq!(admit(AddressPolicy::OwnNetwork, ip("10.1.2.3")), Ok(()));
    assert_eq!(admit(AddressPolicy::PublicOnly, ip("1.1.1.1")), Ok(()));
    for policy in [AddressPolicy::PublicOnly, AddressPolicy::OwnNetwork] {
        assert_eq!(admit(policy, ip("127.0.0.1")), Err(Kind::NeverAllowed));
        assert_eq!(admit(policy, ip("::1")), Err(Kind::NeverAllowed));
    }
    // This machine's own outward address, which it can bind: refused even
    // where its range is allowed (connecting UDP sends nothing).
    let s = std::net::UdpSocket::bind("0.0.0.0:0").unwrap();
    s.connect("192.0.2.1:9")
        .expect("a route to pick an address by");
    let own = s.local_addr().unwrap().ip();
    assert_eq!(
        admit(AddressPolicy::OwnNetwork, own),
        Err(Kind::NeverAllowed)
    );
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
