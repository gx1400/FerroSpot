//! ACME tests. The unit tests need no server. The `pebble_*` tests talk to
//! Pebble (Let's Encrypt's test server) and a TSIG-enabled DNS server; they
//! run when `FSP_PEBBLE_DIRECTORY` is set (`.github/workflows/https.yml`,
//! or locally with `scripts/pebble-test.sh`) and return early otherwise.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::time::Duration;

use ferrospot_config::model::{Acme as AcmeSettings, AcmeChallenge, DnsProvider, TsigAlgorithm};

use super::*;
use crate::tls::cert::tests::{self_signed_pem, temp_dir};

fn settings(challenge: AcmeChallenge) -> AcmeSettings {
    AcmeSettings {
        domains: vec!["hotspot.example.test".into()],
        contact_email: Some("op@example.org".into()),
        directory_url: "https://127.0.0.1:9/dir".into(),
        ca_file: None,
        accept_terms: true,
        challenge,
        http01_port: 8081,
        renew_days_before: 30,
        dns: None,
    }
}

fn rfc2136(zone: &str, port: u16, propagation_secs: u32) -> DnsProvider {
    DnsProvider::Rfc2136 {
        server: "127.0.0.1".into(),
        port,
        zone: zone.into(),
        tsig_key_name: "ferrospot-test".into(),
        tsig_algorithm: TsigAlgorithm::HmacSha256,
        propagation_secs,
    }
}

fn env<'a>(
    dir: &'a std::path::Path,
    ca: &'a std::path::Path,
    ch: &'a std::sync::Arc<Challenges>,
) -> Env<'a> {
    Env {
        dir,
        system_ca: ca,
        user_dir: dir,
        challenges: ch,
        listen_port: 1,
        retry_base: Duration::from_secs(60),
    }
}

#[test]
fn backoff_doubles_resets_on_new_settings_and_caps() {
    let s = settings(AcmeChallenge::Http01);
    let mut st = State::default();
    assert!(st.due(&s, false));
    let p = Problem::new("x", "y");
    st.failed(&s, p.clone(), Duration::from_secs(60));
    assert!(!st.due(&s, false));
    assert!(st.wait() > Duration::from_secs(55) && st.wait() <= Duration::from_secs(60));
    st.failed(&s, p.clone(), Duration::from_secs(60));
    assert!(st.wait() > Duration::from_secs(115));
    // "Try again now" works, but not twice within a minute.
    st.last_attempt = Some(now() - MIN_RETRY_GAP);
    assert!(st.due(&s, true));
    st.last_attempt = Some(now());
    assert!(!st.due(&s, true));
    // Changed settings: due at once, and the count starts again.
    let mut other = s.clone();
    other.domains = vec!["other.example.test".into()];
    assert!(st.due(&other, false));
    st.failed(&other, p.clone(), Duration::from_secs(60));
    assert_eq!(st.failures, 1);
    for _ in 0..40 {
        st.failed(&other, p.clone(), Duration::from_secs(60));
    }
    assert!(st.wait() <= MAX_BACKOFF);
    st.succeeded(&other);
    assert_eq!(st.failures, 0);
    assert!(st.problem.is_none());
}

#[test]
fn dns_secrets_are_checked_and_read() {
    assert!(parse_dns_secret("not base64!").is_err());
    assert!(
        parse_dns_secret("c2hvcnQ=")
            .unwrap_err()
            .contains("16 to 128")
    );
    let ok = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
    assert_eq!(parse_dns_secret(ok).unwrap().len(), 32);
    let d = temp_dir("dnssecret");
    assert_eq!(dns_secret(&d), None);
    std::fs::write(d.join(DNS_SECRET_FILE), format!("{ok}\n")).unwrap();
    assert_eq!(dns_secret(&d).unwrap().len(), 32);
    let _ = std::fs::remove_dir_all(d);
}

#[test]
fn problems_are_explained_plainly() {
    let http = settings(AcmeChallenge::Http01);
    let api = |kind: &str| {
        instant_acme::Error::Api(
            serde_json::from_value(serde_json::json!({
                "type": format!("urn:ietf:params:acme:error:{kind}"),
                "detail": "server says\nno",
                "status": 400
            }))
            .unwrap(),
        )
    };
    for (kind, want) in [
        ("rateLimited", "rate limit"),
        ("unauthorized", "over HTTP"),
        ("rejectedIdentifier", "refused a domain"),
        ("invalidContact", "contact email"),
        ("badCSR", "refused the request"),
    ] {
        let p = acme_problem(&http, &api(kind));
        assert!(p.message.contains(want), "{kind}: {p:?}");
        assert!(!p.message.contains('\n'));
    }
    let dns = settings(AcmeChallenge::Dns01);
    assert!(
        acme_problem(&dns, &api("dns"))
            .message
            .contains("TXT record")
    );
    let io = instant_acme::Error::Other(Box::new(std::io::Error::from(
        std::io::ErrorKind::ConnectionRefused,
    )));
    assert!(acme_problem(&http, &io).message.contains("can't reach"));
    let other = instant_acme::Error::Str("x");
    assert!(acme_problem(&http, &other).message.contains("failed"));
    assert_eq!(short(&"é".repeat(400)).chars().count(), 300);
    assert!(challenge_problem(&http, None).next_step.contains("port 80"));
}

#[test]
fn account_files_differ_per_directory() {
    let a = account_file("https://acme-v02.api.letsencrypt.org/directory");
    let b = account_file("https://acme-staging-v02.api.letsencrypt.org/directory");
    assert_ne!(a, b);
    assert!(a.starts_with("acme/account-"), "{a}");
}

#[test]
fn dns_settings_need_the_secret() {
    let d = temp_dir("dnsserver");
    assert!(
        dns_server(&settings(AcmeChallenge::Http01), &d)
            .unwrap()
            .is_none()
    );
    let mut s = settings(AcmeChallenge::Dns01);
    s.dns = Some(rfc2136("example.test", 53, 0));
    let e = dns_server(&s, &d).unwrap_err();
    assert!(e.message.contains("TSIG secret"));
    std::fs::write(d.join(DNS_SECRET_FILE), "MDEyMzQ1Njc4OWFiY2RlZg==").unwrap();
    let server = dns_server(&s, &d).unwrap().unwrap();
    assert_eq!(server.zone, "example.test");
    assert_eq!(propagation(&s), Duration::ZERO);
    let _ = std::fs::remove_dir_all(d);
}

#[tokio::test]
async fn stored_or_current_certificates_are_kept_until_renewal() {
    let d = temp_dir("acmekeep");
    let ch = std::sync::Arc::new(Challenges::default());
    let ca = d.join("ca.pem");
    let s = settings(AcmeChallenge::Http01);
    let (cert_pem, key_pem) = self_signed_pem(&["hotspot.example.test"]);
    std::fs::create_dir_all(d.join("acme")).unwrap();
    std::fs::write(d.join("acme/cert.pem"), &cert_pem).unwrap();
    std::fs::write(d.join("acme/key.pem"), &key_pem).unwrap();
    let mut st = State::default();
    let issued = std::cell::Cell::new(false);
    let o = refresh(&s, env(&d, &ca, &ch), &mut st, None, false, || {
        issued.set(true);
    })
    .await;
    let loaded = o.cert.unwrap();
    assert!(
        !issued.get(),
        "no ACME traffic while the certificate is current"
    );
    assert!(o.problem.is_none());
    assert!(o.next_renewal.unwrap() < loaded.info.not_after);
    // Already served: nothing new.
    let o = refresh(
        &s,
        env(&d, &ca, &ch),
        &mut st,
        Some(&loaded.info),
        false,
        || {
            issued.set(true);
        },
    )
    .await;
    assert!(o.cert.is_none() && !issued.get());
    let _ = std::fs::remove_dir_all(d);
}

#[tokio::test]
async fn failures_keep_the_old_certificate_and_back_off() {
    let d = temp_dir("acmefail");
    let ch = std::sync::Arc::new(Challenges::default());
    let mut s = settings(AcmeChallenge::Http01);
    // Renewal due: the stored certificate (valid ~1 year) is inside 60 days?
    // No: make it due by asking for 60 days and a short-lived certificate.
    s.renew_days_before = 60;
    let mut params =
        rcgen::CertificateParams::new(vec!["hotspot.example.test".to_owned()]).unwrap();
    params.not_after = rcgen::date_time_ymd(2099, 1, 1);
    params.not_before = rcgen::date_time_ymd(2000, 1, 1);
    let key = rcgen::KeyPair::generate().unwrap();
    let c = params.self_signed(&key).unwrap();
    let mut info = cert::from_pem(c.pem().as_bytes(), key.serialize_pem().as_bytes())
        .unwrap()
        .info;
    info.not_after = now() + 10 * DAY;

    // The CA file for the ACME server is missing.
    let missing_ca = d.join("missing-ca.pem");
    let mut st = State::default();
    let o = refresh(
        &s,
        env(&d, &missing_ca, &ch),
        &mut st,
        Some(&info),
        false,
        || {},
    )
    .await;
    assert!(o.cert.is_none(), "old certificate stays");
    assert!(o.problem.unwrap().message.contains("doesn't exist"));
    assert!(o.next_renewal.unwrap() > now());
    // Inside the backoff: the same problem, no new attempt.
    let o = refresh(
        &s,
        env(&d, &missing_ca, &ch),
        &mut st,
        Some(&info),
        false,
        || panic!("must not try again yet"),
    )
    .await;
    assert!(o.problem.is_some());

    // A CA file with no certificate in it.
    let empty_ca = d.join("empty.pem");
    std::fs::write(&empty_ca, "nothing").unwrap();
    s.domains = vec!["hotspot.example.test".into()];
    s.contact_email = None;
    let mut st = State::default();
    let o = refresh(
        &s,
        env(&d, &empty_ca, &ch),
        &mut st,
        Some(&info),
        false,
        || {},
    )
    .await;
    assert!(o.problem.unwrap().message.contains("no usable certificate"));
    // The same as the user's ca_file (in the user folder): the generic message.
    let mut user_ca = s.clone();
    user_ca.ca_file = Some("empty.pem".into());
    let o = refresh(
        &user_ca,
        env(&d, &missing_ca, &ch),
        &mut State::default(),
        Some(&info),
        false,
        || {},
    )
    .await;
    assert_eq!(o.problem.unwrap(), cert::user_file_problem("CA"));

    // A server that isn't there.
    let (ca_pem, _) = self_signed_pem(&["127.0.0.1"]);
    let ca = d.join("ca.pem");
    std::fs::write(&ca, ca_pem).unwrap();
    let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    s.directory_url = format!(
        "https://127.0.0.1:{}/dir",
        closed.local_addr().unwrap().port()
    );
    drop(closed);
    let mut st = State::default();
    let o = refresh(&s, env(&d, &ca, &ch), &mut st, None, false, || {}).await;
    assert!(o.cert.is_none());
    assert!(
        o.problem
            .unwrap()
            .message
            .contains("can't reach the ACME server")
    );
    let _ = std::fs::remove_dir_all(d);
}

#[test]
fn http_client_refuses_plain_http_and_bad_hosts() {
    let d = temp_dir("client");
    let (ca_pem, _) = self_signed_pem(&["localhost"]);
    let ca = d.join("ca.pem");
    std::fs::write(&ca, ca_pem).unwrap();
    let client = crate::tls::http_client::Client::new(&ca).unwrap();
    assert!(format!("{client:?}").starts_with("Client"));
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    for url in ["http://localhost/dir", "https:///nohost"] {
        let req = hyper::Request::get(url)
            .body(instant_acme::BodyWrapper::default())
            .unwrap_or_else(|_| {
                hyper::Request::get("http://x/")
                    .body(instant_acme::BodyWrapper::default())
                    .unwrap()
            });
        let r = rt.block_on(instant_acme::HttpClient::request(&client, req));
        assert!(r.is_err(), "{url}");
    }
    // A listening loopback server is refused before any connection unless
    // the operator opted in.
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    server.set_nonblocking(true).unwrap();
    let url = format!(
        "https://localhost:{}/dir",
        server.local_addr().unwrap().port()
    );
    let refused = client.clone().allowing_private(false);
    let req = hyper::Request::get(url.as_str())
        .body(instant_acme::BodyWrapper::default())
        .unwrap();
    let Err(e) = rt.block_on(instant_acme::HttpClient::request(&refused, req)) else {
        panic!("a loopback ACME server was allowed");
    };
    assert!(format!("{e:?}").contains("PermissionDenied"), "{e:?}");
    assert!(server.accept().is_err(), "no connection was made");
    let _ = std::fs::remove_dir_all(d);
}

/// Pebble test settings from the environment, if Pebble is running.
struct Pebble {
    directory: String,
    ca: PathBuf,
    http_port: u16,
    dns: SocketAddr,
    tsig_secret: String,
    /// Where Pebble reaches this test's HTTP-01 answers.
    http01_ip: std::net::Ipv4Addr,
}

/// `ca_file` for Pebble, inside the user TLS folder.
const PEBBLE_CA: &str = "pebble-ca.pem";

impl Pebble {
    fn from_env() -> Option<Self> {
        let var = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
        Some(Self {
            directory: var("FSP_PEBBLE_DIRECTORY")?,
            ca: var("FSP_PEBBLE_CA")?.into(),
            http_port: var("FSP_PEBBLE_HTTP_PORT")?.parse().ok()?,
            dns: var("FSP_TEST_DNS")?.parse().ok()?,
            tsig_secret: var("FSP_TEST_TSIG_SECRET")?,
            http01_ip: var("FSP_TEST_HTTP01_IP")
                .and_then(|v| v.parse().ok())
                .unwrap_or(std::net::Ipv4Addr::LOCALHOST),
        })
    }

    /// Copy Pebble's CA into the harness's user TLS folder, where
    /// `ca_file` must be.
    fn install_ca(&self, h: &crate::tls::tests::Harness) {
        std::fs::copy(&self.ca, h.dir.join(PEBBLE_CA)).unwrap();
    }

    fn acme(&self, domains: &[&str], challenge: AcmeChallenge) -> AcmeSettings {
        AcmeSettings {
            domains: domains.iter().map(|d| (*d).to_owned()).collect(),
            contact_email: None,
            directory_url: self.directory.clone(),
            ca_file: Some(PEBBLE_CA.into()),
            accept_terms: true,
            challenge,
            http01_port: self.http_port,
            renew_days_before: 30,
            dns: Some(rfc2136("example.test", self.dns.port(), 0)),
        }
    }

    /// Point `name` at this machine in the test zone, so Pebble's HTTP-01
    /// check reaches this test.
    async fn add_a_record(&self, name: &str) {
        use base64::Engine as _;
        let secret = base64::engine::general_purpose::STANDARD
            .decode(&self.tsig_secret)
            .unwrap();
        let server = rfc2136::Server {
            host: self.dns.ip().to_string(),
            port: self.dns.port(),
            zone: "example.test".into(),
            key_name: "ferrospot-test".into(),
            algorithm: TsigAlgorithm::HmacSha256,
            secret,
            limits: rfc2136::Limits::from_env(),
        };
        server
            .add_a_for_tests(name, self.http01_ip.octets())
            .await
            .unwrap();
    }
}

fn https_settings(port: u16, acme: AcmeSettings) -> ferrospot_config::model::Https {
    ferrospot_config::model::Https {
        mode: ferrospot_config::model::HttpsMode::Acme,
        port,
        acme: Some(acme),
        ..ferrospot_config::model::Https::default()
    }
}

#[tokio::test]
async fn pebble_http01_issues_serves_and_renews_without_dropping_connections() {
    use crate::tls::tests::{Harness, free_port};
    let Some(pebble) = Pebble::from_env() else {
        eprintln!("skipped: FSP_PEBBLE_DIRECTORY not set");
        return;
    };
    let domain = "http01.example.test";
    pebble.add_a_record(domain).await;
    let h = Harness::new("pebble-http", None);
    pebble.install_ca(&h);
    // Pebble checks http://<domain>:<httpPort>/.well-known/acme-challenge/
    // on FerroSpot's own challenge listener (http01_port = httpPort).
    let port = free_port();
    let acme = pebble.acme(&[domain], AcmeChallenge::Http01);
    assert!(closed(pebble.http_port).await, "closed before the order");
    let watch = ChallengeWatch::start(&h.https);
    h.tx.send_replace(Some(https_settings(port, acme.clone())));
    let s = h
        .until("issued", |s| {
            s.state == crate::tls::State::Serving || s.last_error.is_some()
        })
        .await;
    assert_eq!(s.last_error, None);
    // Open while Pebble checked (the status said so), closed once valid.
    assert_eq!(watch.stop().await, Some(pebble.http_port));
    assert_eq!(s.challenge_port, None);
    assert!(closed(pebble.http_port).await, "closed after the order");
    let first = s.certificate.unwrap();
    assert_eq!(first.names, [domain]);
    assert!(!first.self_signed);
    assert!(s.next_renewal.unwrap() < first.not_after);
    assert_eq!(
        super::cert::tests::mode(&h.dir.join("tls/acme/key.pem")),
        0o600
    );
    let account = std::fs::read_dir(h.dir.join("tls/acme"))
        .unwrap()
        .filter_map(Result::ok)
        .find(|e| e.file_name().to_string_lossy().starts_with("account-"))
        .unwrap();
    assert_eq!(super::cert::tests::mode(&account.path()), 0o600);
    // The domain is now an accepted Host name, over TLS only.
    assert!(!h.allow.allows(domain, false));
    assert!(h.allow.allows(domain, true));

    // A connection opened before the renewal keeps working after it.
    let mut kept = KeepAlive::open(port, domain).await;
    assert!(kept.get("/hello").await.starts_with("HTTP/1.1 200"));

    // Renew: asking for a longer renewal window than the certificate's
    // remaining life makes it due now.
    let mut renew = acme;
    renew.renew_days_before = 60;
    h.tx.send_replace(Some(https_settings(port, renew)));
    let s = h
        .until("renewed", |s| {
            s.certificate
                .as_ref()
                .is_some_and(|c| c.fingerprint_sha256 != first.fingerprint_sha256)
        })
        .await;
    assert_eq!(s.port, Some(port));
    assert!(kept.get("/hello").await.starts_with("HTTP/1.1 200"));
    // Between renewals the challenge port stays closed.
    assert_eq!(h.https.status().challenge_port, None);
    assert!(closed(pebble.http_port).await, "closed after the renewal");
    h.https.shutdown().await;
}

/// Whether nothing accepts connections on `port` (allowing a moment).
async fn closed(port: u16) -> bool {
    for _ in 0..100 {
        if tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .is_err()
        {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    false
}

/// Polls the status during an order and remembers the challenge port it
/// showed, if any.
struct ChallengeWatch {
    stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
    task: tokio::task::JoinHandle<Option<u16>>,
}

impl ChallengeWatch {
    fn start(https: &crate::tls::Https) -> Self {
        let https = https.clone();
        let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let flag = std::sync::Arc::clone(&stop);
        let task = tokio::spawn(async move {
            let mut seen = None;
            while !flag.load(std::sync::atomic::Ordering::Relaxed) {
                seen = seen.or(https.status().challenge_port);
                tokio::time::sleep(Duration::from_millis(2)).await;
            }
            seen
        });
        Self { stop, task }
    }

    async fn stop(self) -> Option<u16> {
        self.stop.store(true, std::sync::atomic::Ordering::Relaxed);
        self.task.await.unwrap()
    }
}

#[tokio::test]
async fn pebble_dns01_issues_a_wildcard_through_rfc2136() {
    use crate::tls::tests::{Harness, free_port};
    let Some(pebble) = Pebble::from_env() else {
        eprintln!("skipped: FSP_PEBBLE_DIRECTORY not set");
        return;
    };
    let h = Harness::new("pebble-dns", None);
    pebble.install_ca(&h);
    std::fs::create_dir_all(h.dir.join("tls")).unwrap();
    std::fs::write(h.dir.join("tls").join(DNS_SECRET_FILE), &pebble.tsig_secret).unwrap();
    let port = free_port();
    let mut acme = pebble.acme(
        &["dns01.example.test", "*.dns01.example.test"],
        AcmeChallenge::Dns01,
    );
    // A contact address, and a (short) wait for the record to propagate.
    acme.contact_email = Some("hostmaster@example.org".into());
    acme.dns = Some(rfc2136("example.test", pebble.dns.port(), 1));
    h.tx.send_replace(Some(https_settings(port, acme)));
    let s = h
        .until("issued", |s| {
            s.state == crate::tls::State::Serving || s.last_error.is_some()
        })
        .await;
    assert_eq!(s.last_error, None);
    assert!(s.dns_secret_set);
    assert_eq!(s.challenge_port, None, "no challenge listener with dns-01");
    let names = s.certificate.unwrap().names;
    assert!(
        names.contains(&"*.dns01.example.test".to_owned()),
        "{names:?}"
    );
    assert!(h.allow.allows("anything.dns01.example.test", true));
    h.https.shutdown().await;
}

#[tokio::test]
async fn pebble_wrong_tsig_secret_is_explained() {
    use crate::tls::tests::{Harness, free_port};
    let Some(pebble) = Pebble::from_env() else {
        eprintln!("skipped: FSP_PEBBLE_DIRECTORY not set");
        return;
    };
    let h = Harness::new("pebble-badkey", None);
    pebble.install_ca(&h);
    std::fs::create_dir_all(h.dir.join("tls")).unwrap();
    std::fs::write(
        h.dir.join("tls").join(DNS_SECRET_FILE),
        "d3JvbmctdGVzdC1zZWNyZXQtd3Jvbmc=",
    )
    .unwrap();
    let acme = pebble.acme(&["badkey.example.test"], AcmeChallenge::Dns01);
    h.tx.send_replace(Some(https_settings(free_port(), acme)));
    let s = h
        .until("error", |s| s.state == crate::tls::State::Error)
        .await;
    let e = s.last_error.unwrap();
    assert!(e.message.contains("refused the TSIG key"), "{e:?}");
    assert_eq!(s.state, crate::tls::State::Error);
    h.https.shutdown().await;
}

/// One TLS connection reused for several requests.
struct KeepAlive {
    tls: tokio_rustls::client::TlsStream<tokio::net::TcpStream>,
    host: String,
}

impl KeepAlive {
    async fn open(port: u16, host: &str) -> Self {
        use tokio_rustls::rustls::ClientConfig;
        // Pebble's issuing root isn't the minica root, so don't verify:
        // this checks the connection survives, not who signed it.
        #[derive(Debug)]
        struct AnyCert;
        impl tokio_rustls::rustls::client::danger::ServerCertVerifier for AnyCert {
            fn verify_server_cert(
                &self,
                _: &tokio_rustls::rustls::pki_types::CertificateDer<'_>,
                _: &[tokio_rustls::rustls::pki_types::CertificateDer<'_>],
                _: &tokio_rustls::rustls::pki_types::ServerName<'_>,
                _: &[u8],
                _: tokio_rustls::rustls::pki_types::UnixTime,
            ) -> Result<
                tokio_rustls::rustls::client::danger::ServerCertVerified,
                tokio_rustls::rustls::Error,
            > {
                Ok(tokio_rustls::rustls::client::danger::ServerCertVerified::assertion())
            }
            fn verify_tls12_signature(
                &self,
                _: &[u8],
                _: &tokio_rustls::rustls::pki_types::CertificateDer<'_>,
                _: &tokio_rustls::rustls::DigitallySignedStruct,
            ) -> Result<
                tokio_rustls::rustls::client::danger::HandshakeSignatureValid,
                tokio_rustls::rustls::Error,
            > {
                Ok(tokio_rustls::rustls::client::danger::HandshakeSignatureValid::assertion())
            }
            fn verify_tls13_signature(
                &self,
                _: &[u8],
                _: &tokio_rustls::rustls::pki_types::CertificateDer<'_>,
                _: &tokio_rustls::rustls::DigitallySignedStruct,
            ) -> Result<
                tokio_rustls::rustls::client::danger::HandshakeSignatureValid,
                tokio_rustls::rustls::Error,
            > {
                Ok(tokio_rustls::rustls::client::danger::HandshakeSignatureValid::assertion())
            }
            fn supported_verify_schemes(&self) -> Vec<tokio_rustls::rustls::SignatureScheme> {
                crate::tls::crypto()
                    .signature_verification_algorithms
                    .supported_schemes()
            }
        }
        let config = ClientConfig::builder_with_provider(std::sync::Arc::new(crate::tls::crypto()))
            .with_safe_default_protocol_versions()
            .unwrap()
            .dangerous()
            .with_custom_certificate_verifier(std::sync::Arc::new(AnyCert))
            .with_no_client_auth();
        let tcp = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap();
        let name = tokio_rustls::rustls::pki_types::ServerName::try_from(host.to_owned()).unwrap();
        let tls = tokio_rustls::TlsConnector::from(std::sync::Arc::new(config))
            .connect(name, tcp)
            .await
            .unwrap();
        Self {
            tls,
            host: host.to_owned(),
        }
    }

    async fn get(&mut self, path: &str) -> String {
        use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
        let req = format!("GET {path} HTTP/1.1\r\nHost: {}\r\n\r\n", self.host);
        self.tls.write_all(req.as_bytes()).await.unwrap();
        let mut buf = vec![0; 4096];
        let n = self.tls.read(&mut buf).await.unwrap();
        String::from_utf8_lossy(&buf[..n]).into_owned()
    }
}

#[test]
fn storage_failures_are_explained() {
    let d = temp_dir("acmestore");
    // A directory where the key file should go: the write can't finish.
    std::fs::create_dir_all(d.join("key.pem/x")).unwrap();
    let e = store(&d.join("cert.pem"), &d.join("key.pem"), "c", "k").unwrap_err();
    assert!(e.message.contains("can't save to"), "{e:?}");
    assert!(e.next_step.contains("/data volume"), "{e:?}");
    assert!(!d.join("cert.pem").exists());
    let _ = std::fs::remove_dir_all(d);
}

#[tokio::test]
async fn pebble_failed_http01_check_is_explained() {
    use crate::tls::tests::{Harness, free_port};
    let Some(pebble) = Pebble::from_env() else {
        eprintln!("skipped: FSP_PEBBLE_DIRECTORY not set");
        return;
    };
    // No DNS record for this name, so Pebble's HTTP check can't succeed.
    let h = Harness::new("pebble-nohttp", None);
    pebble.install_ca(&h);
    let acme = pebble.acme(&["missing.example.test"], AcmeChallenge::Http01);
    let watch = ChallengeWatch::start(&h.https);
    h.tx.send_replace(Some(https_settings(free_port(), acme)));
    let s = h
        .until("error", |s| s.state == crate::tls::State::Error)
        .await;
    // Open while Pebble tried, closed once the order failed.
    assert_eq!(watch.stop().await, Some(pebble.http_port));
    assert_eq!(s.challenge_port, None);
    assert!(closed(pebble.http_port).await, "closed after the failure");
    let e = s.last_error.unwrap();
    assert!(
        e.message.contains("couldn't check the domain over HTTP"),
        "{e:?}"
    );
    assert!(
        e.next_step.contains(&format!("port {}", pebble.http_port)),
        "{e:?}"
    );
    assert!(
        e.next_step.contains("Never forward the dashboard's port"),
        "{e:?}"
    );
    h.https.shutdown().await;
}
