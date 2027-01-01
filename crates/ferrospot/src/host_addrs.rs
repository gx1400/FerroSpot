//! The host's own IP addresses (#972): what the `/simple` strip shows next
//! to the host name, and what MMDVM-Display's idle screen shows
//! (`crate::info`). One list for both, read from `getifaddrs` (the
//! `if-addrs` crate), with IPv6's temporary and deprecated flags from
//! `/proc/net/if_inet6`. Never from `mmdvm-info/json`, which FerroSpot
//! publishes itself.
//!
//! Left out: loopback, link-local (`169.254/16`, `fe80::/10`) and the
//! container plumbing of a host running FerroSpot (`docker*`, `podman*`,
//! `cni*`, `veth*`, `br-*`). Each interface gives its first IPv4 address and
//! its first global IPv6 address, a stable one before a temporary or
//! deprecated one. Wired interfaces come first, then Wi-Fi, then the rest
//! (VPNs included) by name.
//!
//! With host networking (the quadlet and the compose example) these are the
//! Pi's own addresses. In a bridged container the kernel shows the
//! container's own `eth0` instead, the same limit as [`crate::feed::host_name`];
//! when everything left sits in podman's or docker's default bridge range
//! (`10.88.0.0/16`, `172.17.0.0/16`) the list is unknown rather than wrong.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

use serde::Serialize;

/// Interfaces kept at most: more than a hotspot ever has, so an odd host
/// can't grow the snapshot without bound.
const MAX_IFACES: usize = 16;

/// Interface name prefixes of container and bridge plumbing.
const PLUMBING: &[&str] = &["docker", "podman", "cni", "veth", "br-"];

/// One interface's addresses, as the feed sends them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Iface {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ipv4: Option<Ipv4Addr>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ipv6: Option<Ipv6Addr>,
}

/// One address the kernel reported.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Raw {
    pub name: String,
    pub ip: IpAddr,
    /// A temporary (privacy) or deprecated IPv6 address.
    pub temporary: bool,
}

/// `fe80::/10`.
const fn is_link_local_v6(ip: Ipv6Addr) -> bool {
    ip.segments()[0] & 0xffc0 == 0xfe80
}

/// Whether `ip` may be shown: not loopback, link-local, unspecified or
/// multicast.
fn usable(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            !(v4.is_loopback() || v4.is_link_local() || v4.is_unspecified() || v4.is_multicast())
        }
        IpAddr::V6(v6) => {
            !(v6.is_loopback() || is_link_local_v6(v6) || v6.is_unspecified() || v6.is_multicast())
        }
    }
}

/// Podman's (`10.88.0.0/16`) and docker's (`172.17.0.0/16`) default bridge.
fn in_default_bridge(ip: Ipv4Addr) -> bool {
    matches!(ip.octets(), [10, 88, ..] | [172, 17, ..])
}

/// Wired first, then Wi-Fi, then the rest.
fn rank(name: &str) -> u8 {
    if name.starts_with("eth") || name.starts_with("en") {
        0
    } else if name.starts_with("wl") {
        1
    } else {
        2
    }
}

/// The interfaces to show, in order, from what the kernel reported (in its
/// order). `Some(empty)`: the host has no usable address. `None`: unknown,
/// because only default bridge addresses are left (a bridged container).
#[must_use]
pub fn select(raw: &[Raw]) -> Option<Vec<Iface>> {
    let mut out: Vec<Iface> = Vec::new();
    // Per interface, whether its IPv6 is a temporary one.
    let mut v6_temporary: Vec<bool> = Vec::new();
    for r in raw {
        if r.name == "lo" || PLUMBING.iter().any(|p| r.name.starts_with(p)) || !usable(r.ip) {
            continue;
        }
        let i = out
            .iter()
            .position(|f| f.name == r.name)
            .unwrap_or_else(|| {
                out.push(Iface {
                    name: r.name.clone(),
                    ipv4: None,
                    ipv6: None,
                });
                v6_temporary.push(false);
                out.len() - 1
            });
        match r.ip {
            IpAddr::V4(v4) => {
                out[i].ipv4.get_or_insert(v4);
            }
            IpAddr::V6(v6) => {
                if out[i].ipv6.is_none() || (v6_temporary[i] && !r.temporary) {
                    out[i].ipv6 = Some(v6);
                    v6_temporary[i] = r.temporary;
                }
            }
        }
    }
    out.sort_by(|a, b| (rank(&a.name), &a.name).cmp(&(rank(&b.name), &b.name)));
    out.truncate(MAX_IFACES);
    let bridged = !out.is_empty()
        && out
            .iter()
            .all(|f| f.ipv6.is_none() && f.ipv4.is_some_and(in_default_bridge));
    (!bridged).then_some(out)
}

/// `(interface, address)` pairs of the temporary or deprecated IPv6
/// addresses in `/proc/net/if_inet6`'s text (`IFA_F_TEMPORARY`,
/// `IFA_F_DEPRECATED`).
fn temporary_v6(text: &str) -> Vec<(String, Ipv6Addr)> {
    text.lines()
        .filter_map(|line| {
            let f: Vec<&str> = line.split_whitespace().collect();
            let [hex, _, _, _, flags, name] = f[..] else {
                return None;
            };
            let flags = u32::from_str_radix(flags, 16).ok()?;
            let bits = u128::from_str_radix(hex, 16)
                .ok()
                .filter(|_| hex.len() == 32)?;
            (flags & (0x01 | 0x20) != 0).then(|| (name.to_owned(), Ipv6Addr::from(bits)))
        })
        .collect()
}

/// What the kernel reports now; `None` when `getifaddrs` fails.
#[must_use]
pub fn read() -> Option<Vec<Iface>> {
    let ifaces = if_addrs::get_if_addrs().ok()?;
    let inet6 = std::fs::read_to_string("/proc/net/if_inet6").unwrap_or_default();
    let temporary = temporary_v6(&inet6);
    let raw: Vec<Raw> = ifaces
        .into_iter()
        .map(|i| {
            let ip = i.ip();
            let temporary = match ip {
                IpAddr::V6(v6) => temporary.iter().any(|(n, a)| *n == i.name && *a == v6),
                IpAddr::V4(_) => false,
            };
            Raw {
                name: i.name,
                ip,
                temporary,
            }
        })
        .collect();
    select(&raw)
}

#[cfg(test)]
mod tests;
