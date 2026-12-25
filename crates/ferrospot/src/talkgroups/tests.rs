//! Talkgroup names: parsing, the file, the schedule, and the updater end to
//! end against a scripted server.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::time::Duration;

use tokio::sync::watch;

use super::{
    GROUPS_FILE, META_FILE, Meta, Source, Timing, Updater, WEEK, backoff, clean_name, next_weekly,
    parse, read_groups, render,
};
use crate::dmrid::fetch::{AddressPolicy, Timeouts};
use crate::dmrid::tests::fetch_tests::{Reply, Server, ok, status};

/// A fresh directory, removed on drop.
struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("fsp-tg-{tag}-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// `n` talkgroups: 91 + i named "Group i".
fn list(n: usize) -> String {
    let mut s = String::from("{");
    for i in 0..n {
        if i > 0 {
            s.push(',');
        }
        write!(s, "\"{}\":\"Group {i}\"", 91 + i).unwrap();
    }
    s.push('}');
    s
}

// --- parse and render ----------------------------------------------------

#[test]
fn parses_brandmeisters_shape_sorted_and_cleaned() {
    let body = br#"{"3100":"USA - Nationwide","91":"World-wide","2":"Cluster",
        "1001":"Southwest GA\r\n\r\n","202":"\u0394\u03b9\u03b5\u03b8\u03bd\u03ad\u03c2"}"#;
    let groups = parse(body).unwrap();
    assert_eq!(
        groups,
        [
            (2, "Cluster".to_owned()),
            (91, "World-wide".to_owned()),
            (202, "Διεθνές".to_owned()),
            (1001, "Southwest GA".to_owned()),
            (3100, "USA - Nationwide".to_owned()),
        ]
    );
}

#[test]
fn names_lose_control_characters_and_long_tails() {
    assert_eq!(clean_name("  Two \t words\r\n"), "Two words");
    assert_eq!(clean_name("bell\u{7}inside"), "bellinside");
    assert_eq!(clean_name(&"x".repeat(100)).chars().count(), 64);
    assert_eq!(clean_name("\r\n"), "");
}

#[test]
fn refuses_what_is_not_a_talkgroup_list() {
    assert_eq!(
        parse(b"<html>Checking your browser</html>").unwrap_err(),
        "the answer is not JSON"
    );
    assert_eq!(
        parse(b"[1, 2]").unwrap_err(),
        "the answer is not a JSON object of talkgroups"
    );
    assert_eq!(
        parse(br#"{"message":"No query results"}"#).unwrap_err(),
        "1 of 1 entries are not a talkgroup number with a name"
    );
    assert_eq!(
        parse(b"{}").unwrap_err(),
        "0 of 0 entries are not a talkgroup number with a name"
    );
    // Two bad of ten is too many; one of ten is skipped.
    let mut body = list(8);
    body.pop();
    body.push_str(r#","0":"Zero","x":"Not a number"}"#);
    assert!(parse(body.as_bytes()).unwrap_err().starts_with("2 of 10"));
    let mut body = list(9);
    body.pop();
    body.push_str(r#","16777216":"Too big"}"#);
    assert_eq!(parse(body.as_bytes()).unwrap().len(), 9);
    // A name that isn't text, or is empty once cleaned, counts as bad.
    let mut body = list(9);
    body.pop();
    body.push_str(r#","5":7}"#);
    assert_eq!(parse(body.as_bytes()).unwrap().len(), 9);
    let mut body = list(9);
    body.pop();
    body.push_str(r#","5":"\r\n"}"#);
    assert_eq!(parse(body.as_bytes()).unwrap().len(), 9);
}

/// Bounds on whatever `read_groups` accepts: numbers 1 to 16,777,215,
/// strictly ascending, names non-empty, at most 64 characters, no control
/// character.
fn check_groups(body: &[u8]) {
    let Some(groups) = read_groups(body) else {
        return;
    };
    assert_ne!(groups.len(), 0, "Some of no groups");
    let mut last = 0;
    for (id, name) in &groups {
        assert!((1..=0x00FF_FFFF).contains(id), "{id}");
        assert!(*id > last, "{id} after {last}");
        last = *id;
        assert!(!name.is_empty(), "{id}: empty name");
        assert!(name.chars().count() <= 64, "{id}: {name:?}");
        assert!(!name.chars().any(char::is_control), "{id}: {name:?}");
    }
}

/// `groups.txt` is a download, or a file the user put there (SR-10,
/// decision 102): any content must parse or fail without a panic, and what
/// parses stays in bounds.
#[test]
fn arbitrary_groups_files_parse_or_fail_within_bounds() {
    // Bytes that keep a mutated file close to JSON or to the line form.
    const NEARBY: &[u8] = b"{}[],:\"0123456789-+.e \t\r\n\\u\x07";
    const JSON: &str = "{\n\"91\": \"World-wide\",\n\"202\": \"\u{394}\u{3b9}\u{3b5}\u{3b8}\u{3bd}\u{3ad}\u{3c2}\",\n\"3100\": \"USA - Nationwide\",\n\"16777215\": \"Top\"\n}\n";
    const LINES: &str = "91 Worldwide\n202 \u{394}\u{3b9}\u{3b5}\u{3b8}\u{3bd}\u{3ad}\u{3c2}\n3100\tUSA - Nationwide\n313136 Missouri Statewide\n";
    // Deterministic LCG, so a failure reproduces.
    let mut state: u32 = 0x7A1C;
    let mut next = move || {
        state = state.wrapping_mul(1_103_515_245).wrapping_add(12_345);
        state.to_be_bytes()[1]
    };
    for _ in 0..2_000 {
        let len = usize::from(next()) * 2;
        let random: Vec<u8> = (0..len).map(|_| next()).collect();
        check_groups(&random);
    }
    for fixture in [JSON, LINES] {
        // Every cut, including those inside a multi-byte character.
        for at in 0..=fixture.len() {
            check_groups(&fixture.as_bytes()[..at]);
        }
        for _ in 0..3_000 {
            let mut body = fixture.as_bytes().to_vec();
            for _ in 0..=next() % 4 {
                let at = (usize::from(next()) << 8 | usize::from(next())) % body.len().max(1);
                match next() % 5 {
                    0 if !body.is_empty() => {
                        body[at] = NEARBY[usize::from(next()) % NEARBY.len()];
                    }
                    // Any byte, so also non-UTF-8 ones.
                    1 if !body.is_empty() => body[at] = next(),
                    2 if !body.is_empty() => {
                        let end = (at + usize::from(next() % 16)).min(body.len());
                        body.drain(at..end);
                    }
                    3 => body.splice(at..at, [0xFF, 0xC3]).for_each(drop),
                    _ => body.truncate(at),
                }
            }
            check_groups(&body);
        }
    }
    // Numbers out of range, signs, leading zeros, duplicates, long and
    // control-only names.
    let long = "x".repeat(200);
    for body in [
        format!(r#"{{"91":"A","091":"B","+91":"C","0":"Zero","16777216":"Big","92":"{long}"}}"#),
        format!("91 A\n091 B\n+91 C\n0 Zero\n16777216 Big\n-1 Minus\n92 {long}\n93 \u{7}\n"),
        "4294967296 Overflow\n93\n\u{0}94 X\n".to_owned(),
    ] {
        check_groups(body.as_bytes());
    }
    let groups = read_groups(b"91 A\n091 B\n+91 C\n92 D\n").unwrap();
    assert_eq!(groups, [(91, "A".to_owned()), (92, "D".to_owned())]);
    let groups = read_groups(br#"{"91":"A","091":"B","92":"D"}"#).unwrap();
    assert_eq!(groups.iter().map(|g| g.0).collect::<Vec<_>>(), [91, 92]);
}

#[test]
fn the_file_is_json_mmdvm_display_reads_back() {
    let groups = vec![
        (91, "World-wide".to_owned()),
        (3100, "Say \"hi\"".to_owned()),
    ];
    let text = render(&groups);
    assert_eq!(
        text,
        "{\n\"91\": \"World-wide\",\n\"3100\": \"Say \\\"hi\\\"\"\n}\n"
    );
    assert_eq!(parse(text.as_bytes()).unwrap(), groups);
}

// --- schedule --------------------------------------------------------------

#[test]
fn the_weekly_slot_is_the_next_one_after_the_last_check() {
    let week_start = 2900 * WEEK;
    assert_eq!(next_weekly(week_start, 3600), week_start + 3600);
    assert_eq!(
        next_weekly(week_start + 3600, 3600),
        week_start + WEEK + 3600
    );
    assert_eq!(
        next_weekly(week_start + 7200, 3600),
        week_start + WEEK + 3600
    );
    // Any slot and check time: strictly later, at most a week later, on the slot.
    for (checked, slot) in [(0, 0), (12_345, 999_999), (week_start + 5, WEEK - 1)] {
        let at = next_weekly(checked, slot);
        assert!(at > checked && at <= checked + WEEK);
        assert_eq!(at % WEEK, slot % WEEK);
    }
}

#[test]
fn retries_double_with_jitter_up_to_the_cap() {
    let timing = Timing {
        retry: Duration::from_mins(10),
        retry_max: Duration::from_hours(6),
        ..Timing::default()
    };
    for _ in 0..50 {
        let first = backoff(&timing, 0);
        assert!((480..=720).contains(&first.as_secs()), "{first:?}");
        let third = backoff(&timing, 2);
        assert!((1920..=2880).contains(&third.as_secs()), "{third:?}");
        let capped = backoff(&timing, 40);
        assert!((17_280..=25_920).contains(&capped.as_secs()), "{capped:?}");
    }
    // Not all the same: the jitter spreads them.
    let seen: std::collections::HashSet<u128> =
        (0..20).map(|_| backoff(&timing, 0).as_millis()).collect();
    assert!(seen.len() > 1);
}

// --- config ----------------------------------------------------------------

fn config(dmr: bool, extra: &str) -> ferrospot_config::Config {
    let text = format!("{}\n{extra}", crate::apply::tests::EXAMPLE);
    let mut config = ferrospot_config::load_toml(&text).unwrap();
    config.dmr.enabled = dmr;
    config
}

#[test]
fn needed_with_dmr_and_a_layout_3_nextion() {
    let nextion = "[display]\ntype = \"nextion\"\n";
    let src = Source::from_config(&config(true, nextion));
    assert!(src.needed && src.enabled && src.active());
    assert_eq!(src.url, "https://api.brandmeister.network/v2/talkgroup");
    assert_eq!(src.callsign, "N0CALL");
    assert!(
        !Source::from_config(&config(false, nextion)).needed,
        "no DMR"
    );
    assert!(!Source::from_config(&config(true, "")).needed, "no display");
    let layout0 = "[display]\ntype = \"nextion\"\nscreen_layout = 0\n";
    assert!(!Source::from_config(&config(true, layout0)).needed);
    let off = "[hostfiles.talkgroups]\nenabled = false\n";
    let src = Source::from_config(&config(true, &format!("{nextion}{off}")));
    assert!(src.needed && !src.active());
}

/// The web's talkgroup picker (#603, decision 109) shows the names whenever
/// DMR has a `BrandMeister` network, with or without a screen.
#[test]
fn needed_with_dmr_and_an_enabled_brandmeister_network() {
    let net = |address: &str, enabled: bool| {
        let toml = format!(
            "[[dmr.networks]]\nname = \"Net\"\naddress = \"{address}\"\nenabled = {enabled}\n\
             password = \"secret\"\n"
        );
        config(true, &toml)
    };
    let bm = net("3102.master.brandmeister.network", true);
    assert!(Source::from_config(&bm).active(), "BrandMeister");
    assert!(
        !Source::from_config(&net("3102.master.brandmeister.network", false)).needed,
        "a turned-off network"
    );
    assert!(
        !Source::from_config(&net("tgif.network", true)).needed,
        "not BrandMeister"
    );
    let mut off = bm;
    off.dmr.enabled = false;
    assert!(!Source::from_config(&off).needed, "no DMR");
}

// --- the updater -----------------------------------------------------------

fn timing() -> Timing {
    Timing {
        first: (Duration::from_millis(5), Duration::from_millis(15)),
        retry: Duration::from_millis(40),
        retry_max: Duration::from_millis(120),
        wake: Duration::from_millis(100),
        fetch: Timeouts {
            connect: Duration::from_secs(5),
            response: Duration::from_secs(5),
            idle: Duration::from_secs(5),
            body: Duration::from_secs(10),
        },
    }
}

fn source(url: &str) -> Source {
    Source {
        enabled: true,
        url: url.into(),
        callsign: "N0CALL".into(),
        needed: true,
        addresses: AddressPolicy::Any,
    }
}

/// A source held to public addresses is never fetched from a local one
/// (#741): the server here, on loopback, sees no request.
#[tokio::test]
async fn a_public_only_source_is_not_fetched_from_a_local_address() {
    let server = Server::always(ok(&list(3), "\"v1\"")).await;
    let src = Source {
        addresses: AddressPolicy::PublicOnly,
        ..source(&server.url("/tg"))
    };
    let rig = Rig::start(TempDir::new("public-only"), Some(src));
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(server.count(), 0);
    assert!(!rig.dir.0.join(GROUPS_FILE).exists());
}

struct Rig {
    dir: TempDir,
    tx: watch::Sender<Option<Source>>,
    task: tokio::task::JoinHandle<()>,
}

impl Rig {
    fn start(dir: TempDir, src: Option<Source>) -> Self {
        Self::start_at(dir, None, src)
    }

    fn start_at(dir: TempDir, sub: Option<&str>, src: Option<Source>) -> Self {
        let (tx, rx) = watch::channel(src);
        let path = sub.map_or_else(|| dir.0.clone(), |s| dir.0.join(s));
        let task = tokio::spawn(Updater::new(path).with_timing(timing(), None).run(rx));
        Self { dir, tx, task }
    }

    fn meta(&self) -> Meta {
        std::fs::read(self.dir.0.join(META_FILE))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    fn groups(&self) -> Option<String> {
        std::fs::read_to_string(self.dir.0.join(GROUPS_FILE)).ok()
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn until(what: &str, mut f: impl FnMut() -> bool) {
    for _ in 0..300 {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("timed out waiting for {what}");
}

/// A copy on disk from `url`, checked just now, so the weekly slot is far.
fn seed(dir: &Path, url: &str, entries: usize, etag: Option<&str>) {
    std::fs::write(dir.join(GROUPS_FILE), "{\n\"1\": \"Old\"\n}\n").unwrap();
    let meta = Meta {
        url: url.into(),
        etag: etag.map(str::to_owned),
        last_modified: None,
        entries,
        fetched: 1,
        checked: super::unix_now(),
        slot: (super::unix_now() + WEEK / 2) % WEEK,
    };
    std::fs::write(dir.join(META_FILE), serde_json::to_vec(&meta).unwrap()).unwrap();
}

#[tokio::test]
async fn first_download_writes_groups_txt_and_keeps_the_slot() {
    let server = Server::always(ok(&list(3), "\"v1\"")).await;
    let url = server.url("/v2/talkgroup");
    let rig = Rig::start(TempDir::new("first"), Some(source(&url)));
    until("groups.txt", || rig.groups().is_some()).await;
    until("meta", || rig.meta().entries == 3).await;
    let text = rig.groups().unwrap();
    assert!(text.starts_with("{\n\"91\": \"Group 0\",\n"), "{text}");
    let meta = rig.meta();
    assert_eq!(meta.url, url);
    assert_eq!(meta.etag.as_deref(), Some("\"v1\""));
    assert!(meta.slot < WEEK);
    let head = server.request(0);
    assert!(head.starts_with("get /v2/talkgroup "), "{head}");
    assert!(head.contains("user-agent: ferrospot/"), "{head}");
    assert!(head.contains("; n0call)"), "{head}");
    assert!(head.contains("accept: application/json"), "{head}");
    assert!(!head.contains("if-none-match"), "{head}");
    // Done for the week.
    tokio::time::sleep(Duration::from_millis(250)).await;
    assert_eq!(server.count(), 1);
}

#[tokio::test]
async fn a_current_copy_waits_for_its_weekly_slot() {
    let server = Server::always(ok(&list(3), "\"v1\"")).await;
    let url = server.url("/tg");
    let dir = TempDir::new("current");
    seed(&dir.0, &url, 1, None);
    let rig = Rig::start(dir, Some(source(&url)));
    tokio::time::sleep(Duration::from_millis(250)).await;
    assert_eq!(server.count(), 0);
    assert_eq!(rig.groups().unwrap(), "{\n\"1\": \"Old\"\n}\n");
}

#[tokio::test]
async fn an_overdue_copy_is_checked_with_its_validators() {
    let server = Server::always(status(304, "")).await;
    let url = server.url("/tg");
    let dir = TempDir::new("overdue");
    seed(&dir.0, &url, 1, Some("\"v1\""));
    // Last checked two weeks ago: the slot has passed.
    let mut meta: Meta =
        serde_json::from_slice(&std::fs::read(dir.0.join(META_FILE)).unwrap()).unwrap();
    meta.checked -= 2 * WEEK;
    std::fs::write(dir.0.join(META_FILE), serde_json::to_vec(&meta).unwrap()).unwrap();
    let rig = Rig::start(dir, Some(source(&url)));
    until("the check", || rig.meta().checked > meta.checked).await;
    assert!(server.request(0).contains("if-none-match: \"v1\""));
    assert_eq!(rig.meta().slot, meta.slot, "the slot stays");
    assert_eq!(rig.groups().unwrap(), "{\n\"1\": \"Old\"\n}\n");
}

#[tokio::test]
async fn nothing_is_fetched_when_not_needed_or_off() {
    let server = Server::always(ok(&list(3), "\"v1\"")).await;
    let url = server.url("/tg");
    let rig = Rig::start(
        TempDir::new("idle"),
        Some(Source {
            needed: false,
            ..source(&url)
        }),
    );
    tokio::time::sleep(Duration::from_millis(150)).await;
    rig.tx.send_replace(Some(Source {
        enabled: false,
        ..source(&url)
    }));
    tokio::time::sleep(Duration::from_millis(150)).await;
    rig.tx.send_replace(None);
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert_eq!(server.count(), 0);
    assert!(rig.groups().is_none());
    // Turned on: the first download follows.
    rig.tx.send_replace(Some(source(&url)));
    until("groups.txt", || rig.groups().is_some()).await;
}

#[tokio::test]
async fn a_new_url_downloads_again_soon() {
    let server = Server::always(ok(&list(3), "\"v1\"")).await;
    let old = server.url("/old");
    let dir = TempDir::new("newurl");
    seed(&dir.0, &old, 1, None);
    let rig = Rig::start(dir, Some(source(&old)));
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(server.count(), 0);
    // The same URL again changes nothing; another one fetches.
    rig.tx.send_replace(Some(Source {
        callsign: "N0NEW".into(),
        ..source(&old)
    }));
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(server.count(), 0);
    let new = server.url("/new");
    rig.tx.send_replace(Some(source(&new)));
    until("the new list", || rig.meta().url == new).await;
    assert!(server.request(0).starts_with("get /new "));
    assert!(!server.request(0).contains("if-none-match"));
    assert_eq!(rig.meta().entries, 3);
}

#[tokio::test]
async fn failures_keep_the_last_copy_and_back_off() {
    let server = Server::start(|n, _| {
        if n < 2 {
            status(500, "")
        } else {
            ok(&list(2), "\"v2\"")
        }
    })
    .await;
    let url = server.url("/tg");
    let rig = Rig::start(TempDir::new("fail"), Some(source(&url)));
    until("the third try", || rig.groups().is_some()).await;
    // groups.txt is written before talkgroups.json: wait for both.
    until("meta", || rig.meta().entries == 2).await;
    assert_eq!(server.count(), 3);
}

#[tokio::test]
async fn retry_after_is_honoured() {
    let server = Server::start(|n, _| {
        if n == 0 {
            status(429, "Retry-After: 1\r\n")
        } else {
            ok(&list(2), "\"v2\"")
        }
    })
    .await;
    let rig = Rig::start(TempDir::new("429"), Some(source(&server.url("/tg"))));
    until("the first try", || server.count() == 1).await;
    // The backoff would retry within 50 ms; Retry-After says a second.
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(server.count(), 1);
    until("the retry", || rig.groups().is_some()).await;
}

#[tokio::test]
async fn bad_or_shrunken_lists_are_not_used() {
    let server = Server::start(|n, _| match n {
        0 => ok("<html>maintenance</html>", "\"x\""),
        1 => ok(&list(1), "\"small\""),
        _ => ok(&list(6), "\"v3\""),
    })
    .await;
    let url = server.url("/tg");
    let dir = TempDir::new("shrunk");
    seed(&dir.0, &url, 4, None);
    let mut meta: Meta =
        serde_json::from_slice(&std::fs::read(dir.0.join(META_FILE)).unwrap()).unwrap();
    meta.checked -= 2 * WEEK;
    std::fs::write(dir.0.join(META_FILE), serde_json::to_vec(&meta).unwrap()).unwrap();
    let rig = Rig::start(dir, Some(source(&url)));
    until("the third list", || rig.meta().entries == 6).await;
    assert_eq!(server.count(), 3);
}

#[tokio::test]
async fn a_damaged_meta_file_means_no_copy_from_this_url() {
    let server = Server::always(ok(&list(2), "\"v1\"")).await;
    let url = server.url("/tg");
    let dir = TempDir::new("damaged");
    std::fs::write(dir.0.join(GROUPS_FILE), "{}").unwrap();
    std::fs::write(dir.0.join(META_FILE), "not json").unwrap();
    let rig = Rig::start(dir, Some(source(&url)));
    until("a fresh list", || rig.meta().entries == 2).await;
}

#[tokio::test]
async fn an_unusable_url_or_directory_is_retried_not_fatal() {
    let file = TempDir::new("notdir");
    std::fs::write(file.0.join("blocker"), "").unwrap();
    // The host-file directory is a file.
    let server = Server::always(ok(&list(2), "\"v1\"")).await;
    let rig = Rig::start_at(file, Some("blocker"), Some(source(&server.url("/tg"))));
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(server.count(), 0, "nothing downloaded that can't be kept");
    assert!(!rig.task.is_finished());
    // A URL the config check would refuse.
    rig.tx.send_replace(Some(source("ftp://example.net/tg")));
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!rig.task.is_finished());
}

#[tokio::test]
async fn a_302_to_the_list_is_followed() {
    let server = Server::start(|_, head| {
        if head.starts_with("get /moved ") {
            Reply::Bytes(
                b"HTTP/1.1 302 Found\r\nLocation: /tg\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    .to_vec(),
            )
        } else {
            ok(&list(2), "\"v1\"")
        }
    })
    .await;
    let rig = Rig::start(
        TempDir::new("redirect"),
        Some(source(&server.url("/moved"))),
    );
    until("groups.txt", || rig.groups().is_some()).await;
}

#[tokio::test]
async fn the_task_ends_with_the_config_channel() {
    let (tx, rx) = watch::channel(None);
    let dir = TempDir::new("end");
    let task = tokio::spawn(
        Updater::new(dir.0.clone())
            .with_timing(timing(), None)
            .run(rx),
    );
    drop(tx);
    tokio::time::timeout(Duration::from_secs(2), task)
        .await
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn a_write_failure_keeps_the_old_copy() {
    let server = Server::always(ok(&list(2), "\"v1\"")).await;
    let url = server.url("/tg");
    let dir = TempDir::new("rofs");
    // groups.txt is a directory: the rename over it fails.
    std::fs::create_dir(dir.0.join(GROUPS_FILE)).unwrap();
    std::fs::write(dir.0.join(GROUPS_FILE).join("x"), "").unwrap();
    let rig = Rig::start(dir, Some(source(&url)));
    until("two tries", || server.count() >= 2).await;
    assert!(rig.dir.0.join(GROUPS_FILE).is_dir());
    assert_eq!(rig.meta(), Meta::default());
}

#[tokio::test]
async fn a_304_whose_check_time_cannot_be_saved_changes_nothing() {
    let server = Server::always(status(304, "")).await;
    let dir = TempDir::new("meta-dir");
    std::fs::write(dir.0.join(GROUPS_FILE), "{\n\"1\": \"Old\"\n}\n").unwrap();
    // talkgroups.json is a directory: unreadable, and the rename over it fails.
    std::fs::create_dir(dir.0.join(META_FILE)).unwrap();
    std::fs::write(dir.0.join(META_FILE).join("x"), "").unwrap();
    let rig = Rig::start(dir, Some(source(&server.url("/tg"))));
    until("the check", || server.count() >= 1).await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(!rig.task.is_finished());
    assert_eq!(rig.groups().unwrap(), "{\n\"1\": \"Old\"\n}\n");
    assert!(rig.dir.0.join(META_FILE).is_dir());
}
