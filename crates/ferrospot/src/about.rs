//! The About page (#259, decision 49): what this build is, whether a newer
//! one exists, and the Rust crates' licence notices.
//!
//! - [`Build`]: FerroSpot's version, commit, ref and build time, the pinned
//!   upstream commits and the CPU architecture. The image sets them as
//!   `FSP_BUILD_*` variables (Dockerfile, `scripts/upstream-refs.sh`); a
//!   value that is missing or doesn't look right is left out.
//! - The version (#420): `FSP_BUILD_VERSION`, which CI derives with
//!   `git describe` (`0.1.0` from tag `v0.1.0`, `0.1.0-rc.1` from a release
//!   candidate's, `0.1.0-dev.42+gfbe8c29` on `main`). A build without it
//!   (`cargo run`) reports the crate version as `0.1.0-dev+unknown`. Its
//!   channel (`dev`, `rc`, `release`) follows from it. [`current`] is the one
//!   every endpoint reports: about, health, the stream and the metrics.
//! - [`Checker`]: the update check. It asks the upstream directly (AGENTS.md:
//!   no vendor proxy), at `[updates] url` on the GitHub API: the latest
//!   release, and for a build of a branch such as `main` that branch's newest
//!   commit. It runs when someone asks (`POST /api/v1/about/check-update`)
//!   and, with `[updates] check_daily` (off by default), once a day. The
//!   request carries a `User-Agent` naming FerroSpot and its version and
//!   nothing else about the station. The answer is kept in memory only.
//! - `GET /third-party/rust.json`: the crate notices cargo-about wrote during
//!   the image build (`about.toml`), served from disk like a static file.

use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use axum::Router;
use axum::extract::State;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, body::Bytes};
use ferrospot_config::model::Updates;
use ferrospot_config::source_url::HttpUrl;
use serde::Serialize;
use serde_json::{Value, json};

use crate::auth::Principal;
use crate::auth::policy::RouterExt as _;
use crate::dmrid::fetch::{self, Consumer, FetchError, Outcome, Timeouts};

/// Build facts and the update settings.
pub const PATH: &str = "/api/v1/about";
/// Run the update check now.
pub const CHECK_PATH: &str = "/api/v1/about/check-update";
/// The Rust crates' notices, as cargo-about's JSON.
pub const NOTICES_PATH: &str = "/third-party/rust.json";
/// Where the image build puts them (Dockerfile, stage `notices`).
pub const NOTICES_FILE: &str = "/usr/share/ferrospot/third-party/rust.json";

/// The pinned upstream programs: name, repository, build variable.
const UPSTREAMS: &[(&str, &str, &str)] = &[
    (
        "MMDVM-Host",
        "https://github.com/g4klx/MMDVMHost",
        "FSP_BUILD_MMDVMHOST",
    ),
    (
        "DMRGateway",
        "https://github.com/g4klx/DMRGateway",
        "FSP_BUILD_DMRGATEWAY",
    ),
    (
        "YSFGateway",
        "https://github.com/g4klx/YSFClients",
        "FSP_BUILD_YSFCLIENTS",
    ),
    (
        "MMDVM-Display",
        "https://github.com/g4klx/MMDVM-Display",
        "FSP_BUILD_MMDVM_DISPLAY",
    ),
    (
        "DStarGateway",
        "https://github.com/F4FXL/DStarGateway",
        "FSP_BUILD_DSTARGATEWAY",
    ),
    (
        "m17-gateway",
        "https://github.com/jancona/m17",
        "FSP_BUILD_M17",
    ),
];

/// One pinned upstream program.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Upstream {
    pub name: &'static str,
    pub repo: &'static str,
    /// The submodule commit it was built from, when the build said.
    pub commit: Option<String>,
}

/// What kind of build this is, from its version (decision 86).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Channel {
    /// A development build (`0.1.0-dev.42+gfbe8c29`) or one that didn't
    /// say (`0.1.0-dev+unknown`).
    Dev,
    /// A release candidate (`0.1.0-rc.1`).
    Rc,
    /// A release (`0.1.0`).
    Release,
}

/// What this build is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Build {
    /// The version (semantic versioning): `0.1.0`, `0.1.0-rc.1` or
    /// `0.1.0-dev.42+gfbe8c29`.
    pub version: String,
    pub channel: Channel,
    /// FerroSpot's git commit.
    pub commit: Option<String>,
    /// The branch or tag it was built from (`main`, `v0.2.0`).
    #[serde(rename = "ref")]
    pub git_ref: Option<String>,
    /// When the image was built (RFC 3339, UTC).
    pub built: Option<String>,
    /// The image tag CI publishes for that ref (`main`, `0.2.0`).
    pub image_tag: Option<String>,
    /// The image platform: `amd64`, `arm64` or `armv7`.
    pub arch: &'static str,
    pub upstream: Vec<Upstream>,
}

/// A commit id: 7 to 40 hex digits, lower-cased.
fn commit_id(s: &str) -> Option<String> {
    let s = s.trim();
    ((7..=40).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| s.to_ascii_lowercase())
}

/// A branch or tag name as CI passes it: letters, digits and `._/-`.
fn ref_name(s: &str) -> Option<String> {
    let s = s.trim();
    ((1..=100).contains(&s.len())
        && s != "unknown"
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._/-".contains(&b)))
    .then(|| s.to_owned())
}

/// A timestamp: digits, letters and `:+-.`, at most 40 characters.
fn timestamp(s: &str) -> Option<String> {
    let s = s.trim();
    ((1..=40).contains(&s.len())
        && s != "unknown"
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b":+-.".contains(&b)))
    .then(|| s.to_owned())
}

/// `v1.2.3` as numbers; the flag is set for a pre-release (`1.2.3-rc.1`).
fn version(s: &str) -> Option<(u64, u64, u64, bool)> {
    let s = s.trim().strip_prefix('v').unwrap_or(s.trim());
    let (core, pre) = match s.split_once(['-', '+']) {
        Some((core, rest)) => (core, s[core.len()..].starts_with('-') && !rest.is_empty()),
        None => (s, false),
    };
    let mut parts = core.split('.').map(|p| p.parse::<u64>().ok());
    let (major, minor, patch) = (parts.next()??, parts.next()??, parts.next()??);
    parts.next().is_none().then_some((major, minor, patch, pre))
}

/// Whether release `latest` is newer than version `current`.
fn is_newer(latest: &str, current: &str) -> bool {
    match (version(latest), version(current)) {
        (Some((major, minor, patch, pre)), Some((cur_major, cur_minor, cur_patch, cur_pre))) => {
            let (new, old) = ((major, minor, patch), (cur_major, cur_minor, cur_patch));
            new > old || (new == old && cur_pre && !pre)
        }
        _ => false,
    }
}

/// The version CI passed in (`FSP_BUILD_VERSION`), if it is a semantic
/// version of this crate's version; otherwise the crate version as an
/// unnamed development build, `0.1.0-dev+unknown`, so it never claims to be
/// a release.
fn build_version(s: Option<&str>) -> String {
    let crate_version = env!("CARGO_PKG_VERSION");
    s.map(str::trim)
        .filter(|s| {
            s.len() <= 64
                && s.starts_with(|c: char| c.is_ascii_digit())
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".+-".contains(&b))
                && version(s).map(|(major, minor, patch, _)| (major, minor, patch))
                    == version(crate_version).map(|(major, minor, patch, _)| (major, minor, patch))
        })
        .map_or_else(|| format!("{crate_version}-dev+unknown"), str::to_owned)
}

/// The channel of a version: a pre-release `rc.N` is a candidate, any other
/// pre-release a development build.
fn channel(version: &str) -> Channel {
    let without_build = version.split_once('+').map_or(version, |(v, _)| v);
    match without_build.split_once('-') {
        None => Channel::Release,
        Some((_, pre)) if pre.starts_with("rc.") => Channel::Rc,
        Some(_) => Channel::Dev,
    }
}

/// This process's build, read from the environment once: the version and
/// commit that every endpoint reports.
pub fn current() -> &'static Build {
    static CURRENT: OnceLock<Build> = OnceLock::new();
    CURRENT.get_or_init(Build::from_env)
}

/// The image tag CI's metadata step gives a ref: the version of a `v` tag,
/// the branch name otherwise. Pull-request refs (`123/merge`) publish none.
fn image_tag(git_ref: &str) -> Option<String> {
    if let Some(v) = git_ref.strip_prefix('v')
        && version(v).is_some()
    {
        return Some(v.to_owned());
    }
    (!git_ref.contains('/')).then(|| git_ref.to_owned())
}

/// The image platform name of a Rust CPU architecture: the one this binary
/// was built for, in [`Build::from_lookup`].
fn platform(arch: &'static str) -> &'static str {
    match arch {
        "x86_64" => "amd64",
        "aarch64" => "arm64",
        "arm" => "armv7",
        other => other,
    }
}

impl Build {
    /// From the `FSP_BUILD_*` variables.
    pub fn from_env() -> Self {
        Self::from_lookup(|k| std::env::var(k).ok())
    }

    pub fn from_lookup(get: impl Fn(&str) -> Option<String>) -> Self {
        let git_ref = get("FSP_BUILD_REF").as_deref().and_then(ref_name);
        let version = build_version(get("FSP_BUILD_VERSION").as_deref());
        Self {
            channel: channel(&version),
            version,
            commit: get("FSP_BUILD_COMMIT").as_deref().and_then(commit_id),
            image_tag: git_ref.as_deref().and_then(image_tag),
            git_ref,
            built: get("FSP_BUILD_DATE").as_deref().and_then(timestamp),
            arch: platform(std::env::consts::ARCH),
            upstream: UPSTREAMS
                .iter()
                .map(|(name, repo, var)| Upstream {
                    name,
                    repo,
                    commit: get(var).as_deref().and_then(commit_id),
                })
                .collect(),
        }
    }

    /// The branch whose newest commit the check compares with: the ref, when
    /// it is a plain branch name and the commit is known. Release builds
    /// (`v` tags) and pull-request builds have none.
    fn branch(&self) -> Option<(&str, &str)> {
        let r = self.git_ref.as_deref()?;
        let commit = self.commit.as_deref()?;
        let tag = r.strip_prefix('v').is_some_and(|v| version(v).is_some());
        (!tag && !r.contains('/')).then_some((r, commit))
    }
}

/// Whether the check found something newer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    UpToDate,
    UpdateAvailable,
    Error,
}

/// The latest release.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Release {
    /// Its tag, such as `v0.2.0`.
    pub tag: String,
    /// Its release notes.
    pub url: Option<String>,
    pub published: Option<String>,
    /// Newer than this build.
    pub newer: bool,
}

/// The newest commit of the branch this build came from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Branch {
    pub name: String,
    pub commit: String,
    /// Not the commit this build came from.
    pub newer: bool,
    /// What changed since this build, on GitHub.
    pub url: Option<String>,
}

/// One update check.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Check {
    /// When it ran (Unix seconds).
    pub checked_at: u64,
    /// Run by the daily schedule rather than asked for.
    pub automatic: bool,
    pub status: Status,
    /// `None`: no release published yet.
    pub release: Option<Release>,
    /// `None`: not a branch build, or the branch is gone.
    pub branch: Option<Branch>,
    /// Why the check failed.
    pub error: Option<String>,
}

/// Largest API answer read (a release with long notes is about 20 KB).
const MAX_ANSWER: u64 = 2 * 1024 * 1024;
/// A link shown in the UI: `http(s)://`, at most this long.
const MAX_LINK: usize = 512;
const DAY: u64 = 86_400;

/// Collects a small body in memory.
#[derive(Debug, Default)]
struct Collect(Vec<u8>);

impl Consumer for Collect {
    type Output = Vec<u8>;
    type Error = String;

    fn push(&mut self, chunk: &[u8]) -> Result<(), String> {
        self.0.extend_from_slice(chunk);
        Ok(())
    }

    fn finish(self) -> Result<Vec<u8>, String> {
        Ok(self.0)
    }
}

/// A link from an answer, if it is one the UI may show.
fn link(v: &Value) -> Option<String> {
    let s = v.as_str()?;
    ((s.starts_with("https://") || s.starts_with("http://"))
        && s.len() <= MAX_LINK
        && !s.chars().any(|c| c.is_whitespace() || c.is_control()))
    .then(|| s.to_owned())
}

/// Text from an answer, at most `max` characters and without control characters.
fn text(v: &Value, max: usize) -> Option<String> {
    let s = v.as_str()?.trim();
    (!s.is_empty() && s.chars().count() <= max && !s.chars().any(char::is_control))
        .then(|| s.to_owned())
}

/// `https://github.com/<owner>/<repo>` for a GitHub API repository URL.
fn web_base(api: &str) -> Option<String> {
    let rest = api
        .trim_end_matches('/')
        .strip_prefix("https://api.github.com/repos/")?;
    (rest.split('/').count() == 2).then(|| format!("https://github.com/{rest}"))
}

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// The update check and what it last found.
#[derive(Debug)]
pub struct Checker {
    pub build: Build,
    /// The config file, read at each check for `[updates]`.
    config: PathBuf,
    /// cargo-about's notices ([`NOTICES_FILE`]; elsewhere in tests).
    pub notices: PathBuf,
    /// CA bundle; `None` for the system's.
    pub ca_file: Option<PathBuf>,
    pub timeouts: Timeouts,
    /// A check asked for again within this time gets the last answer, so a
    /// busy button doesn't use up GitHub's 60 anonymous requests an hour.
    pub reuse: Duration,
    last: Mutex<Option<Check>>,
    running: tokio::sync::Mutex<()>,
}

impl Checker {
    pub fn new(build: Build, config: PathBuf) -> Self {
        Self {
            build,
            config,
            notices: PathBuf::from(NOTICES_FILE),
            ca_file: None,
            timeouts: Timeouts {
                connect: Duration::from_secs(10),
                response: Duration::from_secs(20),
                idle: Duration::from_secs(20),
                body: Duration::from_secs(30),
            },
            reuse: Duration::from_secs(60),
            last: Mutex::new(None),
            running: tokio::sync::Mutex::new(()),
        }
    }

    /// `[updates]` of the config on disk; the defaults without a valid one.
    pub fn settings(&self) -> Updates {
        std::fs::read_to_string(&self.config)
            .ok()
            .and_then(|text| ferrospot_config::load_toml(&text).ok())
            .map_or_else(Updates::default, |c| c.updates)
    }

    /// The last check's answer.
    pub fn last(&self) -> Option<Check> {
        self.last
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    /// Check now, or hand back an answer younger than [`Self::reuse`].
    /// Concurrent calls share one request.
    pub async fn check(&self, automatic: bool) -> Check {
        let _one_at_a_time = self.running.lock().await;
        let now = unix_now();
        if let Some(last) = self.last()
            && last.status != Status::Error
            && now.saturating_sub(last.checked_at) < self.reuse.as_secs()
        {
            return last;
        }
        let url = self.settings().url;
        let check = self.ask(&url, automatic).await;
        *self
            .last
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(check.clone());
        let msg = match (&check.status, &check.error) {
            (Status::Error, Some(e)) => format!("update check against {url} failed: {e}"),
            (status, _) => format!("update check against {url}: {status:?}"),
        };
        tracing::info!("{msg}");
        check
    }

    fn user_agent(&self) -> String {
        format!(
            "FerroSpot/{} (+https://github.com/gx1400/FerroSpot)",
            self.build.version
        )
    }

    /// GET `url` and parse the JSON answer; `Ok(None)` for a 404.
    async fn get_json(&self, url: &str) -> Result<Option<Value>, String> {
        let url = HttpUrl::parse(url).map_err(|e| format!("the URL {e}"))?;
        let request = fetch::Request {
            url,
            user_agent: self.user_agent(),
            accept: "application/vnd.github+json",
            etag: None,
            last_modified: None,
            ca_file: self.ca_file.clone(),
            timeouts: self.timeouts,
            max_body: MAX_ANSWER,
            addresses: fetch::AddressPolicy::Any,
        };
        match fetch::fetch(&request, || Ok(Collect::default())).await {
            Ok(Outcome::Fetched(f)) => serde_json::from_slice(&f.value)
                .map(Some)
                .map_err(|_| "the answer is not JSON".to_owned()),
            Ok(Outcome::NotModified) => Err("unexpected answer HTTP 304".to_owned()),
            Err(FetchError::Status(404)) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    async fn ask(&self, api: &str, automatic: bool) -> Check {
        let mut check = Check {
            checked_at: unix_now(),
            automatic,
            status: Status::UpToDate,
            release: None,
            branch: None,
            error: None,
        };
        let api = api.trim_end_matches('/');
        let found = async {
            check.release = self
                .get_json(&format!("{api}/releases/latest"))
                .await?
                .and_then(|r| self.release(&r));
            if let Some((name, commit)) = self.build.branch() {
                check.branch = self
                    .get_json(&format!("{api}/branches/{name}"))
                    .await?
                    .and_then(|b| branch(&b, name, commit, web_base(api).as_deref()));
            }
            Ok::<_, String>(())
        }
        .await;
        check.status = match found {
            Err(e) => {
                check.error = Some(e);
                Status::Error
            }
            Ok(()) if check.release.as_ref().is_some_and(|r| r.newer) => Status::UpdateAvailable,
            Ok(()) if check.branch.as_ref().is_some_and(|b| b.newer) => Status::UpdateAvailable,
            Ok(()) => Status::UpToDate,
        };
        check
    }

    fn release(&self, r: &Value) -> Option<Release> {
        let tag = text(&r["tag_name"], 100)?;
        Some(Release {
            newer: is_newer(&tag, &self.build.version),
            url: link(&r["html_url"]),
            published: r["published_at"].as_str().and_then(timestamp),
            tag,
        })
    }

    /// Check once a day while `[updates] check_daily` is on: look every
    /// `tick` whether the last answer is a day old. Never returns.
    pub async fn run_daily(self: Arc<Self>, tick: Duration) {
        loop {
            tokio::time::sleep(tick).await;
            if !self.settings().check_daily {
                continue;
            }
            let due = self
                .last()
                .is_none_or(|c| unix_now().saturating_sub(c.checked_at) >= DAY);
            if due {
                self.check(true).await;
            }
        }
    }
}

/// The branch's newest commit from `/branches/<name>`.
fn branch(b: &Value, name: &str, built: &str, web: Option<&str>) -> Option<Branch> {
    let sha = commit_id(b["commit"]["sha"].as_str()?)?;
    let newer = !sha.starts_with(built);
    Some(Branch {
        name: name.to_owned(),
        url: web.map(|w| {
            if newer {
                format!("{w}/compare/{built}...{sha}")
            } else {
                format!("{w}/commit/{sha}")
            }
        }),
        commit: sha,
        newer,
    })
}

/// `/api/v1/about`, `/api/v1/about/check-update` and the crate notices.
pub fn routes<S: Clone + Send + Sync + 'static>(checker: Arc<Checker>) -> Router<S> {
    Router::new()
        .api_route(PATH, get(about))
        .api_route(CHECK_PATH, post(check_update))
        .route(NOTICES_PATH, get(notices))
        .with_state(checker)
}

/// Build facts, the update settings and the last check. An anonymous viewer
/// gets the build facts alone (decision 53): the update settings and the
/// check are for signed-in users. `version`, `revision` and `channel` sit at
/// the top as well, for scripts (#420).
async fn about(
    State(checker): State<Arc<Checker>>,
    principal: Option<axum::Extension<Principal>>,
) -> Json<Value> {
    let b = &checker.build;
    let mut answer = json!({
        "version": b.version,
        "revision": b.commit,
        "channel": b.channel,
        "build": b,
    });
    if crate::auth::viewer::is_viewer(principal.as_ref()) {
        return Json(answer);
    }
    let settings = checker.settings();
    answer["updates"] = json!({
        "check_daily": settings.check_daily,
        "url": settings.url,
        "last": checker.last(),
    });
    Json(answer)
}

async fn check_update(State(checker): State<Arc<Checker>>) -> Json<Check> {
    Json(checker.check(false).await)
}

async fn notices(State(checker): State<Arc<Checker>>) -> Response {
    match tokio::fs::read(&checker.notices).await {
        Ok(bytes) => (
            [(header::CONTENT_TYPE, "application/json")],
            Bytes::from(bytes),
        )
            .into_response(),
        Err(_) => (
            StatusCode::NOT_FOUND,
            Json(
                json!({ "error": "This build has no crate notices: the image build makes them." }),
            ),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests;
