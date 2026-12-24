//! Optional HTTPS for the web UI and API (#100, decision 24).
//!
//! Off by default. When `[web.tls]` (or `FSP_TLS_*`) names a certificate
//! and key file, or turns on `self_signed`, a second listener serves the
//! same router over TLS on
//! `FSP_LISTEN`'s address and the HTTPS port (default 8443). Plain HTTP
//! keeps serving; it redirects to HTTPS only when `redirect_http` is set.
//! HTTPS listens wherever HTTP listens, so the listen policy for HTTP (#81,
//! decision 41) covers it too.
//!
//! The certificate comes from the user's own files, for example renewed by
//! acme.sh, certbot, lego or a reverse proxy, or, when no files are set and
//! `self_signed` is on, from [`self_signed`]: one FerroSpot makes for itself
//! and re-issues with the same key. Own files win when both are set.
//! Nothing here depends on ACME.
//! A manager task follows the config: it loads the files, checks a renewed
//! pair and swaps it into the running listener without dropping
//! connections (a bad one leaves the old pair serving), rebinds when the
//! port changes, adds the certificate's names to the `Host` allowlist for
//! requests over TLS, and reports its state for `GET /api/v1/https`.
//!
//! Requests the HTTPS listener serves carry [`crate::host::ViaTls`], the one
//! marker for "this came in over FerroSpot's own TLS" (the `Host` check and
//! the session cookie's `Secure` flag read it). [`listener::server_config`]
//! is the only place the server's TLS configuration is built.

pub mod api;
pub mod cert;
mod files;
pub mod listener;
pub mod redirect;
mod self_signed;
pub mod settings;

use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use axum::Router;
use ferrospot_config::model::Https as HttpsSettings;
use serde::Serialize;
use tokio::sync::{Notify, watch};

use crate::host::{Allowlist, Entry};
use cert::{CertInfo, Loaded};
use listener::{Resolver, Server};

/// How long to wait before looking again when nothing is due sooner.
const IDLE_RECHECK: Duration = Duration::from_secs(3600);

/// Something that went wrong, in plain words, and what to do about it.
///
/// `code` and `params` let a client show it in the user's language
/// (decision 57, docs/i18n.md rule 5): the web UI reads
/// `settings.https.problem.<code>` and `…<code>Next`, with `params` as
/// their parameters, and falls back to the English `message` and
/// `next_step`, which the log keeps.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Problem {
    pub code: Code,
    pub params: BTreeMap<&'static str, String>,
    pub message: String,
    pub next_step: String,
}

impl Problem {
    pub fn new(code: Code, message: impl Into<String>, next_step: impl Into<String>) -> Self {
        Self {
            code,
            params: BTreeMap::new(),
            message: message.into(),
            next_step: next_step.into(),
        }
    }

    /// Add a parameter the message's translations can use.
    #[must_use]
    pub fn with(mut self, name: &'static str, value: &dyn std::fmt::Display) -> Self {
        self.params.insert(name, value.to_string());
        self
    }
}

macro_rules! codes {
    ($($(#[$doc:meta])* $variant:ident),+ $(,)?) => {
        /// The stable code of a [`Problem`]. Part of the API: rename one
        /// only together with the web catalogue and other clients.
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
        #[serde(rename_all = "camelCase")]
        pub enum Code {
            $($(#[$doc])* $variant),+
        }

        #[cfg(test)]
        impl Code {
            /// Every code, for the catalogue check.
            pub const ALL: &[Self] = &[$(Self::$variant),+];
        }
    };
}

codes! {
    /// `[web.tls]` or `FSP_TLS_*` fails validation (`path`, `detail`).
    SettingsInvalid,
    /// The HTTPS port is the HTTP port (`port`).
    PortIsHttp,
    /// rustls refused its own configuration (`detail`).
    TlsConfig,
    /// The certificate being served has expired.
    CertExpired,
    /// The certificate being served isn't valid yet.
    CertNotYetValid,
    /// Another program holds the port (`port`).
    PortInUse,
    /// The port needs a privilege the container doesn't have (`port`).
    PortDenied,
    /// Binding failed for another reason (`port`, `detail`).
    ListenFailed,
    /// The key file holds no PEM private key.
    KeyNotPem,
    /// The key isn't the certificate's.
    KeyMismatch,
    /// The key's type isn't supported.
    KeyUnsupported,
    /// The certificate file holds no PEM certificate.
    CertNotPem,
    /// The certificate can't be parsed.
    CertUnreadable,
    /// The certificate file can't be read (missing, too big, not a file).
    CertFileUnusable,
    /// The key file can't be read.
    KeyFileUnusable,
    /// The certificate in the user's files has expired.
    FilesExpired,
    /// The self-signed pair can't be written (`folder`, `detail`).
    SelfSignedSave,
    /// The self-signed certificate can't be made.
    SelfSignedMake,
}

/// Fixed for the life of the process.
#[derive(Debug, Clone)]
pub struct Options {
    /// The HTTP listen address; HTTPS binds the same IP.
    pub listen: SocketAddr,
    pub env: settings::Env,
    /// How often the certificate files are checked for changes.
    pub files_poll: Duration,
    /// Where the self-signed certificate and its key are kept
    /// (`self-signed/` inside it).
    pub tls_dir: PathBuf,
    /// `/proc`, for the host's name and addresses in a self-signed
    /// certificate.
    pub proc_root: PathBuf,
}

impl Options {
    #[must_use]
    pub fn new(listen: SocketAddr) -> Self {
        Self {
            listen,
            env: settings::Env::from_process(),
            files_poll: Duration::from_secs(30),
            tls_dir: PathBuf::from("/data/tls"),
            proc_root: PathBuf::from("/proc"),
        }
    }
}

/// Where HTTPS is at.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    #[default]
    Off,
    /// Switched on, no certificate yet.
    Starting,
    Serving,
    /// Not serving because of `last_error`.
    Error,
}

/// Where the certificate being served comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    /// The user's own certificate and key files.
    Files,
    /// The certificate FerroSpot makes for itself.
    SelfSigned,
}

/// `GET /api/v1/https`. Never holds a key or secret.
#[derive(Debug, Clone, Default, Serialize)]
pub struct Status {
    /// Both certificate files are set, or `self_signed` is on.
    pub enabled: bool,
    /// Which certificate HTTPS uses while enabled.
    pub source: Option<Source>,
    pub state: State,
    /// The HTTPS port while serving.
    pub port: Option<u16>,
    pub redirect_http: bool,
    /// `FSP_TLS_*` variables in effect: the config file can't change
    /// those settings.
    pub overridden_by_env: Vec<&'static str>,
    pub certificate: Option<CertInfo>,
    pub last_error: Option<Problem>,
    /// When `last_error` happened (seconds since 1970).
    pub last_error_at: Option<i64>,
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
                shutdown: Notify::new(),
                task: Mutex::default(),
                router: OnceLock::new(),
            }),
        }
    }

    /// The status route, to merge into the app router.
    pub fn router(&self) -> Router {
        api::router(self.clone())
    }

    /// Start following `config` and serve `router` over HTTPS when it says
    /// so.
    pub fn start(&self, config: watch::Receiver<Option<HttpsSettings>>, router: Router) {
        let _ = self.inner.router.set(router);
        let task = tokio::spawn(run(Arc::clone(&self.inner), config));
        *self
            .inner
            .task
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(task);
    }

    /// `router` with the optional redirect to HTTPS, for plain HTTP. Put it
    /// inside [`crate::proxy::layer`] ([`crate::proxy::edge_with`]): it
    /// reads the [`crate::proxy::Resolved`].
    pub fn redirect(&self, router: Router) -> Router {
        redirect::layer(router, self.clone())
    }

    /// As `main` serves `app`: over HTTPS behind [`crate::proxy::edge`]
    /// when `config` says so ([`Https::start`]), and returned for plain
    /// HTTP behind the same edge with the redirect between the proxy
    /// resolution and the `Host` check, so a trusted proxy's HTTPS isn't
    /// redirected (#205) and certificate names are still redirected before
    /// the `Host` check would refuse them on plain HTTP.
    pub fn serve(
        &self,
        config: watch::Receiver<Option<HttpsSettings>>,
        app: Router,
        proxy: Arc<crate::proxy::Settings>,
    ) -> Router {
        let allow = Arc::clone(&self.inner.allow);
        let tls = crate::proxy::edge(app.clone(), Arc::clone(&allow), Arc::clone(&proxy));
        self.start(config, tls);
        crate::proxy::edge_with(app, allow, proxy, |r| self.redirect(r))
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
        self.inner
            .status
            .lock()
            .map_or_else(|_| Status::default(), |s| s.clone())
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

/// `[web.tls]` from the config file on disk; `None` without a valid file.
#[must_use]
pub fn settings_on_disk(config: &Path) -> Option<HttpsSettings> {
    let text = std::fs::read_to_string(config).ok()?;
    ferrospot_config::load_toml(&text).ok().map(|c| c.web.tls)
}

/// What one refresh produced.
struct Outcome {
    /// A new certificate to serve (`None`: keep the current one, if any).
    cert: Option<Loaded>,
    /// What went wrong, if anything (a certificate may still be served).
    problem: Option<Problem>,
    /// Look again after this long.
    next: Duration,
}

/// The manager task's own state.
#[derive(Default)]
struct Run {
    server: Option<Server>,
    current: Option<CertInfo>,
    /// Where `current` came from; a switch starts over.
    source: Option<Source>,
    files: files::Watch,
}

async fn run(inner: Arc<Inner>, mut config: watch::Receiver<Option<HttpsSettings>>) {
    let mut run = Run::default();
    let mut config_open = true;
    loop {
        let eff = settings::effective(config.borrow_and_update().as_ref(), &inner.opts.env);
        let wait = run.step(&inner, &eff).await;
        tokio::select! {
            changed = config.changed(), if config_open => config_open = changed.is_ok(),
            () = tokio::time::sleep(wait) => {}
            () = inner.shutdown.notified() => break,
        }
    }
    run.stop_server(&inner).await;
}

impl Run {
    async fn step(&mut self, inner: &Inner, eff: &settings::Effective) -> Duration {
        let https = &eff.https;
        let mut status = Status {
            enabled: https.enabled(),
            overridden_by_env: eff.overridden.clone(),
            ..Status::default()
        };
        if let Some(e) = eff.errors.first() {
            self.stop_server(inner).await;
            status.state = State::Error;
            status.last_error = Some(
                Problem::new(
                    Code::SettingsInvalid,
                    format!(
                        "The HTTPS settings can't be used: {}: {}.",
                        e.path, e.message
                    ),
                    "Fix this in [web.tls] in the config (or the FSP_TLS_* environment variable).",
                )
                .with("path", &e.path)
                .with("detail", &e.message),
            );
            return Self::publish(inner, status, IDLE_RECHECK);
        }
        if !https.enabled() {
            self.stop_server(inner).await;
            self.forget(inner, None);
            inner.allow.set_runtime(Vec::new());
            return Self::publish(inner, status, IDLE_RECHECK);
        }
        let source = if https.own_files() {
            Source::Files
        } else {
            Source::SelfSigned
        };
        if self.source != Some(source) {
            self.forget(inner, Some(source));
        }
        status.source = Some(source);
        let t = now();
        let outcome = match source {
            Source::Files => self.files.refresh(https, inner.opts.files_poll, t),
            Source::SelfSigned => self_signed::refresh(
                https,
                &inner.opts.tls_dir,
                &inner.opts.proc_root,
                self.current.as_ref(),
                t,
            ),
        };
        self.take(inner, outcome.cert);
        if let Some(problem) = outcome.problem {
            tracing::warn!(error = %problem.message, "HTTPS certificate problem");
            status.last_error = Some(problem);
        }
        status.certificate.clone_from(&self.current);
        if let Some(info) = &self.current
            && status.last_error.is_none()
        {
            status.last_error = validity_problem(info, t);
        }
        if self.current.is_none() {
            self.stop_server(inner).await;
            status.state = if status.last_error.is_some() {
                State::Error
            } else {
                State::Starting // coverage: ignore a first read gives a certificate or a problem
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
    fn take(&mut self, inner: &Inner, cert: Option<Loaded>) {
        if let Some(loaded) = cert {
            let info = &loaded.info;
            let (names, fingerprint, pin) =
                (&info.names, &info.fingerprint_sha256, &info.spki_sha256);
            tracing::info!(?names, %fingerprint, spki_sha256 = %pin, "HTTPS certificate loaded");
            if let Some(problem) = validity_problem(info, now()) {
                tracing::warn!(error = %problem.message, "HTTPS certificate problem");
            }
            inner.resolver.set(Some(loaded.key));
            self.current = Some(loaded.info);
        }
    }

    /// Drop the certificate and the file watch (HTTPS off, or a switch
    /// between own files and self-signed).
    fn forget(&mut self, inner: &Inner, source: Option<Source>) {
        self.current = None;
        self.files = files::Watch::default();
        self.source = source;
        inner.resolver.set(None);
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
                Code::PortIsHttp,
                format!("Port {port} is already the HTTP port."),
                "Choose a different HTTPS port, for example 8443.",
            )
            .with("port", &port));
        }
        let config =
            listener::server_config(Arc::clone(&inner.resolver)).map_err(|e| tls_config(&e))?; // coverage: ignore rustls' safe defaults with ring always build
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

/// A certificate being served that browsers will refuse because of its
/// dates: expired, or not valid yet (usually a clock that is wrong).
fn validity_problem(info: &CertInfo, now: i64) -> Option<Problem> {
    if info.not_after < now {
        return Some(Problem::new(
            Code::CertExpired,
            "The certificate has expired, so browsers will refuse it.",
            "Renew it: FerroSpot picks up the renewed files without a restart.",
        ));
    }
    (info.not_before > now).then(|| {
        Problem::new(
            Code::CertNotYetValid,
            "The certificate isn't valid yet, so browsers will refuse it.",
            "Check the date and time on the hotspot and on the machine that made the \
             certificate: one of the clocks is probably wrong.",
        )
    })
}

// coverage: ignore-start rustls' safe defaults with ring always build
fn tls_config(e: &str) -> Problem {
    Problem::new(
        Code::TlsConfig,
        format!("TLS can't start: {e}."),
        "Report this as a bug.",
    )
}
// coverage: ignore-end

fn bind_problem(port: u16, e: &std::io::Error) -> Problem {
    let problem = match e.kind() {
        std::io::ErrorKind::AddrInUse => Problem::new(
            Code::PortInUse,
            format!("Port {port} is already used by another program."),
            "Choose a different HTTPS port, or stop the program using it.",
        ),
        std::io::ErrorKind::PermissionDenied => Problem::new(
            Code::PortDenied,
            format!("FerroSpot isn't allowed to use port {port}."),
            "Ports below 1024 need a change on the host. Use 8443 instead, and forward 443 to it \
             on your router if you need it.",
        ),
        _ => Problem::new(
            Code::ListenFailed,
            format!("HTTPS can't listen on port {port} ({}).", e.kind()),
            "Check the FSP_LISTEN address and the HTTPS port.",
        )
        .with("detail", &e.kind()),
    };
    problem.with("port", &port)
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
