//! `ferrospot`: config API and web UI server.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use anyhow::Context as _;
use clap::Parser;
use tokio::signal::unix::{Signal, SignalKind, signal};
use tracing_subscriber::EnvFilter;

mod about;
mod app;
mod apply;
mod aprs_is;
mod auth;
mod bm_api;
mod capabilities;
mod clock;
mod cw_id;
mod dmrid;
mod dstar;
mod feed;
/// The golden-file helper, shared with `ferrospot-config` (#816).
#[cfg(test)]
#[path = "../../ferrospot-config/src/golden.rs"]
mod golden;
mod gps;
mod hat;
mod healthcheck;
mod host;
mod host_addrs;
mod info;
mod layout;
mod links;
mod metrics;
mod modem_probe;
mod own_ysf;
mod power;
mod proxy;
mod radio;
mod reflectors;
mod setup_draft;
mod stream;
mod supervise;
mod system;
mod talkgroups;
#[cfg(test)]
mod test_ports;
mod tls;
mod waitidle;

/// FerroSpot config API and dashboard server.
#[derive(Debug, Parser)]
#[command(version, about)]
struct Args {
    /// Address to listen on. Every API route except the health check needs a
    /// login (#10). Until an admin account exists, an address other than
    /// loopback is refused unless `--allow-unauthenticated-network` is set.
    #[arg(long, env = "FSP_LISTEN", default_value = "127.0.0.1:8080")]
    listen: SocketAddr,

    /// Path to the source-of-truth config file.
    #[arg(long, env = "FSP_CONFIG", default_value = "/config/ferrospot.toml")]
    config: PathBuf,

    /// Directory the services read their rendered INI files from. They hold
    /// passwords, so it must be on a tmpfs (decision 16).
    #[arg(
        long,
        env = "FSP_RENDERED_DIR",
        default_value = "/run/ferrospot/rendered"
    )]
    rendered_dir: PathBuf,

    /// Password file of the embedded broker's internal account.
    #[arg(
        long,
        env = "FSP_MQTT_INTERNAL_PASS",
        default_value = "/data/secrets/mqtt-internal.pass"
    )]
    mqtt_internal_pass: PathBuf,

    /// Embedded broker port (shared with the mosquitto service).
    #[arg(long, env = "FSP_MQTT_PORT", default_value_t = 1883)]
    mqtt_port: u16,

    /// s6 scan directory holding the supervised services.
    #[arg(long, env = "FSP_SERVICE_DIR", default_value = "/run/service")]
    service_dir: PathBuf,

    /// Extra `Host` header values to accept, comma-separated (e.g. a
    /// reverse-proxy hostname; no port = any port). Loopback names on the
    /// listen port are always accepted. `*` disables the check.
    #[arg(long, env = "FSP_ALLOWED_HOSTS", default_value = "")]
    allowed_hosts: String,

    /// Listen beyond loopback before an admin account exists, for first-run
    /// setup over the network (with the setup code from the log). Login is
    /// always required; once an admin exists this isn't needed (decision 41).
    // The default bool parser rejects `1`, the documented value.
    #[arg(
        long,
        env = "FSP_ALLOW_UNAUTHENTICATED_NETWORK",
        value_parser = clap::builder::BoolishValueParser::new()
    )]
    allow_unauthenticated_network: bool,
    /// Render the files from the config on disk, then exit. The image runs
    /// this before it starts the services, so each finds its file in place.
    #[arg(long)]
    render_only: bool,

    /// Account file: user names and Argon2id password hashes (#10).
    #[arg(
        long,
        env = "FSP_ACCOUNTS",
        default_value = "/data/secrets/accounts.json"
    )]
    accounts: PathBuf,

    /// Directory of the dashboard layouts: each account's and the station
    /// default (#296). No secrets.
    #[arg(long, env = "FSP_LAYOUTS_DIR", default_value = "/data/layouts")]
    layouts_dir: PathBuf,

    /// This radio's stable id, made on the first start (#181). Deleting the
    /// file makes the hotspot a new radio to a fleet hub. No secret.
    #[arg(long, env = "FSP_RADIO_ID_FILE", default_value = "/data/radio-id")]
    radio_id_file: PathBuf,

    /// Look DMR IDs or callsigns up in the DMR ID database on disk, print
    /// each with the time it took, then exit; `bench` times 10,000 lookups.
    #[arg(long, value_name = "ID_OR_CALLSIGN", num_args = 1..)]
    lookup_dmr_id: Vec<String>,

    /// Wait at most this many seconds until the running server reports no
    /// call on air, then exit: 0 when idle (or when it can't tell), 75 when
    /// a call is still on. For a check on the host before it restarts the
    /// container (`podman exec ferrospot ferrospot --wait-idle 600`, #179).
    #[arg(long, value_name = "SECONDS")]
    wait_idle: Option<u64>,

    /// Check the running server, then exit: 0 when it answers and, with a
    /// serial modem configured, the modem is open; 1 otherwise (asks again
    /// every second for up to 20 s). The container's health check
    /// (`HealthCmd=` in `deploy/ferrospot.container`, #190).
    #[arg(long)]
    health_check: bool,

    /// Write `DStarGateway`'s D-Star host files into this directory from
    /// the reflector snapshot in the host-files directory, then exit. The
    /// `dstargateway` service runs it before it starts the gateway.
    #[arg(long, value_name = "DIR")]
    dstar_hosts: Option<PathBuf>,
}

/// Exit code for a refused `FSP_LISTEN` (`EX_CONFIG` from sysexits.h). The s6
/// `finish` script of the `ferrospot` service keeps the service down on this
/// code: the value comes from the environment, so only a container restart
/// with a fixed value can help, and restarting every second would only fill
/// the log.
const EX_CONFIG: i32 = 78;

/// Which address the server may listen on (#81, decision 41). Every API route
/// except the health check needs a login, so once an admin account exists any
/// address is fine. Before that, beyond loopback the first visitor gets the
/// first-run setup page: that needs the explicit opt-in, as before #10.
fn check_listen(listen: SocketAddr, allow_network: bool, has_admin: bool) -> anyhow::Result<()> {
    if listen.ip().is_loopback() {
        return Ok(());
    }
    if has_admin {
        if allow_network {
            tracing::info!("{OVERRIDE_UNNEEDED}");
        }
        return Ok(());
    }
    anyhow::ensure!(
        allow_network,
        "refusing to listen on {listen}: no admin account exists yet, and beyond loopback the \
         first-run setup page would be open to the network. Create the admin first with \
         FSP_LISTEN on loopback (such as 127.0.0.1:8080), or set \
         FSP_ALLOW_UNAUTHENTICATED_NETWORK=1 (or --allow-unauthenticated-network) to do the \
         first-run setup over the network. It needs the setup code from this log. Once an admin \
         exists, any address works without the override."
    );
    tracing::warn!(%listen, "{OVERRIDE_WARNING}");
    Ok(())
}

/// Logged when the override lets the server listen beyond loopback before an
/// admin exists.
const OVERRIDE_WARNING: &str = "FSP_ALLOW_UNAUTHENTICATED_NETWORK is set and no admin account \
    exists yet: anyone who can reach this address sees the first-run setup page, which asks \
    for the setup code from this log";

/// Logged when the override is set but no longer needed.
const OVERRIDE_UNNEEDED: &str = "FSP_ALLOW_UNAUTHENTICATED_NETWORK is no longer needed and can \
    be removed: an admin account exists, so settings and every change need a login";

/// Logging to stderr (`RUST_LOG`, default `info`), and into the typed
/// stream's `log` topic (#146).
fn init_tracing() {
    use tracing_subscriber::layer::SubscriberExt as _;
    use tracing_subscriber::util::SubscriberInitExt as _;
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .finish()
        .with(stream::log::LogLayer)
        .init();
}

/// Where the container keeps its files, from the command line.
fn paths(args: &Args) -> apply::Paths {
    apply::Paths {
        config: args.config.clone(),
        rendered_dir: args.rendered_dir.clone(),
        mqtt_internal_pass: args.mqtt_internal_pass.clone(),
        embedded_mqtt_port: args.mqtt_port,
        require_memory: true,
        hostfiles_dir: ferrospot_config::render::DEFAULT_HOSTFILES_DIR.into(),
        layouts_dir: args.layouts_dir.clone(),
        radio_id: args.radio_id_file.clone(),
        fcs_rooms: ferrospot_config::render::FCS_ROOMS_FILE.into(),
        m17_control_socket: ferrospot_config::m17::M17_CONTROL_SOCKET.into(),
    }
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    init_tracing();
    let args = Args::parse();
    let paths = paths(&args);
    // `--render-only` (the render-config oneshot) runs with the container's
    // environment too: a refused FSP_LISTEN must not keep the radio services
    // from getting their files, so it renders before the listen check.
    if let Some(done) = one_shot(&args, &paths) {
        return done;
    }
    // Before the server renders anything or binds.
    let accounts = auth::LocalAccounts::open(&args.accounts, auth::PasswordParams::DEFAULT)
        .context("opening the account file (FSP_ACCOUNTS)")?;
    let has_admin = auth::IdentitySource::has_admin(&accounts);
    if let Err(e) = check_listen(args.listen, args.allow_unauthenticated_network, has_admin) {
        tracing::error!("{e:#}");
        std::process::exit(EX_CONFIG);
    }
    let s6 = apply::S6::new(args.service_dir);
    let startup_services = s6.clone().with_timeout(apply::S6_SVC_STARTUP_TIMEOUT);
    let services: Arc<dyn apply::Services> = Arc::new(s6);
    let hostfiles_dir = paths.hostfiles_dir.clone();

    // Render from the config on disk, so a hand-edited file (or a fresh
    // container on existing /config) takes effect without an API call.
    // Run to completion before constructing State or accepting HTTP requests
    // so startup cannot race with PUT /api/v1/config or read a stale
    // broker_target.
    {
        let paths = paths.clone();
        match tokio::task::spawn_blocking(move || apply::reconcile(&paths, &startup_services)).await
        {
            Ok(Ok(None)) => tracing::info!("no config file yet; services wait for one"),
            Ok(Ok(Some(r))) => {
                tracing::info!(changed = ?r.changed, restarted = ?r.restarted, "reconciled rendered files");
                for e in &r.restart_errors {
                    tracing::error!(error = %e, "service not restarted");
                }
            }
            Ok(Err(e)) => tracing::error!(error = %e, "config on disk not applied"),
            // Only if the blocking reconcile task panics; apply has no panicking path.
            Err(e) => tracing::error!(error = %e, "startup reconcile task failed"), // coverage: ignore needs a panicking reconcile
        }
    }

    let auth = Arc::new(auth::Auth::new(Box::new(accounts)));

    let listener = tokio::net::TcpListener::bind(args.listen)
        .await
        .with_context(|| format!("binding {}", args.listen))?;
    // The bound address: differs from `args.listen` with port 0 (tests).
    let listen = listener
        .local_addr()
        .context("reading the listen address")?;
    // Install the SIGINT/SIGTERM listeners now, before the "ferrospot
    // starting" line and before serving (#153). `with_graceful_shutdown`
    // first polls its future once `axum::serve` runs, so listeners created
    // inside it come too late: a signal in that gap takes the default action
    // and kills the process instead of shutting it down cleanly.
    let signals = ShutdownSignals::install().context("installing the SIGINT/SIGTERM handlers")?;
    tracing::info!(listen = %listen, config = %args.config.display(), "ferrospot starting");
    // First run: print the setup code once the server is about to answer.
    auth.ensure_setup_code();

    // The hotspot's own name and `<name>.local` pass the `Host` check by
    // default (decision 127); a name that can't be read adds nothing.
    let own_name = host::own_name::read(std::path::Path::new("/proc"));
    let allow = Arc::new(
        host::Allowlist::new(listen, &args.allowed_hosts)
            .with_own_name(listen.port(), own_name.as_deref()),
    );
    if allow.allows_any() {
        tracing::warn!("FSP_ALLOWED_HOSTS=*: Host header check disabled");
    } else if args.listen.ip().is_unspecified() && args.allowed_hosts.trim().is_empty() {
        let hint =
            "only loopback Host names and this host's own name are accepted, not its IP address";
        tracing::warn!("listening on all interfaces but FSP_ALLOWED_HOSTS is empty: {hint}");
    }

    let (shutdown_tx, shutdown_rx) = tokio::sync::watch::channel(false);
    let updater_services = Arc::clone(&services);
    let state = app::State::with_shutdown(paths, services, shutdown_rx, auth);
    tokio::spawn(feed::run(Arc::clone(&state.feed), state.broker.subscribe()));
    dstar::spawn_poller(state.paths.clone(), Arc::clone(&state.feed));
    tokio::spawn(info::run(
        state.broker.subscribe(),
        info::Sources::new(state.paths.rendered_dir.clone()),
    ));
    // The DMR ID database (#184): load the copy on disk, then keep it current.
    let updater = dmrid::Updater::new(hostfiles_dir, Arc::clone(&state.feed), updater_services)
        .with_shutdown(state.shutdown.clone());
    tokio::spawn(updater.run(state.dmr_ids.subscribe()));
    start_followers(&state);
    // Restart counts for the System page (#126).
    tokio::spawn(system::sample(
        Arc::clone(&state.services),
        system::SAMPLE_INTERVAL,
    ));
    // The HAT's ID EEPROM (#751): written at boot, so read once.
    state.feed.set_hat(hat::find());
    // Under-voltage on a Raspberry Pi (#443): nothing to read elsewhere.
    tokio::spawn(power::watch(
        power::Hwmon::new(power::HWMON_DIR),
        Arc::clone(&state.feed),
        power::POLL_INTERVAL,
        power::DISCOVER_INTERVAL,
        state.shutdown.clone(),
    ));
    // The update check's daily schedule (#259): idle unless `[updates] check_daily`.
    tokio::spawn(Arc::clone(&state.about).run_daily(std::time::Duration::from_secs(3600)));

    // coverage: ignore-start process wiring, run by scripts/smoke-test.sh (docs/methodology.md)
    // Optional HTTPS listener (#100, decision 24); all of its logic is in
    // tls/. It binds FSP_LISTEN's IP, so check_listen above covers it.
    let https_settings = state.https.subscribe();
    let https = tls::Https::new(tls::Options::new(listen), allow);
    let proxy = Arc::clone(&state.proxy);
    let web_app = app::router_with(state, https.router());
    let router = https.serve(https_settings, web_app, proxy);

    // The peer address feeds the client resolution (`proxy`), and through
    // it the login rate limits.
    let served = axum::serve(
        listener,
        router.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(signals.wait(shutdown_tx))
    .await
    .context("server error");
    https.shutdown().await;
    served
    // coverage: ignore-end
}

/// The tasks that follow parts of the config, each idle while its part is
/// off, and the clock check.
fn start_followers(state: &app::State) {
    // Whether the host's clock is synchronised (#442).
    clock::start(state);
    // Talkgroup names for a layout-3 Nextion (#219).
    let talkgroups = talkgroups::Updater::new(state.paths.hostfiles_dir.clone());
    tokio::spawn(talkgroups.run(state.talkgroups.subscribe()));
    // Their names on DMR group calls (#425).
    tokio::spawn(talkgroups::names::follow(
        Arc::clone(&state.feed),
        state.paths.hostfiles_dir.clone(),
        state.talkgroups.subscribe(),
        talkgroups::names::POLL,
    ));
    // The reflector lists (#741, decision 87): idle unless
    // `[hostfiles.reflectors] enabled`.
    let reflectors = reflectors::schedule::Updater::new(state.paths.hostfiles_dir.clone());
    tokio::spawn(reflectors.run(state.reflectors.subscribe()));
    // The gpsd client (#284): idle unless `[gps] enabled`.
    gps::start(state);
    // The CW ID timer (decision 92): idle unless `[station.cw_id] enabled`.
    cw_id::start(state);
    // The APRS-IS client (#236): idle unless `[aprs] enabled`.
    aprs_is::start(state);
    // The BrandMeister API key check (#508): idle without a key.
    bm_api::start(state);
    // The YSF list with your own reflectors (#740): idle without any.
    tokio::spawn(own_ysf::run(state.paths.clone(), own_ysf::REFRESH));
}

/// The modes that do one thing and exit instead of serving:
/// `--render-only`, `--dstar-hosts`, `--wait-idle`, `--health-check`,
/// `--lookup-dmr-id`.
// coverage: ignore-start process wiring; each mode's function is tested on its own
fn one_shot(args: &Args, paths: &apply::Paths) -> Option<anyhow::Result<()>> {
    if args.render_only {
        return Some(render_only(paths));
    }
    if let Some(dir) = &args.dstar_hosts {
        return Some(dstar::hosts_cli(&paths.hostfiles_dir, dir));
    }
    if let Some(secs) = args.wait_idle {
        let rc = waitidle::run(
            args.listen,
            std::time::Duration::from_secs(secs),
            &mut std::io::stdout(),
        );
        std::process::exit(rc);
    }
    if args.health_check {
        std::process::exit(healthcheck::run(args.listen, &mut std::io::stdout()));
    }
    if !args.lookup_dmr_id.is_empty() {
        return Some(dmrid::lookup_cli(
            &paths.hostfiles_dir,
            &args.lookup_dmr_id,
            &mut std::io::stdout(),
        ));
    }
    None
}
// coverage: ignore-end

/// `--render-only`: clean up after older versions, then render. Nothing has
/// started yet, so there is nothing to restart.
fn render_only(paths: &apply::Paths) -> anyhow::Result<()> {
    apply::remove_legacy_rendered(
        std::path::Path::new(apply::LEGACY_RENDERED_DIR),
        &paths.rendered_dir,
    );
    match apply::reconcile(paths, &apply::NoServices) {
        Ok(None) => tracing::info!("no config file yet; nothing to render"),
        Ok(Some(r)) => tracing::info!(files = ?r.changed, "rendered"),
        Err(apply::ApplyError::Invalid(errors)) => {
            for e in &errors {
                // Only the first line: a multi-line error may quote the
                // source, which may hold a password.
                let message = e.message.lines().next().unwrap_or_default();
                tracing::error!(path = %e.path, message, "invalid config");
            }
            anyhow::bail!("the config on disk is invalid");
        }
        Err(e) => return Err(e.into()),
    }
    Ok(())
}

/// The SIGINT (Ctrl-C) and SIGTERM (`docker stop`, s6) listeners. Tokio
/// keeps a signal that arrives after [`ShutdownSignals::install`] for the
/// next `recv`, so none is lost between installing and waiting.
struct ShutdownSignals {
    interrupt: Signal,
    terminate: Signal,
}

impl ShutdownSignals {
    fn install() -> std::io::Result<Self> {
        Ok(Self {
            interrupt: signal(SignalKind::interrupt())?,
            terminate: signal(SignalKind::terminate())?,
        })
    }

    /// Resolve on the first SIGINT or SIGTERM, and tell the SSE streams to
    /// end.
    async fn wait(mut self, shutdown_tx: tokio::sync::watch::Sender<bool>) {
        tokio::select! {
            _ = self.interrupt.recv() => {},
            _ = self.terminate.recv() => {},
        }
        tracing::info!("shutting down");
        let _ = shutdown_tx.send(true);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn beyond_loopback_needs_an_admin_or_the_override() {
        for a in [
            "127.0.0.1:8080",
            "127.9.9.9:8080",
            "[::1]:8080",
            "127.0.0.1:0",
        ] {
            assert!(
                check_listen(a.parse().unwrap(), false, false).is_ok(),
                "{a}"
            );
        }
        for a in [
            "0.0.0.0:8080",
            "[::]:8080",
            "192.168.1.50:8080",
            "[fe80::1]:8080",
            "0.0.0.0:0",
            // Reachable only locally, but written in an unusual way: refusing
            // it is the safe side, and 127.0.0.1 does the same.
            "[::ffff:127.0.0.1]:8080",
            "[::ffff:192.168.1.50]:8080",
        ] {
            let listen = a.parse().unwrap();
            assert!(check_listen(listen, false, false).is_err(), "{a}");
            assert!(check_listen(listen, true, false).is_ok(), "{a}");
            // Once an admin exists, login protects every address (#81).
            assert!(check_listen(listen, false, true).is_ok(), "{a}");
            assert!(check_listen(listen, true, true).is_ok(), "{a}");
        }
    }
}
