//! `GET /api/v1/system` (#126): what the System page shows besides the live
//! feed, the build facts (`/api/v1/about`) and the waits for idle
//! (`/api/v1/services`). Signed in only (decision 53): it names the update
//! sources, the server's own figures and how each service last ended.
//!
//! - **Services:** run state and how long (as `/api/v1/services`), how each
//!   one last ended, and how many restarts the server has seen.
//! - **Resources:** the server's CPU time, RSS and open files (as `/metrics`),
//!   its uptime, the space left where `/data` lives, and the floor board's
//!   budgets (decision 22, `docs/resource-budgets.toml`).
//! - **Host files:** each list's source, when it was fetched and last
//!   confirmed, its entries, and whether the last download worked.
//!
//! Every read is a few small files and one `statvfs`; nothing is spawned.

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::Json;
use axum::extract::State as AxState;
use axum::http::StatusCode;
use serde::Serialize;

use crate::app::State;
use crate::metrics::{self, HostFile, process};
use crate::supervise::{RunState, Status};

pub const PATH: &str = "/api/v1/system";

/// How often the server looks at the services for restarts.
pub const SAMPLE_INTERVAL: Duration = metrics::SAMPLE_INTERVAL;

const MIB: u64 = 1024 * 1024;

/// The floor board's budgets (decision 22, NFR-1), as in
/// `docs/resource-budgets.toml` (a test keeps them in step).
pub const RSS_BUDGET_BYTES: u64 = 40 * MIB;
pub const CONTAINER_BUDGET_BYTES: u64 = 128 * MIB;
/// Idle CPU on a Pi Zero 2 W: 5 % of one core (the CI runner's 1 % proxy).
pub const IDLE_CPU_PERCENT: f64 = 5.0;

/// How a service's last process ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Exit {
    /// Exit code, when it exited.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<u16>,
    /// Signal number, when it was killed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signal: Option<u16>,
}

impl Exit {
    /// From the wait status s6 keeps; `None` for 0 (no exit seen, or a
    /// clean exit 0, which reads the same).
    #[must_use]
    pub fn from_wstat(wstat: u16) -> Option<Self> {
        if wstat == 0 {
            return None;
        }
        let signal = wstat & 0x7f;
        Some(if signal == 0 {
            Self {
                code: Some((wstat >> 8) & 0xff),
                signal: None,
            }
        } else {
            Self {
                code: None,
                signal: Some(signal),
            }
        })
    }
}

/// One managed service.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Service {
    pub name: &'static str,
    pub state: RunState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub for_secs: Option<u64>,
    /// How its last process ended; absent when none has ended badly.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_exit: Option<Exit>,
    /// Restarts seen since FerroSpot started.
    pub restarts: u64,
    /// How the last restart asked for through
    /// `POST /api/v1/services/{name}/restart` ended (#126); absent before
    /// the first one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_restart: Option<crate::app::restart::Last>,
    /// A back-off's next try, or the reflector m17-gateway waits for (#742).
    #[serde(flatten)]
    pub pause: crate::supervise::Pause,
}

/// Space on the filesystem that holds `/data`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Disk {
    pub free_bytes: u64,
    pub total_bytes: u64,
}

/// The budgets the figures are measured against.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Budgets {
    pub rss_bytes: u64,
    pub container_bytes: u64,
    pub idle_cpu_percent: f64,
}

/// The server's own figures.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Resources {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu_seconds: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rss_bytes: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open_fds: Option<f64>,
    pub uptime_secs: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Disk>,
    pub budgets: Budgets,
}

/// One host file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct HostFileRow {
    /// `dmr_ids`, `talkgroups`, `ysf_hosts` or `fcs_rooms`.
    pub file: &'static str,
    /// Where it is downloaded from; absent for the lists the image ships.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// `download` (kept current by the server) or `image` (comes with
    /// each FerroSpot update).
    pub source: &'static str,
    /// When the copy in use was fetched and last confirmed (Unix seconds);
    /// absent when unknown.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fetched: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checked: Option<u64>,
    /// Entries in the copy in use; absent when there is none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entries: Option<usize>,
    /// Whether the last download since FerroSpot started worked; absent
    /// before the first one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_ok: Option<bool>,
}

/// Body of `GET /api/v1/system`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Report {
    pub services: Vec<Service>,
    /// Restarts waiting for a call to end (#179), as in `/api/v1/services`;
    /// a restart asked for on the System page has job `restart` (#126).
    pub waiting: Vec<crate::apply::idle::Wait>,
    pub resources: Resources,
    pub hostfiles: Vec<HostFileRow>,
}

/// The fields of `dmrids.json` and `talkgroups.json` shown here.
#[derive(Debug, Default, serde::Deserialize)]
struct Meta {
    #[serde(default)]
    url: String,
    #[serde(default)]
    entries: usize,
    #[serde(default)]
    fetched: u64,
    #[serde(default)]
    checked: u64,
}

fn nonzero(n: u64) -> Option<u64> {
    (n != 0).then_some(n)
}

fn downloaded(dir: &Path, meta_file: &str, file: &'static str, kind: HostFile) -> HostFileRow {
    let meta: Option<Meta> = std::fs::read(dir.join(meta_file))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok());
    HostFileRow {
        file,
        url: meta
            .as_ref()
            .map(|m| m.url.clone())
            .filter(|u| !u.is_empty()),
        source: "download",
        fetched: meta.as_ref().and_then(|m| nonzero(m.fetched)),
        checked: meta.as_ref().and_then(|m| nonzero(m.checked)),
        entries: meta.as_ref().map(|m| m.entries),
        last_ok: metrics::global().hostfile_last_ok(kind),
    }
}

fn modified(path: &Path) -> Option<u64> {
    let m = std::fs::metadata(path).ok()?.modified().ok()?;
    m.duration_since(UNIX_EPOCH).ok().map(|d| d.as_secs())
}

fn shipped(file: &'static str, path: &Path, entries: Option<usize>) -> HostFileRow {
    let at = modified(path);
    HostFileRow {
        file,
        url: None,
        source: "image",
        fetched: at,
        checked: None,
        entries,
        last_ok: None,
    }
}

/// Every host file in `hostfiles_dir`, plus the FCS rooms at `fcs_rooms`.
#[must_use]
pub fn hostfiles(hostfiles_dir: &Path, fcs_rooms: &Path) -> Vec<HostFileRow> {
    let ysf = crate::apply::ysf_hosts(hostfiles_dir).map(|h| h.reflectors().len());
    let fcs = std::fs::read_to_string(fcs_rooms)
        .ok()
        .map(|t| ferrospot_config::hosts::parse_fcs_rooms(&t).len());
    vec![
        downloaded(
            hostfiles_dir,
            crate::dmrid::META_FILE,
            "dmr_ids",
            HostFile::DmrIds,
        ),
        downloaded(
            hostfiles_dir,
            crate::talkgroups::META_FILE,
            "talkgroups",
            HostFile::Talkgroups,
        ),
        shipped(
            "ysf_hosts",
            &hostfiles_dir.join(ferrospot_config::hosts::YSF_HOSTS_FILE),
            ysf,
        ),
        shipped("fcs_rooms", fcs_rooms, fcs),
    ]
}

/// Free and total space of the filesystem holding `path`.
#[must_use]
pub fn disk(path: &Path) -> Option<Disk> {
    let st = rustix::fs::statvfs(path).ok()?;
    Some(Disk {
        free_bytes: st.f_bavail.saturating_mul(st.f_frsize),
        total_bytes: st.f_blocks.saturating_mul(st.f_frsize),
    })
}

/// The services, with how each last ended and its restarts.
#[must_use]
pub fn services(
    scan_dir: Option<&Path>,
    rendered_dir: &Path,
    now_unix: u64,
    statuses: &[(&'static str, Option<Status>)],
) -> Vec<Service> {
    let restarts = metrics::global().restarts();
    crate::supervise::read_all(scan_dir, rendered_dir, now_unix)
        .into_iter()
        .map(|s| {
            let status = statuses
                .iter()
                .find(|(n, _)| *n == s.name)
                .and_then(|(_, st)| *st);
            Service {
                name: s.name,
                state: s.state,
                for_secs: s.for_secs,
                last_exit: status.and_then(|st| Exit::from_wstat(st.wstat)),
                restarts: restarts.get(s.name).copied().unwrap_or_default(),
                last_restart: None,
                pause: s.pause,
            }
        })
        .collect()
}

/// Where `/data` lives: the host files' directory, or its parent while
/// that doesn't exist yet.
fn data_dir(hostfiles_dir: &Path) -> &Path {
    if hostfiles_dir.is_dir() {
        hostfiles_dir
    } else {
        hostfiles_dir.parent().unwrap_or(hostfiles_dir)
    }
}

/// Build the whole report (blocking: reads files).
#[must_use]
pub fn report(state: &State, now_unix: u64) -> Report {
    let scan_dir = state.services.scan_dir();
    let statuses = metrics::statuses(scan_dir);
    metrics::global().sample_services(&statuses);
    let p = process::read(Path::new("/proc/self"));
    let paths = &state.paths;
    let mut services = services(scan_dir, &paths.rendered_dir, now_unix, &statuses);
    for s in &mut services {
        s.last_restart = state.restarts.last(s.name);
    }
    Report {
        services,
        waiting: state.feed.waits().list(),
        resources: Resources {
            cpu_seconds: p.cpu_seconds,
            rss_bytes: p.rss_bytes,
            open_fds: p.open_fds,
            uptime_secs: metrics::uptime_secs(),
            data: disk(data_dir(&paths.hostfiles_dir)),
            budgets: Budgets {
                rss_bytes: RSS_BUDGET_BYTES,
                container_bytes: CONTAINER_BUDGET_BYTES,
                idle_cpu_percent: IDLE_CPU_PERCENT,
            },
        },
        hostfiles: hostfiles(&paths.hostfiles_dir, &paths.fcs_rooms),
    }
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// One report at a time: requests queue instead of filling the blocking
/// pool.
static READS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

/// `GET /api/v1/system`.
pub async fn get(AxState(state): AxState<Arc<State>>) -> Result<Json<Report>, StatusCode> {
    // The semaphore is never closed, so this always gets a permit.
    let _permit = READS.acquire().await.ok();
    let st = Arc::clone(&state);
    let report = tokio::task::spawn_blocking(move || report(&st, unix_now())).await;
    report
        .map(Json)
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR) // coverage: ignore only a panic in a file read fails
}

/// Look at the services every `every` for as long as the server runs, so
/// the restart counts are there whether or not anyone scrapes `/metrics`.
/// Four `stat`s and 35-byte reads each time.
pub async fn sample(services: Arc<dyn crate::apply::Services>, every: Duration) {
    let scan_dir = services.scan_dir().map(Path::to_path_buf);
    loop {
        let scan_dir = scan_dir.clone();
        let now = tokio::task::spawn_blocking(move || metrics::statuses(scan_dir.as_deref()))
            .await
            .unwrap_or_default();
        metrics::global().sample_services(&now);
        tokio::time::sleep(every).await;
    }
}

#[cfg(test)]
mod tests;
