use super::*;
use crate::render::{Runtime, render_all};

const SX1255: &str = include_str!("../../../../examples/sx1255.toml");

/// The line added by hand to rig-pi5sx's `/data/hostfiles/M17Hosts.txt`
/// (#740), which the next update of that file would have erased.
const RIG_LINE: &str = "M17-SEC 44.6.128.98 17000";

fn lines(text: &[&str]) -> Vec<String> {
    text.iter().map(|&l| l.to_owned()).collect()
}

fn config(own: &[&str]) -> Config {
    let mut c = crate::load_toml(SX1255).expect("the SX1255 example is valid");
    c.hostfiles.own.m17 = lines(own);
    c
}

fn entry(name: &str, address: &str, port: u16) -> M17Reflector {
    M17Reflector {
        name: name.into(),
        address: address.into(),
        port,
    }
}

fn messages(own: &[&str]) -> Vec<String> {
    crate::validate(&config(own))
        .into_iter()
        .map(|e| {
            assert_eq!(e.path, "hostfiles.own.m17");
            e.message
        })
        .collect()
}

#[test]
fn reads_the_lines_of_an_m17_host_file() {
    let own = lines(&[
        "# my reflectors",
        "",
        RIG_LINE,
        "  M17-ABC\tm17.example.org   17001   # by name",
        "URF987 2001:db8::7 17000 #v6",
        "M17-LAN reflector 17000",
    ]);
    assert_eq!(
        parse_m17(&own).unwrap(),
        [
            entry("M17-SEC", "44.6.128.98", 17000),
            entry("M17-ABC", "m17.example.org", 17001),
            entry("URF987", "2001:db8::7", 17000),
            entry("M17-LAN", "reflector", 17000),
        ]
    );
    assert_eq!(parse_m17(&[]).unwrap(), []);
    assert_eq!(messages(&[RIG_LINE, "# note"]), Vec::<String>::new());
}

#[test]
fn a_bad_line_is_refused_with_its_number() {
    // Names m17-gateway refuses as a link target, so it would exit at start
    // (upstream's inet.ValidateReflector; #742's restart loop).
    for name in [
        "URF_1", "M17-ABCD", "MYREF", "X", "M17_ABC", "1M7-ABC", "-M17ABC", "M17/ABC", "M17.ABC",
        "M17-ABÉ",
    ] {
        let got = messages(&["# first", &format!("{name} 192.0.2.1 17000")]);
        assert_eq!(got.len(), 1, "{name}: {got:?}");
        assert_eq!(
            got[0],
            format!(
                "line 2: the name {name} must be an upper-case letter and then 5 or 6 \
                 upper-case letters, digits or -, like M17-ABC"
            )
        );
    }
    // The shortest and the longest it takes, and a `-` or a digit anywhere
    // after the first letter.
    for name in ["URF987", "M17-ABC", "A-----", "A123456", "M17-SEC"] {
        let got = messages(&[&format!("{name} 192.0.2.1 17000")]);
        assert_eq!(got, Vec::<String>::new(), "{name}");
    }

    let cases: [(&str, &str); 14] = [
        ("M17-SEC", "needs a name, an address and a port"),
        ("M17-SEC 192.0.2.1", "needs a name, an address and a port"),
        ("M17-SEC 192.0.2.1 17000 extra", "has text after the port"),
        ("m17-sec 192.0.2.1 17000", "the name m17-sec must be"),
        (
            "M17-SEC-TOO-LONG-NAME 192.0.2.1 17000",
            "the name M17-SEC-TOO-LONG-NAME must be",
        ),
        ("M17-SEC 192.0.2.999 17000", "isn't a valid IPv4 address"),
        ("M17-SEC 192.0.2 17000", "isn't a valid IPv4 address"),
        ("M17-SEC 0.0.0.0 17000", "can't be all zeros"),
        ("M17-SEC :: 17000", "can't be all zeros"),
        (
            "M17-SEC -bad.example 17000",
            "must be an IP address or a hostname",
        ),
        (
            "M17-SEC exa_mple.org 17000",
            "must be an IP address or a hostname",
        ),
        ("M17-SEC a..b 17000", "must be an IP address or a hostname"),
        ("M17-SEC 192.0.2.1 0", "the port 0 must be"),
        ("M17-SEC 192.0.2.1 65536", "the port 65536 must be"),
    ];
    for (line, why) in cases {
        let got = messages(&["# first", line]);
        assert_eq!(got.len(), 1, "{line}: {got:?}");
        assert!(got[0].starts_with("line 2: "), "{line}: {got:?}");
        assert!(got[0].contains(why), "{line}: {got:?}");
    }
    let long = format!("M17-SEC {}.example 17000", "a".repeat(250));
    for line in [
        "M17-SEC 192.0.2.1 17000\nM17-XYZ 192.0.2.2 1",
        long.as_str(),
    ] {
        let got = messages(&[line]);
        assert!(got[0].starts_with("line 1: must be one line"), "{got:?}");
    }
    let label = format!("M17-SEC {}.example 17000", "a".repeat(64));
    assert!(messages(&[&label])[0].contains("hostname"));
}

#[test]
fn a_name_is_listed_once() {
    assert_eq!(
        messages(&[RIG_LINE, "", "M17-SEC 192.0.2.1 17000"]),
        ["line 3: M17-SEC is already on line 1"]
    );
}

#[test]
fn many_bad_lines_are_counted_and_a_long_list_is_refused() {
    let bad = vec!["nope"; 13];
    let got = messages(&bad);
    assert_eq!(got.len(), 11);
    assert!(got[9].starts_with("line 10: "));
    assert_eq!(got[10], "3 more lines have errors");

    let full = vec!["#"; MAX_LINES];
    assert_eq!(messages(&full), Vec::<String>::new());
    let over = vec!["#"; MAX_LINES + 1];
    assert_eq!(
        messages(&over),
        ["line 201: the list takes at most 200 lines"]
    );
}

#[test]
fn the_config_file_takes_the_lines_and_refuses_unknown_lists() {
    let text = format!("{SX1255}\n[hostfiles.own]\nm17 = [\"{RIG_LINE}\"]\n");
    let c = crate::load_toml(&text).unwrap();
    assert_eq!(c.hostfiles.own.m17, [RIG_LINE]);
    // A config from before #740 has none (NFR-12).
    assert_eq!(config(&[]), crate::load_toml(SX1255).unwrap());
    let unknown = format!("{SX1255}\n[hostfiles.own]\nnope = []\n");
    assert!(crate::load_toml(&unknown).is_err());
}

#[test]
fn renders_the_override_file_m17_gateway_reads_first() {
    let mut rt = Runtime::new("pw");
    rt.rendered_dir = "/tmp/rendered".into();
    let rendered = |c: &Config| -> (String, Option<String>) {
        let files = render_all(c, &rt).unwrap();
        let get = |name: &str| {
            files
                .iter()
                .find(|f| f.name == name)
                .map(|f| f.contents.clone())
        };
        (get("m17-gateway.ini").unwrap(), get(M17_OWN_HOSTS_FILE))
    };

    let (ini, own) = rendered(&config(&[
        "# mine",
        RIG_LINE,
        "M17-ABC m17.example.org 17001",
    ]));
    assert!(
        ini.contains(
            "HostFile=/data/hostfiles/M17Hosts.txt\n\
             OverrideHostFile=/tmp/rendered/M17Hosts-own.txt\n"
        ),
        "{ini}"
    );
    let own = own.unwrap();
    let entries: Vec<&str> = own.lines().filter(|l| !l.starts_with('#')).collect();
    assert_eq!(entries, [RIG_LINE, "M17-ABC m17.example.org 17001"]);
    // What m17-gateway reads back is what was meant.
    assert_eq!(parse_hosts(&own).len(), 2);

    // None of your own, or only comments: no file, and no key naming one
    // (m17-gateway refuses to start on a missing override file).
    for c in [config(&[]), config(&["# nothing yet", ""])] {
        let (ini, own) = rendered(&c);
        assert!(!ini.contains("OverrideHostFile"), "{ini}");
        assert_eq!(own, None);
    }

    // M17 off, or an MMDVM modem: m17-gateway doesn't run, nothing rendered.
    let mut off = config(&[RIG_LINE]);
    off.m17.enabled = false;
    assert_eq!(m17_own_hosts_file(&off), None);
    let mut mmdvm = crate::load_toml(include_str!("../../../../examples/ferrospot.toml")).unwrap();
    mmdvm.hostfiles.own.m17 = lines(&[RIG_LINE]);
    assert_eq!(crate::validate(&mmdvm), []);
    assert!(
        render_all(&mmdvm, &rt)
            .unwrap()
            .iter()
            .all(|f| f.name != M17_OWN_HOSTS_FILE)
    );
}

#[test]
fn yours_add_to_the_downloaded_list_and_win_and_survive_its_update() {
    let downloaded = "# DVRef\nM17-M17 192.0.2.10 17000\nM17-XOR 192.0.2.11 17000\n";
    let own = lines(&[RIG_LINE, "M17-XOR 198.51.100.5 17010"]);
    let names = |list: &[M17Reflector]| -> Vec<String> {
        list.iter()
            .map(|r| format!("{} {}", r.name, r.address))
            .collect()
    };

    // Added (M17-SEC) and overridden (M17-XOR), yours first.
    let merged = m17_hosts(&own, Some(downloaded)).unwrap();
    assert_eq!(
        names(&merged),
        [
            "M17-SEC 44.6.128.98",
            "M17-XOR 198.51.100.5",
            "M17-M17 192.0.2.10"
        ]
    );

    // An update replaces the downloaded file: yours are still there.
    let updated = "M17-NEW 192.0.2.12 17000\nM17-SEC 203.0.113.1 17000\n";
    let merged = m17_hosts(&own, Some(updated)).unwrap();
    assert_eq!(
        names(&merged),
        [
            "M17-SEC 44.6.128.98",
            "M17-XOR 198.51.100.5",
            "M17-NEW 192.0.2.12"
        ]
    );

    // No downloaded list yet: yours alone. Neither: no list.
    assert_eq!(m17_hosts(&own, None).unwrap().len(), 2);
    assert_eq!(m17_hosts(&[], None), None);
    assert_eq!(m17_hosts(&[], Some(downloaded)).unwrap().len(), 2);
}

/// The API's copy of each mistake (#740): the line of the list, a kind and
/// the value, next to the English message, so the Settings page places and
/// words the error without reading the message.
#[test]
fn every_bad_line_says_its_line_kind_and_value_for_the_api() {
    let own = [
        "# mine",
        RIG_LINE,
        "M17-ABC",
        "M17-ABC 192.0.2.1 17000 extra",
        "m17-abc 192.0.2.1 17000",
        "M17-ABC exa_mple.org 17000",
        "M17-ABC 192.0.2.1 65536",
        "M17-SEC 192.0.2.9 17000",
        "M17-XYZ 192.0.2.1 17000\u{7}",
    ];
    let errors = crate::validate(&config(&own));
    let json = serde_json::to_value(&errors).unwrap();
    let details: Vec<_> = json
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["list_line"].clone())
        .collect();
    assert_eq!(
        serde_json::Value::Array(details),
        serde_json::json!([
            { "kind": "shape", "line": 3 },
            { "kind": "shape", "line": 4 },
            { "kind": "name", "line": 5, "value": "m17-abc" },
            { "kind": "address", "line": 6, "value": "exa_mple.org" },
            { "kind": "port", "line": 7, "value": "65536" },
            { "kind": "repeat", "line": 8, "value": "M17-SEC", "other_line": 2 },
            { "kind": "size", "line": 9 },
        ])
    );
    // The message is as it was, for a client that only shows it.
    assert_eq!(json[5]["message"], "line 8: M17-SEC is already on line 2");

    // The whole list: no line, and the number that matters.
    let over = vec!["#"; MAX_LINES + 1];
    let json = serde_json::to_value(crate::validate(&config(&over))).unwrap();
    assert_eq!(
        json[0]["list_line"],
        serde_json::json!({ "kind": "too_many", "count": MAX_LINES })
    );
    let json = serde_json::to_value(crate::validate(&config(&["nope"; 13]))).unwrap();
    assert_eq!(
        json[10]["list_line"],
        serde_json::json!({ "kind": "more", "count": 3 })
    );

    // Any other mistake has no `list_line`, and neither has a valid list.
    let mut other = config(&[RIG_LINE]);
    other.station.callsign = "nope!".into();
    let json = serde_json::to_value(crate::validate(&other)).unwrap();
    assert_eq!(json.as_array().unwrap().len(), 1, "{json}");
    assert!(json[0].get("list_line").is_none(), "{json}");
}

/// The located diagnostics (`POST /config/validate` and `/preview`) carry the
/// same detail: `line` there is the line of the TOML, `list_line.line` the
/// line of the list.
#[test]
fn a_diagnostic_carries_the_line_of_the_list() {
    let text =
        format!("{SX1255}\n[hostfiles.own]\nm17 = [\"{RIG_LINE}\", \"M17-ABC 192.0.2.1 0\"]\n");
    let d = crate::load_toml(&text).unwrap_err().diagnostics(&text);
    assert_eq!(d.errors.len(), 1, "{d:?}");
    let json = serde_json::to_value(&d.errors[0]).unwrap();
    assert_eq!(json["path"], "hostfiles.own.m17");
    assert_eq!(json["line"], text.lines().count());
    assert_eq!(
        json["list_line"],
        serde_json::json!({ "kind": "port", "line": 2, "value": "0" })
    );
    // A mistake elsewhere has none.
    let text = SX1255.replacen("callsign = \"", "callsign = \"!", 1);
    let d = crate::load_toml(&text).unwrap_err().diagnostics(&text);
    let json = serde_json::to_value(&d.errors[0]).unwrap();
    assert!(json.get("list_line").is_none(), "{json}");
}
