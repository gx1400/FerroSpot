//! Rendering the gateway files: what each file holds, what is left out, and
//! one download end to end against a scripted server on loopback (no real
//! network).

use ferrospot_config::dstar_hosts::REFLECTORS_FILE;
use serde_json::{Value, json};

use super::{ATTRIBUTION_FILE, GENERATED_AT_FILE, render};
use crate::dmrid::tests::fetch_tests::{Server, ok, status};
use crate::reflectors::tests::{TempDir, downloader, snapshot, source};
use crate::reflectors::{Download, Why};

const CREDIT: &str = "Reflector data provided by DVRef — https://dvref.com/";
const GATEWAY_FILES: [&str; 4] = [
    "YSFHosts.json",
    "P25Hosts.json",
    "NXDNHosts.json",
    "M17Hosts.txt",
];

/// A `reflectors.json` as dvHostFileGeneration writes it, with a member and
/// a list a later generator might add.
pub(in crate::reflectors) fn doc() -> Value {
    json!({
        "format": 1,
        "generated_at": "2026-12-24T12:00:00Z",
        "content_hash": "547a3b05",
        "later": {"added": true},
        "source": {
            "name": "DVRef",
            "url": "https://dvref.com/",
            "license": "CC-BY-4.0",
            "license_url": "https://creativecommons.org/licenses/by/4.0/",
            "attribution": CREDIT,
            "aup_url": "https://dvref.com/aup/",
            "modified": "Reformatted by dvHostFileGeneration; unusable records removed."
        },
        "lists": {
            "ysf": {"upstream_generated_at": "2026-12-24T11:58:00Z", "count": 2, "entries": [
                {"designator": "00006", "name": "HELLAS Zone A", "description": "(YCS202)",
                 "country": "GR", "dns": "hellaszone.com", "ipv4": "46.59.68.211",
                 "port": 42000, "network_type": "business", "later": 1,
                 "ysf": {"use_xx_prefix": false, "user_count": 7, "fcs_cross_listed": true}},
                {"designator": "00009", "name": "No address", "country": "DE", "port": 42000,
                 "ysf": {"use_xx_prefix": false, "user_count": 0}}
            ]},
            "p25": {"count": 2, "entries": [
                {"designator": "10200", "name": "North America", "ipv4": "57.128.190.202",
                 "port": 41000},
                {"designator": "TAC1", "ipv4": "57.128.190.202", "port": 41000}
            ]},
            "nxdn": {"count": 1, "entries": [
                {"designator": "65000", "ipv6": "2001:4860:4860::8888", "port": 41400}
            ]},
            "m17": {"count": 1, "entries": [
                {"designator": "USA", "ipv4": "45.77.223.78", "port": 17000,
                 "modules": [{"module": "A"}]}
            ]},
            "urf": {"count": 1, "entries": [{"designator": "URF000", "ipv4": "45.77.223.78"}]},
            "dmr_networks": {"count": 1, "entries": [{"network": "BrandMeister"}]},
            "later": {"entries": [1, 2]}
        }
    })
}

/// `doc()` with its M17 list replaced by `entries`.
fn with_m17(entries: Value) -> Vec<u8> {
    let mut doc = doc();
    doc["lists"]["m17"]["entries"] = entries;
    doc.to_string().into_bytes()
}

/// The records of a rendered JSON file, which must carry the credit.
fn records(text: &str) -> Vec<Value> {
    let file: Value = serde_json::from_str(text).unwrap();
    assert_eq!(file["_attribution"], CREDIT);
    let license = "CC-BY-4.0 https://creativecommons.org/licenses/by/4.0/";
    assert_eq!(file["_license"], license);
    assert!(file["_modified"].is_string() && file["_generated_at"].is_string());
    file["reflectors"].as_array().unwrap().clone()
}

/// The gateway files that came with the image.
fn old_files(dir: &TempDir) {
    snapshot(dir);
    for name in GATEWAY_FILES {
        std::fs::write(dir.0.join(name), "old").unwrap();
    }
}

fn read(dir: &TempDir, name: &str) -> String {
    std::fs::read_to_string(dir.0.join(name)).unwrap_or_default()
}

/// Acceptance 1: an accepted download becomes the four gateway files, each
/// as its gateway reads it and with the credit.
#[tokio::test]
async fn an_accepted_download_becomes_the_gateway_files() {
    let dir = TempDir::new("render-good");
    old_files(&dir);
    let body = doc().to_string();
    let server = Server::always(ok(&body, "\"v1\"")).await;
    let src = source(&server.url("/reflectors.json"));
    let got = downloader(&dir).download(&src).await.unwrap();
    assert!(matches!(got, Download::Updated(_)), "{got:?}");
    assert_eq!(read(&dir, REFLECTORS_FILE), body);

    // YSFGateway: strings, a three-digit user count, and only reflectors
    // with an address.
    let ysf = records(&read(&dir, "YSFHosts.json"));
    let want = json!([{"designator": "00006", "name": "HELLAS Zone A", "country": "GR",
        "use_xx_prefix": false, "user_count": "007", "description": "(YCS202)",
        "port": 42000, "ipv4": "46.59.68.211", "ipv6": null}]);
    assert_eq!(Value::Array(ysf), want);
    // P25Gateway and NXDNGateway: the talkgroup as a number; `TAC1` isn't one.
    let p25 = records(&read(&dir, "P25Hosts.json"));
    assert_eq!(p25.len(), 1);
    assert_eq!(
        (&p25[0]["designator"], &p25[0]["port"]),
        (&json!(10200), &json!(41000))
    );
    let nxdn = records(&read(&dir, "NXDNHosts.json"));
    assert_eq!(nxdn[0]["designator"], 65000);
    assert_eq!(nxdn[0]["ipv6"], "2001:4860:4860::8888");
    // m17-gateway: comments with the credit, then NAME ADDRESS PORT.
    let m17 = read(&dir, "M17Hosts.txt");
    let (comments, hosts): (Vec<&str>, Vec<&str>) = m17.lines().partition(|l| l.starts_with('#'));
    assert!(comments.contains(&format!("# {CREDIT}").as_str()), "{m17}");
    assert!(
        comments
            .iter()
            .any(|l| l.starts_with("# Licence: CC-BY-4.0 "))
    );
    assert_eq!(hosts, ["M17-USA 45.77.223.78 17000"]);
    // FerroSpot's own reader (link control) takes it too.
    assert_eq!(ferrospot_config::m17::parse_hosts(&m17)[0].name, "M17-USA");

    let credit = read(&dir, ATTRIBUTION_FILE);
    assert!(credit.starts_with(CREDIT) && credit.contains("CC-BY-4.0"));
    assert!(credit.contains("Acceptable use: https://dvref.com/aup/"));
    assert_eq!(read(&dir, GENERATED_AT_FILE), "2026-12-24T12:00:00Z\n");
    // Each file was renamed into place: no temporary file is left.
    let left = std::fs::read_dir(&dir.0).unwrap().flatten();
    let left: Vec<_> = left.map(|entry| entry.file_name()).collect();
    assert_eq!(left.len(), 8, "{left:?}");
}

/// Decision 124: an address is an IP address a reflector can have. A name,
/// this machine, the local link, a metadata service or text with a line
/// break in it never reaches a gateway file.
#[test]
fn an_address_no_reflector_has_is_left_out() {
    let entry = |name: &str, key: &str, address: &str, port: u16| json!({"designator": name, key: address, "port": port});
    let body = with_m17(json!([
        entry("AAA", "ipv4", "127.0.0.1", 17000),
        entry("AAB", "ipv4", "169.254.169.254", 17000),
        entry("AAC", "ipv4", "0.0.0.0", 17000),
        entry("AAD", "ipv4", "reflector.example.org", 17000),
        entry("AAE", "ipv4", "45.77.223.78 17000\nM17-BAD 10.0.0.1", 17000),
        entry("AAF", "ipv4", "2001:4860:4860::8888", 17000),
        entry("AAG", "ipv6", "::1", 17000),
        entry("AAH", "ipv6", "fe80::1", 17000),
        entry("AAI", "ipv6", "::ffff:127.0.0.1", 17000),
        entry("AAJ", "ipv4", "45.77.223.78", 0),
        entry("", "ipv4", "45.77.223.78", 17000),
        // Kept: public ones, and one on the operator's own network.
        entry("KEA", "ipv4", "45.77.223.78", 17000),
        entry("KEB", "ipv6", "2001:4860:4860::8888", 17001),
        entry("KEC", "ipv4", "192.168.1.20", 17000),
    ]));
    let hosts = |own_network: bool| -> Vec<String> {
        let files = render(&body, own_network).unwrap();
        let text = files.get("M17Hosts.txt").unwrap();
        let hosts = text.lines().filter(|l| !l.starts_with('#'));
        hosts.map(str::to_owned).collect()
    };
    let public = [
        "M17-KEA 45.77.223.78 17000",
        "M17-KEB 2001:4860:4860::8888 17001",
    ];
    // Without `allow_local`, no list sends a gateway into the operator's
    // own network.
    assert_eq!(hosts(false), public);
    assert_eq!(
        hosts(true),
        [public[0], public[1], "M17-KEC 192.168.1.20 17000"]
    );
}

/// A list the file doesn't have, or one with nothing a gateway can use,
/// gives no file: the one in use stays.
#[test]
fn a_list_without_a_usable_record_gives_no_file() {
    let mut doc = doc();
    doc["lists"]["m17"]["entries"] = json!([{"designator": "TOOLONG", "ipv4": "45.77.223.78"}]);
    doc["lists"].as_object_mut().unwrap().remove("p25");
    doc["lists"]["nxdn"]["entries"] = json!([]);
    let files = render(doc.to_string().as_bytes(), false).unwrap();
    // `GENERATED_AT` is last: it names the copy the files before it are from.
    let names: Vec<&str> = files.0.iter().map(|(name, _)| *name).collect();
    assert_eq!(
        names,
        ["YSFHosts.json", ATTRIBUTION_FILE, GENERATED_AT_FILE]
    );
}

/// The reason is a sentence of FerroSpot's own: nothing from the file.
#[test]
fn a_file_that_cannot_be_rendered_is_refused_without_quoting_it() {
    const MARK: &str = "QUOTED-FROM-THE-FILE";
    let refused = |pointer: &str, value: Value, want: &str| {
        let mut doc = doc();
        *doc.pointer_mut(pointer).unwrap() = value;
        let reason = render(doc.to_string().as_bytes(), false).unwrap_err();
        assert!(reason.contains(want) && !reason.contains(MARK), "{reason}");
    };
    refused("/generated_at", json!(MARK), "not a UTC time");
    let two_lines = format!("{MARK}\nM17-BAD 10.0.0.1 1");
    refused("/source/attribution", json!(two_lines), "one line");
    refused("/source/attribution", json!("  "), "no credit");
    refused("/source/attribution", Value::Null, "can't render");
    refused("/source/modified", json!("x".repeat(301)), "one line");
    refused("/source/aup_url", json!(format!("{MARK}\u{7}")), "one line");
    refused("/lists/m17/entries/0/port", json!(MARK), "can't render");
}

/// Acceptance 2: a download that passes the check but can't be rendered
/// replaces nothing, `reflectors.json` included.
#[tokio::test]
async fn a_download_that_cannot_be_rendered_replaces_nothing() {
    let dir = TempDir::new("render-refused");
    old_files(&dir);
    let mut bad = doc();
    bad["source"]["attribution"] = json!("a credit\nM17-BAD 10.0.0.1 17000");
    let server = Server::always(ok(&bad.to_string(), "\"v1\"")).await;
    let src = source(&server.url("/reflectors.json"));
    let got = downloader(&dir).download(&src).await.unwrap_err();
    assert_eq!(got.why, Why::Format);
    assert!(got.reason.contains("one line of text"), "{}", got.reason);

    assert_eq!(dir.file().as_deref(), Some("the last good copy"));
    for name in GATEWAY_FILES {
        assert_eq!(read(&dir, name), "old", "{name}");
    }
    assert!(!dir.0.join(GENERATED_AT_FILE).exists());
    let kept = dir.status();
    assert_eq!(kept.rejected, Some(got));
    assert_eq!(kept.url, "", "not recorded as the copy in use");
}

/// A gateway file that can't be written fails the download; every file is
/// whole, old or new, and the next download brings the rest.
#[tokio::test]
async fn a_gateway_file_that_cannot_be_written_fails_the_download() {
    let dir = TempDir::new("render-storage");
    old_files(&dir);
    // A directory in the file's place: the rename fails.
    let blocked = dir.0.join("P25Hosts.json");
    std::fs::remove_file(&blocked).unwrap();
    std::fs::create_dir(&blocked).unwrap();
    let server = Server::always(ok(&doc().to_string(), "\"v1\"")).await;
    let src = source(&server.url("/reflectors.json"));
    let got = downloader(&dir).download(&src).await.unwrap_err();
    assert_eq!(got.why, Why::Storage);
    assert!(
        got.reason.starts_with("writing P25Hosts.json: "),
        "{}",
        got.reason
    );
    // Written before it, and whole; the ones after it are the old files.
    assert_eq!(records(&read(&dir, "YSFHosts.json")).len(), 1);
    assert_eq!(read(&dir, "NXDNHosts.json"), "old");
    assert_eq!(read(&dir, "M17Hosts.txt"), "old");
    // Not recorded as accepted, so the next download asks for the whole
    // file again and writes them all.
    assert_eq!(dir.status().url, "");
    std::fs::remove_dir(&blocked).unwrap();
    downloader(&dir).download(&src).await.unwrap();
    assert!(!server.request(1).contains("if-none-match"));
    for name in GATEWAY_FILES {
        assert_ne!(read(&dir, name), "old", "{name}");
    }
}

/// `doc()` with a new time and a changed record in every list.
fn second_copy() -> Vec<u8> {
    let mut doc = doc();
    doc["generated_at"] = json!("2026-12-24T13:00:00Z");
    doc["lists"]["ysf"]["entries"][0]["name"] = json!("HELLAS Zone B");
    doc["lists"]["p25"]["entries"][0]["name"] = json!("South America");
    doc["lists"]["nxdn"]["entries"][0]["designator"] = json!("65001");
    doc["lists"]["m17"]["entries"][0]["designator"] = json!("EUR");
    doc.to_string().into_bytes()
}

/// A write that fails over a copy downloaded from the same URL: its
/// validators are no longer the file's, so the next download is
/// unconditional and a 304 can't leave the gateway files half old.
#[tokio::test]
async fn a_failed_write_over_a_downloaded_copy_makes_the_next_download_unconditional() {
    let dir = TempDir::new("render-storage-again");
    old_files(&dir);
    let first = doc().to_string();
    let second = String::from_utf8(second_copy()).unwrap();
    let (one, two) = (ok(&first, "\"v1\""), ok(&second, "\"v2\""));
    // A 304 to the old validators after the failed write would leave the
    // gateway files half old.
    let server = Server::start(move |n, request| match n {
        0 => one.clone(),
        1 => two.clone(),
        _ if request.contains("if-none-match") || request.contains("if-modified-since") => {
            status(304, "")
        }
        _ => two.clone(),
    })
    .await;
    let src = source(&server.url("/reflectors.json"));
    downloader(&dir).download(&src).await.unwrap();
    assert_eq!(dir.status().etag.as_deref(), Some("\"v1\""));

    let blocked = dir.0.join("P25Hosts.json");
    std::fs::remove_file(&blocked).unwrap();
    std::fs::create_dir(&blocked).unwrap();
    let got = downloader(&dir).download(&src).await.unwrap_err();
    assert_eq!(got.why, Why::Storage);
    assert_eq!(dir.file().as_deref(), Some(second.as_str()));
    let kept = dir.status();
    assert_eq!((kept.etag, kept.last_modified), (None, None));
    assert_eq!(kept.rejected, Some(got));

    std::fs::remove_dir(&blocked).unwrap();
    let again = downloader(&dir).download(&src).await.unwrap();
    assert!(matches!(again, Download::Updated(_)), "{again:?}");
    let third = server.request(2);
    assert!(
        !third.contains("if-none-match") && !third.contains("if-modified-since"),
        "{third}"
    );
    let (old, new) = (
        render(first.as_bytes(), false).unwrap(),
        render(&second_copy(), false).unwrap(),
    );
    for name in GATEWAY_FILES {
        assert_ne!(old.get(name), new.get(name), "{name}");
        assert_eq!(Some(read(&dir, name).as_str()), new.get(name), "{name}");
    }
    let done = dir.status();
    assert_eq!(done.etag.as_deref(), Some("\"v2\""));
    assert_eq!(done.rejected, None);
}
