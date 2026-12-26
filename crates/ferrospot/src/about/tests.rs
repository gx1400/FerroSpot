//! Build facts, the version rules and the update check against a mocked
//! GitHub API (the scripted server of the DMR ID download tests).

use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::http::Request;
use http_body_util::BodyExt as _;
use tower::ServiceExt as _;

use super::*;
use crate::dmrid::tests::fetch_tests::{Server, ok, status};

const SHA: &str = "0123456789abcdef0123456789abcdef01234567";
const NEWER: &str = "fedcba9876543210fedcba9876543210fedcba98";

fn build(vars: &[(&str, &str)]) -> Build {
    let vars: Vec<(String, String)> = vars
        .iter()
        .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
        .collect();
    Build::from_lookup(|k| vars.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone()))
}

fn main_build() -> Build {
    build(&[
        ("FSP_BUILD_COMMIT", SHA),
        ("FSP_BUILD_REF", "main"),
        ("FSP_BUILD_DATE", "2026-12-19T18:00:00Z"),
    ])
}

/// A checker whose config file says `[updates] url = <url>`.
fn checker(dir: &tempdir::Dir, build: Build, url: &str, daily: bool) -> Checker {
    let config = dir.path().join("ferrospot.toml");
    std::fs::write(
        &config,
        format!(
            "{}\n[updates]\nurl = \"{url}\"\ncheck_daily = {daily}\n",
            include_str!("../../../../examples/simulator.toml")
        ),
    )
    .unwrap();
    let mut c = Checker::new(build, config);
    c.timeouts = Timeouts {
        connect: Duration::from_secs(5),
        response: Duration::from_secs(5),
        idle: Duration::from_secs(5),
        body: Duration::from_secs(5),
    };
    c
}

/// A tiny temporary directory, removed on drop.
mod tempdir {
    pub struct Dir(std::path::PathBuf);
    impl Dir {
        pub fn new(name: &str) -> Self {
            let p = std::env::temp_dir().join(format!(
                "fsp-about-{name}-{}-{:?}",
                std::process::id(),
                std::thread::current().id()
            ));
            let _ = std::fs::remove_dir_all(&p);
            std::fs::create_dir_all(&p).unwrap();
            Self(p)
        }
        pub fn path(&self) -> &std::path::Path {
            &self.0
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
}

fn release(tag: &str) -> String {
    format!(
        r#"{{"tag_name":"{tag}","html_url":"https://github.com/gx1400/FerroSpot/releases/tag/{tag}","published_at":"2026-12-20T10:00:00Z","body":"notes"}}"#
    )
}

fn branch_head(sha: &str) -> String {
    format!(r#"{{"name":"main","commit":{{"sha":"{sha}"}}}}"#)
}

/// Answers `/releases/latest` and `/branches/main` from the given bodies;
/// `None` is a 404.
async fn github(release: Option<String>, head: Option<String>) -> Server {
    Server::start(move |_, req| {
        let body = if req.starts_with("get /api/releases/latest ") {
            release.clone()
        } else if req.starts_with("get /api/branches/main ") {
            head.clone()
        } else {
            None
        };
        body.map_or_else(|| status(404, ""), |b| ok(&b, "\"x\""))
    })
    .await
}

#[test]
fn build_facts_come_from_the_image_and_bad_values_are_left_out() {
    let b = build(&[
        ("FSP_BUILD_COMMIT", "0123ABC"),
        ("FSP_BUILD_REF", "v1.2.0"),
        ("FSP_BUILD_DATE", "2026-12-19T18:00:00Z"),
        ("FSP_BUILD_MMDVMHOST", SHA),
        ("FSP_BUILD_DMRGATEWAY", "not a sha"),
        ("FSP_BUILD_YSFCLIENTS", "unknown"),
        ("FSP_BUILD_DSTARGATEWAY", SHA),
    ]);
    assert_eq!(
        b.version,
        format!("{}-dev+unknown", env!("CARGO_PKG_VERSION"))
    );
    assert_eq!(b.channel, Channel::Dev);
    assert_eq!(b.commit.as_deref(), Some("0123abc"));
    assert_eq!(b.git_ref.as_deref(), Some("v1.2.0"));
    assert_eq!(b.image_tag.as_deref(), Some("1.2.0"));
    assert_eq!(b.built.as_deref(), Some("2026-12-19T18:00:00Z"));
    assert_eq!(b.arch, platform(std::env::consts::ARCH));
    let platforms = ["x86_64", "aarch64", "arm", "riscv64"].map(platform);
    assert_eq!(platforms, ["amd64", "arm64", "armv7", "riscv64"]);
    let commits: Vec<_> = b.upstream.iter().map(|u| u.commit.as_deref()).collect();
    assert_eq!(commits, [Some(SHA), None, None, None, Some(SHA), None]);
    assert_eq!(b.upstream[0].name, "MMDVM-Host");
    assert_eq!(b.upstream[4].name, "DStarGateway");
    // A release build has no branch to follow.
    assert_eq!(b.branch(), None);

    let none = build(&[
        ("FSP_BUILD_REF", "unknown"),
        ("FSP_BUILD_DATE", "unknown"),
        ("FSP_BUILD_COMMIT", "abc"),
    ]);
    assert_eq!((none.git_ref, none.built, none.commit), (None, None, None));
    assert_eq!(build(&[("FSP_BUILD_REF", "a b")]).git_ref, None);
    assert_eq!(build(&[("FSP_BUILD_DATE", "<script>")]).built, None);

    let main = main_build();
    assert_eq!(main.image_tag.as_deref(), Some("main"));
    assert_eq!(main.branch(), Some(("main", SHA)));
    // Pull-request builds publish no image and follow no branch.
    let pr = build(&[("FSP_BUILD_REF", "123/merge"), ("FSP_BUILD_COMMIT", SHA)]);
    assert_eq!((pr.image_tag.as_deref(), pr.branch()), (None, None));
    // Without a commit there is nothing to compare.
    assert_eq!(build(&[("FSP_BUILD_REF", "main")]).branch(), None);
    // The real environment of a test run: no `FSP_BUILD_*`.
    let local = format!("{}-dev+unknown", env!("CARGO_PKG_VERSION"));
    assert_eq!(Build::from_env().version, local);
    assert_eq!(current().version, local);
}

#[test]
fn the_version_comes_from_the_build_and_names_its_channel() {
    let v = env!("CARGO_PKG_VERSION");
    let with = |s: &str| build(&[("FSP_BUILD_VERSION", s)]);
    // A release, a candidate and a main build, as upstream-refs.sh makes them.
    let release = with(v);
    assert_eq!(
        (release.version.as_str(), release.channel),
        (v, Channel::Release)
    );
    let rc = with(&format!("{v}-rc.2"));
    assert_eq!(rc.version, format!("{v}-rc.2"));
    assert_eq!(rc.channel, Channel::Rc);
    let dev = with(&format!(" {v}-dev.42+gfbe8c29\n"));
    assert_eq!(dev.version, format!("{v}-dev.42+gfbe8c29"));
    assert_eq!(dev.channel, Channel::Dev);
    // Build metadata alone doesn't make a pre-release.
    assert_eq!(with(&format!("{v}+gfbe8c29")).channel, Channel::Release);
    // Anything else is the crate version as an unnamed development build: a
    // different version, not SemVer, strange characters, too long, unset.
    let local = format!("{v}-dev+unknown");
    for bad in [
        "99.0.0".to_owned(),
        "unknown".to_owned(),
        format!("v{v}"),
        format!("{v}-dev.1 x"),
        format!("{v}-dev.1\nX=1"),
        format!("{v}-{}", "a".repeat(64)),
    ] {
        let b = with(&bad);
        assert_eq!(b.version, local, "{bad:?}");
        assert_eq!(b.channel, Channel::Dev, "{bad:?}");
    }
    assert_eq!(build(&[]).version, local);
    assert_eq!(
        serde_json::to_value(Channel::Release).unwrap(),
        json!("release")
    );
}

/// One version source (#420): the web package says the workspace version.
#[test]
fn the_web_package_carries_the_workspace_version() {
    let web = concat!(env!("CARGO_MANIFEST_DIR"), "/../../web");
    let read = |f: &str| -> Value {
        serde_json::from_str(&std::fs::read_to_string(format!("{web}/{f}")).unwrap()).unwrap()
    };
    let lock = read("package-lock.json");
    for (file, v) in [
        ("package.json", &read("package.json")["version"]),
        ("package-lock.json", &lock["version"]),
        (
            "package-lock.json packages[\"\"]",
            &lock["packages"][""]["version"],
        ),
    ] {
        assert_eq!(
            v,
            env!("CARGO_PKG_VERSION"),
            "web/{file} must carry the version of the workspace Cargo.toml"
        );
    }
}

#[test]
fn versions_compare_by_number_and_a_release_beats_its_prerelease() {
    assert!(is_newer("v0.2.0", "0.1.0"));
    assert!(is_newer("v0.1.10", "0.1.9"));
    assert!(is_newer("1.0.0", "1.0.0-rc.1"));
    assert!(!is_newer("v0.1.0", "0.1.0"));
    assert!(!is_newer("v0.1.0", "0.2.0"));
    assert!(!is_newer("1.0.0-rc.1", "1.0.0"));
    assert!(!is_newer("1.0.0+build.5", "1.0.0"));
    // Development builds (decision 86): one from before the release is
    // older, one from after it (before the version bump on main) is newer.
    assert!(is_newer("v0.1.0", "0.1.0-dev.42+gfbe8c29"));
    assert!(!is_newer("v0.1.0", "0.1.1-dev.3+gfbe8c29"));
    assert!(!is_newer("nightly", "0.1.0"));
    assert!(!is_newer("v1.2", "0.1.0"));
    assert!(!is_newer("v1.2.3.4", "0.1.0"));
    assert_eq!(image_tag("v1.2.3-rc.1").as_deref(), Some("1.2.3-rc.1"));
    assert_eq!(image_tag("vnext").as_deref(), Some("vnext"));
}

#[test]
fn links_from_the_answer_must_be_web_links() {
    assert_eq!(link(&json!("javascript:alert(1)")), None);
    assert_eq!(link(&json!("https://x/a b")), None);
    assert_eq!(link(&json!(format!("https://x/{}", "a".repeat(600)))), None);
    assert_eq!(link(&json!(5)), None);
    assert_eq!(link(&json!("http://x/y")).as_deref(), Some("http://x/y"));
    assert_eq!(text(&json!("a\u{7}b"), 10), None);
    assert_eq!(text(&json!("  "), 10), None);
    assert_eq!(
        web_base("https://api.github.com/repos/gx1400/FerroSpot/").as_deref(),
        Some("https://github.com/gx1400/FerroSpot")
    );
    assert_eq!(web_base("https://api.github.com/repos/gx1400"), None);
    assert_eq!(web_base("http://127.0.0.1:1/api"), None);
}

#[tokio::test]
async fn a_newer_release_is_an_update_with_its_notes() {
    let server = github(Some(release("v99.0.0")), None).await;
    let dir = tempdir::Dir::new("release");
    let b = build(&[("FSP_BUILD_REF", "v0.0.1"), ("FSP_BUILD_COMMIT", SHA)]);
    let c = checker(&dir, b, &server.url("/api/"), false);
    let check = c.check(false).await;
    assert_eq!(check.status, Status::UpdateAvailable, "{check:?}");
    let r = check.release.unwrap();
    assert_eq!(r.tag, "v99.0.0");
    assert!(r.newer);
    assert_eq!(
        r.url.as_deref(),
        Some("https://github.com/gx1400/FerroSpot/releases/tag/v99.0.0")
    );
    assert_eq!(r.published.as_deref(), Some("2026-12-20T10:00:00Z"));
    assert_eq!(check.branch, None);
    assert!(!check.automatic);
    // One request: a release build doesn't ask for a branch.
    assert_eq!(server.count(), 1);
    let head = server.request(0);
    assert!(
        head.starts_with("get /api/releases/latest http/1.1\r\n"),
        "{head}"
    );
    assert!(
        head.contains(&format!(
            "user-agent: ferrospot/{}-dev+unknown (+https://github.com/gx1400/ferrospot)\r\n",
            env!("CARGO_PKG_VERSION")
        )),
        "{head}"
    );
    assert!(
        head.contains("accept: application/vnd.github+json\r\n"),
        "{head}"
    );
    // Nothing about the station: no callsign, no cookie.
    assert!(
        !head.contains("n0call") && !head.contains("cookie"),
        "{head}"
    );
}

#[tokio::test]
async fn a_main_build_follows_the_branch_and_links_the_changes() {
    let server = github(None, Some(branch_head(NEWER))).await;
    let dir = tempdir::Dir::new("branch");
    let c = checker(&dir, main_build(), &server.url("/api"), false);
    let check = c.check(false).await;
    assert_eq!(check.status, Status::UpdateAvailable, "{check:?}");
    assert_eq!(check.release, None, "no release yet: a 404 is not an error");
    let b = check.branch.unwrap();
    assert_eq!(
        (b.name.as_str(), b.commit.as_str(), b.newer),
        ("main", NEWER, true)
    );
    // Only a GitHub API URL has a known web page.
    assert_eq!(b.url, None);
    assert_eq!(server.count(), 2);

    let up_to_date = branch(
        &json!({"commit": {"sha": SHA}}),
        "main",
        "0123456",
        Some("https://github.com/o/r"),
    )
    .unwrap();
    assert!(!up_to_date.newer);
    assert_eq!(
        up_to_date.url.as_deref(),
        Some(format!("https://github.com/o/r/commit/{SHA}").as_str())
    );
    let changes = branch(
        &json!({"commit": {"sha": NEWER}}),
        "main",
        SHA,
        Some("https://github.com/o/r"),
    )
    .unwrap();
    assert_eq!(
        changes.url.as_deref(),
        Some(format!("https://github.com/o/r/compare/{SHA}...{NEWER}").as_str())
    );
    assert_eq!(branch(&json!({"commit": {}}), "main", SHA, None), None);
}

#[tokio::test]
async fn up_to_date_and_answers_are_reused_for_a_minute() {
    let server = github(Some(release("v0.0.1")), Some(branch_head(SHA))).await;
    let dir = tempdir::Dir::new("current");
    let c = checker(&dir, main_build(), &server.url("/api"), false);
    let first = c.check(false).await;
    assert_eq!(first.status, Status::UpToDate, "{first:?}");
    assert!(!first.release.as_ref().unwrap().newer);
    assert!(!first.branch.as_ref().unwrap().newer);
    assert_eq!(server.count(), 2);
    // Asked again at once: the same answer, no new request.
    assert_eq!(c.check(false).await, first);
    assert_eq!(server.count(), 2);
    assert_eq!(c.last(), Some(first));
}

#[tokio::test]
async fn failures_are_reported_and_not_reused() {
    for (reply, why) in [
        (status(500, ""), "HTTP 500"),
        (status(403, ""), "HTTP 403"),
        (status(304, ""), "HTTP 304"),
        (ok("<html>", "\"x\""), "not JSON"),
    ] {
        let server = Server::always(reply).await;
        let dir = tempdir::Dir::new("fail");
        let c = checker(&dir, main_build(), &server.url("/api"), false);
        let check = c.check(false).await;
        assert_eq!(check.status, Status::Error, "{why}");
        assert!(check.error.as_deref().unwrap().contains(why), "{check:?}");
        // An error is asked again at the next press.
        c.check(false).await;
        assert_eq!(server.count(), 2, "{why}");
    }
    // A URL that can't be fetched, and a refused connection.
    let dir = tempdir::Dir::new("badurl");
    let mut c = checker(&dir, main_build(), "https://127.0.0.1:1/api", false);
    let check = c.check(false).await;
    assert_eq!(check.status, Status::Error);
    c.config = dir.path().join("missing.toml");
    // No config: the defaults (GitHub), so only the settings are checked here.
    assert_eq!(c.settings(), Updates::default());
    let check = c.get_json("ftp://x/y").await.unwrap_err();
    assert!(check.contains("the URL"), "{check}");
    // A release without a tag is no release.
    assert_eq!(c.release(&json!({"html_url": "https://x"})), None);
}

#[tokio::test]
async fn the_daily_check_runs_only_when_switched_on() {
    let server = github(Some(release("v0.0.1")), Some(branch_head(SHA))).await;
    let off = tempdir::Dir::new("daily-off");
    let c = Arc::new(checker(&off, main_build(), &server.url("/api"), false));
    let task = tokio::spawn(Arc::clone(&c).run_daily(Duration::from_millis(20)));
    tokio::time::sleep(Duration::from_millis(150)).await;
    task.abort();
    assert_eq!(server.count(), 0, "off by default: no request");

    let on = tempdir::Dir::new("daily-on");
    let c = Arc::new(checker(&on, main_build(), &server.url("/api"), true));
    let task = tokio::spawn(Arc::clone(&c).run_daily(Duration::from_millis(20)));
    for _ in 0..200 {
        if c.last().is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    tokio::time::sleep(Duration::from_millis(100)).await;
    task.abort();
    let last = c.last().expect("checked");
    assert!(last.automatic);
    // Once a day, not once a tick.
    assert_eq!(server.count(), 2);
}

async fn call(app: &Router, method: &str, path: &str) -> (StatusCode, Value) {
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(path)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

#[tokio::test]
async fn the_endpoints_show_the_build_run_the_check_and_serve_the_notices() {
    let server = github(Some(release("v99.1.0")), Some(branch_head(SHA))).await;
    let dir = tempdir::Dir::new("http");
    let mut c = checker(&dir, main_build(), &server.url("/api"), true);
    c.notices = dir.path().join("rust.json");
    let app: Router = routes(Arc::new(c));

    let (code, about) = call(&app, "GET", PATH).await;
    assert_eq!(code, StatusCode::OK);
    // The version, its commit and channel, at the top for scripts (#420).
    let local = format!("{}-dev+unknown", env!("CARGO_PKG_VERSION"));
    assert_eq!(about["version"], local.as_str());
    assert_eq!(about["revision"], SHA);
    assert_eq!(about["channel"], "dev");
    assert_eq!(about["build"]["version"], local.as_str());
    assert_eq!(about["build"]["channel"], "dev");
    assert_eq!(about["build"]["commit"], SHA);
    assert_eq!(about["build"]["ref"], "main");
    assert_eq!(about["build"]["image_tag"], "main");
    assert_eq!(about["build"]["upstream"][2]["name"], "YSFGateway");
    assert_eq!(about["updates"]["check_daily"], true);
    assert_eq!(about["updates"]["last"], Value::Null);

    let (code, check) = call(&app, "POST", CHECK_PATH).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(check["status"], "update_available");
    assert_eq!(check["release"]["tag"], "v99.1.0");
    assert_eq!(check["branch"]["newer"], false);
    let (_, about) = call(&app, "GET", PATH).await;
    assert_eq!(about["updates"]["last"]["release"]["tag"], "v99.1.0");

    let (code, body) = call(&app, "GET", NOTICES_PATH).await;
    assert_eq!(code, StatusCode::NOT_FOUND);
    assert!(body["error"].as_str().unwrap().contains("image build"));
    std::fs::write(dir.path().join("rust.json"), r#"{"licenses":[]}"#).unwrap();
    let (code, body) = call(&app, "GET", NOTICES_PATH).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(body, json!({"licenses": []}));
}

#[test]
fn a_body_is_collected_whole() {
    let mut c = Collect::default();
    c.push(b"ab").unwrap();
    c.push(b"c").unwrap();
    assert_eq!(c.finish().unwrap(), b"abc");
}
