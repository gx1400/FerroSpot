//! Optional HTTPS for the web UI and API (#100).
//!
//! Off by default. When `[web.https]` (or `FSP_HTTPS_*`) switches it on, a
//! second listener serves the same router over TLS on `FSP_LISTEN`'s address
//! and the HTTPS port (default 8443). Plain HTTP keeps serving; it redirects
//! to HTTPS only when `redirect_http` is set. HTTPS doesn't replace
//! authentication: it listens wherever HTTP listens, so the listen policy for
//! HTTP covers it too.
//!
//! A manager task follows the config: it loads or creates the certificate
//! for the chosen mode, swaps it into the running listener without dropping
//! connections, rebinds when the port changes, adds the certificate's names
//! to the `Host` allowlist and reports its state for `GET /api/v1/https`.

mod acme;
pub mod api;
pub mod cert;
mod challenge;
mod files;
mod http_client;
pub mod listener;
pub mod redirect;
mod rfc2136;
mod self_signed;
pub mod settings;

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use axum::Router;
use ferrospot_config::model::{Https as HttpsSettings, HttpsMode};
use serde::Serialize;
use tokio::sync::{Notify, watch};

use crate::host::{Allowlist, Entry};
use cert::{CertInfo, Loaded};
use listener::{Resolver, Server};

/// How long to wait before looking again when nothing is due sooner.
const IDLE_RECHECK: Duration = Duration::from_secs(3600);

/// Something that went wrong, in plain words, and what to do about it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Problem {
    pub message: String,
    pub next_step: String,
}

impl Problem {
    pub fn new(message: impl Into<String>, next_step: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            next_step: next_step.into(),
        }
    }
}

/// Fixed for the life of the process.
#[derive(Debug, Clone)]
pub struct Options {
    /// The HTTP listen address; HTTPS binds the same IP.
    pub listen: SocketAddr,
    /// Private state: generated and issued certificates, ACME account, DNS
    /// secret (`/data/tls`, mode 0700, files 0600).
    pub dir: PathBuf,
    pub env: settings::Env,
    /// How often own certificate files are checked for changes.
    pub files_poll: Duration,
    /// Where the hostname and the host's addresses are read (`/proc`).
    pub proc_root: PathBuf,
    /// Where the user's certificate, key and CA files must be
    /// ([`ferrospot_config::USER_TLS_DIR`]).
    pub user_dir: PathBuf,
    /// CA bundle that verifies the ACME server without `ca_file`.
    pub system_ca: PathBuf,
    /// First wait after a failed ACME attempt; doubles up to a day.
    pub acme_retry: Duration,
}

impl Options {
    #[must_use]
    pub fn new(listen: SocketAddr, dir: PathBuf) -> Self {
        Self {
            listen,
            dir,
            env: settings::Env::from_process(),
            files_poll: Duration::from_secs(30),
            proc_root: PathBuf::from("/proc"),
            user_dir: PathBuf::from(ferrospot_config::USER_TLS_DIR),
            system_ca: PathBuf::from(acme::SYSTEM_CA_BUNDLE),
            acme_retry: Duration::from_mins(15),
        }
    }
}

/// Where HTTPS is at, for the UI.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    #[default]
    Off,
    /// Getting a certificate (first start, or ACME in progress).
    Starting,
    Serving,
    /// Not serving because of `last_error`.
    Error,
}

/// `GET /api/v1/https`. Never holds a key or secret.
#[derive(Debug, Clone, Default, Serialize)]
pub struct Status {
    pub mode: HttpsMode,
    pub state: State,
    /// The HTTPS port while serving.
    pub port: Option<u16>,
    pub redirect_http: bool,
    /// `FSP_HTTPS_*` variables in effect: the UI can't change those settings.
    pub overridden_by_env: Vec<&'static str>,
    pub certificate: Option<CertInfo>,
    /// When the certificate is next renewed or regenerated (seconds since 1970).
    pub next_renewal: Option<i64>,
    pub last_error: Option<Problem>,
    /// When `last_error` happened (seconds since 1970).
    pub last_error_at: Option<i64>,
    /// What is happening now, e.g. while an ACME order runs.
    pub activity: Option<String>,
    /// A TSIG secret for DNS-01 is stored (never the secret itself).
    pub dns_secret_set: bool,
    /// Port of the HTTP-01 challenge listener while an order has it open
    /// (`None` between orders: it is closed then).
    pub challenge_port: Option<u16>,
    /// The `[web.https]` settings in the config file, for the UI's form
    /// (`None`: no valid config yet). No secrets live there.
    pub saved: Option<HttpsSettings>,
}

/// Handle shared by the routes, the redirect layer and the manager task.
#[derive(Debug, Clone)]
pub struct Https {
    inner: Arc<Inner>,
}

#[derive(Debug)]
struct Inner {
    opts: Options,
    allow: Arc<Allowlist>,
    resolver: Arc<Resolver>,
    status: Mutex<Status>,
    /// HTTPS port plain HTTP redirects to; 0 = no redirect.
    redirect_port: AtomicU16,
    /// "Try again now" from the UI.
    kick: Notify,
    /// Set with `kick`: try ACME again even inside the backoff.
    force: AtomicBool,
    challenges: Arc<acme::Challenges>,
    shutdown: Notify,
    task: Mutex<Option<tokio::task::JoinHandle<()>>>,
    router: OnceLock<Router>,
}

impl Https {
    #[must_use]
    pub fn new(opts: Options, allow: Arc<Allowlist>) -> Self {
        Self {
            inner: Arc::new(Inner {
                opts,
                allow,
                resolver: Arc::default(),
                status: Mutex::default(),
                redirect_port: AtomicU16::new(0),
                kick: Notify::new(),
                force: AtomicBool::new(false),
                challenges: Arc::default(),
                shutdown: Notify::new(),
                task: Mutex::default(),
                router: OnceLock::new(),
            }),
        }
    }

    /// The status and challenge routes, to merge into the app router.
    pub fn router(&self) -> Router {
        api::router(self.clone())
    }

    /// Start following `config` and serve `router` over HTTPS when it says
    /// so. Returns the router for plain HTTP, with the optional redirect.
    pub fn start(&self, config: watch::Receiver<Option<HttpsSettings>>, router: Router) -> Router {
        let _ = self.inner.router.set(router.clone());
        let task = tokio::spawn(run(Arc::clone(&self.inner), config));
        *self
            .inner
            .task
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(task);
        redirect::layer(router, self.clone())
    }

    /// Stop HTTPS (at process shutdown).
    pub async fn shutdown(&self) {
        let task = self.inner.task.lock().ok().and_then(|mut t| t.take());
        if let Some(task) = task {
            self.inner.shutdown.notify_one();
            let _ = task.await;
        }
    }

    #[must_use]
    pub fn status(&self) -> Status {
        let mut s = self
            .inner
            .status
            .lock()
            .map_or_else(|_| Status::default(), |s| s.clone());
        // Live, not from the last step: it opens and closes inside an order.
        s.challenge_port = self.inner.challenges.open_port();
        s
    }

    /// Ask the manager to try again now (after fixing a problem).
    pub fn retry(&self) {
        self.inner.force.store(true, Ordering::Relaxed);
        self.inner.kick.notify_one();
    }

    fn dir(&self) -> &Path {
        &self.inner.opts.dir
    }

    fn redirect_port(&self) -> Option<u16> {
        match self.inner.redirect_port.load(Ordering::Relaxed) {
            0 => None,
            p => Some(p),
        }
    }

    fn allows_host(&self, host: &str) -> bool {
        // The redirect goes to HTTPS, where certificate names count.
        self.inner.allow.allows(host, true)
    }
}

/// `[web.https]` from the config file on disk; `None` without a valid file.
#[must_use]
pub fn settings_on_disk(config: &Path) -> Option<HttpsSettings> {
    let text = std::fs::read_to_string(config).ok()?;
    ferrospot_config::load_toml(&text).ok().map(|c| c.web.https)
}

/// What one mode's refresh produced.
struct Outcome {
    /// A new certificate to serve (`None`: keep the current one, if any).
    cert: Option<Loaded>,
    /// What went wrong, if anything (a certificate may still be served).
    problem: Option<Problem>,
    /// Look again after this long.
    next: Duration,
    next_renewal: Option<i64>,
}

/// The manager task's own state.
#[derive(Default)]
struct Run {
    mode: HttpsMode,
    server: Option<Server>,
    current: Option<CertInfo>,
    files: files::Watch,
    acme: acme::State,
}

async fn run(inner: Arc<Inner>, mut config: watch::Receiver<Option<HttpsSettings>>) {
    let mut run = Run::default();
    let mut config_open = true;
    loop {
        let eff = settings::effective(config.borrow_and_update().as_ref(), &inner.opts.env);
        // An ACME order can take minutes: don't let it hold up shutdown.
        let wait = tokio::select! {
            wait = run.step(&inner, &eff) => wait,
            () = inner.shutdown.notified() => break,
        };
        tokio::select! {
            changed = config.changed(), if config_open => config_open = changed.is_ok(),
            () = tokio::time::sleep(wait) => {}
            () = inner.kick.notified() => {}
            () = inner.shutdown.notified() => break,
        }
    }
    run.stop_server(&inner).await;
}

impl Run {
    async fn step(&mut self, inner: &Inner, eff: &settings::Effective) -> Duration {
        let https = &eff.https;
        let mut status = Status {
            mode: https.mode,
            overridden_by_env: eff.overridden.clone(),
            dns_secret_set: acme::dns_secret(&inner.opts.dir).is_some(),
            saved: eff.saved.clone(),
            ..Status::default()
        };
        if https.mode != self.mode {
            self.mode = https.mode;
            self.current = None;
            self.files = files::Watch::default();
            self.acme = acme::State::default();
            inner.resolver.set(None);
        }
        if let Some(e) = eff.errors.first() {
            self.stop_server(inner).await;
            status.state = State::Error;
            status.last_error = Some(Problem::new(
                format!(
                    "The HTTPS settings can't be used: {}: {}.",
                    e.path, e.message
                ),
                "Fix this in the HTTPS settings (or the FSP_HTTPS_* environment variable).",
            ));
            return Self::publish(inner, status, IDLE_RECHECK);
        }
        let outcome = match https.mode {
            HttpsMode::Off => {
                self.stop_server(inner).await;
                self.current = None;
                inner.resolver.set(None);
                inner.allow.set_runtime(Vec::new());
                return Self::publish(inner, status, IDLE_RECHECK);
            }
            HttpsMode::Files => {
                self.files
                    .refresh(https, inner.opts.files_poll, &inner.opts.user_dir)
            }
            HttpsMode::SelfSigned => self_signed::refresh(
                https,
                &inner.opts.dir,
                &inner.opts.proc_root,
                self.current.as_ref(),
            ),
            HttpsMode::Acme => self.acme(inner, https, &status).await,
        };
        self.take(inner, https.mode, outcome.cert);
        if let Some(problem) = outcome.problem {
            tracing::warn!(error = %problem.message, "HTTPS certificate problem");
            status.last_error = Some(problem);
        }
        status.next_renewal = outcome.next_renewal;
        status.certificate.clone_from(&self.current);
        if let Some(info) = &self.current
            && info.not_after < now()
            && status.last_error.is_none()
        {
            status.last_error = Some(Problem::new(
                "The certificate has expired, so browsers will refuse it.",
                "Replace the certificate (and key) files with a current pair.",
            ));
        }
        if self.current.is_none() {
            self.stop_server(inner).await;
            status.state = if status.last_error.is_some() {
                State::Error
            } else {
                State::Starting // coverage: ignore every mode returns a certificate or a problem
            };
            return Self::publish(inner, status, outcome.next);
        }
        match self.ensure_server(inner, https.port).await {
            Ok(port) => {
                status.state = State::Serving;
                status.port = Some(port);
                status.redirect_http = https.redirect_http;
            }
            Err(problem) => {
                status.state = State::Error;
                status.last_error = Some(problem);
            }
        }
        inner.allow.set_runtime(runtime_hosts(
            inner.opts.listen,
            status.port,
            https,
            self.current.as_ref(),
        ));
        Self::publish(inner, status, outcome.next)
    }

    /// Serve a new certificate.
    fn take(&mut self, inner: &Inner, mode: HttpsMode, cert: Option<Loaded>) {
        if let Some(loaded) = cert {
            let info = &loaded.info;
            let (names, fingerprint) = (&info.names, &info.fingerprint_sha256);
            tracing::info!(?mode, ?names, %fingerprint, "HTTPS certificate loaded");
            inner.resolver.set(Some(loaded.key));
            self.current = Some(loaded.info);
        }
    }

    async fn acme(&mut self, inner: &Inner, https: &HttpsSettings, status: &Status) -> Outcome {
        let Some(settings) = &https.acme else {
            // coverage: ignore-start validation (above) refuses ACME mode without [web.https.acme]
            return Outcome {
                cert: None,
                problem: None,
                next: IDLE_RECHECK,
                next_renewal: None,
            };
            // coverage: ignore-end
        };
        let env = acme::Env {
            dir: &inner.opts.dir,
            system_ca: &inner.opts.system_ca,
            user_dir: &inner.opts.user_dir,
            challenges: &inner.challenges,
            listen_port: inner.opts.listen.port(),
            retry_base: inner.opts.acme_retry,
        };
        let force = inner.force.swap(false, Ordering::Relaxed);
        let serving = self.server.is_some();
        let issuing = || {
            let mut s = status.clone();
            s.state = if serving {
                State::Serving
            } else {
                State::Starting
            };
            s.port = self.server.as_ref().map(|srv| srv.addr.port());
            s.certificate.clone_from(&self.current);
            s.activity = Some("Requesting a certificate from the ACME server…".into());
            let mut cur = inner
                .status
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            s.last_error = cur.last_error.take();
            s.last_error_at = cur.last_error_at;
            *cur = s;
        };
        let current = self.current.clone();
        acme::refresh(
            settings,
            env,
            &mut self.acme,
            current.as_ref(),
            force,
            issuing,
        )
        .await
    }

    fn publish(inner: &Inner, mut status: Status, next: Duration) -> Duration {
        let port = match (status.state, status.redirect_http, status.port) {
            (State::Serving, true, Some(p)) => p,
            _ => 0,
        };
        inner.redirect_port.store(port, Ordering::Relaxed);
        let mut s = inner
            .status
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        // Keep the time of an error that is still the same error.
        status.last_error_at = match (&status.last_error, &s.last_error) {
            (Some(new), Some(old)) if new == old => s.last_error_at,
            (Some(_), _) => Some(now()),
            (None, _) => None,
        };
        *s = status;
        next
    }

    async fn ensure_server(&mut self, inner: &Inner, port: u16) -> Result<u16, Problem> {
        let addr = SocketAddr::new(inner.opts.listen.ip(), port);
        if let Some(s) = &self.server
            && s.addr.port() == port
        {
            return Ok(port);
        }
        self.stop_server(inner).await;
        if port == inner.opts.listen.port() {
            return Err(Problem::new(
                format!("Port {port} is already the HTTP port."),
                "Choose a different HTTPS port, for example 8443.",
            ));
        }
        let config = listener::server_config(Arc::clone(&inner.resolver))
            .map_err(|e| Problem::new(format!("TLS can't start: {e}."), "Report this as a bug."))?; // coverage: ignore rustls' safe defaults with ring always build
        let router = inner.router.get().cloned().unwrap_or_default();
        match Server::start(addr, config, router).await {
            Ok(server) => {
                let port = server.addr.port();
                tracing::info!(listen = %server.addr, "HTTPS listening");
                self.server = Some(server);
                Ok(port)
            }
            Err(e) => Err(bind_problem(port, &e)),
        }
    }

    async fn stop_server(&mut self, inner: &Inner) {
        if let Some(server) = self.server.take() {
            tracing::info!(listen = %server.addr, "HTTPS stopping");
            inner.redirect_port.store(0, Ordering::Relaxed);
            server.stop().await;
        }
    }
}

fn bind_problem(port: u16, e: &std::io::Error) -> Problem {
    match e.kind() {
        std::io::ErrorKind::AddrInUse => Problem::new(
            format!("Port {port} is already used by another program."),
            "Choose a different HTTPS port, or stop the program using it.",
        ),
        std::io::ErrorKind::PermissionDenied => Problem::new(
            format!("FerroSpot isn't allowed to use port {port}."),
            "Ports below 1024 need a change on the host. Use 8443 instead, and forward 443 to it \
             on your router if you need it.",
        ),
        _ => Problem::new(
            format!("HTTPS can't listen on port {port} ({}).", e.kind()),
            "Check the FSP_LISTEN address and the HTTPS port.",
        ),
    }
}

/// `Host` names to accept while HTTPS is on: loopback names on the HTTPS
/// port, the listen IP on it, and every certificate or configured name on
/// any port (a router may forward 443 to it). The Host check applies them
/// to requests over TLS only.
fn runtime_hosts(
    listen: SocketAddr,
    port: Option<u16>,
    https: &HttpsSettings,
    cert: Option<&CertInfo>,
) -> Vec<Entry> {
    let mut names: Vec<&str> = Vec::new();
    names.extend(https.extra_names.iter().map(String::as_str));
    if let Some(acme) = &https.acme
        && https.mode == HttpsMode::Acme
    {
        names.extend(acme.domains.iter().map(String::as_str));
    }
    if let Some(c) = cert {
        names.extend(c.names.iter().map(String::as_str));
    }
    let mut out: Vec<Entry> = names
        .into_iter()
        .filter_map(|n| Allowlist::entry(n, None))
        .collect();
    if let Some(port) = port {
        for n in ["127.0.0.1", "localhost", "::1"] {
            out.extend(Allowlist::entry(n, Some(port)));
        }
        let ip = listen.ip();
        if !ip.is_unspecified() && !ip.is_loopback() {
            out.extend(Allowlist::entry(&ip.to_string(), Some(port)));
        }
    }
    out.sort();
    out.dedup();
    out
}

/// The `ring` crypto provider, passed explicitly everywhere (the
/// process-wide default panics when ambiguous). Same choice as the feed's
/// TLS (#82).
#[expect(
    deprecated,
    reason = "deprecated only for lacking post-quantum key exchange; aws-lc-rs has no prebuilt armv7 bindings"
)]
pub fn crypto() -> tokio_rustls::rustls::crypto::CryptoProvider {
    tokio_rustls::rustls::crypto::ring::default_provider()
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_secs()).unwrap_or(i64::MAX))
}

#[cfg(test)]
pub(crate) mod tests;
