use super::*;

const EXAMPLE: &str = include_str!("../../../../examples/ferrospot.toml");

/// The example with `[hostfiles.dmr_ids]` and `[hostfiles.talkgroups]` as
/// given, each the lines after its table header.
fn config(dmr_ids: &str, talkgroups: &str) -> Config {
    let text = format!(
        "{EXAMPLE}\n[hostfiles.dmr_ids]\n{dmr_ids}\n[hostfiles.talkgroups]\n{talkgroups}\n"
    );
    toml::from_str(&text).expect("the example with its sources set is a config")
}

/// A DMR ID source at `url`, with `allow_local` as given (`""` leaves the
/// key out).
fn dmr_ids(url: &str, allow_local: &str) -> Config {
    let key = if allow_local.is_empty() {
        String::new()
    } else {
        format!("allow_local = {allow_local}")
    };
    config(&format!("url = \"{url}\"\n{key}"), "")
}

fn errors(c: &Config) -> Vec<String> {
    crate::validate(c).iter().map(ToString::to_string).collect()
}

/// A written config up to `[links]`, whose `allow_local` (#786) is not a
/// download's.
fn hostfiles(written: &str) -> &str {
    written.split("\n[links]").next().unwrap_or_default()
}

#[test]
fn a_config_without_the_key_keeps_any_address() {
    // Before #741: a mirror on the LAN, and nothing about addresses.
    let c = dmr_ids("http://192.168.1.10/user.csv", "");
    assert_eq!(c.hostfiles.dmr_ids.allow_local, None);
    assert_eq!(errors(&c), Vec::<String>::new());
    assert_eq!(Reach::of_dmr_ids(&c.hostfiles.dmr_ids), Reach::Any);
    // Written out again (`GET /api/v1/config`), it still has no key: the
    // only one is the reflector lists', which is never left out.
    let again = crate::secrets::to_toml(&c);
    let keys: Vec<_> = hostfiles(&again).match_indices("allow_local").collect();
    let reflectors = again.find("[hostfiles.reflectors]").unwrap();
    assert!(keys.len() == 1 && keys[0].0 > reflectors, "{again}");
    let c: Config = toml::from_str(&again).unwrap();
    assert_eq!(c.hostfiles.dmr_ids.allow_local, None);
}

#[test]
fn a_config_written_from_the_defaults_has_the_key_at_public_only() {
    // No `[hostfiles]` at all, as in a first config.
    let c: Config = toml::from_str(EXAMPLE).unwrap();
    assert_eq!(c.hostfiles.dmr_ids.allow_local, Some(false));
    assert_eq!(c.hostfiles.talkgroups.allow_local, Some(false));
    let written = crate::secrets::to_toml(&c);
    assert_eq!(
        hostfiles(&written).matches("allow_local = false").count(),
        3,
        "{written}"
    );
    // The default sources aren't held to anything, and nothing is logged.
    assert_eq!(Reach::of_dmr_ids(&c.hostfiles.dmr_ids), Reach::Any);
    assert_eq!(Reach::of_talkgroups(&c.hostfiles.talkgroups), Reach::Any);
    assert_eq!(notices(&c), []);
}

#[test]
fn the_key_sets_where_a_source_of_your_own_may_be() {
    let url = "https://mirror.example.org/user.csv";
    for (allow_local, want) in [
        ("", Reach::Any),
        ("false", Reach::PublicOnly),
        ("true", Reach::OwnNetwork),
    ] {
        let c = dmr_ids(url, allow_local);
        assert_eq!(
            Reach::of_dmr_ids(&c.hostfiles.dmr_ids),
            want,
            "{allow_local}"
        );
    }
    // The talkgroup names have their own key.
    let c = config(
        &format!("url = \"{url}\"\nallow_local = true"),
        &format!("url = \"{url}\"\nallow_local = false"),
    );
    assert_eq!(Reach::of_dmr_ids(&c.hostfiles.dmr_ids), Reach::OwnNetwork);
    assert_eq!(
        Reach::of_talkgroups(&c.hostfiles.talkgroups),
        Reach::PublicOnly
    );
    // Back at the default URL, the key holds nothing.
    let c = dmr_ids(DEFAULT_DMR_IDS_URL, "false");
    assert_eq!(Reach::of_dmr_ids(&c.hostfiles.dmr_ids), Reach::Any);
}

#[test]
fn a_local_address_written_in_the_url_is_refused_unless_opted_in() {
    // The host, what its address is, and whether the opt-in allows it.
    for (host, kind, own) in [
        ("192.168.1.10", "private network", true),
        ("[fd12:3456::1]", "private network", true),
        ("[::ffff:10.0.0.1]", "private network", true),
        ("100.64.0.7", "carrier NAT", true),
        ("127.0.0.1:8080", "loopback", false),
        ("LocalHost.", "loopback", false),
        ("mirror.localhost", "loopback", false),
        ("169.254.169.254", "cloud metadata", false),
        ("[fe80::1]", "link-local", false),
        ("0.0.0.0", "reserved", false),
    ] {
        let url = format!("http://{host}/user.csv");
        let never =
            format!("hostfiles.dmr_ids.url: is a {kind} address, which can't be a download source");
        let opt_in = format!(
            "hostfiles.dmr_ids.url: is a {kind} address; to download from a mirror on your \
             own network, set allow_local = true in [hostfiles.dmr_ids]"
        );
        let held = errors(&dmr_ids(&url, "false"));
        let allowed = errors(&dmr_ids(&url, "true"));
        if own {
            assert_eq!((held, allowed), (vec![opt_in], vec![]), "{host}");
        } else {
            assert_eq!(
                (held, allowed),
                (vec![never.clone()], vec![never]),
                "{host}"
            );
        }
    }
    // A public address and a name are fine; the name is judged when it is
    // looked up.
    for url in ["https://44.6.128.98/user.csv", "https://nas.lan/user.csv"] {
        assert_eq!(errors(&dmr_ids(url, "false")), Vec::<String>::new());
    }
    // Each source has its own key and its own path.
    let c = config(
        "url = \"http://10.0.0.5/user.csv\"\nallow_local = true",
        "url = \"http://10.0.0.5/tg.json\"\nallow_local = false",
    );
    let got = errors(&c);
    assert_eq!(got.len(), 1, "{got:?}");
    assert!(got[0].starts_with("hostfiles.talkgroups.url: is a private network address"));
    assert!(got[0].ends_with("allow_local = true in [hostfiles.talkgroups]"));
}

#[test]
fn a_url_that_does_not_parse_is_reported_once() {
    let got = errors(&dmr_ids("ftp://10.0.0.5/user.csv", "false"));
    assert_eq!(got.len(), 1, "{got:?}");
    assert!(got[0].contains("https://"), "{got:?}");
}

#[test]
fn the_log_names_a_source_without_the_key_and_one_without_encryption() {
    let paths = |c: &Config| -> Vec<String> { notices(c).into_iter().map(|n| n.path).collect() };
    let lan = dmr_ids("http://192.168.1.10/user.csv", "");
    assert_eq!(
        paths(&lan),
        ["hostfiles.dmr_ids.allow_local", "hostfiles.dmr_ids.url"]
    );
    let said = notices(&lan);
    assert!(
        said[0]
            .message
            .contains("Set allow_local = false in [hostfiles.dmr_ids]"),
        "{said:?}"
    );
    assert!(said[1].message.contains("not encrypted"), "{said:?}");
    // With the key, only the missing encryption is left to say.
    assert_eq!(
        paths(&dmr_ids("http://192.168.1.10/user.csv", "true")),
        ["hostfiles.dmr_ids.url"]
    );
    assert_eq!(
        paths(&dmr_ids("https://mirror.example.org/user.csv", "false")),
        Vec::<String>::new()
    );
    // The other source, and a source that is switched off.
    let tg = config("", "url = \"https://mirror.example.org/tg.json\"");
    assert_eq!(paths(&tg), ["hostfiles.talkgroups.allow_local"]);
    let off = config(
        "enabled = false\nurl = \"http://192.168.1.10/user.csv\"",
        "",
    );
    assert_eq!(paths(&off), Vec::<String>::new());
}

/// The example with `[hostfiles.reflectors]` as given.
fn reflectors(lines: &str) -> Config {
    toml::from_str(&format!("{EXAMPLE}\n[hostfiles.reflectors]\n{lines}\n"))
        .expect("the example with its reflector source set is a config")
}

#[test]
fn the_reflector_source_defaults_to_the_project_site() {
    // A config from before the table (NFR-12): the default source, on,
    // held to nothing, and nothing to say or refuse.
    let old: Config = toml::from_str(EXAMPLE).unwrap();
    let r = &old.hostfiles.reflectors;
    assert_eq!(
        (r.enabled, r.url.as_str(), r.allow_local),
        (true, "https://hostfiles.nz0p.com/reflectors.json", false)
    );
    assert_eq!(Reach::of_reflectors(r), Reach::Any);
    assert_eq!(errors(&old), Vec::<String>::new());
    // A source of your own, then back to the default: by removing the
    // line, or by writing the default address.
    let own = reflectors("url = \"https://hosts.example.org/reflectors.json\"");
    assert_ne!(own.hostfiles.reflectors, old.hostfiles.reflectors);
    for back in [String::new(), format!("url = \"{DEFAULT_REFLECTORS_URL}\"")] {
        assert_eq!(
            reflectors(&back).hostfiles.reflectors,
            old.hostfiles.reflectors
        );
    }
    // It can be switched off, and is written out whole.
    let off = reflectors("enabled = false");
    assert!(!off.hostfiles.reflectors.enabled);
    let written = crate::secrets::to_toml(&old);
    assert!(
        written.contains(&format!(
            "[hostfiles.reflectors]\nenabled = true\nurl = \"{DEFAULT_REFLECTORS_URL}\"\n\
             allow_local = false\n"
        )),
        "{written}"
    );
}

#[test]
fn a_reflector_source_of_your_own_is_public_only_unless_opted_in() {
    let url = "url = \"https://hosts.example.org/reflectors.json\"";
    // Without the key it is held to public addresses: this table has no
    // "before" in which it went anywhere.
    for (key, want) in [
        ("", Reach::PublicOnly),
        ("allow_local = false", Reach::PublicOnly),
        ("allow_local = true", Reach::OwnNetwork),
    ] {
        let c = reflectors(&format!("{url}\n{key}"));
        assert_eq!(Reach::of_reflectors(&c.hostfiles.reflectors), want, "{key}");
        assert_eq!(errors(&c), Vec::<String>::new(), "{key}");
        assert_eq!(notices(&c), [], "{key}");
    }
    // Back at the default URL, the key holds nothing.
    let c = reflectors("allow_local = true");
    assert_eq!(Reach::of_reflectors(&c.hostfiles.reflectors), Reach::Any);
}

#[test]
fn a_local_address_in_the_reflector_url_is_refused_unless_opted_in() {
    // The host, what its address is, and whether the opt-in allows it.
    for (host, kind, own) in [
        ("192.168.1.10", "private network", true),
        ("[fd12:3456::1]", "private network", true),
        ("100.64.0.7", "carrier NAT", true),
        ("127.0.0.1:8080", "loopback", false),
        ("localhost", "loopback", false),
        ("169.254.169.254", "cloud metadata", false),
        ("[fe80::1]", "link-local", false),
    ] {
        let url = format!("url = \"http://{host}/reflectors.json\"");
        let never = format!(
            "hostfiles.reflectors.url: is a {kind} address, which can't be a download source"
        );
        let opt_in = format!(
            "hostfiles.reflectors.url: is a {kind} address; to download from a mirror on your \
             own network, set allow_local = true in [hostfiles.reflectors]"
        );
        // The key left out refuses as `false` does.
        let unset = errors(&reflectors(&url));
        let held = errors(&reflectors(&format!("{url}\nallow_local = false")));
        let allowed = errors(&reflectors(&format!("{url}\nallow_local = true")));
        assert_eq!(unset, held, "{host}");
        if own {
            assert_eq!((held, allowed), (vec![opt_in], vec![]), "{host}");
        } else {
            assert_eq!(
                (held, allowed),
                (vec![never.clone()], vec![never]),
                "{host}"
            );
        }
    }
    // A name is judged when it is looked up, and a URL that isn't one is
    // reported once.
    let named = reflectors("url = \"https://nas.lan/reflectors.json\"");
    assert_eq!(errors(&named), Vec::<String>::new());
    let got = errors(&reflectors("url = \"file:///data/reflectors.json\""));
    assert_eq!(got.len(), 1, "{got:?}");
    assert!(got[0].starts_with("hostfiles.reflectors.url: "), "{got:?}");
    // A key that isn't one is refused, as in the other tables.
    let text = format!("{EXAMPLE}\n[hostfiles.reflectors]\nallow_locl = true\n");
    assert!(toml::from_str::<Config>(&text).is_err());
}

#[test]
fn the_log_names_a_reflector_source_without_encryption() {
    let paths = |c: &Config| -> Vec<String> { notices(c).into_iter().map(|n| n.path).collect() };
    let lan = "url = \"http://192.168.1.10/reflectors.json\"\nallow_local = true";
    assert_eq!(paths(&reflectors(lan)), ["hostfiles.reflectors.url"]);
    // Never the missing key: left out, it is `false`.
    let public = reflectors("url = \"http://hosts.example.org/reflectors.json\"");
    assert_eq!(paths(&public), ["hostfiles.reflectors.url"]);
    let off = reflectors(&format!("enabled = false\n{lan}"));
    assert_eq!(paths(&off), Vec::<String>::new());
}
