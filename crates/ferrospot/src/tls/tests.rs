//! Manager tests: real listeners on loopback, real files in a temp dir.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use ferrospot_config::model::{Acme, AcmeChallenge, Https as HttpsSettings, HttpsMode};
use tokio::sync::watch;
use tower::ServiceExt as _;

use super::*;
use crate::tls::cert::tests::{self_signed_pem, temp_dir};
use crate::tls::listener::tests::{https_get, https_send};

pub(crate) fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

pub(crate) struct Harness {
    pub https: Https,
    pub http: Router,
    pub tx: watch::Sender<Option<HttpsSettings>>,
    pub allow: Arc<Allowlist>,
    pub dir: PathBuf,
    pub http_port: u16,
}

impl Harness {
    pub(crate) fn new(tag: &str, settings: Option<HttpsSettings>) -> Self {
        Self::with_env(tag, settings, settings::Env::default())
    }

    pub(crate) fn with_env(tag: &str, settings: Option<HttpsSettings>, env: settings::Env) -> Self {
        Self::build(tag, settings, env, |https| {
            Router::new()
                .route("/hello", axum::routing::get(|| async { "hello" }))
                .route("/api/v1/health", axum::routing::get(|| async { "ok" }))
                .merge(https.router())
        })
    }

    /// As `main` serves it: the app router with the HTTPS API, origin guard
    /// and security headers, behind the `Host` check.
    pub(crate) fn full_stack(tag: &str, state: crate::app::State) -> Self {
        Self::build(tag, None, settings::Env::default(), |https| {
            let allow = Arc::clone(&https.inner.allow);
            crate::app::router_with(state, https.router()).layer(
                axum::middleware::from_fn_with_state(allow, crate::host::check),
            )
        })
    }

    fn build(
        tag: &str,
        settings: Option<HttpsSettings>,
        env: settings::Env,
        app: impl FnOnce(&Https) -> Router,
    ) -> Self {
        let dir = temp_dir(tag);
        let http_port = free_port();
        let listen: SocketAddr = format!("127.0.0.1:{http_port}").parse().unwrap();
        let allow = Arc::new(Allowlist::new(listen, ""));
        let opts = Options {
            listen,
            dir: dir.join("tls"),
            env,
            files_poll: Duration::from_millis(50),
            proc_root: crate::tls::self_signed::tests::fake_proc(&dir, "hotspot", "192.0.2.10"),
            user_dir: dir.clone(),
            system_ca: dir.join("no-system-ca.pem"),
            acme_retry: Duration::from_millis(200),
        };
        let https = Https::new(opts, Arc::clone(&allow));
        let (tx, rx) = watch::channel(settings);
        let app = app(&https);
        let http = https.start(rx, app);
        Self {
            https,
            http,
            tx,
            allow,
            dir,
            http_port,
        }
    }

    /// Wait until `f(status)` holds (or fail after 10 s).
    pub(crate) async fn until(&self, what: &str, f: impl Fn(&Status) -> bool) -> Status {
        for _ in 0..400 {
            let s = self.https.status();
            if f(&s) {
                return s;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        panic!("timed out waiting for {what}: {:?}", self.https.status());
    }

    pub(crate) async fn http_get(&self, path: &str, host: &str) -> (StatusCode, Option<String>) {
        let res = self
            .http
            .clone()
            .oneshot(
                Request::get(path)
                    .header(header::HOST, host)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let location = res
            .headers()
            .get(header::LOCATION)
            .map(|l| l.to_str().unwrap().to_owned());
        (res.status(), location)
    }
}

impl Drop for Harness {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn files(port: u16) -> HttpsSettings {
    HttpsSettings {
        mode: HttpsMode::Files,
        port,
        cert_file: Some("cert.pem".into()),
        key_file: Some("/config/tls/key.pem".into()),
        ..HttpsSettings::default()
    }
}

fn write_pair(h: &Harness, cert: &str, key: &str) {
    std::fs::write(h.dir.join("cert.pem"), cert).unwrap();
    std::fs::write(h.dir.join("key.pem"), key).unwrap();
}

fn addr(port: u16) -> SocketAddr {
    SocketAddr::from(([127, 0, 0, 1], port))
}

#[tokio::test]
async fn off_by_default_and_without_config() {
    let h = Harness::new("off", None);
    let s = h.until("off", |s| s.state == State::Off).await;
    assert_eq!(s.mode, HttpsMode::Off);
    assert_eq!(s.port, None);
    assert!(s.certificate.is_none());
    // Plain HTTP is untouched.
    assert_eq!(
        h.http_get("/hello", &format!("127.0.0.1:{}", h.http_port))
            .await,
        (StatusCode::OK, None)
    );
    h.https.shutdown().await;
    // A second shutdown is a no-op.
    h.https.shutdown().await;
}

#[tokio::test]
async fn own_files_are_served_and_reloaded() {
    let port = free_port();
    let h = Harness::new("files", None);
    let (cert_a, key_a) = self_signed_pem(&["localhost", "hotspot.lan"]);
    write_pair(&h, &cert_a, &key_a);
    h.tx.send_replace(Some(files(port)));
    let s = h.until("serving", |s| s.state == State::Serving).await;
    assert_eq!(s.port, Some(port));
    let info = s.certificate.unwrap();
    assert_eq!(info.names, ["localhost", "hotspot.lan"]);
    assert!(s.last_error.is_none());
    let res = https_get(addr(port), &cert_a, "localhost", "/hello")
        .await
        .unwrap();
    assert!(res.starts_with("HTTP/1.1 200"), "{res}");
    // The certificate's names and the HTTPS port are now accepted hosts.
    assert!(h.allow.allows("hotspot.lan", true));
    assert!(h.allow.allows(&format!("localhost:{port}"), true));

    // Replace the files: the new pair is picked up without a restart.
    let (cert_b, key_b) = self_signed_pem(&["localhost", "other.lan"]);
    tokio::time::sleep(Duration::from_millis(20)).await;
    write_pair(&h, &cert_b, &key_b);
    let s = h
        .until("reload", |s| {
            s.certificate
                .as_ref()
                .is_some_and(|c| c.fingerprint_sha256 != info.fingerprint_sha256)
        })
        .await;
    assert_eq!(s.port, Some(port));
    let res = https_get(addr(port), &cert_b, "localhost", "/hello")
        .await
        .unwrap();
    assert!(res.starts_with("HTTP/1.1 200"), "{res}");
    assert!(h.allow.allows("other.lan", true));
    assert!(!h.allow.allows("hotspot.lan", true));

    // Switching off stops the listener and forgets the names.
    h.tx.send_replace(Some(HttpsSettings::default()));
    h.until("off", |s| s.state == State::Off).await;
    assert!(tokio::net::TcpStream::connect(addr(port)).await.is_err());
    assert!(!h.allow.allows("other.lan", true));
    h.https.shutdown().await;
}

#[tokio::test]
async fn broken_files_are_explained_and_old_pair_keeps_serving() {
    let port = free_port();
    let h = Harness::new("badfiles", None);
    h.tx.send_replace(Some(files(port)));
    let s = h.until("error", |s| s.state == State::Error).await;
    let e = s.last_error.unwrap();
    assert_eq!(e, cert::user_file_problem("certificate"));
    assert_ne!(e.next_step, "");
    assert!(s.last_error_at.is_some());
    assert!(tokio::net::TcpStream::connect(addr(port)).await.is_err());
    // The same problem keeps its first time.
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert_eq!(h.https.status().last_error_at, s.last_error_at);

    let (cert, key) = self_signed_pem(&["localhost"]);
    write_pair(&h, &cert, &key);
    h.until("serving", |s| {
        s.state == State::Serving && s.last_error.is_none()
    })
    .await;

    // A key that doesn't match: reported, and the good pair stays in use.
    let (_, other_key) = self_signed_pem(&["x.lan"]);
    std::fs::write(h.dir.join("key.pem"), other_key).unwrap();
    let s = h.until("mismatch", |s| s.last_error.is_some()).await;
    assert_eq!(s.state, State::Serving);
    assert!(s.last_error.unwrap().message.contains("doesn't belong"));
    let res = https_get(addr(port), &cert, "localhost", "/hello")
        .await
        .unwrap();
    assert!(res.starts_with("HTTP/1.1 200"), "{res}");
    h.https.shutdown().await;
}

#[tokio::test]
async fn expired_own_certificate_is_flagged() {
    let port = free_port();
    let h = Harness::new("expired", None);
    let mut params = rcgen::CertificateParams::new(vec!["localhost".to_owned()]).unwrap();
    params.not_before = rcgen::date_time_ymd(2000, 1, 1);
    params.not_after = rcgen::date_time_ymd(2001, 1, 1);
    let key = rcgen::KeyPair::generate().unwrap();
    let cert = params.self_signed(&key).unwrap();
    write_pair(&h, &cert.pem(), &key.serialize_pem());
    h.tx.send_replace(Some(files(port)));
    let s = h.until("serving", |s| s.state == State::Serving).await;
    assert!(s.last_error.unwrap().message.contains("expired"));
    h.https.shutdown().await;
}

#[tokio::test]
async fn port_changes_rebind_and_bad_ports_are_explained() {
    let port = free_port();
    let h = Harness::new("ports", None);
    let (cert, key) = self_signed_pem(&["localhost"]);
    write_pair(&h, &cert, &key);
    h.tx.send_replace(Some(files(port)));
    h.until("serving", |s| s.port == Some(port)).await;

    let port2 = free_port();
    h.tx.send_replace(Some(files(port2)));
    h.until("moved", |s| s.port == Some(port2)).await;
    assert!(tokio::net::TcpStream::connect(addr(port)).await.is_err());

    // A port someone else holds.
    let taken = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let busy = taken.local_addr().unwrap().port();
    h.tx.send_replace(Some(files(busy)));
    let s = h.until("busy", |s| s.state == State::Error).await;
    assert!(s.last_error.unwrap().message.contains("already used"));

    // The HTTP port itself.
    h.tx.send_replace(Some(files(h.http_port)));
    let s = h
        .until("http port", |s| {
            s.last_error
                .as_ref()
                .is_some_and(|e| e.message.contains("already the HTTP port"))
        })
        .await;
    assert_eq!(s.state, State::Error);
    h.https.shutdown().await;
}

#[tokio::test]
async fn invalid_settings_are_reported_not_served() {
    let env = settings::Env::from_lookup(|k| (k == "FSP_HTTPS_PORT").then(|| "nope".to_owned()));
    let h = Harness::with_env(
        "envbad",
        Some(HttpsSettings {
            mode: HttpsMode::SelfSigned,
            ..HttpsSettings::default()
        }),
        env,
    );
    let s = h.until("error", |s| s.state == State::Error).await;
    let e = s.last_error.unwrap();
    assert!(e.message.contains("FSP_HTTPS_PORT"), "{e:?}");
    assert_eq!(s.overridden_by_env, [] as [&str; 0]);
    h.https.shutdown().await;
}

#[tokio::test]
async fn redirect_is_opt_in_and_skips_health() {
    let port = free_port();
    let h = Harness::new("redirect", None);
    let (cert, key) = self_signed_pem(&["localhost"]);
    write_pair(&h, &cert, &key);
    let host = format!("127.0.0.1:{}", h.http_port);

    // HTTPS on, redirect off (the default): HTTP keeps serving.
    h.tx.send_replace(Some(files(port)));
    let s = h.until("serving", |s| s.state == State::Serving).await;
    assert!(!s.redirect_http);
    assert_eq!(h.http_get("/hello", &host).await, (StatusCode::OK, None));

    let mut on = files(port);
    on.redirect_http = true;
    h.tx.send_replace(Some(on));
    h.until("redirect", |s| s.redirect_http).await;
    assert_eq!(
        h.http_get("/hello?x=1", &host).await,
        (
            StatusCode::PERMANENT_REDIRECT,
            Some(format!("https://127.0.0.1:{port}/hello?x=1"))
        )
    );
    assert_eq!(
        h.http_get("/", &format!("[::1]:{}", h.http_port)).await.1,
        Some(format!("https://[::1]:{port}/"))
    );
    // Never the health check (decision 24), whatever the query.
    for path in ["/api/v1/health", "/api/v1/health?probe=1"] {
        assert_eq!(
            h.http_get(path, &host).await,
            (StatusCode::OK, None),
            "{path}"
        );
    }
    // ACME answers aren't on this listener (see challenge.rs), so their
    // path is redirected like any other.
    assert_eq!(
        h.http_get("/.well-known/acme-challenge/abc", &host).await.0,
        StatusCode::PERMANENT_REDIRECT
    );
    // A Host the allowlist refuses is left to the Host check.
    assert_eq!(h.http_get("/hello", "evil.example").await.0, StatusCode::OK);
    let res = h
        .http
        .clone()
        .oneshot(Request::get("/hello").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK, "no Host header");
    h.https.shutdown().await;
}

#[tokio::test]
async fn redirect_to_port_443_has_no_port() {
    let h = Harness::new("r443", None);
    h.https.inner.redirect_port.store(443, Ordering::Relaxed);
    h.allow
        .set_runtime(vec![Allowlist::entry("hotspot.example.org", None).unwrap()]);
    assert_eq!(
        h.http_get("/x", "hotspot.example.org").await.1,
        Some("https://hotspot.example.org/x".to_owned())
    );
    h.https.shutdown().await;
}

#[tokio::test]
async fn status_and_retry_routes() {
    let h = Harness::new("api", None);
    h.until("off", |s| s.state == State::Off).await;
    let res = h
        .http
        .clone()
        .oneshot(Request::get("/api/v1/https").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body = http_body_util::BodyExt::collect(res.into_body())
        .await
        .unwrap()
        .to_bytes();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["mode"], "off");
    assert_eq!(json["state"], "off");
    assert_eq!(json["redirect_http"], false);
    assert_eq!(json["saved"], serde_json::Value::Null, "no config yet");
    h.tx.send_replace(Some(HttpsSettings {
        port: 9443,
        ..HttpsSettings::default()
    }));
    let s = h.until("saved", |s| s.saved.is_some()).await;
    assert_eq!(s.saved.unwrap().port, 9443);
    let res = h
        .http
        .clone()
        .oneshot(
            Request::post("/api/v1/https/retry")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::ACCEPTED);
    h.https.shutdown().await;
}

#[tokio::test]
async fn a_closed_config_channel_keeps_the_last_settings() {
    let h = Harness::new("closed", None);
    let Harness { tx, .. } = &h;
    tx.send_replace(Some(HttpsSettings::default()));
    // Dropping every sender must not spin the manager.
    let https = h.https.clone();
    drop(h);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(https.status().state, State::Off);
    https.shutdown().await;
}

#[test]
fn settings_on_disk_reads_only_valid_configs() {
    let d = temp_dir("disk");
    let p = d.join("ferrospot.toml");
    assert_eq!(settings_on_disk(&p), None);
    std::fs::write(&p, "not toml [").unwrap();
    assert_eq!(settings_on_disk(&p), None);
    let base = include_str!("../../../../examples/ferrospot.toml");
    std::fs::write(&p, format!("{base}\n[web.https]\nmode = \"self_signed\"\n")).unwrap();
    assert_eq!(settings_on_disk(&p).unwrap().mode, HttpsMode::SelfSigned);
    let _ = std::fs::remove_dir_all(d);
}

#[test]
fn bind_problems_are_plain() {
    use std::io::{Error, ErrorKind};
    assert!(
        bind_problem(443, &Error::from(ErrorKind::PermissionDenied))
            .next_step
            .contains("8443")
    );
    assert!(
        bind_problem(1, &Error::from(ErrorKind::AddrNotAvailable))
            .message
            .contains("can't listen")
    );
}

#[test]
fn runtime_hosts_cover_names_ports_and_listen_ip() {
    let settings = HttpsSettings {
        mode: HttpsMode::Acme,
        extra_names: vec!["extra.lan".into()],
        acme: Some(Acme {
            domains: vec!["hotspot.example.org".into()],
            contact_email: None,
            directory_url: "https://acme.example/dir".into(),
            ca_file: None,
            accept_terms: true,
            challenge: AcmeChallenge::Http01,
            http01_port: 8081,
            renew_days_before: 30,
            dns: None,
        }),
        ..HttpsSettings::default()
    };
    let hosts = runtime_hosts(
        "192.168.1.5:8080".parse().unwrap(),
        Some(8443),
        &settings,
        None,
    );
    let has = |h: &str, p: Option<u16>| hosts.contains(&(h.to_owned(), p));
    assert!(has("extra.lan", None));
    assert!(has("hotspot.example.org", None));
    assert!(has("192.168.1.5", Some(8443)));
    assert!(has("[::1]", Some(8443)));
    // ACME domains count only in ACME mode; no port while not serving.
    let off = HttpsSettings {
        mode: HttpsMode::SelfSigned,
        ..settings
    };
    let hosts = runtime_hosts("0.0.0.0:8080".parse().unwrap(), None, &off, None);
    assert_eq!(hosts, [("extra.lan".to_owned(), None)]);
}

#[test]
fn files_mode_without_paths_waits() {
    let mut w = files::Watch::default();
    let o = w.refresh(
        &HttpsSettings {
            mode: HttpsMode::Files,
            ..HttpsSettings::default()
        },
        Duration::from_secs(1),
        Path::new("/nonexistent"),
    );
    assert!(o.cert.is_none() && o.problem.is_none());
    assert_eq!(o.next, Duration::from_secs(1));
}

#[tokio::test]
async fn self_signed_mode_generates_serves_and_survives_restart() {
    let port = free_port();
    let h = Harness::new("selfsigned-run", None);
    h.tx.send_replace(Some(HttpsSettings {
        mode: HttpsMode::SelfSigned,
        port,
        ..HttpsSettings::default()
    }));
    let s = h.until("serving", |s| s.state == State::Serving).await;
    let info = s.certificate.unwrap();
    assert!(info.self_signed);
    assert!(info.names.contains(&"hotspot.local".to_owned()));
    assert!(s.next_renewal.unwrap() < info.not_after);
    let cert = std::fs::read_to_string(h.dir.join("tls/self-signed/cert.pem")).unwrap();
    let res = https_get(addr(port), &cert, "localhost", "/hello")
        .await
        .unwrap();
    assert!(res.starts_with("HTTP/1.1 200"), "{res}");
    assert!(h.allow.allows("hotspot.local:8080", true));
    assert!(h.allow.allows("192.0.2.10", true));
    h.https.shutdown().await;
    assert!(tokio::net::TcpStream::connect(addr(port)).await.is_err());

    // A new process on the same /data serves the same certificate.
    let h2 = Harness::new("selfsigned-run2", None);
    std::fs::create_dir_all(h2.dir.join("tls")).unwrap();
    std::fs::rename(
        h.dir.join("tls/self-signed"),
        h2.dir.join("tls/self-signed"),
    )
    .unwrap();
    h2.tx.send_replace(Some(HttpsSettings {
        mode: HttpsMode::SelfSigned,
        port,
        ..HttpsSettings::default()
    }));
    let s2 = h2.until("serving", |s| s.state == State::Serving).await;
    assert_eq!(
        s2.certificate.unwrap().fingerprint_sha256,
        info.fingerprint_sha256
    );
    h2.https.shutdown().await;
}

fn acme_http01(challenge_port: u16) -> HttpsSettings {
    HttpsSettings {
        mode: HttpsMode::Acme,
        port: free_port(),
        acme: Some(Acme {
            domains: vec!["hotspot.example.org".into()],
            contact_email: None,
            // Never contacted: the attempt fails on the missing CA bundle.
            directory_url: "https://acme.invalid/dir".into(),
            ca_file: None,
            accept_terms: true,
            challenge: AcmeChallenge::Http01,
            http01_port: challenge_port,
            renew_days_before: 30,
            dns: None,
        }),
        ..HttpsSettings::default()
    }
}

/// Whether anything accepts connections on `port` (loopback).
async fn is_open(port: u16) -> bool {
    tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .is_ok()
}

#[tokio::test]
async fn challenge_listener_is_closed_outside_an_order() {
    let h = Harness::new("challenge", None);
    let cport = free_port();
    // ACME with http-01, but the order never starts (no ACME server): the
    // listener must not open, not even briefly.
    h.tx.send_replace(Some(acme_http01(cport)));
    for _ in 0..40 {
        assert!(
            !is_open(cport).await,
            "challenge port open outside an order"
        );
        assert_eq!(h.https.status().challenge_port, None);
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    // The attempt fails before any order exists (no CA file, no server).
    let s = h.until("failed attempt", |s| s.last_error.is_some()).await;
    assert_eq!(s.challenge_port, None);
    assert!(!is_open(cport).await);
    // Retries (backoff) don't open it either.
    h.https.retry();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!is_open(cport).await);
    assert_eq!(h.https.status().challenge_port, None);

    // The main router has no challenge route, even for a pending token.
    h.https.inner.challenges.set("tok_1", "tok_1.thumb");
    let res = api::router(h.https.clone())
        .oneshot(
            Request::get("/.well-known/acme-challenge/tok_1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
    h.https.inner.challenges.clear();

    // Other modes: closed too.
    let mut other = acme_http01(cport);
    other.mode = HttpsMode::SelfSigned;
    h.tx.send_replace(Some(other));
    h.until("self-signed", |s| s.state == State::Serving).await;
    assert!(!is_open(cport).await);
    assert_eq!(h.https.status().challenge_port, None);
    h.https.shutdown().await;
}

#[tokio::test]
async fn status_shows_the_challenge_listener_while_it_is_open() {
    let h = Harness::new("challenge-status", None);
    assert_eq!(h.https.status().challenge_port, None);
    h.https.inner.challenges.set_open(Some(8081));
    assert_eq!(h.https.status().challenge_port, Some(8081));
    let res = api::router(h.https.clone())
        .oneshot(Request::get("/api/v1/https").body(Body::empty()).unwrap())
        .await
        .unwrap();
    let body = http_body_util::BodyExt::collect(res.into_body())
        .await
        .unwrap()
        .to_bytes();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["challenge_port"], 8081);
    h.https.inner.challenges.set_open(None);
    assert_eq!(h.https.status().challenge_port, None);
    h.https.shutdown().await;
}

#[tokio::test]
async fn dns_secret_is_write_only_and_kept_private() {
    let h = Harness::new("dns-secret", None);
    let api = api::router(h.https.clone());
    let call = |method: &str, body: &str| {
        let req = Request::builder()
            .method(method)
            .uri("/api/v1/https/dns-secret")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_owned()))
            .unwrap();
        let api = api.clone();
        async move {
            let res = api.oneshot(req).await.unwrap();
            let status = res.status();
            let body = http_body_util::BodyExt::collect(res.into_body())
                .await
                .unwrap()
                .to_bytes();
            (status, String::from_utf8_lossy(&body).into_owned())
        }
    };
    // Built at run time, so no secret-looking literal sits in the tree.
    let secret = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, [7u8; 32]);
    let secret = secret.as_str();
    let file = h.dir.join("tls").join(acme::DNS_SECRET_FILE);

    assert_eq!(call("PUT", "nope").await.0, StatusCode::BAD_REQUEST);
    let (status, body) = call("PUT", r#"{"secret": "c2hvcnQ="}"#).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(body.contains("16 to 128"), "{body}");
    assert!(!file.exists());

    let (status, body) = call("PUT", &format!(r#"{{"secret": " {secret} "}}"#)).await;
    assert_eq!(status, StatusCode::OK);
    assert!(!body.contains(secret), "never echoed: {body}");
    assert_eq!(
        std::fs::read_to_string(&file).unwrap(),
        format!("{secret}\n")
    );
    assert_eq!(crate::tls::cert::tests::mode(&file), 0o600);
    let s = h.until("secret set", |s| s.dns_secret_set).await;
    assert!(!format!("{s:?}").contains(secret));
    // The status route never carries it either.
    let res = api::router(h.https.clone())
        .oneshot(Request::get("/api/v1/https").body(Body::empty()).unwrap())
        .await
        .unwrap();
    let body = http_body_util::BodyExt::collect(res.into_body())
        .await
        .unwrap()
        .to_bytes();
    assert!(!String::from_utf8_lossy(&body).contains(secret));

    assert_eq!(call("DELETE", "").await.0, StatusCode::NO_CONTENT);
    assert!(!file.exists());
    assert_eq!(
        call("DELETE", "").await.0,
        StatusCode::NO_CONTENT,
        "idempotent"
    );

    // Failures are reported, not hidden.
    std::fs::create_dir_all(&file).unwrap();
    let (status, body) = call("DELETE", "").await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert!(body.contains("can't be removed"), "{body}");
    // A directory in the file's place: the final rename fails.
    std::fs::write(file.join("x"), "").unwrap();
    let (status, body) = call("PUT", &format!(r#"{{"secret": "{secret}"}}"#)).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert!(body.contains("can't be saved"), "{body}");
    h.https.shutdown().await;
}

/// The response's status code and whether it carries `header` (lowercase).
fn status_and_header(res: &str, header: &str) -> (u16, bool) {
    let code = res
        .split_whitespace()
        .nth(1)
        .and_then(|c| c.parse().ok())
        .unwrap_or(0);
    let has = res
        .split("\r\n\r\n")
        .next()
        .unwrap_or("")
        .lines()
        .any(|l| l.to_ascii_lowercase().starts_with(header));
    (code, has)
}

/// The full app router (as `main` builds it) serving HTTPS with a
/// certificate for `localhost` and `hotspot.lan`; returns the HTTPS port and
/// the certificate.
async fn full_stack(tag: &str) -> (Harness, crate::apply::tests::TempLayout, u16, String) {
    let t = crate::apply::tests::TempLayout::new(tag);
    let state = crate::app::State::new(
        t.paths.clone(),
        Arc::new(crate::apply::tests::Recorder::default()),
    );
    let h = Harness::full_stack(tag, state);
    let port = free_port();
    let (cert, key) = self_signed_pem(&["localhost", "hotspot.lan"]);
    write_pair(&h, &cert, &key);
    h.tx.send_replace(Some(files(port)));
    h.until("serving", |s| s.state == State::Serving).await;
    (h, t, port, cert)
}

/// One request over HTTPS; returns the raw response.
async fn send(
    port: u16,
    cert: &str,
    host: &str,
    method: &str,
    path: &str,
    origin: Option<&str>,
) -> String {
    let origin = origin.map_or(String::new(), |o| format!("Origin: {o}\r\n"));
    let req = format!(
        "{method} {path} HTTP/1.1\r\nHost: {host}\r\n{origin}Content-Length: 0\r\nConnection: close\r\n\r\n"
    );
    https_send(addr(port), cert, "localhost", &req)
        .await
        .unwrap()
}

/// #73's security headers and Origin check on the HTTPS listener, the
/// HTTPS API routes included.
#[tokio::test]
async fn https_port_gets_the_origin_check_and_security_headers() {
    let (h, _t, port, cert) = full_stack("stack-origin").await;
    let local = format!("localhost:{port}");

    // Status over HTTPS: allowed, with #73's headers and no caching.
    let res = send(port, &cert, &local, "GET", "/api/v1/https", None).await;
    assert_eq!(
        status_and_header(&res, "x-frame-options:"),
        (200, true),
        "{res}"
    );
    assert!(
        status_and_header(&res, "content-security-policy:").1,
        "{res}"
    );
    assert!(
        status_and_header(&res, "cache-control: no-store").1,
        "{res}"
    );
    // So is the rest of the app.
    let res = send(port, &cert, &local, "GET", "/api/v1/health", None).await;
    assert_eq!(
        status_and_header(&res, "x-content-type-options:"),
        (200, true),
        "{res}"
    );

    // Same-origin writes from the HTTPS page pass, on the HTTPS port and on a
    // certificate name (default port 443).
    let origin = format!("https://localhost:{port}");
    let res = send(
        port,
        &cert,
        &local,
        "POST",
        "/api/v1/https/retry",
        Some(&origin),
    )
    .await;
    assert_eq!(status_and_header(&res, "").0, 202, "{res}");
    let res = send(
        port,
        &cert,
        "hotspot.lan",
        "POST",
        "/api/v1/https/retry",
        Some("https://hotspot.lan"),
    )
    .await;
    assert_eq!(status_and_header(&res, "").0, 202, "{res}");

    // Cross-site, wrong-port and opaque origins are refused on HTTPS routes.
    for bad in [
        "https://evil.example".to_owned(),
        format!("https://localhost:{}", h.http_port),
        format!("http://localhost:{}", h.http_port),
        "https://hotspot.lan:444".to_owned(),
        "null".to_owned(),
    ] {
        let res = send(
            port,
            &cert,
            &local,
            "POST",
            "/api/v1/https/retry",
            Some(&bad),
        )
        .await;
        assert_eq!(status_and_header(&res, "").0, 403, "{bad}: {res}");
        assert!(status_and_header(&res, "x-frame-options:").1, "{res}");
    }
    for (method, path) in [
        ("DELETE", "/api/v1/https/dns-secret"),
        ("PUT", "/api/v1/https/settings"),
    ] {
        let res = send(
            port,
            &cert,
            &local,
            method,
            path,
            Some("https://evil.example"),
        )
        .await;
        assert_eq!(status_and_header(&res, "").0, 403, "{path}: {res}");
    }
    h.https.shutdown().await;
}

/// #73's Host check on the HTTPS listener: the HTTPS port and the
/// certificate's names count over TLS only.
#[tokio::test]
async fn https_port_gets_the_host_check() {
    let (h, _t, port, cert) = full_stack("stack-host").await;
    let local = format!("localhost:{port}");
    let get = |host: String| {
        let cert = cert.clone();
        async move {
            status_and_header(
                &send(port, &cert, &host, "GET", "/api/v1/https", None).await,
                "",
            )
            .0
        }
    };
    assert_eq!(get(local.clone()).await, 200);
    assert_eq!(get("evil.example".to_owned()).await, 403);
    // Certificate names match any port; the loopback IP only the HTTPS one.
    assert_eq!(get(format!("127.0.0.1:{port}")).await, 200);
    assert_eq!(
        get(format!("127.0.0.1:{}", port.wrapping_add(1))).await,
        403
    );

    // On plain HTTP, the HTTPS port and the certificate's names don't count.
    assert_eq!(
        h.http_get("/api/v1/https", &local).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        h.http_get("/api/v1/https", "hotspot.lan").await.0,
        StatusCode::FORBIDDEN
    );
    let http = format!("localhost:{}", h.http_port);
    assert_eq!(h.http_get("/api/v1/https", &http).await.0, StatusCode::OK);
    h.https.shutdown().await;
}

#[test]
fn production_options() {
    let listen: SocketAddr = "192.0.2.1:8080".parse().unwrap();
    let o = Options::new(listen, PathBuf::from("/data/tls"));
    assert_eq!(o.listen, listen);
    assert_eq!(o.dir, PathBuf::from("/data/tls"));
    assert_eq!(o.files_poll, Duration::from_secs(30));
    assert_eq!(o.proc_root, PathBuf::from("/proc"));
    assert_eq!(o.system_ca, PathBuf::from(acme::SYSTEM_CA_BUNDLE));
    assert_eq!(o.acme_retry, Duration::from_mins(15));
}
