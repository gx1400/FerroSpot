//! `/metrics`: every family, the counting hooks, and who may scrape.

use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::Ordering;

use axum::Router;
use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{Request, StatusCode, header};
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use tower::ServiceExt as _;

use super::text::{FAMILIES, Family, golden};
use super::*;
use crate::apply::tests::{EXAMPLE, Recorder, TempLayout};
use crate::auth::{Auth, Identity, LocalAccounts, PasswordParams, Role};
use crate::feed::Snapshot;

const GOLDEN: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../docs/metrics.txt");
const DOCS: &str = include_str!("../../../../docs/observability.md");

/// `docs/metrics.txt` is the list [`FAMILIES`] makes (the dashboards' CI
/// checks its queries against it, #305). `UPDATE_GOLDEN=1` writes it.
#[test]
fn the_golden_list_matches_the_families() {
    let want = golden();
    if std::env::var_os("UPDATE_GOLDEN").is_some() {
        std::fs::write(GOLDEN, &want).unwrap();
    }
    let have = std::fs::read_to_string(GOLDEN).unwrap_or_default();
    assert_eq!(
        have, want,
        "docs/metrics.txt is stale: run UPDATE_GOLDEN=1 cargo test"
    );
}

/// `docs/observability.md` lists every family.
#[test]
fn the_docs_name_every_family() {
    for f in FAMILIES {
        assert!(DOCS.contains(&format!("`{}`", f.name)), "{}", f.name);
    }
}

fn apply(s: &mut Snapshot, service: &str, body: &Value) {
    s.apply(service, body.to_string().as_bytes(), "2026-12-19T00:00:00Z");
}

/// Two snapshots folded through `m`, as the feed does.
fn step(m: &Metrics, s: &mut Snapshot, service: &str, body: &Value) {
    let before = s.clone();
    apply(s, service, body);
    m.observe(&before, s);
}

fn dmr(action: &str, ts: &str, extra: &Value) -> Value {
    let mut body = json!({"timestamp": ts, "action": action, "slot": 2, "source": "network",
        "src_id": 3_138_617, "src_info": "N0CALL", "dst_id": 313_136, "group": "yes"});
    body.as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    json!({ "DMR": body })
}

fn ysf(action: &str, ts: &str, extra: &Value) -> Value {
    let mut body = json!({"timestamp": ts, "action": action, "source": "rf",
        "src_callsign": "N0CALL", "dg-id": 0});
    body.as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    json!({ "YSF": body })
}

/// A snapshot and counters with something in every family.
fn busy() -> (Metrics, Snapshot) {
    let m = Metrics::default();
    let mut s = Snapshot::default();
    let before = s.clone();
    s.connected = true;
    m.observe(&before, &s);
    apply(
        &mut s,
        "mmdvm-host",
        &json!({"MMDVM": {"timestamp": "t0", "mode": "DMR"}}),
    );
    apply(
        &mut s,
        "mmdvm-host",
        &json!({"Modem": {"timestamp": "t0", "open": true, "protocol": 2,
            "description": "MMDVM_HS_Dual_Hat-v1.6.1", "modes": ["DMR", "YSF"]}}),
    );
    // A network call that ended, an RF call that ended, one on air.
    step(&m, &mut s, "mmdvm-host", &dmr("start", "t1", &json!({})));
    step(
        &m,
        &mut s,
        "mmdvm-host",
        &dmr("end", "t2", &json!({"duration": 4.5, "ber": 0.5})),
    );
    step(&m, &mut s, "mmdvm-host", &ysf("start", "t3", &json!({})));
    step(
        &m,
        &mut s,
        "mmdvm-host",
        &ysf(
            "lost",
            "t4",
            &json!({"duration": 2.0, "ber": 1.5, "rssi": {"min": -60, "max": -50, "ave": -55}}),
        ),
    );
    step(&m, &mut s, "mmdvm-host", &ysf("start", "t5", &json!({})));
    // Logged in, dropped, logged in again; a failed and a working YSF link.
    for (ts, action) in [("t1", "linking"), ("t2", "failed"), ("t3", "linking")] {
        step(
            &m,
            &mut s,
            "dmr-gateway",
            &json!({"link": {"timestamp": ts, "action": action, "network": "BM"}}),
        );
    }
    for (ts, action) in [("t1", "failed"), ("t2", "linking")] {
        step(
            &m,
            &mut s,
            "ysf-gateway",
            &json!({"link": {"timestamp": ts, "action": action, "reflector": "US-KCWIDE"}}),
        );
    }
    m.feed_message("mmdvm-host");
    m.feed_message("not-a-service");
    m.stream_event();
    m.sse_rejected();
    m.sse_dropped(7);
    m.http("status", StatusCode::OK, 0.003);
    m.http("status", StatusCode::NOT_FOUND, 0.2);
    m.http("web", StatusCode::PERMANENT_REDIRECT, 20.0);
    m.http("web", StatusCode::SWITCHING_PROTOCOLS, 0.0);
    m.http("api_other", StatusCode::INTERNAL_SERVER_ERROR, 0.0);
    m.login_failed(LoginFailure::Password);
    m.login_failed(LoginFailure::Password);
    m.login_failed(LoginFailure::RateLimited);
    m.hostfile_copy(
        HostFile::DmrIds,
        CopyInUse {
            fetched: 100,
            checked: 200,
            entries: 320_208,
        },
    );
    m.hostfile_fetch(HostFile::DmrIds, Fetch::NotModified);
    m.hostfile_fetch(HostFile::Talkgroups, Fetch::Failed);
    m.hostfile_copy(HostFile::Talkgroups, CopyInUse::default());
    (m, s)
}

/// An s6 status with this pid and wait status.
fn status(pid: u64, wstat: u16) -> Status {
    Status {
        stamp: 1 << 62,
        pid,
        wstat,
        finishing: false,
        want_up: true,
        ready: true,
    }
}

fn view<'a>(build: &'a crate::about::Build, s: &'a Snapshot) -> View<'a> {
    View {
        build,
        process: process::Process {
            cpu_seconds: Some(1.25),
            rss_bytes: Some(9_000_000.0),
            open_fds: Some(12.0),
        },
        started_unix: 1_700_000_000.0,
        uptime: 60.0,
        services: vec![crate::supervise::Service {
            name: "mmdvm-host",
            state: RunState::Running,
            for_secs: Some(42),
            pause: crate::supervise::Pause::default(),
        }],
        statuses: vec![
            ("mmdvm-host", Some(status(85, 0x0100))),
            ("ysfgateway", Some(status(0, 0x000f))),
            ("dmrgateway", None),
        ],
        snapshot: s,
        sse_clients: 3,
        sse_max: 32,
    }
}

fn build() -> crate::about::Build {
    crate::about::Build::from_lookup(|k| {
        (k == "FSP_BUILD_COMMIT").then(|| "0123456789abcdef0123456789abcdef01234567".to_owned())
    })
}

/// Sample lines of `family` in `out`.
fn samples<'a>(out: &'a str, family: &Family) -> Vec<&'a str> {
    out.lines()
        .filter(|l| !l.starts_with('#'))
        .filter(|l| {
            l.strip_prefix(family.name).is_some_and(|rest| {
                rest.starts_with([' ', '{'])
                    || rest.starts_with("_bucket")
                    || rest.starts_with("_sum")
                    || rest.starts_with("_count")
            })
        })
        .collect()
}

#[test]
fn every_family_is_written_with_its_samples() {
    let (m, mut s) = busy();
    s.modes.insert(
        "DMR".into(),
        crate::feed::ModeState {
            enabled: true,
            supported: Some(true),
            fault: Some("modem_closed".into()),
        },
    );
    m.sample_services(&[("mmdvm-host", Some(status(84, 0)))]);
    m.sample_services(&[("mmdvm-host", Some(status(85, 0)))]);
    let b = build();
    let out = m.render(&view(&b, &s));
    // Help and type for every family, in order; at least one sample each.
    let types: Vec<&str> = out.lines().filter(|l| l.starts_with("# TYPE ")).collect();
    assert_eq!(types.len(), FAMILIES.len());
    for (line, f) in types.iter().zip(FAMILIES) {
        assert_eq!(*line, format!("# TYPE {} {}", f.name, f.kind.name()));
        assert!(
            !samples(&out, f).is_empty(),
            "{} has no sample:\n{out}",
            f.name
        );
    }
    for want in [
        "ferrospot_build_info{version=\"0.1.0\",revision=\"0123456789abcdef0123456789abcdef01234567\",arch=\"amd64\"} 1",
        "process_cpu_seconds_total 1.25",
        "process_resident_memory_bytes 9000000",
        "process_open_fds 12",
        "process_start_time_seconds 1700000000",
        "ferrospot_uptime_seconds 60",
        "ferrospot_service_up{service=\"mmdvm-host\"} 1",
        "ferrospot_service_up{service=\"ysfgateway\"} 0",
        "ferrospot_service_state{service=\"mmdvm-host\",state=\"running\"} 1",
        "ferrospot_service_state_seconds{service=\"mmdvm-host\"} 42",
        "ferrospot_service_restarts_total{service=\"mmdvm-host\"} 1",
        "ferrospot_service_last_exit_code{service=\"mmdvm-host\"} 1",
        "ferrospot_service_last_exit_code{service=\"ysfgateway\"} 143",
        "ferrospot_feed_connected 1",
        "ferrospot_feed_connects_total 1",
        "ferrospot_feed_messages_total{service=\"mmdvm-host\"} 1",
        "ferrospot_feed_messages_total{service=\"dmr-gateway\"} 0",
        "ferrospot_modem_connected 1",
        "ferrospot_modem_mode{mode=\"DMR\"} 1",
        "ferrospot_modem_transmitting 0",
        "ferrospot_modem_receiving 1",
        "ferrospot_mode_enabled{mode=\"DMR\"} 1",
        "ferrospot_mode_fault{mode=\"DMR\"} 1",
        "ferrospot_calls_total{mode=\"DMR\",source=\"net\"} 1",
        "ferrospot_calls_total{mode=\"YSF\",source=\"rf\"} 2",
        "ferrospot_call_ends_total{mode=\"DMR\",source=\"net\",reason=\"end\"} 1",
        "ferrospot_call_ends_total{mode=\"YSF\",source=\"rf\",reason=\"lost\"} 1",
        "ferrospot_call_seconds_total{mode=\"DMR\",source=\"net\"} 4.5",
        "ferrospot_call_seconds_total{mode=\"YSF\",source=\"rf\"} 2",
        "ferrospot_calls_active{mode=\"YSF\",source=\"rf\"} 1",
        "ferrospot_last_call_ber_percent{mode=\"DMR\",source=\"net\"} 0.5",
        "ferrospot_last_call_ber_percent{mode=\"YSF\",source=\"rf\"} 1.5",
        "ferrospot_last_call_rssi_dbm{mode=\"YSF\"} -55",
        "ferrospot_dmr_network_logged_in{network=\"BM\"} 1",
        "ferrospot_dmr_network_logins_total{network=\"BM\"} 2",
        "ferrospot_dmr_network_failures_total{network=\"BM\"} 1",
        "ferrospot_ysf_linked 1",
        "ferrospot_ysf_links_total 1",
        "ferrospot_ysf_link_failures_total 1",
        "ferrospot_stream_events_total 1",
        "ferrospot_sse_clients 3",
        "ferrospot_sse_clients_max 32",
        "ferrospot_sse_rejected_total 1",
        "ferrospot_sse_dropped_events_total 7",
        "ferrospot_http_requests_total{route=\"status\",code=\"2xx\"} 1",
        "ferrospot_http_requests_total{route=\"status\",code=\"4xx\"} 1",
        "ferrospot_http_requests_total{route=\"web\",code=\"3xx\"} 1",
        "ferrospot_http_requests_total{route=\"web\",code=\"1xx\"} 1",
        "ferrospot_http_requests_total{route=\"api_other\",code=\"5xx\"} 1",
        "ferrospot_http_request_duration_seconds_bucket{route=\"status\",le=\"0.005\"} 1",
        "ferrospot_http_request_duration_seconds_bucket{route=\"status\",le=\"0.5\"} 2",
        "ferrospot_http_request_duration_seconds_bucket{route=\"web\",le=\"10\"} 1",
        "ferrospot_http_request_duration_seconds_bucket{route=\"web\",le=\"+Inf\"} 2",
        "ferrospot_http_request_duration_seconds_count{route=\"status\"} 2",
        "ferrospot_login_failures_total{reason=\"password\"} 2",
        "ferrospot_login_failures_total{reason=\"setup_code\"} 0",
        "ferrospot_login_failures_total{reason=\"rate_limited\"} 1",
        "ferrospot_hostfile_updated_timestamp_seconds{file=\"dmr_ids\"} 100",
        "ferrospot_hostfile_checked_timestamp_seconds{file=\"dmr_ids\"} 200",
        "ferrospot_hostfile_entries{file=\"dmr_ids\"} 320208",
        "ferrospot_hostfile_entries{file=\"talkgroups\"} 0",
        "ferrospot_hostfile_fetches_total{file=\"dmr_ids\",result=\"not_modified\"} 1",
        "ferrospot_hostfile_fetches_total{file=\"talkgroups\",result=\"failed\"} 1",
        "ferrospot_hostfile_last_fetch_success{file=\"dmr_ids\"} 1",
        "ferrospot_hostfile_last_fetch_success{file=\"talkgroups\"} 0",
    ] {
        assert!(out.lines().any(|l| l == want), "missing {want}:\n{out}");
    }
    // Never a callsign, an ID or a talkgroup of a caller.
    for private in ["N0CALL", "3138617", "313136", "US-KCWIDE"] {
        assert!(!out.contains(private), "{private} leaked:\n{out}");
    }
    // A timestamp for the last calls.
    assert_eq!(samples(&out, &text::LAST_CALL).len(), 2);
}

#[test]
fn an_idle_hotspot_writes_only_what_it_knows() {
    let m = Metrics::default();
    let s = Snapshot::default();
    let b = build();
    let mut v = view(&b, &s);
    v.process = process::Process::default();
    v.statuses.clear();
    v.services.clear();
    // A copy on disk from before the metadata kept times, not yet fetched.
    m.hostfile_copy(
        HostFile::DmrIds,
        CopyInUse {
            fetched: 0,
            checked: 0,
            entries: 5,
        },
    );
    let out = m.render(&v);
    for f in [
        &text::CPU,
        &text::MODEM_CONNECTED,
        &text::MODEM_MODE,
        &text::YSF_LINKED,
        &text::HOSTFILE_UPDATED,
        &text::HOSTFILE_CHECKED,
        &text::HOSTFILE_OK,
    ] {
        assert!(samples(&out, f).is_empty(), "{}", f.name);
    }
    assert!(out.contains("ferrospot_hostfile_entries{file=\"dmr_ids\"} 5\n"));
    assert!(out.contains("ferrospot_modem_transmitting 0\n"));
    assert!(out.contains("ferrospot_feed_connected 0\n"));
}

#[test]
fn transmitting_covers_network_calls_and_duplex_rf() {
    let m = Metrics::default();
    let mut s = Snapshot::default();
    apply(&mut s, "mmdvm-host", &ysf("start", "t1", &json!({})));
    s.radio = Some(crate::feed::Radio {
        rx_frequency_hz: 1,
        tx_frequency_hz: 2,
        duplex: true,
    });
    let b = build();
    let out = m.render(&view(&b, &s));
    assert!(out.contains("ferrospot_modem_transmitting 1\n"), "{out}");
    assert!(out.contains("ferrospot_modem_receiving 1\n"));
    // A modem that reports a problem isn't connected.
    s.modem_open = Some(true);
    s.modem_problem = Some("x".into());
    let out = m.render(&view(&b, &s));
    assert!(out.contains("ferrospot_modem_connected 0\n"));
}

#[test]
fn labels_are_fixed_sets() {
    assert_eq!(mode_label("DMR"), "DMR");
    assert_eq!(mode_label("M17"), "M17");
    assert_eq!(mode_label("something new"), "other");
    assert_eq!(source_label("rf"), "rf");
    assert_eq!(source_label("network"), "net");
    assert_eq!(source_label(""), "other");
    assert_eq!(reason_label("timeout"), "timeout");
    assert_eq!(reason_label("weird"), "other");
    assert_eq!(state_label(RunState::Starting), "starting");
    for (state, label) in [
        (RunState::WaitingForConfig, "waiting_for_config"),
        (RunState::Off, "off"),
        (RunState::WaitingForNetwork, "waiting_for_network"),
        (RunState::BackingOff, "backing_off"),
        (RunState::WaitingForReflector, "waiting_for_reflector"),
        (RunState::Restarting, "restarting"),
        (RunState::Stopping, "stopping"),
        (RunState::Stopped, "stopped"),
        (RunState::Unknown, "unknown"),
    ] {
        assert_eq!(state_label(state), label);
    }
    for (path, class) in [
        ("/metrics", "metrics"),
        ("/api/v1/health", "health"),
        ("/api/v1/stream", "stream"),
        ("/api/v1/status/stream", "stream"),
        ("/api/v1/auth/login", "auth"),
        ("/api/v1/config", "config"),
        ("/api/v1/config/preview", "config"),
        ("/api/v1/status", "status"),
        ("/api/v1/services", "status"),
        // A restart (#112): the service's name never becomes a label.
        ("/api/v1/services/mmdvm-host/restart", "status"),
        ("/api/v1/services/anything-at-all/restart", "status"),
        ("/api/v1/about", "status"),
        ("/api/v1/https", "api_other"),
        ("/api/v1/configx", "api_other"),
        ("/", "web"),
        ("/assets/N0CALL.js", "web"),
    ] {
        assert_eq!(route_class(path), class, "{path}");
    }
    assert_eq!(exit_code(0), 0);
    assert_eq!(exit_code(0x0300), 3);
    assert_eq!(exit_code(0x0009), 137);
}

#[test]
fn only_logins_and_failures_count() {
    let m = Metrics::default();
    let mut s = Snapshot::default();
    for (ts, action) in [("t1", "linking"), ("t2", "unlinked"), ("t3", "unlinked")] {
        step(
            &m,
            &mut s,
            "dmr-gateway",
            &json!({"link": {"timestamp": ts, "action": action, "network": "BM"}}),
        );
    }
    step(
        &m,
        &mut s,
        "ysf-gateway",
        &json!({"link": {"timestamp": "t4", "action": "unlinked"}}),
    );
    let dmr = lock(&m.dmr);
    assert_eq!((dmr["BM"].logins, dmr["BM"].failures), (1, 0));
    assert_eq!(m.ysf_links.load(Ordering::Relaxed), 0);
    assert_eq!(m.ysf_failures.load(Ordering::Relaxed), 0);
}

#[test]
fn dmr_networks_beyond_the_cap_share_one_label() {
    let m = Metrics::default();
    let mut s = Snapshot::default();
    for i in 0..(MAX_NETWORKS + 2) {
        let before = s.clone();
        s.dmr_networks.insert(
            format!("net{i:02}"),
            crate::feed::NetworkLink {
                action: "linking".into(),
                state: "logged_in".into(),
                reason: None,
                module: None,
                since: "t".into(),
            },
        );
        m.observe(&before, &s);
    }
    let dmr = lock(&m.dmr);
    assert_eq!(dmr.len(), MAX_NETWORKS + 1);
    assert_eq!(dmr["other"].logins, 2);
}

#[test]
fn restarts_count_new_processes() {
    let m = Metrics::default();
    let look = |pid: Option<u64>| {
        m.sample_services(&[("dmrgateway", pid.map(|p| status(p, 0)))]);
        lock(&m.services)["dmrgateway"].restarts
    };
    assert_eq!(look(Some(10)), 0, "the first process seen");
    assert_eq!(look(Some(10)), 0, "the same one");
    assert_eq!(look(Some(0)), 0, "down");
    assert_eq!(look(None), 0, "unreadable");
    assert_eq!(look(Some(11)), 1, "a new process after it was down");
    assert_eq!(look(Some(12)), 2, "a crash between two looks");
}

#[test]
fn settings_parse_the_allowlist() {
    let s = Settings::default();
    assert!(!s.enabled(), "off until set");
    s.set(&ferrospot_config::model::Metrics {
        enabled: true,
        allow: vec!["127.0.0.1".into(), "10.0.0.0/8".into(), "bad".into()],
    });
    assert!(s.enabled());
    assert!(s.allows(Some("10.1.2.3".parse().unwrap())));
    assert!(s.allows(Some("127.0.0.1".parse().unwrap())));
    assert!(!s.allows(Some("192.168.1.1".parse().unwrap())));
    assert!(!s.allows(None), "no peer address");
}

// The endpoint through the router.

fn closed_auth() -> Arc<Auth> {
    Arc::new(Auth::new(Box::new(LocalAccounts::in_memory(
        PasswordParams::TEST,
    ))))
}

fn layout(tag: &str, metrics: &str) -> TempLayout {
    let t = TempLayout::new(tag);
    std::fs::create_dir_all(t.paths.config.parent().unwrap()).unwrap();
    std::fs::write(&t.paths.config, format!("{EXAMPLE}\n{metrics}")).unwrap();
    t
}

/// The app, its auth (with an admin, so the anonymous view is on) and a
/// signed-in cookie.
fn start(t: &TempLayout) -> (Router, String) {
    let auth = closed_auth();
    auth.identities
        .create_admin("admin", "correct horse battery")
        .unwrap();
    let (_tx, rx) = tokio::sync::watch::channel(false);
    let mut state = State::with_shutdown(
        t.paths.clone(),
        Arc::new(Recorder::default()),
        rx,
        Arc::clone(&auth),
    );
    state.metrics_sample = Duration::from_millis(10);
    assert!(auth.anonymous_reads(), "the anonymous view is on");
    let (id, _) = auth
        .sessions
        .create(Identity {
            username: "admin".into(),
            role: Role::Admin,
            source: "local",
        })
        .unwrap();
    (crate::app::router(state), format!("fsp_session={id}"))
}

fn scrape(cookie: Option<&str>, from: Option<&str>) -> Request<Body> {
    let mut req = Request::get(PATH);
    if let Some(c) = cookie {
        req = req.header(header::COOKIE, c);
    }
    let mut req = req.body(Body::empty()).unwrap();
    if let Some(addr) = from {
        req.extensions_mut()
            .insert(ConnectInfo(addr.parse::<SocketAddr>().unwrap()));
    }
    req
}

async fn send(app: &Router, req: Request<Body>) -> (StatusCode, String, String) {
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let kind = res
        .headers()
        .get(header::CONTENT_TYPE)
        .map_or_else(String::new, |v| v.to_str().unwrap().to_owned());
    let body = res.into_body().collect().await.unwrap().to_bytes();
    (status, kind, String::from_utf8(body.to_vec()).unwrap())
}

#[tokio::test]
async fn anonymous_scrapes_get_401_even_with_the_anonymous_view() {
    let t = layout("metrics-anon", "[metrics]\nenabled = true\n");
    let (app, _) = start(&t);
    let (status, _, body) = send(&app, scrape(None, Some("127.0.0.1:5000"))).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert!(body.contains("login_required"));
    // A cookie that isn't a live session is no better.
    let fake = format!("fsp_session={}", "a".repeat(64));
    let (status, _, _) = send(&app, scrape(Some(&fake), None)).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn off_by_default_and_404_while_off() {
    let t = layout("metrics-off", "");
    let (app, cookie) = start(&t);
    let (status, _, _) = send(&app, scrape(Some(&cookie), None)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    // Off with an allowlist: the allowed scraper gets 404, anyone else 401.
    let t = layout(
        "metrics-off-allow",
        "[metrics]\nenabled = false\nallow = [\"127.0.0.1\"]\n",
    );
    let (app, _) = start(&t);
    let (status, _, _) = send(&app, scrape(None, Some("127.0.0.1:5000"))).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _, _) = send(&app, scrape(None, Some("10.0.0.9:5000"))).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn a_session_or_an_allowed_address_gets_the_metrics() {
    let t = layout(
        "metrics-on",
        "[metrics]\nenabled = true\nallow = [\"127.0.0.1\", \"fd00::/8\"]\n",
    );
    let (app, cookie) = start(&t);
    let (status, kind, body) = send(&app, scrape(Some(&cookie), None)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(kind, "text/plain; version=0.0.4; charset=utf-8");
    assert!(
        body.contains("# TYPE ferrospot_build_info gauge\n"),
        "{body}"
    );
    for addr in [
        "127.0.0.1:5000",
        "[fd00::5]:5000",
        "[::ffff:127.0.0.1]:5000",
    ] {
        let (status, _, _) = send(&app, scrape(None, Some(addr))).await;
        assert_eq!(status, StatusCode::OK, "{addr}");
    }
    for addr in ["127.0.0.2:5000", "[fe80::1]:5000"] {
        let (status, _, _) = send(&app, scrape(None, Some(addr))).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{addr}");
    }
    // HEAD works like GET; other methods aren't routed.
    let head = Request::head(PATH)
        .header(header::COOKIE, &cookie)
        .body(Body::empty())
        .unwrap();
    let (status, _, _) = send(&app, head).await;
    assert_eq!(status, StatusCode::OK);
    // The requests above were counted by route class.
    let (_, _, body) = send(&app, scrape(Some(&cookie), None)).await;
    assert!(
        body.lines().any(
            |l| l.starts_with("ferrospot_http_requests_total{route=\"metrics\",code=\"2xx\"} ")
        ),
        "{body}"
    );
    // Give the restart sampler (started by the first scrape in the
    // process) a few rounds.
    tokio::time::sleep(Duration::from_millis(50)).await;
}

#[tokio::test]
async fn the_sampler_stops_when_the_metrics_go_off_or_the_server_ends() {
    let t = layout("metrics-sampler", "");
    let (_tx, rx) = tokio::sync::watch::channel(false);
    let state = Arc::new(State::with_shutdown(
        t.paths.clone(),
        Arc::new(Recorder::default()),
        rx,
        closed_auth(),
    ));
    // Off: it ends at once.
    global().sampling.store(true, Ordering::SeqCst);
    sample(Arc::downgrade(&state), Duration::from_millis(1)).await;
    // On: it looks again and again until the server goes away. (The flag
    // is shared with the other tests' samplers; only the return is checked.)
    state.metrics.set(&ferrospot_config::model::Metrics {
        enabled: true,
        allow: Vec::new(),
    });
    let task = tokio::spawn(sample(Arc::downgrade(&state), Duration::from_millis(1)));
    tokio::time::sleep(Duration::from_millis(30)).await;
    drop(state);
    tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .unwrap()
        .unwrap();
}

#[test]
fn statuses_are_read_per_managed_service() {
    let all = statuses(None);
    assert_eq!(all.len(), crate::apply::MANAGED.len());
    assert!(all.iter().all(|(_, s)| s.is_none()));
}

#[test]
fn the_metrics_setting_fails_closed() {
    let t = TempLayout::new("metrics-setting");
    assert!(!crate::apply::metrics_settings(&t.paths).enabled, "no file");
    std::fs::create_dir_all(t.paths.config.parent().unwrap()).unwrap();
    std::fs::write(&t.paths.config, "[metrics]\nenabled = true\n").unwrap();
    assert!(
        !crate::apply::metrics_settings(&t.paths).enabled,
        "a config that doesn't load"
    );
}
