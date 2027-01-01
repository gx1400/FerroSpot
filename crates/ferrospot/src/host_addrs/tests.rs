use super::*;

fn raw(name: &str, ip: &str) -> Raw {
    Raw {
        name: name.into(),
        ip: ip.parse().unwrap(),
        temporary: false,
    }
}

fn iface(name: &str, v4: Option<&str>, v6: Option<&str>) -> Iface {
    Iface {
        name: name.into(),
        ipv4: v4.map(|a| a.parse().unwrap()),
        ipv6: v6.map(|a| a.parse().unwrap()),
    }
}

#[test]
fn plumbing_loopback_and_link_local_are_left_out() {
    let got = select(&[
        raw("lo", "127.0.0.1"),
        raw("lo", "::1"),
        raw("docker0", "172.17.0.1"),
        raw("podman0", "10.88.0.1"),
        raw("cni0", "10.22.0.1"),
        raw("veth1a2b", "10.88.0.7"),
        raw("br-3f1e", "172.18.0.1"),
        raw("eth0", "169.254.3.4"),
        raw("eth0", "fe80::1"),
        raw("eth0", "192.168.1.20"),
        raw("eth1", "fe80::2"),
    ]);
    assert_eq!(got, Some(vec![iface("eth0", Some("192.168.1.20"), None)]));
}

#[test]
fn wired_then_wifi_then_the_rest_by_name() {
    let got = select(&[
        raw("wg0", "10.8.0.2"),
        raw("wlan0", "192.168.1.31"),
        raw("tailscale0", "100.101.102.103"),
        raw("end0", "192.168.1.20"),
        raw("eth0", "192.168.2.20"),
    ])
    .unwrap();
    let names: Vec<&str> = got.iter().map(|f| f.name.as_str()).collect();
    assert_eq!(names, ["end0", "eth0", "wlan0", "tailscale0", "wg0"]);
}

#[test]
fn first_ipv4_and_a_stable_global_ipv6_per_interface() {
    let temporary = Raw {
        temporary: true,
        ..raw("eth0", "2600:1700:a1b2:10:aaaa::1")
    };
    let got = select(&[
        raw("eth0", "fe80::1"),
        temporary,
        raw("eth0", "192.168.1.20"),
        raw("eth0", "192.168.1.21"),
        raw("eth0", "2600:1700:a1b2:10::20"),
        raw("eth0", "2600:1700:a1b2:10::21"),
    ]);
    assert_eq!(
        got,
        Some(vec![iface(
            "eth0",
            Some("192.168.1.20"),
            Some("2600:1700:a1b2:10::20")
        )])
    );
    // Only a temporary one: that one.
    let only = Raw {
        temporary: true,
        ..raw("wlan0", "2001:db8::9")
    };
    assert_eq!(
        select(&[only]),
        Some(vec![iface("wlan0", None, Some("2001:db8::9"))])
    );
}

#[test]
fn no_usable_address_is_an_empty_list() {
    assert_eq!(select(&[]), Some(vec![]));
    assert_eq!(
        select(&[raw("lo", "127.0.0.1"), raw("eth0", "fe80::1")]),
        Some(vec![])
    );
    assert_eq!(
        select(&[raw("eth0", "0.0.0.0"), raw("eth0", "ff02::1")]),
        Some(vec![])
    );
}

#[test]
fn only_default_bridge_addresses_is_unknown() {
    // A bridged container: its own eth0 on podman's or docker's bridge.
    assert_eq!(select(&[raw("eth0", "10.88.0.5")]), None);
    assert_eq!(
        select(&[raw("eth0", "172.17.0.3"), raw("lo", "127.0.0.1")]),
        None
    );
    // A real address beside it, or an IPv6 one, is the host's.
    assert!(select(&[raw("eth0", "10.88.0.5"), raw("wlan0", "192.168.1.31")]).is_some());
    assert!(select(&[raw("eth0", "10.88.0.5"), raw("eth0", "2001:db8::5")]).is_some());
    assert!(select(&[raw("eth0", "172.18.0.3")]).is_some());
}

#[test]
fn at_most_sixteen_interfaces() {
    let many: Vec<Raw> = (0..40)
        .map(|i| raw(&format!("tun{i:02}"), &format!("10.1.{i}.1")))
        .collect();
    assert_eq!(select(&many).unwrap().len(), MAX_IFACES);
}

#[test]
fn temporary_and_deprecated_flags_from_if_inet6() {
    let text = "\
20010db8000000000000000000000005 02 40 00 80     eth0
20010db8000000000000000000000006 02 40 00 01     eth0
20010db8000000000000000000000007 03 40 00 20    wlan0
fe800000000000000000000000000001 02 40 20 80     eth0
bad line
20010db8 02 40 00 01 eth0
20010db800000000000000000000000z 02 40 00 01 eth0
";
    assert_eq!(
        temporary_v6(text),
        [
            ("eth0".to_owned(), "2001:db8::6".parse().unwrap()),
            ("wlan0".to_owned(), "2001:db8::7".parse().unwrap()),
        ]
    );
}

#[test]
fn reads_this_host() {
    // The test host has some interface; whatever it reports passes the
    // filter, and loopback never does.
    if let Some(list) = read() {
        assert!(list.iter().all(|f| f.name != "lo"));
    }
}

#[test]
fn serialises_without_missing_families() {
    let v = serde_json::to_value(iface("eth0", Some("192.168.1.20"), None)).unwrap();
    assert_eq!(
        v,
        serde_json::json!({ "name": "eth0", "ipv4": "192.168.1.20" })
    );
}
