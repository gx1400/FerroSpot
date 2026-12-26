//! The M17 link test (#786): a reflector's own short handshake with an
//! address the operator types, without touching m17-gateway or the radio.
//!
//! The handshake is the M17 reflector protocol's (M17 spec, Part II §3):
//! `CONN`, the station's callsign in base 40 and the module; the reflector
//! answers `ACKN` or `NACK` (four bytes, no reason). After an `ACKN` the
//! test sends `DISC` with the callsign, so the reflector keeps no client.
//!
//! The address is resolved once and held to #741's address policy
//! (`ferrospot_config::outbound`), which the caller chooses: public only, or
//! your own network too; never this machine, link-local, metadata or
//! reserved addresses. The datagrams go from a socket of the test's own to
//! the address that passed, never to a name, and never to the reflector
//! m17-gateway is linked to now: the same callsign connecting again might
//! end that link.

// The route that uses this arrives in #786 part A2.
#![cfg_attr(not(test), allow(dead_code))]

use std::net::{IpAddr, SocketAddr};
use std::time::Duration;

use ferrospot_config::m17::M17Reflector;
use ferrospot_config::outbound::{NonPublic, non_public};
use serde::Serialize;
use tokio::net::UdpSocket;
use tokio::time::{Instant, timeout_at};

use crate::dmrid::fetch::AddressPolicy;

#[cfg(test)]
mod tests;

/// The M17 callsign alphabet: a character's value is its index.
const BASE40: &[u8; 40] = b" ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-/.";

/// What a test found.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    /// `ACKN`: the reflector takes a link to the module.
    Ok,
    /// `NACK`.
    Refused,
    /// No answer in time.
    Timeout,
    /// The host said nothing listens on the port (ICMP port unreachable).
    Closed,
    /// Something answered, but not as an M17 reflector.
    WrongProtocol,
    /// The name didn't resolve.
    Unresolved,
    /// Your own network, which the policy doesn't allow.
    Private,
    /// This machine, link-local, metadata or reserved: never.
    NeverAllowed,
    /// The reflector m17-gateway is linked to now: nothing was sent.
    Linked,
}

/// A test's result, with what the name resolved to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Outcome {
    pub kind: Kind,
    /// The round trip of `CONN` to `ACKN`, for [`Kind::Ok`].
    pub ms: Option<u64>,
    pub resolved: Vec<IpAddr>,
}

/// What to test, and how.
#[derive(Debug, Clone, Copy)]
pub struct Probe<'a> {
    /// The address as typed: a hostname or an IP address.
    pub host: &'a str,
    pub port: u16,
    /// The M17 callsign, from [`encode_callsign`].
    pub callsign: [u8; 6],
    /// The module letter, `A` to `Z`.
    pub module: u8,
    pub policy: AddressPolicy,
    /// The host-file entry of the reflector m17-gateway is linked to now.
    pub current: Option<&'a M17Reflector>,
    /// The longest the test takes, lookups included.
    pub wait: Duration,
}

/// `callsign` as an M17 address: base 40, the first character the least
/// significant, in six bytes. `None` when it can't be one (empty, longer
/// than 9 or outside the alphabet).
fn encode_callsign(callsign: &str) -> Option<[u8; 6]> {
    if !(1..=9).contains(&callsign.len()) {
        return None;
    }
    let mut value: u64 = 0;
    for c in callsign.bytes().rev() {
        let digit = BASE40.iter().position(|&b| b == c.to_ascii_uppercase())?;
        value = value * 40 + u64::try_from(digit).ok()?;
    }
    let mut out = [0; 6];
    out.copy_from_slice(&value.to_be_bytes()[2..]);
    Some(out)
}

/// Whether a test may go to `ip` under `policy`, or the refusal.
fn admit(policy: AddressPolicy, ip: IpAddr) -> Result<(), Kind> {
    match non_public(ip) {
        Some(class) if !policy.admits(class) => Err(if class.own_network() {
            Kind::Private
        } else {
            Kind::NeverAllowed
        }),
        // Only the tests' policy admits loopback, where they listen.
        Some(NonPublic::Loopback) => Ok(()),
        // An address of this machine's own, such as its LAN address: it can
        // be bound to.
        _ if std::net::UdpSocket::bind(SocketAddr::new(ip, 0)).is_ok() => Err(Kind::NeverAllowed),
        _ => Ok(()),
    }
}

/// Run `p`: resolve the host, hold it to the policy, make sure it isn't the
/// current link, send `CONN` and wait, all within `p.wait`.
async fn probe(p: Probe<'_>) -> Outcome {
    let deadline = Instant::now() + p.wait;
    let found = match timeout_at(deadline, tokio::net::lookup_host((p.host, p.port))).await {
        Ok(Ok(found)) => found.collect::<Vec<_>>(),
        _ => Vec::new(),
    };
    let resolved: Vec<IpAddr> = found.iter().map(SocketAddr::ip).collect();
    let mut refused = None;
    let mut admitted: Vec<SocketAddr> = found
        .into_iter()
        .filter(|a| {
            admit(p.policy, a.ip())
                .map_err(|k| refused.get_or_insert(k))
                .is_ok()
        })
        .collect();
    // IPv4 first: many hotspots have no IPv6 route.
    admitted.sort_by_key(SocketAddr::is_ipv6);
    let kind = match admitted.first() {
        None => refused.unwrap_or(Kind::Unresolved),
        Some(&to) if is_current(p.current, p.host, to, deadline).await => Kind::Linked,
        Some(&to) => {
            let (kind, ms) = handshake(to, p.callsign, p.module, deadline).await;
            return Outcome { kind, ms, resolved };
        }
    };
    Outcome {
        kind,
        ms: None,
        resolved,
    }
}

/// Whether `to` (what `host` resolved to) is the `current` link: the same
/// port, and the address as written or one it resolves to. A current link
/// whose name doesn't resolve now counts by its text alone.
async fn is_current(
    current: Option<&M17Reflector>,
    host: &str,
    to: SocketAddr,
    deadline: Instant,
) -> bool {
    let Some(cur) = current.filter(|c| c.port == to.port()) else {
        return false;
    };
    if cur.address.eq_ignore_ascii_case(host) {
        return true;
    }
    let target = to.ip().to_canonical();
    match timeout_at(
        deadline,
        tokio::net::lookup_host((cur.address.as_str(), cur.port)),
    )
    .await
    {
        Ok(Ok(found)) => found.into_iter().any(|a| a.ip().to_canonical() == target),
        _ => false,
    }
}

async fn handshake(
    to: SocketAddr,
    callsign: [u8; 6],
    module: u8,
    deadline: Instant,
) -> (Kind, Option<u64>) {
    exchange(to, callsign, module, deadline)
        .await
        .unwrap_or_else(|e| (failed(&e), None))
}

async fn exchange(
    to: SocketAddr,
    callsign: [u8; 6],
    module: u8,
    deadline: Instant,
) -> std::io::Result<(Kind, Option<u64>)> {
    let local: SocketAddr = if to.is_ipv4() {
        ([0, 0, 0, 0], 0).into()
    } else {
        ([0u16; 8], 0).into()
    };
    let socket = UdpSocket::bind(local).await?;
    socket.connect(to).await?;
    let sent = Instant::now();
    socket
        .send(&[b"CONN".as_slice(), &callsign, &[module]].concat())
        .await?;
    let mut buf = [0; 64];
    loop {
        let Ok(got) = timeout_at(deadline, socket.recv(&mut buf)).await else {
            return Ok((Kind::Timeout, None));
        };
        match &buf[..got?] {
            b"ACKN" => {
                let ms = u64::try_from(sent.elapsed().as_millis()).unwrap_or(u64::MAX);
                let _ = socket.send(&[b"DISC".as_slice(), &callsign].concat()).await;
                return Ok((Kind::Ok, Some(ms)));
            }
            b"NACK" => return Ok((Kind::Refused, None)),
            // A reflector may ping a client at any time; keep waiting.
            p if p.starts_with(b"PING") => {}
            _ => return Ok((Kind::WrongProtocol, None)),
        }
    }
}

/// A socket error: the port is closed (ICMP port unreachable, reported on
/// a connected socket), or no answer (no route, for example).
fn failed(e: &std::io::Error) -> Kind {
    match e.kind() {
        std::io::ErrorKind::ConnectionRefused => Kind::Closed,
        _ => Kind::Timeout,
    }
}

/// The name of the first reflector in `list` at `port` and at `typed` or
/// one of the `resolved` addresses.
fn listed_as(list: &[M17Reflector], typed: &str, port: u16, resolved: &[IpAddr]) -> Option<String> {
    list.iter()
        .find(|r| {
            r.port == port
                && (r.address.eq_ignore_ascii_case(typed)
                    || r.address
                        .parse::<IpAddr>()
                        .is_ok_and(|ip| resolved.contains(&ip)))
        })
        .map(|r| r.name.clone())
}
