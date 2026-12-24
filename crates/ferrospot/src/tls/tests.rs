//! Manager tests: real listeners on loopback, real files in a temp dir.

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use ferrospot_config::model::Https as HttpsSettings;
use tokio::sync::watch;
use tower::ServiceExt as _;

use super::*;
use crate::tls::cert::tests::{self_signed_pem, temp_dir};
use crate::tls::listener::tests::{https_get, https_send};

/// A loopback port nothing listens on, never the same one twice in this test
/// process. The OS can hand a port that was just released out again, so a
/// test that took one port for HTTPS and its harness another for HTTP (or a
/// test running alongside) could get the same number, and the HTTPS bind
/// then failed with the manager in `Error` (#287's CI run 50540980779).
pub(crate) fn free_port() -> u16 {
    static GIVEN: std::sync::Mutex<std::collections::BTreeSet<u16>> =
        std::sync::Mutex::new(std::collections::BTreeSet::new());
    loop {
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        if GIVEN.lock().unwrap().insert(port) {
            return port;
        }
    }
}

#[test]
fn free_ports_are_never_handed_out_twice() {
    let ports: std::collections::BTreeSet<u16> = (0..200).map(|_| free_port()).collect();
    assert_eq!(ports.len(), 200);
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
                .route(
                    "/via-tls",
                    axum::routing::get(|req: axum::extract::Request| async move {
                        let tls = req.extensions().get::<crate::host::ViaTls>().is_some();
                        format!("via-tls={tls}")
                    }),
                )
                .merge(https.router())
        })
    }

    /// As `main` serves it ([`Https::serve`]): the app router with the
    /// HTTPS API, sign-in, origin guard and security headers, behind the
    /// proxy resolution and the `Host` check.
    pub(crate) fn full_stack(tag: &str, state: crate::app::State) -> Self {
        let proxy = Arc::clone(&state.proxy);
        Self::build_with(
            tag,
            None,
            settings::Env::default(),
            |https| crate::app::router_with(state, https.router()),
            Some(proxy),
        )
    }

    fn build(
        tag: &str,
        settings: Option<HttpsSettings>,
        env: settings::Env,
        app: impl FnOnce(&Https) -> Router,
    ) -> Self {
        Self::build_with(tag, settings, env, app, None)
    }

    /// With `proxy`, `app` is served as `main` serves it; without, bare.
    fn build_with(
        tag: &str,
        settings: Option<HttpsSettings>,
        env: settings::Env,
        app: impl FnOnce(&Https) -> Router,
        proxy: Option<Arc<crate::proxy::Settings>>,
    ) -> Self {
        let dir = temp_dir(tag);
        let http_port = free_port();
        let listen: SocketAddr = format!("127.0.0.1:{http_port}").parse().unwrap();
        let allow = Arc::new(Allowlist::new(listen, ""));
        let opts = Options {
            listen,
            env,
            files_poll: Duration::from_millis(50),
            tls_dir: dir.join("tls"),
            proc_root: crate::tls::self_signed::tests::fake_proc(&dir, "hotspot", "192.168.1.50"),
        };
        let https = Https::new(opts, Arc::clone(&allow));
        let (tx, rx) = watch::channel(settings);
        let app = app(&https);
        let http = if let Some(proxy) = proxy {
            https.serve(rx, app, proxy)
        } else {
            https.start(rx, app.clone());
            https.redirect(app)
        };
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

    /// Settings naming `cert.pem` and `key.pem` in this harness's folder.
    pub(crate) fn files(&self, port: u16) -> HttpsSettings {
        files_in(&self.dir, port)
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

/// Settings naming `cert.pem` and `key.pem` in `dir`.
fn files_in(dir: &Path, port: u16) -> HttpsSettings {
    HttpsSettings {
        port,
        cert_file: Some(dir.join("cert.pem").to_str().unwrap().to_owned()),
        key_file: Some(dir.join("key.pem").to_str().unwrap().to_owned()),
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
    assert!(!s.enabled);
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
    h.tx.send_replace(Some(h.files(port)));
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
    h.tx.send_replace(Some(h.files(port)));
    let s = h.until("error", |s| s.state == State::Error).await;
    let e = s.last_error.unwrap();
    assert_eq!(e, cert::user_file_problem(cert::PemFile::Certificate));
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

/// A PEM pair for `localhost` valid from `from` to `until` (Unix seconds).
fn pair_valid(from: i64, until: i64) -> (String, String) {
    let mut params = rcgen::CertificateParams::new(vec!["localhost".to_owned()]).unwrap();
    let epoch = rcgen::date_time_ymd(1970, 1, 1);
    params.not_before = epoch + Duration::from_secs(u64::try_from(from).unwrap());
    params.not_after = epoch + Duration::from_secs(u64::try_from(until).unwrap());
    let key = rcgen::KeyPair::generate().unwrap();
    let cert = params.self_signed(&key).unwrap();
    (cert.pem(), key.serialize_pem())
}

/// An expired pair is refused: at the start the HTTPS port stays closed,
/// and as a renewal it leaves the old pair serving.
#[tokio::test]
async fn expired_files_are_refused() {
    let port = free_port();
    let h = Harness::new("expired", None);
    let (old_cert, old_key) = pair_valid(946_684_800, 978_307_200); // 2000 to 2001
    write_pair(&h, &old_cert, &old_key);
    h.tx.send_replace(Some(h.files(port)));
    let s = h.until("error", |s| s.state == State::Error).await;
    assert!(s.last_error.unwrap().message.contains("expired"));
    assert!(s.certificate.is_none());
    assert!(tokio::net::TcpStream::connect(addr(port)).await.is_err());

    let (cert, key) = self_signed_pem(&["localhost"]);
    write_pair(&h, &cert, &key);
    let s = h
        .until("serving", |s| {
            s.state == State::Serving && s.last_error.is_none()
        })
        .await;
    let good = s.certificate.unwrap().fingerprint_sha256;

    write_pair(&h, &old_cert, &old_key);
    let s = h.until("refused", |s| s.last_error.is_some()).await;
    assert_eq!(s.state, State::Serving);
    assert!(s.last_error.unwrap().message.contains("expired"));
    assert_eq!(s.certificate.unwrap().fingerprint_sha256, good);
    let res = https_get(addr(port), &cert, "localhost", "/hello")
        .await
        .unwrap();
    assert!(res.starts_with("HTTP/1.1 200"), "{res}");
    h.https.shutdown().await;
}

/// A certificate that expires while it is served is flagged until renewed.
#[tokio::test]
async fn a_certificate_expiring_while_served_is_flagged() {
    let port = free_port();
    let h = Harness::new("expiring", None);
    let (cert, key) = pair_valid(now() - 60, now() + 2);
    write_pair(&h, &cert, &key);
    h.tx.send_replace(Some(h.files(port)));
    let s = h.until("serving", |s| s.state == State::Serving).await;
    assert!(s.last_error.is_none());
    let s = h.until("flagged", |s| s.last_error.is_some()).await;
    assert_eq!(s.state, State::Serving);
    assert!(
        s.last_error
            .unwrap()
            .message
            .contains("browsers will refuse")
    );
    h.https.shutdown().await;
}

/// A certificate that isn't valid yet (a wrong clock) is served but flagged.
#[tokio::test]
async fn a_certificate_not_valid_yet_is_flagged() {
    let port = free_port();
    let h = Harness::new("future", None);
    let (cert, key) = pair_valid(now() + 3600, now() + 86_400);
    write_pair(&h, &cert, &key);
    h.tx.send_replace(Some(h.files(port)));
    let s = h
        .until("flagged", |s| {
            s.state == State::Serving && s.last_error.is_some()
        })
        .await;
    let e = s.last_error.unwrap();
    assert!(e.message.contains("isn't valid yet"), "{e:?}");
    assert!(e.next_step.contains("clock"), "{e:?}");
    h.https.shutdown().await;
}

/// `self_signed`: FerroSpot makes a certificate, serves it with its pin,
/// gives way to own files, and comes back with the same key.
#[tokio::test]
async fn self_signed_is_served_and_own_files_win() {
    let port = free_port();
    let h = Harness::new("selfsigned", None);
    let self_signed = HttpsSettings {
        port,
        self_signed: true,
        ..HttpsSettings::default()
    };
    h.tx.send_replace(Some(self_signed.clone()));
    let s = h.until("serving", |s| s.state == State::Serving).await;
    assert!(s.enabled);
    assert_eq!(s.source, Some(Source::SelfSigned));
    assert!(s.last_error.is_none());
    let info = s.certificate.unwrap();
    assert!(info.self_signed);
    assert!(info.names.contains(&"hotspot.local".to_owned()));
    assert_eq!(info.spki_sha256.len(), 32 * 3 - 1);
    let stored = std::fs::read_to_string(h.dir.join("tls/self-signed/cert.pem")).unwrap();
    let res = https_get(addr(port), &stored, "localhost", "/hello")
        .await
        .unwrap();
    assert!(res.starts_with("HTTP/1.1 200"), "{res}");
    assert!(h.allow.allows("hotspot.local", true));

    // Own files set as well: they win.
    let (cert, key) = self_signed_pem(&["localhost", "own.lan"]);
    write_pair(&h, &cert, &key);
    h.tx.send_replace(Some(HttpsSettings {
        self_signed: true,
        ..h.files(port)
    }));
    let s = h
        .until("files", |s| {
            s.source == Some(Source::Files) && s.certificate.is_some()
        })
        .await;
    assert_eq!(s.certificate.unwrap().names, ["localhost", "own.lan"]);
    let res = https_get(addr(port), &cert, "localhost", "/hello")
        .await
        .unwrap();
    assert!(res.starts_with("HTTP/1.1 200"), "{res}");

    // Back to self-signed only: the same key, so the same pin.
    h.tx.send_replace(Some(self_signed));
    let s = h
        .until("self-signed again", |s| {
            s.source == Some(Source::SelfSigned) && s.certificate.is_some()
        })
        .await;
    assert_eq!(s.certificate.unwrap().spki_sha256, info.spki_sha256);
    h.https.shutdown().await;
}

#[tokio::test]
async fn port_changes_rebind_and_bad_ports_are_explained() {
    let port = free_port();
    let h = Harness::new("ports", None);
    let (cert, key) = self_signed_pem(&["localhost"]);
    write_pair(&h, &cert, &key);
    h.tx.send_replace(Some(h.files(port)));
    h.until("serving", |s| s.port == Some(port)).await;

    let port2 = free_port();
    h.tx.send_replace(Some(h.files(port2)));
    h.until("moved", |s| s.port == Some(port2)).await;
    assert!(tokio::net::TcpStream::connect(addr(port)).await.is_err());

    // A port someone else holds.
    let taken = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let busy = taken.local_addr().unwrap().port();
    h.tx.send_replace(Some(h.files(busy)));
    let s = h.until("busy", |s| s.state == State::Error).await;
    let e = s.last_error.unwrap();
    assert!(e.message.contains("already used"));
    assert_eq!(e.code, Code::PortInUse);
    assert_eq!(e.params["port"], busy.to_string());

    // The HTTP port itself.
    h.tx.send_replace(Some(h.files(h.http_port)));
    let s = h
        .until("http port", |s| {
            s.last_error
                .as_ref()
                .is_some_and(|e| e.message.contains("already the HTTP port"))
        })
        .await;
    assert_eq!(s.state, State::Error);
    let e = s.last_error.unwrap();
    assert_eq!(e.code, Code::PortIsHttp);
    assert_eq!(e.params["port"], h.http_port.to_string());
    h.https.shutdown().await;
}

#[tokio::test]
async fn invalid_settings_are_reported_not_served() {
    let env = settings::Env::from_lookup(|k| (k == "FSP_TLS_PORT").then(|| "nope".to_owned()));
    let h = Harness::with_env(
        "envbad",
        Some(files_in(Path::new("/nonexistent"), free_port())),
        env,
    );
    let s = h.until("error", |s| s.state == State::Error).await;
    let e = s.last_error.unwrap();
    assert!(e.message.contains("FSP_TLS_PORT"), "{e:?}");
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
    h.tx.send_replace(Some(h.files(port)));
    let s = h.until("serving", |s| s.state == State::Serving).await;
    assert!(!s.redirect_http);
    assert_eq!(h.http_get("/hello", &host).await, (StatusCode::OK, None));

    let mut on = h.files(port);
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
    // No other path is special: everything else is redirected.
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
async fn status_route() {
    let h = Harness::new("api", None);
    h.until("off", |s| s.state == State::Off).await;
    let get = || async {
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
        serde_json::from_slice::<serde_json::Value>(&body).unwrap()
    };
    let json = get().await;
    assert_eq!(json["enabled"], false);
    assert_eq!(json["state"], "off");
    assert_eq!(json["redirect_http"], false);
    assert_eq!(json["certificate"], serde_json::Value::Null);
    let (cert, key) = self_signed_pem(&["localhost"]);
    write_pair(&h, &cert, &key);
    h.tx.send_replace(Some(h.files(free_port())));
    h.until("serving", |s| s.state == State::Serving).await;
    let json = get().await;
    assert_eq!(json["enabled"], true);
    assert_eq!(json["certificate"]["names"][0], "localhost");
    // Never the key, not even its file name.
    let text = json.to_string();
    assert!(
        !text.contains("PRIVATE KEY") && !text.contains("key.pem"),
        "{text}"
    );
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
    std::fs::write(&p, format!("{base}\n[web.tls]\nport = 9443\n")).unwrap();
    assert_eq!(settings_on_disk(&p).unwrap().port, 9443);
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
    let other = bind_problem(1, &Error::from(ErrorKind::AddrNotAvailable));
    assert!(other.message.contains("can't listen"));
    assert_eq!(other.code, Code::ListenFailed);
    assert_eq!(other.params["port"], "1");
    assert_eq!(
        other.params["detail"],
        ErrorKind::AddrNotAvailable.to_string()
    );
    let denied = bind_problem(443, &Error::from(ErrorKind::PermissionDenied));
    assert_eq!(denied.code, Code::PortDenied);
    assert_eq!(denied.params["port"], "443");
    assert_eq!(
        bind_problem(8443, &Error::from(ErrorKind::AddrInUse)).code,
        Code::PortInUse
    );
}

#[test]
fn problems_serialise_code_and_params() {
    let p = Problem::new(Code::PortInUse, "m", "n").with("port", &8443);
    assert_eq!(
        serde_json::to_value(&p).unwrap(),
        serde_json::json!({
            "code": "portInUse",
            "params": { "port": "8443" },
            "message": "m",
            "next_step": "n",
        })
    );
    let bare = serde_json::to_value(Problem::new(Code::KeyMismatch, "m", "n")).unwrap();
    assert_eq!(bare["code"], "keyMismatch");
    assert_eq!(bare["params"], serde_json::json!({}));
}

/// Every code has its problem and next step in the web catalogue
/// (decision 57), so the UI never falls back to English for a known code.
#[test]
fn every_problem_code_is_in_the_web_catalogue() {
    let en: serde_json::Value =
        serde_json::from_str(include_str!("../../../../web/src/i18n/en.json")).unwrap();
    let mut seen = std::collections::BTreeSet::new();
    for code in Code::ALL {
        let name = serde_json::to_value(code).unwrap();
        let name = name.as_str().unwrap().to_owned();
        assert!(seen.insert(name.clone()), "{name} twice");
        for key in [
            format!("settings.https.problem.{name}"),
            format!("settings.https.problem.{name}Next"),
        ] {
            assert!(en[&key].is_string(), "en.json has no {key}");
            assert!(en[format!("@{key}")].is_object(), "{key} has no note");
        }
    }
    // And nothing in the catalogue names a code that doesn't exist.
    let keys = en.as_object().unwrap().keys();
    let stale: Vec<_> = keys
        .filter_map(|k| k.strip_prefix("settings.https.problem."))
        .map(|k| k.strip_suffix("Next").unwrap_or(k))
        .filter(|k| !seen.contains(*k))
        .collect();
    assert!(stale.is_empty(), "no such codes: {stale:?}");
}

#[test]
fn runtime_hosts_cover_names_ports_and_listen_ip() {
    let settings = HttpsSettings {
        extra_names: vec!["extra.lan".into()],
        ..HttpsSettings::default()
    };
    let (cert, key) = self_signed_pem(&["hotspot.example.org"]);
    let info = cert::from_pem(cert.as_bytes(), key.as_bytes())
        .unwrap()
        .info;
    let hosts = runtime_hosts(
        "192.168.1.5:8080".parse().unwrap(),
        Some(8443),
        &settings,
        Some(&info),
    );
    let has = |h: &str, p: Option<u16>| hosts.contains(&(h.to_owned(), p));
    assert!(has("extra.lan", None));
    assert!(has("hotspot.example.org", None));
    assert!(has("192.168.1.5", Some(8443)));
    assert!(has("[::1]", Some(8443)));
    // No port while not serving, and an unspecified listen IP adds nothing.
    let hosts = runtime_hosts("0.0.0.0:8080".parse().unwrap(), None, &settings, None);
    assert_eq!(hosts, [("extra.lan".to_owned(), None)]);
}

#[test]
fn the_watch_waits_without_both_paths() {
    let mut w = files::Watch::default();
    let o = w.refresh(&HttpsSettings::default(), Duration::from_secs(1), now());
    assert!(o.cert.is_none() && o.problem.is_none());
    assert_eq!(o.next, Duration::from_secs(1));
}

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
    h.tx.send_replace(Some(h.files(port)));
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
/// HTTPS status route included.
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

    // Same-origin writes from the HTTPS page get past the Origin check (the
    // route then wants TOML: 415), on the HTTPS port and on a certificate
    // name (default port 443).
    let write = "/api/v1/config/validate";
    let origin = format!("https://localhost:{port}");
    let res = send(port, &cert, &local, "POST", write, Some(&origin)).await;
    assert_eq!(status_and_header(&res, "").0, 415, "{res}");
    let res = send(
        port,
        &cert,
        "hotspot.lan",
        "POST",
        write,
        Some("https://hotspot.lan"),
    )
    .await;
    assert_eq!(status_and_header(&res, "").0, 415, "{res}");

    // Cross-site, wrong-port and opaque origins are refused.
    for bad in [
        "https://evil.example".to_owned(),
        format!("https://localhost:{}", h.http_port),
        format!("http://localhost:{}", h.http_port),
        "https://hotspot.lan:444".to_owned(),
        "null".to_owned(),
    ] {
        let res = send(port, &cert, &local, "POST", write, Some(&bad)).await;
        assert_eq!(status_and_header(&res, "").0, 403, "{bad}: {res}");
        assert!(status_and_header(&res, "x-frame-options:").1, "{res}");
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
    let o = Options::new(listen);
    assert_eq!(o.listen, listen);
    assert_eq!(o.files_poll, Duration::from_secs(30));
}

/// `ViaTls` is the one TLS marker (decision 24): the same router, served on
/// a real plain listener as `main` does and on the HTTPS listener, sees it
/// only over TLS.
#[tokio::test]
async fn only_the_https_listener_marks_requests() {
    let h = Harness::new("marker", None);
    let (cert, key) = self_signed_pem(&["localhost"]);
    write_pair(&h, &cert, &key);
    let port = free_port();
    h.tx.send_replace(Some(h.files(port)));
    h.until("serving", |s| s.state == State::Serving).await;

    let plain = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let plain_addr = plain.local_addr().unwrap();
    let app = h
        .http
        .clone()
        .into_make_service_with_connect_info::<SocketAddr>();
    let server = tokio::spawn(async move { axum::serve(plain, app).await });
    let mut conn = tokio::net::TcpStream::connect(plain_addr).await.unwrap();
    let req = format!(
        "GET /via-tls HTTP/1.1\r\nHost: localhost:{}\r\nConnection: close\r\n\r\n",
        plain_addr.port()
    );
    tokio::io::AsyncWriteExt::write_all(&mut conn, req.as_bytes())
        .await
        .unwrap();
    let mut res = String::new();
    tokio::io::AsyncReadExt::read_to_string(&mut conn, &mut res)
        .await
        .unwrap();
    assert!(res.ends_with("via-tls=false"), "{res}");
    server.abort();

    let res = https_get(addr(port), &cert, "localhost", "/via-tls")
        .await
        .unwrap();
    assert!(res.ends_with("via-tls=true"), "{res}");
    h.https.shutdown().await;
}

// --- Behind a reverse proxy (#205) --------------------------------------------

/// The trusted proxy in these tests.
const PROXY: &str = "10.0.0.2";

/// Proxy settings trusting [`PROXY`], with `public_url` if given.
fn proxy_settings(public_url: Option<&str>) -> Arc<crate::proxy::Settings> {
    let settings = Arc::new(crate::proxy::Settings::new(crate::proxy::Env::default()));
    settings.set(&ferrospot_config::model::Web {
        trusted_proxies: vec![PROXY.into()],
        public_url: public_url.map(str::to_owned),
        ..ferrospot_config::model::Web::default()
    });
    settings
}

/// `app` on plain HTTP as `main` serves it: the proxy resolution, the
/// redirect, the `Host` check.
fn plain_edge(h: &Harness, app: Router, proxy: Arc<crate::proxy::Settings>) -> Router {
    crate::proxy::edge_with(app, Arc::clone(&h.allow), proxy, |r| h.https.redirect(r))
}

/// A bare app with the HTTPS status route.
fn bare_app(h: &Harness) -> Router {
    Router::new()
        .route("/hello", axum::routing::get(|| async { "hello" }))
        .route("/api/v1/health", axum::routing::get(|| async { "ok" }))
        .merge(h.https.router())
}

/// One request from `peer` with `headers`; the status, `Location` and
/// body.
async fn from_peer(
    app: &Router,
    path: &str,
    peer: &str,
    headers: &[(&str, &str)],
) -> (StatusCode, Option<String>, String) {
    let mut b = Request::get(path);
    for (k, v) in headers {
        b = b.header(*k, *v);
    }
    let mut req = b.body(Body::empty()).unwrap();
    req.extensions_mut().insert(axum::extract::ConnectInfo(
        format!("{peer}:40000").parse::<SocketAddr>().unwrap(),
    ));
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let location = res
        .headers()
        .get(header::LOCATION)
        .map(|l| l.to_str().unwrap().to_owned());
    let body = http_body_util::BodyExt::collect(res.into_body())
        .await
        .unwrap()
        .to_bytes();
    (
        status,
        location,
        String::from_utf8_lossy(&body).into_owned(),
    )
}

#[tokio::test]
async fn a_trusted_proxys_https_is_not_redirected() {
    let h = Harness::new("r-proxy", None);
    let app = plain_edge(&h, bare_app(&h), proxy_settings(None));
    let host = format!("127.0.0.1:{}", h.http_port);
    let ours = "https://127.0.0.1:8443/hello".to_owned();
    let get = |peer: &'static str, proto: Option<&'static str>| {
        let (app, host) = (app.clone(), host.clone());
        async move {
            let mut headers = vec![("host", host.as_str())];
            if let Some(p) = proto {
                headers.push(("x-forwarded-proto", p));
            }
            let (status, location, _) = from_peer(&app, "/hello", peer, &headers).await;
            (status, location)
        }
    };

    // Redirect off (the default): everything is served, as before.
    assert_eq!(get(PROXY, Some("https")).await, (StatusCode::OK, None));
    assert_eq!(get(PROXY, Some("http")).await, (StatusCode::OK, None));
    assert_eq!(get("192.168.1.9", None).await, (StatusCode::OK, None));

    h.https.inner.redirect_port.store(8443, Ordering::Relaxed);
    // The browser is on HTTPS at the proxy: served, no loop.
    assert_eq!(get(PROXY, Some("https")).await, (StatusCode::OK, None));
    // The proxy says plain http, or nothing: redirected as before.
    let redirected = (StatusCode::PERMANENT_REDIRECT, Some(ours));
    assert_eq!(get(PROXY, Some("http")).await, redirected);
    assert_eq!(get(PROXY, None).await, redirected);
    // Anyone else can't claim HTTPS.
    assert_eq!(get("192.168.1.9", Some("https")).await, redirected);
    assert_eq!(get("192.168.1.9", None).await, redirected);
    // The health check stays unredirected.
    let (status, location, _) =
        from_peer(&app, "/api/v1/health", "192.168.1.9", &[("host", &host)]).await;
    assert_eq!((status, location), (StatusCode::OK, None));

    // An https public URL is the proxy's word for every request through it.
    let app = plain_edge(
        &h,
        bare_app(&h),
        proxy_settings(Some("https://hotspot.example.net")),
    );
    let (status, location, _) = from_peer(&app, "/hello", PROXY, &[("host", &host)]).await;
    assert_eq!((status, location), (StatusCode::OK, None));
    let (status, _, _) = from_peer(&app, "/hello", "192.168.1.9", &[("host", &host)]).await;
    assert_eq!(status, StatusCode::PERMANENT_REDIRECT);
    h.https.shutdown().await;
}

#[tokio::test]
async fn the_status_route_reports_the_proxy() {
    let h = Harness::new("api-proxy", None);
    let host = format!("127.0.0.1:{}", h.http_port);
    let json = |body: &str| serde_json::from_str::<serde_json::Value>(body).unwrap();

    // Without the proxy layer (and with no trust): nothing is trusted.
    let (status, _, body) = from_peer(&h.http, "/api/v1/https", "127.0.0.1", &[]).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        json(&body)["proxy"],
        serde_json::json!({ "trusted": 0, "public_url": null, "via_https": false })
    );

    let app = plain_edge(&h, bare_app(&h), proxy_settings(None));
    // A direct request.
    let (status, _, body) = from_peer(&app, "/api/v1/https", "127.0.0.1", &[("host", &host)]).await;
    assert_eq!(status, StatusCode::OK);
    let direct = json(&body);
    assert_eq!(
        direct["proxy"],
        serde_json::json!({ "trusted": 1, "public_url": null, "via_https": false })
    );
    // The existing fields are unchanged.
    assert_eq!(direct["state"], "off");
    assert_eq!(direct["redirect_http"], false);
    // Through the trusted proxy over HTTPS, and over plain HTTP.
    let https = [("host", host.as_str()), ("x-forwarded-proto", "https")];
    let (_, _, body) = from_peer(&app, "/api/v1/https", PROXY, &https).await;
    assert_eq!(json(&body)["proxy"]["via_https"], true);
    let http = [("host", host.as_str()), ("x-forwarded-proto", "http")];
    let (_, _, body) = from_peer(&app, "/api/v1/https", PROXY, &http).await;
    assert_eq!(json(&body)["proxy"]["via_https"], false);
    // An untrusted peer can't claim it.
    let (_, _, body) = from_peer(&app, "/api/v1/https", "192.168.1.9", &https).await;
    assert_eq!(json(&body)["proxy"]["via_https"], false);

    // With a public URL, path and port kept, default port dropped.
    for (url, shown) in [
        (
            "https://hotspot.example.net/",
            "https://hotspot.example.net",
        ),
        (
            "http://Hotspot.example.net:8000/ferrospot",
            "http://hotspot.example.net:8000/ferrospot",
        ),
    ] {
        let app = plain_edge(&h, bare_app(&h), proxy_settings(Some(url)));
        // public_url's path is where the app is served (#205 part B).
        let path = if url.ends_with("/ferrospot") {
            "/ferrospot/api/v1/https"
        } else {
            "/api/v1/https"
        };
        let (status, _, body) = from_peer(&app, path, "127.0.0.1", &[("host", &host)]).await;
        assert_eq!(status, StatusCode::OK, "{url}");
        assert_eq!(json(&body)["proxy"]["public_url"], shown, "{url}");
    }
    h.https.shutdown().await;
}

/// The route is signed in only (decision 53): a viewer gets none of it, the
/// proxy fields included, even through a trusted proxy over HTTPS.
#[tokio::test]
async fn viewers_get_no_https_status() {
    let h = Harness::new("api-viewer", None);
    let t = crate::apply::tests::TempLayout::new("api-viewer-state");
    let auth = Arc::new(crate::auth::Auth::new(Box::new(
        crate::auth::LocalAccounts::in_memory(crate::auth::PasswordParams::TEST),
    )));
    auth.identities
        .create_admin("admin", "correct horse battery")
        .unwrap();
    assert!(auth.anonymous_reads(), "the anonymous view is on");
    let (_tx, rx) = watch::channel(false);
    let state = crate::app::State::with_shutdown(
        t.paths.clone(),
        Arc::new(crate::apply::tests::Recorder::default()),
        rx,
        auth,
    );
    let app = crate::app::router_with(state, h.https.router());
    let app = plain_edge(&h, app, proxy_settings(Some("https://hotspot.example.net")));
    let host = format!("127.0.0.1:{}", h.http_port);
    let https = [("host", host.as_str()), ("x-forwarded-proto", "https")];
    let (status, _, body) = from_peer(&app, "/api/v1/https", PROXY, &https).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert!(!body.contains("hotspot.example.net"), "{body}");
    // The dashboard itself is open to viewers.
    let (status, _, _) = from_peer(&app, "/api/v1/status", PROXY, &https).await;
    assert_eq!(status, StatusCode::OK);
    h.https.shutdown().await;
}

/// Under a base path (#205 part B) the redirect keeps it, and the health
/// check is left alone at the mount and at the root.
#[tokio::test]
async fn the_redirect_keeps_the_base_path() {
    let h = Harness::new("r-base", None);
    let settings = Arc::new(crate::proxy::Settings::new(crate::proxy::Env::default()));
    settings.set(&ferrospot_config::model::Web {
        base_path: Some("/ferrospot".into()),
        ..ferrospot_config::model::Web::default()
    });
    let app = plain_edge(&h, bare_app(&h), settings);
    let host = format!("127.0.0.1:{}", h.http_port);
    h.https.inner.redirect_port.store(8443, Ordering::Relaxed);
    let (status, location, _) = from_peer(
        &app,
        "/ferrospot/hello?x=1",
        "192.168.1.9",
        &[("host", &host)],
    )
    .await;
    assert_eq!(status, StatusCode::PERMANENT_REDIRECT);
    assert_eq!(
        location.as_deref(),
        Some("https://127.0.0.1:8443/ferrospot/hello?x=1")
    );
    for path in ["/ferrospot/api/v1/health", "/api/v1/health"] {
        let (status, location, _) = from_peer(&app, path, "192.168.1.9", &[("host", &host)]).await;
        assert_eq!((status, location), (StatusCode::OK, None), "{path}");
    }
    // Outside the mount: 404 before any redirect.
    let (status, _, _) = from_peer(&app, "/hello", "192.168.1.9", &[("host", &host)]).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    h.https.shutdown().await;
}
