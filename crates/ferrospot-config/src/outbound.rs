//! Which IP addresses a download may go to (#741, `docs/security.md`,
//! *Downloads*).
//!
//! A source URL the operator sets could name, or resolve or redirect to, an
//! address that only this machine or its own network can reach: loopback, a
//! private network, link-local, a cloud's metadata service. [`non_public`]
//! names what such an address is, so the downloader can refuse it. It takes
//! the address the connection would really go to, never the URL's text, so
//! `localhost`, `2130706433` and a DNS name with a private record are all
//! classified by what they resolve to.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

/// Why an address isn't on the public internet.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NonPublic {
    /// This machine: `127.0.0.0/8`, `::1`.
    Loopback,
    /// A private network: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`,
    /// `fc00::/7`, `fec0::/10`.
    Private,
    /// The local link: `169.254.0.0/16`, `fe80::/10`.
    LinkLocal,
    /// A cloud's instance metadata service: `169.254.169.254`,
    /// `100.100.100.200`, `fd00:ec2::254`.
    Metadata,
    /// Carrier-grade NAT: `100.64.0.0/10`.
    SharedNat,
    /// Unspecified, multicast, broadcast, documentation, benchmarking and
    /// other ranges that are never a public server.
    Reserved,
}

impl NonPublic {
    /// The address's kind as the end of "… is …", for the operator.
    #[must_use]
    pub const fn describe(self) -> &'static str {
        match self {
            Self::Loopback => "a loopback address",
            Self::Private => "a private network address",
            Self::LinkLocal => "a link-local address",
            Self::Metadata => "a cloud metadata address",
            Self::SharedNat => "a carrier NAT address",
            Self::Reserved => "a reserved address",
        }
    }

    /// Whether the address is on the operator's own network, where a mirror
    /// of their own can be: a private network, or carrier NAT's range (which
    /// overlay networks such as Tailscale use). The opt-in for a source on
    /// your own network allows these and nothing else that isn't public.
    #[must_use]
    pub const fn own_network(self) -> bool {
        matches!(self, Self::Private | Self::SharedNat)
    }
}

/// What `ip` is when it isn't a public address; `None` for a public one.
///
/// An IPv6 address that carries an IPv4 address (IPv4-mapped, NAT64's
/// `64:ff9b::/96`, 6to4's `2002::/16`) is what that IPv4 address is, so
/// `::ffff:127.0.0.1` is loopback.
#[must_use]
pub fn non_public(ip: IpAddr) -> Option<NonPublic> {
    match ip {
        IpAddr::V4(v4) => non_public_v4(v4),
        IpAddr::V6(v6) => non_public_v6(v6),
    }
}

fn non_public_v4(ip: Ipv4Addr) -> Option<NonPublic> {
    let [a, b, c, d] = ip.octets();
    let class = match (a, b, c) {
        (169, 254, 169) if d == 254 => NonPublic::Metadata,
        (100, 100, 100) if d == 200 => NonPublic::Metadata,
        (127, ..) => NonPublic::Loopback,
        (10, ..) | (192, 168, _) | (172, 16..=31, _) => NonPublic::Private,
        (169, 254, _) => NonPublic::LinkLocal,
        (100, 64..=127, _) => NonPublic::SharedNat,
        // "This network", protocol assignments, the three documentation
        // ranges, the old 6to4 relay, benchmarking, multicast and class E
        // (with broadcast).
        (0 | 224..=255, ..)
        | (192, 0, 0 | 2)
        | (198, 51, 100)
        | (203, 0, 113)
        | (192, 88, 99)
        | (198, 18..=19, _) => NonPublic::Reserved,
        _ => return None,
    };
    Some(class)
}

fn non_public_v6(ip: Ipv6Addr) -> Option<NonPublic> {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return non_public_v4(v4);
    }
    if ip.is_loopback() {
        return Some(NonPublic::Loopback);
    }
    let s = ip.segments();
    let embedded = |high: u16, low: u16| {
        non_public_v4(Ipv4Addr::from_bits(
            (u32::from(high) << 16) | u32::from(low),
        ))
    };
    let class = match s[0] {
        // NAT64 (`64:ff9b::/96`) reaches the IPv4 address in its last 32
        // bits; the rest of `64:ff9b::/16` is local-use.
        0x0064 if s[1] == 0xff9b => {
            return if s[2..6] == [0, 0, 0, 0] {
                embedded(s[6], s[7])
            } else {
                Some(NonPublic::Reserved)
            };
        }
        // 6to4 reaches the IPv4 address after the prefix.
        0x2002 => return embedded(s[1], s[2]),
        0xfd00 if s[1] == 0x0ec2 && s[2..7] == [0, 0, 0, 0, 0] && s[7] == 0x254 => {
            NonPublic::Metadata
        }
        0xfc00..=0xfdff | 0xfec0..=0xfeff => NonPublic::Private,
        0xfe80..=0xfebf => NonPublic::LinkLocal,
        // Unspecified and IPv4-compatible (`::/96`), discard-only
        // (`100::/64`), Teredo and documentation (`2001::/32`,
        // `2001:db8::/32`), multicast.
        0x0000 | 0x0100 | 0xff00..=0xffff => NonPublic::Reserved,
        0x2001 if s[1] == 0 || s[1] == 0x0db8 => NonPublic::Reserved,
        _ => return None,
    };
    Some(class)
}

#[cfg(test)]
mod tests {
    use super::{NonPublic, non_public};

    fn class(ip: &str) -> Option<NonPublic> {
        non_public(ip.parse().unwrap())
    }

    #[test]
    fn public_addresses_pass() {
        for ip in [
            "1.1.1.1",
            "8.8.8.8",
            // AMPRNet is public address space (the maintainer's reflector).
            "44.6.128.98",
            "100.63.255.255",
            "100.128.0.0",
            "169.253.255.255",
            "169.255.0.0",
            "172.15.255.255",
            "172.32.0.0",
            "192.0.1.1",
            "192.167.255.255",
            "192.169.0.0",
            "198.17.255.255",
            "198.20.0.0",
            "223.255.255.255",
            "2606:4700:4700::1111",
            "2001:4860:4860::8888",
            "2001:1::1",
            "::ffff:8.8.8.8",
            "64:ff9b::808:808",
            "2002:808:808::1",
            "fe00::1",
        ] {
            assert_eq!(class(ip), None, "{ip}");
        }
    }

    #[test]
    fn local_addresses_are_named() {
        use NonPublic::{LinkLocal, Loopback, Metadata, Private, Reserved, SharedNat};
        for (ip, want) in [
            ("127.0.0.1", Loopback),
            ("127.255.255.254", Loopback),
            ("::1", Loopback),
            ("10.0.0.1", Private),
            ("10.255.255.255", Private),
            ("172.16.0.1", Private),
            ("172.31.255.255", Private),
            ("192.168.1.10", Private),
            ("fc00::1", Private),
            ("fd12:3456:789a::1", Private),
            ("fec0::1", Private),
            ("169.254.0.1", LinkLocal),
            ("169.254.170.2", LinkLocal),
            ("fe80::1", LinkLocal),
            ("febf::1", LinkLocal),
            ("169.254.169.254", Metadata),
            ("100.100.100.200", Metadata),
            ("fd00:ec2::254", Metadata),
            ("100.64.0.1", SharedNat),
            ("100.127.255.255", SharedNat),
            ("0.0.0.0", Reserved),
            ("0.1.2.3", Reserved),
            ("192.0.0.8", Reserved),
            ("192.0.2.1", Reserved),
            ("198.51.100.7", Reserved),
            ("203.0.113.9", Reserved),
            ("192.88.99.1", Reserved),
            ("198.18.0.1", Reserved),
            ("198.19.255.255", Reserved),
            ("224.0.0.1", Reserved),
            ("239.255.255.250", Reserved),
            ("240.0.0.1", Reserved),
            ("255.255.255.255", Reserved),
            ("::", Reserved),
            ("::7f00:1", Reserved),
            ("100::1", Reserved),
            ("2001::1", Reserved),
            ("2001:db8::1", Reserved),
            ("ff02::1", Reserved),
            ("64:ff9b:1::1", Reserved),
        ] {
            assert_eq!(class(ip), Some(want), "{ip}");
        }
    }

    #[test]
    fn an_ipv4_address_inside_ipv6_is_classified_as_itself() {
        use NonPublic::{LinkLocal, Loopback, Metadata, Private};
        for (ip, want) in [
            ("::ffff:127.0.0.1", Loopback),
            ("::ffff:10.1.2.3", Private),
            ("::ffff:169.254.169.254", Metadata),
            ("64:ff9b::7f00:1", Loopback),
            ("64:ff9b::a9fe:a9fe", Metadata),
            ("64:ff9b::c0a8:101", Private),
            ("2002:7f00:1::1", Loopback),
            ("2002:a9fe:1::1", LinkLocal),
            ("2002:c0a8:101::1", Private),
        ] {
            assert_eq!(class(ip), Some(want), "{ip}");
        }
    }

    #[test]
    fn only_private_and_carrier_nat_are_your_own_network() {
        use NonPublic::{LinkLocal, Loopback, Metadata, Private, Reserved, SharedNat};
        for (class, own) in [
            (Private, true),
            (SharedNat, true),
            (Loopback, false),
            (LinkLocal, false),
            (Metadata, false),
            (Reserved, false),
        ] {
            assert_eq!(class.own_network(), own, "{class:?}");
        }
    }

    #[test]
    fn every_class_has_its_words() {
        use NonPublic::{LinkLocal, Loopback, Metadata, Private, Reserved, SharedNat};
        let words: Vec<_> = [Loopback, Private, LinkLocal, Metadata, SharedNat, Reserved]
            .into_iter()
            .map(NonPublic::describe)
            .collect();
        assert_eq!(
            words,
            [
                "a loopback address",
                "a private network address",
                "a link-local address",
                "a cloud metadata address",
                "a carrier NAT address",
                "a reserved address",
            ]
        );
    }
}
