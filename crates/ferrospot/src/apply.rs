//! Apply a config: validate, render every INI, write only what changed, and
//! restart only the services whose files changed (FR-7).
//!
//! Nothing is written unless the whole config validates and renders. Files
//! are written atomically (temp file + rename) with mode 0600, because the
//! rendered INI files and the config hold network and broker passwords. The
//! rendered files live in memory, never in `/data` (decision 16).

use std::borrow::Cow;
use std::collections::hash_map::RandomState;
use std::collections::{BTreeMap, BTreeSet};
use std::hash::BuildHasher as _;
use std::io::{Read as _, Write as _};
use std::os::unix::fs::{DirBuilderExt as _, OpenOptionsExt as _, PermissionsExt as _};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use ferrospot_config::hosts::{self, YsfHosts};
use ferrospot_config::render::{self, Runtime};
use ferrospot_config::{Config, LoadError, ValidationError};
use serde::Serialize;

mod impact;
pub mod preview;

/// Default path to `s6-svc` inside s6-overlay containers.
const DEFAULT_S6_SVC: &str = "/command/s6-svc";
/// Maximum time to wait for `s6-svc -r` before killing the subprocess.
const S6_SVC_TIMEOUT: Duration = Duration::from_secs(10);
/// The same limit for the reconcile at startup. The API isn't listening yet,
/// so even if every restart hangs the total must stay well under the 30 s
/// that the smoke test waits for the health endpoint.
pub const S6_SVC_STARTUP_TIMEOUT: Duration = Duration::from_secs(3);
/// Poll interval while waiting for `s6-svc` to exit.
const S6_SVC_POLL: Duration = Duration::from_millis(25);
/// Maximum stderr bytes captured from a failing `s6-svc` invocation.
const S6_SVC_STDERR_LIMIT: u64 = 4096;

/// Monotonic per-process counter used to build unique temp filenames.
static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Files this module manages in the rendered directory, and the s6 service
/// that reads each one. Listed in restart order: the broker first.
pub(crate) const MANAGED: &[(&str, &str)] = &[
    ("mqtt-mode", "mosquitto"),
    ("MMDVM-Host.ini", "mmdvm-host"),
    ("DMRGateway.ini", "dmrgateway"),
    ("YSFGateway.ini", "ysfgateway"),
];

/// Where versions before decision 16 kept the rendered files, on disk.
pub const LEGACY_RENDERED_DIR: &str = "/data/rendered";

/// Where config and rendered files live, and how to reach the broker.
#[derive(Debug, Clone)]
pub struct Paths {
    pub config: PathBuf,
    pub rendered_dir: PathBuf,
    /// Password file of the internal broker account (written by the
    /// mosquitto service on first start).
    pub mqtt_internal_pass: PathBuf,
    /// Embedded broker port (`FSP_MQTT_PORT`).
    pub embedded_mqtt_port: u16,
    /// Refuse to render unless `rendered_dir` is in memory (decision 16).
    pub require_memory: bool,
    /// Host files (`YSFHosts.json`) that `ysf.startup` is checked against.
    pub hostfiles_dir: PathBuf,
}

/// Restarts supervised services.
pub trait Services: Send + Sync + std::fmt::Debug {
    fn restart(&self, service: &str) -> Result<(), String>;

    /// The s6 scan directory, to read each service's run state from
    /// (`crate::supervise`). `None` when not supervised by s6: every state
    /// then reads "unknown".
    fn scan_dir(&self) -> Option<&Path> {
        None
    }
}

/// For `--render-only`, which runs before any service has started.
#[derive(Debug, Clone, Copy)]
pub struct NoServices;

impl Services for NoServices {
    fn restart(&self, _service: &str) -> Result<(), String> {
        Ok(())
    }
}

/// s6-overlay: `s6-svc -r -- <scan dir>/<service>`.
#[derive(Debug, Clone)]
pub struct S6 {
    pub scan_dir: PathBuf,
    /// Executable used to signal services (defaults to `/command/s6-svc` when
    /// present, otherwise `s6-svc` on `PATH`).
    pub svc_bin: PathBuf,
    /// Maximum time to wait for `s6-svc` before terminating it.
    pub timeout: Duration,
}

impl S6 {
    #[must_use]
    pub fn new(scan_dir: PathBuf) -> Self {
        let preferred = Path::new(DEFAULT_S6_SVC);
        let svc_bin = if preferred.is_file() {
            preferred.to_path_buf()
        } else {
            PathBuf::from("s6-svc")
        };
        Self {
            scan_dir,
            svc_bin,
            timeout: S6_SVC_TIMEOUT,
        }
    }

    /// The same services with another restart timeout.
    #[must_use]
    pub fn with_timeout(self, timeout: Duration) -> Self {
        Self { timeout, ..self }
    }
}

impl Services for S6 {
    fn restart(&self, service: &str) -> Result<(), String> {
        let dir = self.scan_dir.join(service);
        let mut child = Command::new(&self.svc_bin)
            .args(["-r", "--"])
            .arg(&dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("{}: {e}", self.svc_bin.display()))?;

        let start = Instant::now();
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) => {
                    let elapsed = start.elapsed();
                    if elapsed >= self.timeout {
                        let _ = child.kill();
                        let _ = child.wait();
                        return Err(format!(
                            "s6-svc -r {}: timed out after {:?}",
                            dir.display(),
                            self.timeout
                        ));
                    }
                    std::thread::sleep(S6_SVC_POLL.min(self.timeout.saturating_sub(elapsed)));
                }
                Err(e) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!("s6-svc -r {}: {e}", dir.display()));
                }
            }
        };

        if status.success() {
            Ok(())
        } else {
            let stderr = child.stderr.take().map_or_else(String::new, |err_pipe| {
                let mut buf = Vec::new();
                let _ = err_pipe.take(S6_SVC_STDERR_LIMIT).read_to_end(&mut buf);
                String::from_utf8_lossy(&buf).trim().to_owned()
            });
            Err(format!("s6-svc -r {}: {stderr}", dir.display()))
        }
    }

    fn scan_dir(&self) -> Option<&Path> {
        Some(&self.scan_dir)
    }
}

/// What an apply did.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize)]
pub struct Report {
    /// Whether the config file itself changed.
    pub config_changed: bool,
    /// Rendered files written or removed.
    pub changed: Vec<String>,
    /// Services restarted.
    pub restarted: Vec<String>,
    /// Restart failures (the files are written; the service picks them up
    /// on its next start).
    pub restart_errors: Vec<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum ApplyError {
    #[error("invalid config")]
    Invalid(Vec<ValidationError>),
    #[error("cannot render config: {0}")]
    Render(String),
    #[error("{0}")]
    Io(String),
}

impl From<LoadError> for ApplyError {
    fn from(e: LoadError) -> Self {
        match e {
            LoadError::Invalid(errors) => Self::Invalid(errors),
            e @ LoadError::Parse(_) => Self::Invalid(vec![ValidationError {
                path: String::new(),
                message: e.to_string(),
            }]),
        }
    }
}

fn io_err(what: &str, path: &Path, e: &std::io::Error) -> ApplyError {
    ApplyError::Io(format!("{what} {}: {e}", path.display()))
}

/// Write `contents` to `path` atomically with mode 0600 using a unique
/// temporary file opened with `O_CREAT | O_EXCL` (refuses pre-existing files
/// and symlinks).
fn write_atomic(path: &Path, contents: &[u8]) -> Result<(), ApplyError> {
    let dir = path.parent().unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(dir).map_err(|e| io_err("creating", dir, &e))?;
    let name = path
        .file_name()
        .map_or_else(Default::default, |n| n.to_string_lossy());
    let pid = std::process::id();
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let nonce = RandomState::new().hash_one((pid, seq));
    let tmp = dir.join(format!(".{name}.tmp-{pid}-{seq}-{nonce:016x}"));
    write_atomic_via_tmp(path, &tmp, contents)
}

/// Core atomic write helper given an explicit temp path. Separated so tests
/// can verify `create_new(true)` (`O_CREAT | O_EXCL`) refuses pre-existing
/// files and symlinks at `tmp`.
fn write_atomic_via_tmp(path: &Path, tmp: &Path, contents: &[u8]) -> Result<(), ApplyError> {
    // Open with create_new(true) (O_CREAT | O_EXCL) so we atomically refuse
    // any pre-existing file or symlink. If open fails, do not unlink `tmp`
    // because we did not create it.
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(tmp)
        .map_err(|e| io_err("writing", path, &e))?;

    let result = (|| {
        // Enforce 0600 on the open fd before writing secrets so an unusual
        // umask or path race cannot expose file contents.
        f.set_permissions(std::fs::Permissions::from_mode(0o600))?;
        f.write_all(contents)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(tmp, path)
    })();
    result.map_err(|e| {
        let _ = std::fs::remove_file(tmp);
        io_err("writing", path, &e)
    })
}

/// Create the rendered directory, readable only by the service user.
fn ensure_private_dir(dir: &Path) -> Result<(), ApplyError> {
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)
        .map_err(|e| io_err("creating", dir, &e))?;
    // An existing directory keeps its mode, so set it explicitly.
    // coverage: ignore-start the error needs a directory owned by another user, which a test can only create as root
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).map_err(|e| {
        io_err(
            "FSP_RENDERED_DIR must be a directory of the service user's own; setting permissions on",
            dir,
            &e,
        )
    })
    // coverage: ignore-end
}

/// Whether `name` is a file this module wrote: a managed file, or the temp
/// file an interrupted write left behind (`.<name>.tmp-<pid>`).
fn is_managed_name(name: &str) -> bool {
    MANAGED.iter().any(|(managed, _)| {
        name == *managed
            || name
                .strip_prefix('.')
                .and_then(|n| n.strip_prefix(managed))
                .is_some_and(|n| n.starts_with(".tmp-"))
    })
}

/// Delete the rendered files an older version left in `legacy`, because they
/// hold passwords. Only files this module wrote are touched. Does nothing if
/// `legacy` is still the directory in use, or is a symlink.
pub fn remove_legacy_rendered(legacy: &Path, current: &Path) {
    match std::fs::symlink_metadata(legacy) {
        Ok(m) if m.is_dir() => {}
        Ok(_) => {
            tracing::warn!(path = %legacy.display(), "not a directory, so old rendered files there, which hold passwords, are not cleaned up: check it by hand");
            return;
        }
        Err(_) => return,
    }
    let same = match (legacy.canonicalize(), current.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => legacy == current,
    };
    if same {
        return;
    }
    let entries = match std::fs::read_dir(legacy) {
        Ok(entries) => entries,
        Err(e) => {
            tracing::warn!(dir = %legacy.display(), error = %e, "cannot check for old rendered files, which hold passwords: delete them by hand");
            return;
        }
    };
    for entry in entries.flatten() {
        if !is_managed_name(&entry.file_name().to_string_lossy()) {
            continue;
        }
        let path = entry.path();
        match std::fs::remove_file(&path) {
            Ok(()) => tracing::info!(file = %path.display(), "removed old rendered file"),
            Err(e) => {
                tracing::warn!(file = %path.display(), error = %e, "cannot remove an old rendered file, which may hold passwords: delete it by hand");
            }
        }
    }
    // Fails if the user keeps other files there, which is fine.
    let _ = std::fs::remove_dir(legacy);
}

/// Type of the filesystem `path` is on, from the text of `/proc/self/mounts`:
/// the longest mount point that contains `path`, and the last one mounted if
/// several are stacked there.
fn fs_type<'a>(mounts: &'a str, path: &Path) -> Option<&'a str> {
    let mut best: Option<(usize, &str)> = None;
    for line in mounts.lines() {
        let mut fields = line.split(' ');
        let (Some(_), Some(point), Some(kind)) = (fields.next(), fields.next(), fields.next())
        else {
            continue;
        };
        let depth = Path::new(point).components().count();
        if path.starts_with(point) && best.is_none_or(|(d, _)| depth >= d) {
            best = Some((depth, kind));
        }
    }
    best.map(|(_, kind)| kind)
}

/// `path` with symlinks resolved in the part of it that exists.
fn resolve(path: &Path) -> PathBuf {
    for dir in path.ancestors() {
        if let (Ok(real), Ok(rest)) = (dir.canonicalize(), path.strip_prefix(dir)) {
            return real.join(rest);
        }
    }
    path.to_owned()
}

/// Refuse a rendered directory that isn't in memory, given the text of
/// `/proc/self/mounts`.
fn check_in_memory(mounts: &str, dir: &Path) -> Result<(), ApplyError> {
    match fs_type(mounts, dir) {
        Some("tmpfs" | "ramfs") => Ok(()),
        kind => Err(ApplyError::Io(format!(
            "not writing passwords to disk: {} is on {}, not a tmpfs. Run the container with \
             --tmpfs /run/ferrospot:mode=1777 (see compose.example.yaml)",
            dir.display(),
            kind.unwrap_or("an unknown filesystem")
        ))),
    }
}

fn read_existing(path: &Path) -> Result<Option<Vec<u8>>, ApplyError> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(io_err("reading", path, &e)),
    }
}

fn remove_managed(path: &Path) -> Result<(), ApplyError> {
    std::fs::remove_file(path).map_err(|e| io_err("removing", path, &e))
}

/// Records pre-mutation on-disk contents for files mutated during an apply so
/// a mid-apply I/O failure can best-effort restore the previous state.
#[derive(Default)]
struct Rollback {
    entries: Vec<(PathBuf, Option<Vec<u8>>)>,
}

impl Rollback {
    fn record(&mut self, path: PathBuf, previous: Option<Vec<u8>>) {
        self.entries.push((path, previous));
    }

    fn restore(self) {
        for (path, previous) in self.entries.into_iter().rev() {
            match previous {
                Some(bytes) => {
                    if let Err(e) = write_atomic(&path, &bytes) {
                        tracing::warn!(error = %e, path = %path.display(), "rollback restore failed");
                    }
                }
                None => match std::fs::remove_file(&path) {
                    Ok(()) => {}
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => {
                        tracing::warn!(error = %e, path = %path.display(), "rollback remove failed");
                    }
                },
            }
        }
    }
}

/// Validate and render `text` without touching anything. Returns the
/// desired contents of every managed file (`None` = file must not exist).
fn plan(text: &str, paths: &Paths) -> Result<Vec<(&'static str, Option<String>)>, ApplyError> {
    let config = ferrospot_config::load_toml(text)?;
    // Only Linux has this file; elsewhere this is a development machine.
    if paths.require_memory
        && let Ok(mounts) = std::fs::read_to_string("/proc/self/mounts")
    {
        check_in_memory(&mounts, &resolve(&paths.rendered_dir))?;
    }
    let embedded = render::embedded_broker_enabled(&config);
    let password = if embedded {
        let pass = std::fs::read_to_string(&paths.mqtt_internal_pass)
            .map_err(|e| io_err("reading", &paths.mqtt_internal_pass, &e))?
            .trim()
            .to_owned();
        if pass.is_empty() {
            return Err(ApplyError::Io(format!(
                "reading {}: password file is empty",
                paths.mqtt_internal_pass.display()
            )));
        }
        pass
    } else {
        String::new()
    };
    let mut rt = Runtime::new(password);
    rt.embedded_mqtt_port = paths.embedded_mqtt_port;
    let files = render::render_all(&config, &rt).map_err(|e| ApplyError::Render(e.to_string()))?;

    Ok(MANAGED
        .iter()
        .map(|(name, _)| {
            let desired = if *name == "mqtt-mode" {
                Some(if embedded { "embedded\n" } else { "external\n" }.to_owned())
            } else {
                files
                    .iter()
                    .find(|f| f.name == *name)
                    .map(|f| f.contents.clone())
            };
            (*name, desired)
        })
        .collect())
}

struct PlannedFile {
    name: &'static str,
    path: PathBuf,
    previous: Option<Vec<u8>>,
    desired: Option<String>,
}

fn snapshot_rendered(
    desired: Vec<(&'static str, Option<String>)>,
    paths: &Paths,
) -> Result<Vec<PlannedFile>, ApplyError> {
    desired
        .into_iter()
        .map(|(name, desired)| {
            let path = paths.rendered_dir.join(name);
            let previous = read_existing(&path)?;
            Ok(PlannedFile {
                name,
                path,
                previous,
                desired,
            })
        })
        .collect()
}

/// Bring the rendered directory in line with the snapshotted plan, recording
/// every mutation in `rollback` so mid-apply errors can be reverted.
fn apply_rendered_with<W, R>(
    planned: Vec<PlannedFile>,
    rollback: &mut Rollback,
    report: &mut Report,
    mut write_fn: W,
    mut remove_fn: R,
) -> Result<BTreeSet<&'static str>, ApplyError>
where
    W: FnMut(&Path, &[u8]) -> Result<(), ApplyError>,
    R: FnMut(&Path) -> Result<(), ApplyError>,
{
    let mut to_restart = BTreeSet::new();
    for file in planned {
        if !impact::differs(file.previous.as_deref(), file.desired.as_deref()) {
            continue;
        }
        match file.desired {
            Some(want) => write_fn(&file.path, want.as_bytes())?,
            // `differs` holds, so the file exists: remove it.
            None => remove_fn(&file.path)?,
        }
        rollback.record(file.path, file.previous);
        report.changed.push(file.name.to_owned());
        to_restart.insert(file.name);
    }
    Ok(to_restart)
}

fn restart_services(
    to_restart: &BTreeSet<&'static str>,
    services: &dyn Services,
    report: &mut Report,
) {
    for service in impact::restart_order(to_restart) {
        match services.restart(service) {
            Ok(()) => report.restarted.push(service.to_owned()),
            Err(e) => report.restart_errors.push(e),
        }
    }
}

fn apply_with<W, R>(
    text: &str,
    paths: &Paths,
    services: &dyn Services,
    mut write_fn: W,
    remove_fn: R,
) -> Result<Report, ApplyError>
where
    W: FnMut(&Path, &[u8]) -> Result<(), ApplyError>,
    R: FnMut(&Path) -> Result<(), ApplyError>,
{
    let prev_config = read_existing(&paths.config)?;
    let text = &*keep_stored_secrets(text, prev_config.as_deref())?;
    let config = ferrospot_config::load_toml(text)?;
    // Only a config being applied: one already on disk still renders at
    // startup (NFR-12), and the status page warns about it instead.
    if let Some(e) = check_ysf_startup(&config, paths).error {
        return Err(ApplyError::Invalid(vec![e]));
    }
    let desired = plan(text, paths)?;
    let planned = snapshot_rendered(desired, paths)?;
    ensure_private_dir(&paths.rendered_dir)?;

    let mut report = Report::default();
    let mut rollback = Rollback::default();

    let to_restart = (|| {
        if prev_config.as_deref() != Some(text.as_bytes()) {
            write_fn(&paths.config, text.as_bytes())?;
            rollback.record(paths.config.clone(), prev_config);
            report.config_changed = true;
        }
        apply_rendered_with(planned, &mut rollback, &mut report, write_fn, remove_fn)
    })();

    let to_restart = match to_restart {
        Ok(set) => set,
        Err(e) => {
            rollback.restore();
            return Err(e);
        }
    };

    restart_services(&to_restart, services, &mut report);
    Ok(report)
}

/// `text` with each secret placeholder (`GET /api/v1/config` shows
/// `"********"` and `PASS=[hidden]`) replaced by the value stored in
/// `stored`, the config file now (decision 36). Borrows `text` when there is
/// nothing to fill in.
pub(crate) fn keep_stored_secrets<'a>(
    text: &'a str,
    stored: Option<&[u8]>,
) -> Result<Cow<'a, str>, LoadError> {
    let stored = stored.and_then(|s| std::str::from_utf8(s).ok());
    ferrospot_config::secrets::restore(text, stored)
}

/// The parsed `YSFHosts.json` in `dir`, `None` when it is missing or can't
/// be parsed. Parsed again only when its size or modification time changes:
/// the status page asks every 30 s, and the file is about 0.5 MB (NFR-1).
pub fn ysf_hosts(dir: &Path) -> Option<Arc<YsfHosts>> {
    /// The file's path, modification time and size, and what it parsed to
    /// (`None`: it didn't, which is logged once per version of the file).
    /// Keyed by path: the server has one, tests one each.
    type Cached = (SystemTime, u64, Option<Arc<YsfHosts>>);
    static CACHE: Mutex<BTreeMap<PathBuf, Cached>> = Mutex::new(BTreeMap::new());
    let path = dir.join(hosts::YSF_HOSTS_FILE);
    let meta = std::fs::metadata(&path).ok()?;
    let modified = meta.modified().ok()?;
    let mut cache = CACHE.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some((m, len, hosts)) = cache.get(&path)
        && (m, len) == (&modified, &meta.len())
    {
        return hosts.clone();
    }
    let parsed = match std::fs::read_to_string(&path)
        .map_err(|e| e.to_string())
        .and_then(|text| YsfHosts::parse(&text).map_err(|e| e.to_string()))
    {
        Ok(h) => Some(Arc::new(h)),
        Err(error) => {
            tracing::warn!(path = %path.display(), %error, "cannot read the YSF host file");
            None
        }
    };
    cache.insert(path, (modified, meta.len(), parsed.clone()));
    parsed
}

/// `ysf.startup` checked against the host files in `paths`.
pub fn check_ysf_startup(config: &Config, paths: &Paths) -> hosts::StartupCheck {
    let hosts = ysf_hosts(&paths.hostfiles_dir);
    hosts::check_ysf_startup(config, hosts.as_deref())
}

/// Everything to warn about for a config that loads: a submitted config's
/// startup that matches no reflector is an error instead (see
/// [`check_ysf_startup`]).
pub fn warnings(config: &Config, startup: hosts::StartupCheck) -> Vec<ValidationError> {
    let mut warnings = ferrospot_config::warnings(config);
    warnings.extend(startup.error);
    warnings.extend(startup.warning);
    warnings
}

/// Apply a new config document: validate, render, write, restart.
pub fn apply(text: &str, paths: &Paths, services: &dyn Services) -> Result<Report, ApplyError> {
    apply_with(text, paths, services, write_atomic, remove_managed)
}

/// Where the dashboard feed should connect, from the config on disk.
/// `None` without a valid config.
pub fn broker_target(paths: &Paths) -> Option<crate::feed::BrokerTarget> {
    let text = std::fs::read_to_string(&paths.config).ok()?;
    let config = ferrospot_config::load_toml(&text).ok()?;
    let password = std::fs::read_to_string(&paths.mqtt_internal_pass)
        .ok()
        .map(|p| p.trim().to_owned())
        .filter(|p| !p.is_empty());
    Some(crate::feed::BrokerTarget::from_config(
        &config.mqtt,
        paths.embedded_mqtt_port,
        password,
    ))
}

/// What the dashboard snapshot takes from the config on disk (frequencies,
/// duplex, enabled modes). `None` without a valid config.
pub fn station_config(paths: &Paths) -> Option<crate::feed::StationConfig> {
    let text = std::fs::read_to_string(&paths.config).ok()?;
    let config = ferrospot_config::load_toml(&text).ok()?;
    Some(crate::feed::StationConfig::from_config(&config))
}

/// Re-render from the config file on disk (at startup, or after a hand
/// edit). `Ok(None)` when there is no config file yet.
pub fn reconcile(paths: &Paths, services: &dyn Services) -> Result<Option<Report>, ApplyError> {
    reconcile_with(paths, services, write_atomic, remove_managed)
}

/// [`reconcile`] with the file operations passed in, so tests can make a
/// write fail: the rendered directory is always made writable first.
fn reconcile_with<W, R>(
    paths: &Paths,
    services: &dyn Services,
    write_fn: W,
    remove_fn: R,
) -> Result<Option<Report>, ApplyError>
where
    W: FnMut(&Path, &[u8]) -> Result<(), ApplyError>,
    R: FnMut(&Path) -> Result<(), ApplyError>,
{
    let text = match std::fs::read_to_string(&paths.config) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(io_err("reading", &paths.config, &e)),
    };
    let desired = plan(&text, paths)?;
    let planned = snapshot_rendered(desired, paths)?;
    ensure_private_dir(&paths.rendered_dir)?;

    let mut report = Report::default();
    let mut rollback = Rollback::default();

    let to_restart =
        match apply_rendered_with(planned, &mut rollback, &mut report, write_fn, remove_fn) {
            Ok(set) => set,
            Err(e) => {
                rollback.restore();
                return Err(e);
            }
        };

    restart_services(&to_restart, services, &mut report);
    Ok(Some(report))
}

#[cfg(test)]
mod tmpfs_tests;

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::sync::Mutex;

    pub(crate) const EXAMPLE: &str = include_str!("../../../examples/ferrospot.toml");

    /// Records restarts instead of running s6-svc.
    #[derive(Debug, Default)]
    pub(crate) struct Recorder {
        pub restarted: Mutex<Vec<String>>,
        pub fail: Option<&'static str>,
    }

    impl Services for Recorder {
        fn restart(&self, service: &str) -> Result<(), String> {
            if self.fail == Some(service) {
                return Err(format!("{service}: down"));
            }
            self.restarted.lock().unwrap().push(service.to_owned());
            Ok(())
        }
    }

    /// A fresh temporary directory layout, removed on drop.
    pub(crate) struct TempLayout {
        pub root: PathBuf,
        pub paths: Paths,
    }

    impl TempLayout {
        pub(crate) fn new(tag: &str) -> Self {
            static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
            let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let root =
                std::env::temp_dir().join(format!("fsp-apply-{tag}-{}-{n}", std::process::id()));
            let _ = std::fs::remove_dir_all(&root);
            std::fs::create_dir_all(root.join("secrets")).unwrap();
            std::fs::write(root.join("secrets/mqtt-internal.pass"), "internal-pw\n").unwrap();
            let paths = Paths {
                config: root.join("config/ferrospot.toml"),
                rendered_dir: root.join("rendered"),
                mqtt_internal_pass: root.join("secrets/mqtt-internal.pass"),
                embedded_mqtt_port: 1883,
                require_memory: false,
                hostfiles_dir: root.join("hostfiles"),
            };
            Self { root, paths }
        }
    }

    impl Drop for TempLayout {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    fn mode(path: &Path) -> u32 {
        std::fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[test]
    fn station_config_needs_a_valid_config() {
        let t = TempLayout::new("station");
        assert_eq!(station_config(&t.paths), None, "no config file");
        std::fs::create_dir_all(t.paths.config.parent().unwrap()).unwrap();
        std::fs::write(&t.paths.config, "not = [valid").unwrap();
        assert_eq!(station_config(&t.paths), None, "invalid config");
        std::fs::write(&t.paths.config, EXAMPLE).unwrap();
        let s = station_config(&t.paths).unwrap();
        assert_eq!(s.radio.rx_frequency_hz, 438_800_000);
        assert_eq!(s.radio.dmr_color_code, Some(1));
        assert!(s.modes["DMR"]);
        // No colour code without DMR.
        let mut config = ferrospot_config::load_toml(EXAMPLE).unwrap();
        config.dmr.enabled = false;
        let s = crate::feed::StationConfig::from_config(&config);
        assert_eq!(s.radio.dmr_color_code, None);
    }

    #[test]
    fn first_apply_writes_everything_and_restarts_in_order() {
        let t = TempLayout::new("first");
        let svc = Recorder::default();
        let r = apply(EXAMPLE, &t.paths, &svc).unwrap();
        assert!(r.config_changed);
        assert_eq!(
            r.changed,
            [
                "mqtt-mode",
                "MMDVM-Host.ini",
                "DMRGateway.ini",
                "YSFGateway.ini"
            ]
        );
        assert_eq!(
            *svc.restarted.lock().unwrap(),
            ["mosquitto", "mmdvm-host", "dmrgateway", "ysfgateway"]
        );
        assert_eq!(mode(&t.paths.config), 0o600);
        assert_eq!(mode(&t.paths.rendered_dir), 0o700);
        let ini = t.paths.rendered_dir.join("MMDVM-Host.ini");
        assert_eq!(mode(&ini), 0o600);
        assert!(
            std::fs::read_to_string(ini)
                .unwrap()
                .contains("Password=internal-pw")
        );
    }

    #[test]
    fn unchanged_apply_restarts_nothing() {
        let t = TempLayout::new("same");
        apply(EXAMPLE, &t.paths, &Recorder::default()).unwrap();
        let svc = Recorder::default();
        let r = apply(EXAMPLE, &t.paths, &svc).unwrap();
        assert_eq!(r, Report::default());
        assert!(svc.restarted.lock().unwrap().is_empty());
    }

    #[test]
    fn ysf_only_change_restarts_only_ysfgateway() {
        let t = TempLayout::new("ysf");
        apply(EXAMPLE, &t.paths, &Recorder::default()).unwrap();
        let changed = EXAMPLE.replace(
            "[ysf]\nenabled = true\n",
            "[ysf]\nenabled = true\nstartup = \"FCS00120\"\n",
        );
        assert_ne!(changed, EXAMPLE);
        let svc = Recorder::default();
        let r = apply(&changed, &t.paths, &svc).unwrap();
        assert_eq!(r.changed, ["YSFGateway.ini"]);
        assert_eq!(*svc.restarted.lock().unwrap(), ["ysfgateway"]);
    }

    #[test]
    fn disabling_a_mode_removes_its_ini() {
        let t = TempLayout::new("disable");
        apply(EXAMPLE, &t.paths, &Recorder::default()).unwrap();
        let no_ysf = EXAMPLE.replace("[ysf]\nenabled = true\n", "[ysf]\nenabled = false\n");
        let svc = Recorder::default();
        let r = apply(&no_ysf, &t.paths, &svc).unwrap();
        assert!(r.changed.contains(&"YSFGateway.ini".to_owned()));
        assert!(!t.paths.rendered_dir.join("YSFGateway.ini").exists());
        assert!(
            svc.restarted
                .lock()
                .unwrap()
                .contains(&"ysfgateway".to_owned())
        );
    }

    #[test]
    fn invalid_config_writes_nothing() {
        let t = TempLayout::new("invalid");
        let bad = EXAMPLE.replace("N0CALL", "nocall");
        let svc = Recorder::default();
        match apply(&bad, &t.paths, &svc) {
            Err(ApplyError::Invalid(e)) => assert_eq!(e[0].path, "station.callsign"),
            other => panic!("expected Invalid, got {other:?}"),
        }
        assert!(!t.paths.config.exists());
        assert!(!t.paths.rendered_dir.exists());
        assert!(svc.restarted.lock().unwrap().is_empty());
    }

    #[test]
    fn restart_failure_is_reported_not_fatal() {
        let t = TempLayout::new("fail");
        let svc = Recorder {
            fail: Some("dmrgateway"),
            ..Recorder::default()
        };
        let r = apply(EXAMPLE, &t.paths, &svc).unwrap();
        assert_eq!(r.restart_errors, ["dmrgateway: down"]);
        assert!(t.paths.rendered_dir.join("DMRGateway.ini").exists());
    }

    #[test]
    fn reconcile_renders_from_disk() {
        let t = TempLayout::new("reconcile");
        assert_eq!(reconcile(&t.paths, &Recorder::default()).unwrap(), None);
        std::fs::create_dir_all(t.paths.config.parent().unwrap()).unwrap();
        std::fs::write(&t.paths.config, EXAMPLE).unwrap();
        let r = reconcile(&t.paths, &Recorder::default()).unwrap().unwrap();
        assert!(!r.config_changed);
        assert_eq!(r.changed.len(), 4);
    }

    #[test]
    fn external_broker_needs_no_internal_password() {
        let t = TempLayout::new("external");
        std::fs::remove_file(&t.paths.mqtt_internal_pass).unwrap();
        let ext = format!("{EXAMPLE}\n[mqtt]\nmode = \"external\"\nhost = \"broker.lan\"\n");
        let r = apply(&ext, &t.paths, &Recorder::default()).unwrap();
        assert!(r.changed.contains(&"mqtt-mode".to_owned()));
        assert_eq!(
            std::fs::read_to_string(t.paths.rendered_dir.join("mqtt-mode")).unwrap(),
            "external\n"
        );
    }

    #[test]
    fn write_atomic_refuses_symlinks_and_enforces_0600() {
        use std::os::unix::fs::symlink;

        let t = TempLayout::new("symlink");
        let dir = t.root.join("atomic");
        std::fs::create_dir_all(&dir).unwrap();

        // 1. Fresh write creates regular file with mode 0600.
        let target = dir.join("secret.ini");
        write_atomic(&target, b"Password=top-secret\n").unwrap();
        assert_eq!(mode(&target), 0o600);
        assert_eq!(std::fs::read(&target).unwrap(), b"Password=top-secret\n");

        // 2. Pre-existing symlink at temp path is atomically refused (O_CREAT|O_EXCL)
        //    and its target is untouched.
        let victim = dir.join("victim.txt");
        std::fs::write(&victim, b"do-not-touch").unwrap();
        let tmp_link = dir.join(".secret.ini.tmp-trap");
        symlink(&victim, &tmp_link).unwrap();
        let err = write_atomic_via_tmp(&target, &tmp_link, b"overwrite").unwrap_err();
        assert!(matches!(err, ApplyError::Io(_)), "expected Io, got {err:?}");
        assert_eq!(std::fs::read(&victim).unwrap(), b"do-not-touch");
        assert!(
            tmp_link
                .symlink_metadata()
                .unwrap()
                .file_type()
                .is_symlink()
        );

        // 3. Dangling symlink at temp path is also refused without creating its target.
        let dangling_target = dir.join("should-not-exist");
        let dangling_link = dir.join(".secret.ini.tmp-dangling");
        symlink(&dangling_target, &dangling_link).unwrap();
        let err = write_atomic_via_tmp(&target, &dangling_link, b"overwrite").unwrap_err();
        assert!(matches!(err, ApplyError::Io(_)), "expected Io, got {err:?}");
        assert!(!dangling_target.exists());

        // 4. Symlink at destination path is replaced atomically without modifying its target.
        let dest_link = dir.join("dest-link.ini");
        symlink(&victim, &dest_link).unwrap();
        write_atomic(&dest_link, b"replacement").unwrap();
        assert!(
            !dest_link
                .symlink_metadata()
                .unwrap()
                .file_type()
                .is_symlink()
        );
        assert_eq!(mode(&dest_link), 0o600);
        assert_eq!(std::fs::read(&dest_link).unwrap(), b"replacement");
        assert_eq!(std::fs::read(&victim).unwrap(), b"do-not-touch");
    }

    #[test]
    fn write_atomic_concurrent_writers_do_not_collide() {
        let t = TempLayout::new("concurrent");
        let dir = t.root.join("conc");
        let target = dir.join("shared.ini");
        let threads = 12usize;
        let iters = 20usize;
        let payloads: Vec<Vec<u8>> = (0..threads)
            .map(|i| format!("payload-from-thread-{i:02}\n").into_bytes())
            .collect();

        std::thread::scope(|s| {
            for payload in &payloads {
                let target = target.clone();
                s.spawn(move || {
                    for _ in 0..iters {
                        write_atomic(&target, payload).unwrap();
                    }
                });
            }
        });

        let final_bytes = std::fs::read(&target).unwrap();
        assert!(
            payloads.contains(&final_bytes),
            "unexpected content: {final_bytes:?}"
        );
        assert_eq!(mode(&target), 0o600);

        // No temporary files should be left behind.
        let leftover: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp-"))
            .collect();
        assert!(leftover.is_empty(), "leftover temp files: {leftover:?}");
    }

    #[test]
    fn empty_or_whitespace_mqtt_internal_pass_is_rejected() {
        for content in ["", "   ", "\n\t \n"] {
            let t = TempLayout::new("emptypass");
            std::fs::write(&t.paths.mqtt_internal_pass, content).unwrap();
            let svc = Recorder::default();
            match apply(EXAMPLE, &t.paths, &svc) {
                Err(ApplyError::Io(msg)) => {
                    assert!(msg.contains("empty"), "unexpected error: {msg}");
                }
                other => panic!("expected ApplyError::Io for {content:?}, got {other:?}"),
            }
            assert!(!t.paths.config.exists());
            assert!(!t.paths.rendered_dir.exists());
            assert!(svc.restarted.lock().unwrap().is_empty());
        }
    }

    #[test]
    fn s6_restart_passes_double_dash_captures_stderr_and_times_out() {
        let t = TempLayout::new("s6");
        let bin_dir = t.root.join("bin");
        let scan_dir = t.root.join("scan");
        std::fs::create_dir_all(&bin_dir).unwrap();
        std::fs::create_dir_all(&scan_dir).unwrap();

        // 1. Verify arguments passed include "-r", "--", "<scan_dir>/<service>".
        let args_out = bin_dir.join("captured-args");
        let ok_bin = bin_dir.join("fake-s6-ok");
        std::fs::write(
            &ok_bin,
            format!(
                "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"{}\"\n",
                args_out.display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&ok_bin, std::fs::Permissions::from_mode(0o700)).unwrap();

        let s6_ok = S6 {
            scan_dir: scan_dir.clone(),
            svc_bin: ok_bin,
            timeout: Duration::from_secs(5),
        };
        s6_ok.restart("mmdvm-host").unwrap();
        let captured = std::fs::read_to_string(&args_out).unwrap();
        let lines: Vec<&str> = captured.lines().collect();
        let expected_dir = scan_dir.join("mmdvm-host");
        assert_eq!(lines, ["-r", "--", expected_dir.to_str().unwrap()]);

        // 2. Non-zero exit surfaces stderr.
        let fail_bin = bin_dir.join("fake-s6-fail");
        std::fs::write(
            &fail_bin,
            "#!/bin/sh\necho 'service not supervised' >&2\nexit 1\n",
        )
        .unwrap();
        std::fs::set_permissions(&fail_bin, std::fs::Permissions::from_mode(0o700)).unwrap();
        let s6_fail = S6 {
            scan_dir: scan_dir.clone(),
            svc_bin: fail_bin,
            timeout: Duration::from_secs(5),
        };
        let err = s6_fail.restart("dmrgateway").unwrap_err();
        assert!(err.contains("service not supervised"), "got: {err}");

        // 3. Hanging subprocess is killed once the timeout elapses.
        let hang_bin = bin_dir.join("fake-s6-hang");
        std::fs::write(&hang_bin, "#!/bin/sh\nexec sleep 30\n").unwrap();
        std::fs::set_permissions(&hang_bin, std::fs::Permissions::from_mode(0o700)).unwrap();
        let s6_hang = S6 {
            scan_dir,
            svc_bin: hang_bin,
            timeout: Duration::from_millis(150),
        };
        let started = Instant::now();
        let err = s6_hang.restart("mosquitto").unwrap_err();
        let elapsed = started.elapsed();
        assert!(err.contains("timed out"), "got: {err}");
        assert!(
            elapsed < Duration::from_secs(5),
            "timeout took too long: {elapsed:?}"
        );
    }

    #[test]
    fn partial_apply_failure_on_fresh_layout_removes_written_files() {
        let t = TempLayout::new("rollback-fresh");
        let svc = Recorder::default();
        let res = apply_with(
            EXAMPLE,
            &t.paths,
            &svc,
            |path, bytes| {
                if path.file_name().and_then(|n| n.to_str()) == Some("DMRGateway.ini") {
                    return Err(ApplyError::Io("simulated disk full".into()));
                }
                write_atomic(path, bytes)
            },
            remove_managed,
        );
        assert!(matches!(res, Err(ApplyError::Io(_))));
        assert!(!t.paths.config.exists());
        assert!(!t.paths.rendered_dir.join("mqtt-mode").exists());
        assert!(!t.paths.rendered_dir.join("MMDVM-Host.ini").exists());
        assert!(!t.paths.rendered_dir.join("DMRGateway.ini").exists());
        assert!(svc.restarted.lock().unwrap().is_empty());
    }

    #[test]
    fn partial_apply_failure_on_update_restores_modified_and_removed_files() {
        let t = TempLayout::new("rollback-update");
        apply(EXAMPLE, &t.paths, &Recorder::default()).unwrap();
        let orig_config = std::fs::read(&t.paths.config).unwrap();
        let orig_mmdvm = std::fs::read(t.paths.rendered_dir.join("MMDVM-Host.ini")).unwrap();
        let orig_dmr = std::fs::read(t.paths.rendered_dir.join("DMRGateway.ini")).unwrap();
        let orig_ysf = std::fs::read(t.paths.rendered_dir.join("YSFGateway.ini")).unwrap();

        // Modified earlier file (config + MMDVM-Host.ini) before failing on DMRGateway.ini.
        let updated = EXAMPLE
            .replace("N0CALL", "W1AW")
            .replace("[ysf]\nenabled = true\n", "[ysf]\nenabled = false\n");
        let svc = Recorder::default();
        let res = apply_with(
            &updated,
            &t.paths,
            &svc,
            |path, bytes| {
                if path.file_name().and_then(|n| n.to_str()) == Some("DMRGateway.ini") {
                    return Err(ApplyError::Io("simulated write failure".into()));
                }
                write_atomic(path, bytes)
            },
            remove_managed,
        );
        assert!(matches!(res, Err(ApplyError::Io(_))));
        assert_eq!(std::fs::read(&t.paths.config).unwrap(), orig_config);
        assert_eq!(
            std::fs::read(t.paths.rendered_dir.join("MMDVM-Host.ini")).unwrap(),
            orig_mmdvm
        );
        assert_eq!(
            std::fs::read(t.paths.rendered_dir.join("DMRGateway.ini")).unwrap(),
            orig_dmr
        );
        assert_eq!(
            std::fs::read(t.paths.rendered_dir.join("YSFGateway.ini")).unwrap(),
            orig_ysf
        );
        assert_eq!(mode(&t.paths.config), 0o600);
        assert_eq!(mode(&t.paths.rendered_dir.join("MMDVM-Host.ini")), 0o600);
        assert!(svc.restarted.lock().unwrap().is_empty());

        // Removal of DMRGateway.ini succeeds before YSFGateway.ini write fails
        // -> removed DMRGateway.ini is restored by rollback with mode 0600.
        let disable_dmr_update_ysf = EXAMPLE
            .replace("[dmr]\nenabled = true\n", "[dmr]\nenabled = false\n")
            .replace(
                "[ysf]\nenabled = true\n",
                "[ysf]\nenabled = true\nstartup = \"FCS00120\"\n",
            );
        let svc_after_remove = Recorder::default();
        let res_after_remove = apply_with(
            &disable_dmr_update_ysf,
            &t.paths,
            &svc_after_remove,
            |path, bytes| {
                if path.file_name().and_then(|n| n.to_str()) == Some("YSFGateway.ini") {
                    return Err(ApplyError::Io("simulated ysf write failure".into()));
                }
                write_atomic(path, bytes)
            },
            remove_managed,
        );
        assert!(matches!(res_after_remove, Err(ApplyError::Io(_))));
        assert_eq!(std::fs::read(&t.paths.config).unwrap(), orig_config);
        assert_eq!(
            std::fs::read(t.paths.rendered_dir.join("MMDVM-Host.ini")).unwrap(),
            orig_mmdvm
        );
        assert_eq!(
            std::fs::read(t.paths.rendered_dir.join("DMRGateway.ini")).unwrap(),
            orig_dmr
        );
        assert_eq!(mode(&t.paths.rendered_dir.join("DMRGateway.ini")), 0o600);
        assert_eq!(
            std::fs::read(t.paths.rendered_dir.join("YSFGateway.ini")).unwrap(),
            orig_ysf
        );
        assert!(svc_after_remove.restarted.lock().unwrap().is_empty());
    }

    #[test]
    fn startup_restarts_cannot_outlast_the_health_wait() {
        let services = u32::try_from(MANAGED.len()).unwrap();
        let worst = S6_SVC_STARTUP_TIMEOUT * services;
        assert!(worst <= Duration::from_secs(15), "worst case {worst:?}");

        let s6 = S6::new(PathBuf::from("/run/service"));
        assert_eq!(s6.timeout, S6_SVC_TIMEOUT);
        let startup = s6.clone().with_timeout(S6_SVC_STARTUP_TIMEOUT);
        assert_eq!(startup.timeout, S6_SVC_STARTUP_TIMEOUT);
        assert_eq!(startup.scan_dir, s6.scan_dir);
    }

    #[test]
    fn tightens_an_existing_rendered_dir() {
        let t = TempLayout::new("dirmode");
        std::fs::create_dir_all(&t.paths.rendered_dir).unwrap();
        std::fs::set_permissions(
            &t.paths.rendered_dir,
            std::fs::Permissions::from_mode(0o755),
        )
        .unwrap();
        apply(EXAMPLE, &t.paths, &Recorder::default()).unwrap();
        assert_eq!(mode(&t.paths.rendered_dir), 0o700);
    }

    #[test]
    fn reconcile_restores_everything_after_the_tmpfs_was_emptied() {
        let t = TempLayout::new("emptied");
        apply(EXAMPLE, &t.paths, &Recorder::default()).unwrap();
        std::fs::remove_dir_all(&t.paths.rendered_dir).unwrap();
        let svc = Recorder::default();
        let r = reconcile(&t.paths, &svc).unwrap().unwrap();
        assert!(r.changed.contains(&"MMDVM-Host.ini".to_owned()));
        assert!(t.paths.rendered_dir.join("MMDVM-Host.ini").exists());
        assert_eq!(
            *svc.restarted.lock().unwrap(),
            ["mosquitto", "mmdvm-host", "dmrgateway", "ysfgateway"]
        );
    }

    #[test]
    fn removes_old_rendered_files_and_their_directory() {
        let t = TempLayout::new("legacy");
        let legacy = t.root.join("old");
        std::fs::create_dir(&legacy).unwrap();
        for name in [
            "mqtt-mode",
            "MMDVM-Host.ini",
            "DMRGateway.ini",
            "YSFGateway.ini",
            ".DMRGateway.ini.tmp-42",
        ] {
            std::fs::write(legacy.join(name), "Password=x").unwrap();
        }
        remove_legacy_rendered(&legacy, &t.paths.rendered_dir);
        assert!(!legacy.exists());
        // Nothing to do the next time.
        remove_legacy_rendered(&legacy, &t.paths.rendered_dir);
    }

    #[test]
    fn keeps_files_it_did_not_write() {
        let t = TempLayout::new("legacy-keep");
        let legacy = t.root.join("old");
        std::fs::create_dir(&legacy).unwrap();
        for name in ["MMDVM-Host.ini", "MMDVM-Host.ini.bak", "notes.txt"] {
            std::fs::write(legacy.join(name), "x").unwrap();
        }
        remove_legacy_rendered(&legacy, &t.paths.rendered_dir);
        assert!(!legacy.join("MMDVM-Host.ini").exists());
        assert!(legacy.join("MMDVM-Host.ini.bak").exists());
        assert!(legacy.join("notes.txt").exists());
    }

    #[test]
    fn keeps_the_old_directory_if_it_is_in_use_or_a_symlink() {
        let t = TempLayout::new("legacy-same");
        apply(EXAMPLE, &t.paths, &Recorder::default()).unwrap();
        let dir = &t.paths.rendered_dir;
        remove_legacy_rendered(dir, dir);
        remove_legacy_rendered(&dir.join("../rendered"), dir);
        let link = t.root.join("link");
        std::os::unix::fs::symlink(dir, &link).unwrap();
        remove_legacy_rendered(&link, &t.root.join("elsewhere"));
        assert!(dir.join("MMDVM-Host.ini").exists());
    }

    #[test]
    fn refuses_to_render_to_disk() {
        let disk = "overlay / overlay rw 0 0\n";
        let memory = format!("{disk}tmpfs /run/ferrospot tmpfs rw 0 0\n");
        let dir = Path::new("/run/ferrospot/rendered");
        assert!(check_in_memory(&memory, dir).is_ok());
        for mounts in [disk, ""] {
            let err = check_in_memory(mounts, dir).unwrap_err().to_string();
            assert!(err.contains("--tmpfs /run/ferrospot:mode=1777"), "{err}");
        }
        // An override back into /data is refused too.
        assert!(check_in_memory(&memory, Path::new("/data/rendered")).is_err());
    }

    #[test]
    fn resolves_symlinks_in_the_existing_part_of_a_path() {
        let t = TempLayout::new("resolve");
        let real = t.root.join("secrets").canonicalize().unwrap();
        let link = t.root.join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        assert_eq!(resolve(&link.join("not/yet")), real.join("not/yet"));
    }

    #[test]
    fn finds_the_filesystem_type_of_the_innermost_mount() {
        let mounts = "overlay / overlay rw 0 0\n\
                      tmpfs /run/ferrospot tmpfs rw,mode=1777 0 0\n\
                      /dev/sda1 /data ext4 rw 0 0\n\
                      bad-line\n";
        let kind = |p: &str| fs_type(mounts, Path::new(p));
        assert_eq!(kind("/run/ferrospot/rendered"), Some("tmpfs"));
        assert_eq!(kind("/run/ferrospot-other/rendered"), Some("overlay"));
        assert_eq!(kind("/data/rendered"), Some("ext4"));
        let stacked = "tmpfs /run tmpfs rw 0 0\n/dev/sda1 /run ext4 rw 0 0\n";
        assert_eq!(fs_type(stacked, Path::new("/run/x")), Some("ext4"));
        assert_eq!(fs_type("", Path::new("/run/x")), None);
    }
}

#[cfg(test)]
pub(crate) mod coverage_tests;
