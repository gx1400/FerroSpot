//! `Host` checks the first coverage report showed untested (issue #72):
//! a specific IPv6 listen address and malformed bracketed hosts.

use super::*;

fn allowlist(listen: &str) -> Allowlist {
    Allowlist::new(listen.parse().unwrap(), "")
}

#[test]
fn specific_ipv6_listen_address_is_allowed_in_brackets() {
    let a = allowlist("[2001:db8::5]:8080");
    assert!(a.allows("[2001:db8::5]:8080", false));
    assert!(a.allows("[2001:DB8::5]:8080", false));
    assert!(!a.allows("2001:db8::5:8080", false));
    assert!(!a.allows("[2001:db8::5]:8081", false));
}

#[test]
fn malformed_bracketed_hosts_are_rejected() {
    let a = allowlist("127.0.0.1:8080");
    for bad in [
        "[::1]8080",
        "[::1]x",
        "[::1",
        "[::1]:",
        "[::1]:http",
        "[::1]:99999",
        "[]:8080",
        "[::1]:8080\u{0}",
        "local host:8080",
    ] {
        assert!(!a.allows(bad, false), "{bad:?}");
    }
    assert!(
        a.allows(" [::1]:8080 ", false),
        "surrounding spaces are trimmed"
    );
}

#[test]
fn invalid_allowlist_entries_are_ignored() {
    let a = Allowlist::new(
        "127.0.0.1:8080".parse().unwrap(),
        "[::1]x, a/b, user@h, ok.example",
    );
    assert!(a.allows("ok.example:1", false));
    assert!(!a.allows("a/b", false));
    assert!(!a.allows_any());
}
