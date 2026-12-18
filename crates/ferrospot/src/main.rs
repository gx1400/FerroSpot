//! `ferrospot`: config API and web UI server.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use anyhow::Context as _;
use clap::Parser;
use tracing_subscriber::EnvFilter;

mod app;
mod apply;
mod feed;
mod host;
mod tls;

/// FerroSpot config API and dashboard server.
#[derive(Debug, Parser)]
#[command(version, about)]
struct Args {
    /// Address to listen on. Defaults to loopback: there is no
    /// authentication yet, so don't expose it to the LAN.
    #[arg(long, env = "FSP_LISTEN", default_value = "127.0.0.1:8080")]
    listen: SocketAddr,

    /// Path to the source-of-truth config file.
    #[arg(long, env = "FSP_CONFIG", default_value = "/config/ferrospot.toml")]
    config: PathBuf,

    /// Directory the services read their rendered INI files from.
    #[arg(long, env = "FSP_RENDERED_DIR", default_value = "/data/rendered")]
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

    /// Private HTTPS state (certificates, ACME account, DNS secret).
    #[arg(long, env = "FSP_TLS_DIR", default_value = "/data/tls")]
    tls_dir: PathBuf,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();

    let args = Args::parse();
    let paths = apply::Paths {
        config: args.config.clone(),
        rendered_dir: args.rendered_dir,
        mqtt_internal_pass: args.mqtt_internal_pass,
        embedded_mqtt_port: args.mqtt_port,
    };
    let s6 = apply::S6::new(args.service_dir);
    let startup_services = s6.clone().with_timeout(apply::S6_SVC_STARTUP_TIMEOUT);
    let services: Arc<dyn apply::Services> = Arc::new(s6);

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
                    tracing::warn!(error = %e, "restart failed during startup reconcile");
                }
            }
            Ok(Err(e)) => tracing::warn!(error = %e, "config on disk not applied"),
            Err(e) => tracing::warn!(error = %e, "startup reconcile task failed"),
        }
    }

    let listener = tokio::net::TcpListener::bind(args.listen)
        .await
        .with_context(|| format!("binding {}", args.listen))?;
    tracing::info!(listen = %args.listen, config = %args.config.display(), "ferrospot starting");

    if !args.listen.ip().is_loopback() {
        tracing::warn!(
            listen = %args.listen,
            "listening on a non-loopback address without API authentication; do not expose to untrusted networks"
        );
    }

    let allow = Arc::new(host::Allowlist::new(args.listen, &args.allowed_hosts));
    if allow.allows_any() {
        tracing::warn!("FSP_ALLOWED_HOSTS=*: Host header check disabled");
    } else if args.listen.ip().is_unspecified() && args.allowed_hosts.trim().is_empty() {
        tracing::warn!(
            "listening on all interfaces but FSP_ALLOWED_HOSTS is empty: only loopback Host names are accepted"
        );
    }

    let (shutdown_tx, shutdown_rx) = tokio::sync::watch::channel(false);
    let state = app::State::with_shutdown(paths, services, shutdown_rx);
    tokio::spawn(feed::run(Arc::clone(&state.feed), state.broker.subscribe()));

    // coverage: ignore-start process wiring, run by scripts/smoke-test.sh (docs/methodology.md)
    // Optional HTTPS listener (#100); all of its logic is in tls/.
    tls::settings::warn_opt_ins(|k| std::env::var(k).ok());
    let https_settings = state.https.subscribe();
    let https = tls::Https::new(
        tls::Options::new(args.listen, args.tls_dir),
        Arc::clone(&allow),
    );
    let router = app::router_with(state, https.router())
        .layer(axum::middleware::from_fn_with_state(allow, host::check));
    let router = https.start(https_settings, router);

    let served = axum::serve(listener, router)
        .with_graceful_shutdown(shutdown_signal(shutdown_tx))
        .await
        .context("server error");
    https.shutdown().await;
    served
    // coverage: ignore-end
}

async fn shutdown_signal(shutdown_tx: tokio::sync::watch::Sender<bool>) {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    let term = async {
        if let Ok(mut s) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            s.recv().await;
        }
    };
    tokio::select! {
        () = ctrl_c => {},
        () = term => {},
    }
    tracing::info!("shutting down");
    let _ = shutdown_tx.send(true);
}
