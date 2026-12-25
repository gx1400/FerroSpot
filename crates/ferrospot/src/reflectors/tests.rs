//! The reflector lists' download: the format check, and one download end to
//! end against a scripted server on loopback (no real network).

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::PathBuf;
use std::time::Duration;

use ferrospot_config::dstar_hosts::REFLECTORS_FILE;

use super::{Download, Downloader, STATUS_FILE, Source, Status, Why, check, read_status};
use crate::dmrid::fetch::{AddressPolicy, Timeouts};
use crate::dmrid::tests::fetch_tests::{Reply, Server, ok, status};

/// A fresh directory, removed on drop.
pub(super) struct TempDir(pub PathBuf);

impl TempDir {
    pub fn new(tag: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("fsp-refl-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    pub fn file(&self) -> Option<String> {
        std::fs::read_to_string(self.0.join(REFLECTORS_FILE)).ok()
    }

    pub fn status(&self) -> Status {
        read_status(&self.0).unwrap_or_default()
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A `reflectors.json` with `ysf` YSF reflectors and `m17` M17 ones.
fn doc(ysf: usize, m17: usize) -> String {
    let entries = |n: usize| {
        let mut s = String::new();
        for i in 0..n {
            write!(
                s,
                "{}{{\"designator\": \"{i:05}\"}}",
                if i > 0 { "," } else { "" }
            )
            .unwrap();
        }
        s
    };
    format!(
        r#"{{"format": 1, "generated_at": "2026-12-24T12:00:00Z", "content_hash": "x",
        "source": {{"name": "DVRef", "license": "CC-BY-4.0", "attribution": "DVRef"}},
        "lists": {{"ysf": {{"count": {ysf}, "entries": [{}]}},
                   "m17": {{"count": {m17}, "entries": [{}]}},
                   "dmr_networks": {{"entries": [{{"network": "BM"}}]}},
                   "later": {{"entries": [1, 2]}}}}}}"#,
        entries(ysf),
        entries(m17)
    )
}

fn counts(pairs: &[(&str, usize)]) -> BTreeMap<String, usize> {
    pairs.iter().map(|(k, v)| ((*k).to_owned(), *v)).collect()
}

// --- the format check -------------------------------------------------------

#[test]
fn a_reflectors_json_is_accepted_with_its_counts() {
    let got = check(doc(8, 4).as_bytes(), None).unwrap();
    // Only the lists this build knows are counted.
    assert_eq!(
        got.counts,
        counts(&[("dmr_networks", 1), ("m17", 4), ("ysf", 8)])
    );
    assert_eq!(got.generated_at.as_deref(), Some("2026-12-24T12:00:00Z"));
    // An overlong `generated_at` isn't kept; the file is still good.
    let long = doc(1, 0).replace("2026-12-24T12:00:00Z", &"9".repeat(65));
    assert_eq!(check(long.as_bytes(), None).unwrap().generated_at, None);
}

#[test]
fn a_list_this_build_does_not_count_is_ignored_whatever_its_shape() {
    let plain = check(doc(8, 4).as_bytes(), None).unwrap().counts;
    for other in [r#"{"rows": 3}"#, "[1, 2]", "null", r#""text""#] {
        let body = doc(8, 4).replace(
            r#""later": {"entries": [1, 2]}"#,
            &format!(r#""later": {other}"#),
        );
        assert_ne!(body, doc(8, 4));
        assert_eq!(
            check(body.as_bytes(), None).unwrap().counts,
            plain,
            "{other}"
        );
    }
    // A known list given twice is not a file the generator writes.
    let twice = doc(8, 4).replace(r#""later":"#, r#""ysf":"#);
    assert!(check(twice.as_bytes(), None).is_err());
    // Every list the file is read for is counted under its own name.
    let all = r#"{"format": 1, "source": {"license": "CC-BY-4.0"}, "lists": {
        "ysf": {"entries": [1]}, "p25": {"entries": [1, 2]}, "nxdn": {"entries": [1, 2, 3]},
        "m17": {"entries": [1, 2, 3, 4]}, "urf": {"entries": [1, 2, 3, 4, 5]},
        "dmr_networks": {"entries": [1, 2, 3, 4, 5, 6]}}}"#;
    let want = counts(&[
        ("ysf", 1),
        ("p25", 2),
        ("nxdn", 3),
        ("m17", 4),
        ("urf", 5),
        ("dmr_networks", 6),
    ]);
    assert_eq!(check(all.as_bytes(), None).unwrap().counts, want);
    let named: Vec<&str> = super::REFLECTOR_LISTS
        .into_iter()
        .chain([super::DMR_NETWORKS])
        .collect();
    assert_eq!(want.len(), named.len());
    assert!(named.iter().all(|name| want.contains_key(*name)));
}

#[test]
fn what_is_not_a_reflectors_json_is_refused() {
    const NOT_OURS: &str = "the file is not a reflectors.json as dvHostFileGeneration writes it";
    let refused = |body: &str| check(body.as_bytes(), None).unwrap_err();
    assert_eq!(
        refused("<html>Checking your browser</html>"),
        "the file is not JSON"
    );
    assert_eq!(refused(""), "the file is not JSON");
    assert_eq!(refused(&doc(8, 4)[..200]), "the file is not JSON");
    assert_eq!(refused("[1, 2]"), NOT_OURS);
    assert_eq!(refused(r#"{"message": "Not found"}"#), NOT_OURS);
    assert_eq!(refused(r#"{"format": "secret words"}"#), NOT_OURS);
    // The right format number, but not the shape.
    assert_eq!(refused(r#"{"format": 1, "lists": []}"#), NOT_OURS);
    assert_eq!(
        refused(&doc(8, 4).replace("\"entries\": [{", "\"entries\": 7, \"x\": [{")),
        NOT_OURS
    );
    assert_eq!(
        refused(&doc(8, 4).replace("\"format\": 1", "\"format\": 2")),
        "the file has format 2, and this version reads format 1"
    );
    assert_eq!(
        refused(&doc(8, 4).replace("CC-BY-4.0", "All rights reserved")),
        "the file's licence is not CC BY 4.0"
    );
    // DMR networks alone are not reflector lists.
    assert_eq!(refused(&doc(0, 0)), "the file lists no reflectors");
    // 20,000 entries with its one DMR network, and one more: what renders
    // them takes memory for each (decision 124).
    assert!(check(doc(19_000, 999).as_bytes(), None).is_ok());
    assert_eq!(
        refused(&doc(19_000, 1000)),
        "the file has more than 20000 entries"
    );
}

#[test]
fn a_list_may_shrink_by_a_quarter_and_no_more() {
    let last = counts(&[("ysf", 8), ("m17", 4), ("p25", 0)]);
    assert!(check(doc(6, 3).as_bytes(), Some(&last)).is_ok(), "25 %");
    assert!(check(doc(80, 40).as_bytes(), Some(&last)).is_ok(), "grown");
    assert_eq!(
        check(doc(5, 4).as_bytes(), Some(&last)).unwrap_err(),
        "the new ysf list has 5 entries, the last one 8: more than 25 % fewer, so it is not used"
    );
    // A list that is gone has shrunk to nothing.
    let last = counts(&[("ysf", 8), ("urf", 2)]);
    assert!(
        check(doc(8, 4).as_bytes(), Some(&last))
            .unwrap_err()
            .starts_with("the new urf list has 0 entries, the last one 2")
    );
}

/// `last` comes from the status file on disk: a name this build doesn't
/// count is ignored, and no count overflows (the 32-bit image aborts on a
/// panic).
#[test]
fn the_last_counts_are_read_for_the_known_lists_only() {
    let last = counts(&[("ysf", 8), ("xlx", 500)]);
    assert!(check(doc(8, 4).as_bytes(), Some(&last)).is_ok());
    let last = counts(&[("ysf", usize::MAX)]);
    assert!(
        check(doc(8, 4).as_bytes(), Some(&last))
            .unwrap_err()
            .starts_with("the new ysf list has 8 entries")
    );
    let last = counts(&[("m17", usize::MAX / 100 + 1)]);
    assert!(check(doc(8, 4).as_bytes(), Some(&last)).is_err());
}

/// The file is a download (SR-10): any content is accepted or refused
/// without a panic, and a refusal never quotes the file.
#[test]
fn arbitrary_files_are_checked_without_a_panic() {
    let fixture = doc(3, 2).into_bytes();
    let last = counts(&[("ysf", 3), ("m17", 2), ("xlx", 9)]);
    let mut state: u32 = 0x741C;
    let mut next = move || {
        state = state.wrapping_mul(1_103_515_245).wrapping_add(12_345);
        state.to_be_bytes()[1]
    };
    for at in 0..=fixture.len() {
        let _ = check(&fixture[..at], None);
    }
    for _ in 0..3_000 {
        let mut body = fixture.clone();
        for _ in 0..=next() % 3 {
            let at = (usize::from(next()) << 8 | usize::from(next())) % body.len();
            body[at] = if next() % 2 == 0 {
                next()
            } else {
                b"{}[],:\"01 "[usize::from(next()) % 10]
            };
        }
        if let Err(reason) = check(&body, None) {
            assert!(reason.starts_with("the file"), "{reason}");
            assert!(reason.len() < 100, "{reason}");
        }
        // The drop check too, with a name this build doesn't count.
        if let Err(reason) = check(&body, Some(&last)) {
            assert!(
                reason.starts_with("the file") || reason.starts_with("the new "),
                "{reason}"
            );
            assert!(!reason.contains("xlx"), "{reason}");
        }
    }
}

// --- the source ---------------------------------------------------------------

#[test]
fn the_source_takes_its_address_policy_from_the_config() {
    let config = |extra: &str| {
        let text = format!("{}\n{extra}", crate::apply::tests::EXAMPLE);
        ferrospot_config::load_toml(&text).unwrap()
    };
    // No table (every config before the setting): the default source.
    let src = Source::from_config(&config(""));
    assert!(src.enabled && !src.own_network);
    assert_eq!(src.url, "https://hostfiles.nz0p.com/reflectors.json");
    assert_eq!(src.addresses, AddressPolicy::Any);
    assert!(src.user_agent().ends_with("; N0CALL)"));
    let own = "[hostfiles.reflectors]\nurl = \"https://hosts.example.org/reflectors.json\"\n";
    let src = Source::from_config(&config(own));
    assert_eq!(src.addresses, AddressPolicy::PublicOnly);
    let src = Source::from_config(&config(&format!(
        "{own}allow_local = true\nenabled = false\n"
    )));
    assert_eq!(src.addresses, AddressPolicy::OwnNetwork);
    assert!(src.own_network);
    assert!(!src.enabled);
}

// --- one download -----------------------------------------------------------

pub(super) fn source(url: &str) -> Source {
    Source {
        enabled: true,
        url: url.into(),
        callsign: "N0CALL".into(),
        addresses: AddressPolicy::PublicOrLoopback,
        own_network: false,
    }
}

pub(super) fn downloader(dir: &TempDir) -> Downloader {
    let quick = Timeouts {
        connect: Duration::from_secs(5),
        response: Duration::from_millis(300),
        idle: Duration::from_millis(300),
        body: Duration::from_secs(5),
    };
    Downloader::new(dir.0.clone()).with_limits(quick, 64 * 1024)
}

/// The copy that came with the image: a file, and no status.
pub(super) fn snapshot(dir: &TempDir) {
    std::fs::write(dir.0.join(REFLECTORS_FILE), "the last good copy").unwrap();
}

/// Download from a server that always answers `reply`, over the last good
/// copy: the file must stay, and the reason must be returned and kept.
async fn refused(tag: &str, reply: Reply) -> (Why, String) {
    let dir = TempDir::new(tag);
    snapshot(&dir);
    let server = Server::always(reply).await;
    let got = downloader(&dir)
        .download(&source(&server.url("/reflectors.json")))
        .await
        .unwrap_err();
    assert_eq!(dir.file().as_deref(), Some("the last good copy"), "{tag}");
    let kept = dir.status();
    assert_eq!(kept.rejected.as_ref(), Some(&got), "{tag}");
    assert!(got.at > 0);
    let kept = (kept.url.as_str(), kept.fetched, kept.checked);
    assert_eq!(kept, ("", 0, 0), "{tag}");
    (got.why, got.reason)
}

#[tokio::test]
async fn a_good_file_replaces_the_copy_and_is_then_checked_conditionally() {
    let dir = TempDir::new("good");
    snapshot(&dir);
    let body = doc(8, 4);
    let reply = ok(&body, "\"v1\"");
    let server = Server::start(move |n, _| {
        if n == 0 {
            reply.clone()
        } else {
            status(304, "")
        }
    })
    .await;
    let src = source(&server.url("/reflectors.json"));
    let got = downloader(&dir).download(&src).await.unwrap();
    let Download::Updated(accepted) = got else {
        panic!("{got:?}");
    };
    assert_eq!(accepted.counts["ysf"], 8);
    assert_eq!(dir.file().as_deref(), Some(body.as_str()));
    let first = dir.status();
    assert_eq!(first.url, src.url);
    assert_eq!(first.etag.as_deref(), Some("\"v1\""));
    assert_eq!(first.counts, accepted.counts);
    assert_eq!(first.generated_at.as_deref(), Some("2026-12-24T12:00:00Z"));
    assert!(first.fetched > 0 && first.checked == first.fetched);
    assert_eq!(first.rejected, None);
    let head = server.request(0);
    assert!(head.starts_with("get /reflectors.json "), "{head}");
    assert!(head.contains("user-agent: ferrospot/") && head.contains("n0call"));
    assert!(
        !head.contains("if-none-match"),
        "the image's copy has no validators"
    );
    // No temporary file is left behind: the file, its status, and the
    // credit and time of the render (these entries make no gateway file).
    let names: Vec<_> = std::fs::read_dir(&dir.0).unwrap().flatten().collect();
    assert_eq!(names.len(), 4, "{names:?}");

    // Again: the validators go out, and a 304 keeps the file.
    assert_eq!(
        downloader(&dir).download(&src).await.unwrap(),
        Download::Current
    );
    assert!(server.request(1).contains("if-none-match: \"v1\""));
    assert_eq!(dir.file().as_deref(), Some(body.as_str()));
    assert_eq!(dir.status().fetched, first.fetched);
}

/// Acceptance 1: a source held to public addresses is never fetched from a
/// local one. The server here, on loopback, sees no request.
#[tokio::test]
async fn a_public_only_source_is_not_fetched_from_a_local_address() {
    let dir = TempDir::new("public-only");
    snapshot(&dir);
    let server = Server::always(ok(&doc(8, 4), "\"v1\"")).await;
    for (policy, what) in [
        (AddressPolicy::PublicOnly, "a loopback address"),
        // `allow_local = true` adds private addresses, never loopback.
        (AddressPolicy::OwnNetwork, "a loopback address"),
    ] {
        let src = Source {
            addresses: policy,
            ..source(&server.url("/reflectors.json"))
        };
        let got = downloader(&dir).download(&src).await.unwrap_err();
        assert_eq!(got.why, Why::Address);
        assert!(got.reason.contains(what), "{}", got.reason);
        assert_eq!(dir.status().rejected, Some(got));
    }
    assert_eq!(server.count(), 0);
    assert_eq!(dir.file().as_deref(), Some("the last good copy"));
}

/// A public source that redirects to a local address is refused there.
#[tokio::test]
async fn a_redirect_to_a_local_address_is_not_followed() {
    let (why, reason) = refused(
        "redirect",
        status(302, "Location: http://169.254.169.254/latest/meta-data\r\n"),
    )
    .await;
    assert_eq!(why, Why::Address);
    assert!(reason.starts_with("169.254.169.254 is "), "{reason}");
}

/// Acceptance 2: too big, too slow or not the file never replaces the copy.
#[tokio::test]
async fn a_download_that_is_too_big_slow_or_wrong_keeps_the_last_good_copy() {
    let big = "x".repeat(65 * 1024);
    let (why, reason) = refused("big", ok(&big, "\"v1\"")).await;
    assert_eq!(
        (why, reason.as_str()),
        (Why::TooLarge, "the file is larger than 0 MiB")
    );
    // The same without a Content-Length to give it away.
    let head = b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".to_vec();
    let endless = Reply::Trickle {
        head: head.clone(),
        chunks: vec![vec![b'x'; 40 * 1024]; 2],
        delay: Duration::from_millis(5),
    };
    assert_eq!(refused("endless", endless).await.0, Why::TooLarge);

    let (why, reason) = refused("silent", Reply::Silent).await;
    assert_eq!((why, reason.as_str()), (Why::Timeout, "timed out"));
    // The headers come, then the body stalls.
    let stalled = Reply::Trickle {
        head,
        chunks: vec![b"{\"format\"".to_vec(), b": 1}".to_vec()],
        delay: Duration::from_millis(700),
    };
    assert_eq!(refused("stalled", stalled).await.0, Why::Timeout);

    let (why, reason) = refused("html", ok("<html>Sign in</html>", "\"v1\"")).await;
    assert_eq!(
        (why, reason.as_str()),
        (Why::Format, "the file is not JSON")
    );
    let (why, reason) = refused("404", status(404, "")).await;
    assert_eq!(
        (why, reason.as_str()),
        (Why::Status, "the server answered HTTP 404")
    );
    assert_eq!(
        refused("429", status(429, "Retry-After: 60\r\n")).await.0,
        Why::Status
    );
    assert_eq!(refused("closed", Reply::Close).await.0, Why::Network);
}

#[tokio::test]
async fn a_shrunken_list_is_refused_from_the_same_source_only() {
    let dir = TempDir::new("shrunk");
    let server = Server::start(|n, _| match n {
        0 => ok(&doc(8, 4), "\"v1\""),
        _ => ok(&doc(2, 4), "\"v2\""),
    })
    .await;
    let src = source(&server.url("/reflectors.json"));
    downloader(&dir).download(&src).await.unwrap();
    let got = downloader(&dir).download(&src).await.unwrap_err();
    assert_eq!(got.why, Why::Format);
    assert!(
        got.reason
            .starts_with("the new ysf list has 2 entries, the last one 8")
    );
    assert_eq!(dir.file(), Some(doc(8, 4)));
    // The status still describes the copy in use, with the failure added.
    let kept = dir.status();
    assert_eq!(
        (kept.url.as_str(), kept.counts["ysf"]),
        (src.url.as_str(), 8)
    );
    assert_eq!(kept.rejected, Some(got));

    // Another source's list is not compared, and gets no validators.
    let other = source(&server.url("/mine.json"));
    assert!(downloader(&dir).download(&other).await.is_ok());
    assert!(!server.request(2).contains("if-none-match"));
    assert_eq!(dir.file(), Some(doc(2, 4)));
    let now = dir.status();
    assert_eq!(
        (now.url, now.counts["ysf"], now.rejected),
        (other.url, 2, None)
    );
}

#[tokio::test]
async fn an_unusable_url_or_directory_is_a_reason_not_a_panic() {
    let dir = TempDir::new("unusable");
    let got = downloader(&dir)
        .download(&source("ftp://example.org/x"))
        .await
        .unwrap_err();
    assert_eq!(got.why, Why::Network);
    assert!(got.reason.starts_with("the URL "), "{}", got.reason);

    // The host-file directory can't be made: a file is in its place.
    let server = Server::always(ok(&doc(8, 4), "\"v1\"")).await;
    let src = source(&server.url("/reflectors.json"));
    let blocked = Downloader::new(dir.0.join(STATUS_FILE).join("sub"));
    assert_eq!(blocked.download(&src).await.unwrap_err().why, Why::Storage);
    assert_eq!(server.count(), 0, "nothing is fetched that can't be kept");

    // The file can't be replaced (a directory has its name), nor then the
    // status (a directory too): each is a storage failure.
    std::fs::create_dir(dir.0.join(REFLECTORS_FILE)).unwrap();
    let got = downloader(&dir).download(&src).await.unwrap_err();
    assert_eq!(got.why, Why::Storage);
    assert!(
        got.reason.starts_with("writing reflectors.json: "),
        "{}",
        got.reason
    );
    std::fs::remove_dir(dir.0.join(REFLECTORS_FILE)).unwrap();
    std::fs::remove_file(dir.0.join(STATUS_FILE)).unwrap();
    std::fs::create_dir(dir.0.join(STATUS_FILE)).unwrap();
    let asked = server.count();
    let got = downloader(&dir).download(&src).await.unwrap_err();
    assert!(
        got.reason.starts_with("writing reflectors-status.json: "),
        "{}",
        got.reason
    );
    // The time of a request is kept before it is sent, or it isn't sent:
    // a restart could ask again within the hour.
    assert_eq!(server.count(), asked);
}

/// A 304 after a failure clears the failure.
#[tokio::test]
async fn a_304_clears_the_last_failure() {
    let dir = TempDir::new("clears");
    let server = Server::start(|n, _| match n {
        0 => ok(&doc(8, 4), "\"v1\""),
        1 => status(500, ""),
        _ => status(304, ""),
    })
    .await;
    let src = source(&server.url("/reflectors.json"));
    downloader(&dir).download(&src).await.unwrap();
    assert_eq!(
        downloader(&dir).download(&src).await.unwrap_err().why,
        Why::Status
    );
    assert!(dir.status().rejected.is_some());
    assert_eq!(
        downloader(&dir).download(&src).await.unwrap(),
        Download::Current
    );
    assert_eq!(dir.status().rejected, None);
}

/// A 304 to a request sent without validators says nothing about the copy
/// in use: it is a failure, whether that copy is the image's or another
/// source's.
#[tokio::test]
async fn a_304_without_validators_is_not_current() {
    let (why, reason) = refused("304-first", status(304, "")).await;
    let no_validators = "the server answered HTTP 304 to a request without validators";
    assert_eq!((why, reason.as_str()), (Why::Status, no_validators));

    let dir = TempDir::new("304-other");
    let server = Server::start(|n, _| match n {
        0 => ok(&doc(8, 4), "\"v1\""),
        _ => status(304, ""),
    })
    .await;
    let src = source(&server.url("/reflectors.json"));
    downloader(&dir).download(&src).await.unwrap();
    let first = dir.status();
    let other = source(&server.url("/mine.json"));
    let got = downloader(&dir).download(&other).await.unwrap_err();
    assert_eq!((got.why, got.reason.as_str()), (Why::Status, no_validators));
    assert!(!server.request(1).contains("if-none-match"));
    assert_eq!(dir.file(), Some(doc(8, 4)));
    let kept = dir.status();
    assert_eq!((&kept.url, kept.checked), (&src.url, first.checked));
    assert_eq!(kept.rejected, Some(got));

    // Nor is it when the copy is from this URL and its validators are gone
    // (dropped after a failed write): what counts is what was sent.
    let mut bare = first;
    (bare.etag, bare.last_modified) = (None, None);
    super::write_status(&dir.0, &bare).unwrap();
    let got = downloader(&dir).download(&src).await.unwrap_err();
    assert_eq!((got.why, got.reason.as_str()), (Why::Status, no_validators));
    assert_eq!(dir.status().checked, bare.checked);
}

/// What a schedule needs to keep to one request an hour across restarts is
/// in the status file: when and where the last request went, and the
/// server's `Retry-After`.
#[tokio::test]
async fn the_time_of_a_request_and_a_retry_after_are_kept() {
    let dir = TempDir::new("tried");
    let server = Server::start(|n, _| match n {
        0 => status(429, "Retry-After: 120\r\n"),
        1 => status(503, ""),
        _ => ok(&doc(8, 4), "\"v1\""),
    })
    .await;
    let src = source(&server.url("/reflectors.json"));
    let got = downloader(&dir).download(&src).await.unwrap_err();
    assert_eq!((got.why, got.retry_at), (Why::Status, Some(got.at + 120)));
    let kept = dir.status();
    assert_eq!(kept.tried_url, src.url);
    assert!(kept.tried > 0 && kept.tried <= got.at);
    assert_eq!(kept.rejected, Some(got));
    // No wait named: none kept.
    let got = downloader(&dir).download(&src).await.unwrap_err();
    assert_eq!((got.why, got.retry_at), (Why::Status, None));
    let text = std::fs::read_to_string(dir.0.join(STATUS_FILE)).unwrap();
    assert!(!text.contains("retry_at"), "{text}");
    // A success keeps the request's time.
    downloader(&dir).download(&src).await.unwrap();
    let kept = dir.status();
    assert_eq!((kept.rejected, kept.tried_url), (None, src.url));
    assert!(kept.tried > 0 && kept.tried <= kept.checked);
}

/// `seed-hostfiles` put a newer image's snapshot over a downloaded copy, so
/// `GENERATED_AT` is no longer the status': the files are the image's copy
/// again, fetched whole and compared with no earlier counts.
#[tokio::test]
async fn a_copy_that_is_not_the_one_downloaded_is_fetched_whole() {
    use super::render::GENERATED_AT_FILE;
    let dir = TempDir::new("seeded");
    let server = Server::start(|n, _| match n {
        0 => ok(&doc(8, 4), "\"v1\""),
        _ => ok(&doc(2, 4), "\"v2\""),
    })
    .await;
    let src = source(&server.url("/reflectors.json"));
    downloader(&dir).download(&src).await.unwrap();
    let mut status = dir.status();
    assert!(!status.forget_a_replaced_copy(&dir.0), "its own files");
    std::fs::write(dir.0.join(GENERATED_AT_FILE), "2026-12-25T00:00:00Z\n").unwrap();
    // Two YSF reflectors after eight would be a drop from the same source.
    let got = downloader(&dir).download(&src).await.unwrap();
    assert!(matches!(got, Download::Updated(_)), "{got:?}");
    assert!(!server.request(1).contains("if-none-match"));
    assert_eq!(dir.status().counts["ysf"], 2);

    // What is forgotten is the copy, not the last request or failure.
    std::fs::remove_file(dir.0.join(GENERATED_AT_FILE)).unwrap();
    assert!(status.forget_a_replaced_copy(&dir.0));
    let copy = (status.url.as_str(), status.etag.as_deref(), status.fetched);
    assert_eq!(copy, ("", None, 0));
    assert!(status.counts.is_empty() && status.generated_at.is_none());
    assert_eq!(
        (status.tried_url.as_str(), status.tried > 0),
        (src.url.as_str(), true)
    );
    // The image's copy has nothing to forget.
    assert!(!status.forget_a_replaced_copy(&dir.0));
}

/// A lost `reflectors.json` is fetched whole again: no validators, and no
/// comparison with the counts of the copy that is gone.
#[tokio::test]
async fn a_lost_file_is_downloaded_again_without_validators() {
    let dir = TempDir::new("lost");
    let server = Server::start(|n, _| match n {
        0 => ok(&doc(8, 4), "\"v1\""),
        _ => ok(&doc(2, 4), "\"v2\""),
    })
    .await;
    let src = source(&server.url("/reflectors.json"));
    downloader(&dir).download(&src).await.unwrap();
    std::fs::remove_file(dir.0.join(REFLECTORS_FILE)).unwrap();
    let got = downloader(&dir).download(&src).await.unwrap();
    assert!(matches!(got, Download::Updated(_)), "{got:?}");
    assert!(!server.request(1).contains("if-none-match"));
    assert_eq!(dir.file(), Some(doc(2, 4)));
    assert_eq!(dir.status().counts["ysf"], 2);
}
