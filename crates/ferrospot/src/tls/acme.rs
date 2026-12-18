//! `acme` mode: a certificate from Let's Encrypt (or another ACME server),
//! with the HTTP-01 or DNS-01 (RFC 2136) challenge.
//!
//! The ACME server is contacted only in this mode (NFR-3). The account key,
//! certificate key and DNS secret live in `/data/tls` with mode 0600 and
//! never reach the log, the API or the config file (NFR-4). Renewal starts
//! `renew_days_before` days before expiry; a failure is retried with
//! backoff (15 minutes, doubling, at most a day) while the old certificate
//! keeps serving.

use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use ferrospot_config::model::{Acme as AcmeSettings, AcmeChallenge, DnsProvider};
use instant_acme::{
    Account, AccountCredentials, AuthorizationStatus, ChallengeType, Identifier, NewAccount,
    NewOrder, OrderStatus, RetryPolicy,
};

use super::cert::{self, CertInfo, Loaded};
use super::challenge;
use super::http_client::Client;
use super::rfc2136::{self, Change};
use super::{Outcome, Problem, now};

const DAY: i64 = 86_400;
/// Look at least this often (renewal time, backoff, file changes).
const RECHECK: Duration = Duration::from_secs(3600);
/// Longest wait between failed attempts.
const MAX_BACKOFF: Duration = Duration::from_hours(24);
/// "Try again now" can't start attempts closer together than this.
const MIN_RETRY_GAP: i64 = 60;
/// One attempt, end to end (plus the DNS propagation wait).
const ATTEMPT_TIMEOUT: Duration = Duration::from_secs(600);
/// Debian's CA bundle (package `ca-certificates`), as for the feed's TLS.
pub const SYSTEM_CA_BUNDLE: &str = "/etc/ssl/certs/ca-certificates.crt";
/// The TSIG secret file, under the TLS directory.
pub const DNS_SECRET_FILE: &str = "rfc2136-tsig.key";

/// HTTP-01 answers being served (token → key authorisation), and the port
/// of the challenge listener while it is open.
#[derive(Debug, Default)]
pub struct Challenges {
    answers: Mutex<HashMap<String, String>>,
    /// 0: closed.
    open_port: AtomicU16,
}

impl Challenges {
    #[must_use]
    pub fn get(&self, token: &str) -> Option<String> {
        self.answers.lock().ok()?.get(token).cloned()
    }

    pub(crate) fn set(&self, token: &str, key_auth: &str) {
        self.answers
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(token.to_owned(), key_auth.to_owned());
    }

    pub(crate) fn clear(&self) {
        self.answers
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clear();
    }

    /// The challenge listener's port while an order has it open.
    #[must_use]
    pub fn open_port(&self) -> Option<u16> {
        match self.open_port.load(Ordering::Relaxed) {
            0 => None,
            p => Some(p),
        }
    }

    pub(crate) fn set_open(&self, port: Option<u16>) {
        self.open_port.store(port.unwrap_or(0), Ordering::Relaxed);
    }
}

/// Fixed inputs for ACME.
#[derive(Debug, Clone, Copy)]
pub struct Env<'a> {
    pub dir: &'a Path,
    pub system_ca: &'a Path,
    /// Where `ca_file` must be (`/config/tls`).
    pub user_dir: &'a Path,
    pub challenges: &'a Arc<Challenges>,
    /// The dashboard's own (plain HTTP) port: never the challenge port.
    pub listen_port: u16,
    pub retry_base: Duration,
}

/// Retry state across manager steps.
#[derive(Debug, Default)]
pub struct State {
    failures: u32,
    next_attempt: i64,
    last_attempt: Option<i64>,
    problem: Option<super::Problem>,
    /// Settings the backoff applies to; new settings try again at once.
    tried: Option<AcmeSettings>,
}

impl State {
    /// Whether an attempt is due now (`force`: the user asked to try again).
    fn due(&self, settings: &AcmeSettings, force: bool) -> bool {
        if self.tried.as_ref() != Some(settings) {
            return true;
        }
        let t = now();
        t >= self.next_attempt
            || (force && self.last_attempt.is_none_or(|l| t - l >= MIN_RETRY_GAP))
    }

    fn failed(&mut self, settings: &AcmeSettings, problem: Problem, base: Duration) {
        self.failures = if self.tried.as_ref() == Some(settings) {
            self.failures.saturating_add(1)
        } else {
            1
        };
        let factor = 2u32.saturating_pow(self.failures - 1);
        let wait = base.saturating_mul(factor).min(MAX_BACKOFF);
        self.next_attempt = now().saturating_add(i64::try_from(wait.as_secs()).unwrap_or(i64::MAX));
        self.last_attempt = Some(now());
        self.problem = Some(problem);
        self.tried = Some(settings.clone());
    }

    fn succeeded(&mut self, settings: &AcmeSettings) {
        *self = Self {
            last_attempt: Some(now()),
            tried: Some(settings.clone()),
            ..Self::default()
        };
    }

    fn wait(&self) -> Duration {
        u64::try_from(self.next_attempt - now()).map_or(Duration::ZERO, Duration::from_secs)
    }
}

/// Serve, renew or issue as needed. `issuing` is called before contacting
/// the ACME server, so the UI can say so.
pub async fn refresh(
    settings: &AcmeSettings,
    env: Env<'_>,
    state: &mut State,
    current: Option<&CertInfo>,
    force: bool,
    issuing: impl FnOnce(),
) -> Outcome {
    let want: BTreeSet<String> = settings
        .domains
        .iter()
        .map(|d| d.to_ascii_lowercase())
        .collect();
    let renew_at = |info: &CertInfo| info.not_after - i64::from(settings.renew_days_before) * DAY;
    let covers = |info: &CertInfo| {
        let have: BTreeSet<String> = info.names.iter().map(|n| n.to_ascii_lowercase()).collect();
        have == want
    };
    let cert_path = env.dir.join("acme/cert.pem");
    let key_path = env.dir.join("acme/key.pem");

    // What we have: the served certificate, else the stored one.
    let mut serve = None;
    let mut have = current.filter(|i| covers(i)).cloned();
    if have.is_none()
        && let Ok(stored) = load(&cert_path, &key_path)
        && covers(&stored.info)
        && stored.info.not_after > now()
    {
        have = Some(stored.info.clone());
        serve = Some(stored);
    }
    if let Some(info) = &have
        && now() < renew_at(info)
    {
        let until =
            u64::try_from(renew_at(info) - now()).map_or(Duration::ZERO, Duration::from_secs);
        return Outcome {
            cert: serve,
            problem: None,
            next: until.min(RECHECK),
            next_renewal: Some(renew_at(info)),
        };
    }
    if !state.due(settings, force) {
        return Outcome {
            cert: serve,
            problem: state.problem.clone(),
            next: state.wait().min(RECHECK),
            next_renewal: have.as_ref().map(|_| state.next_attempt),
        };
    }

    issuing();
    state.last_attempt = Some(now());
    let attempt = tokio::time::timeout(
        ATTEMPT_TIMEOUT + propagation(settings),
        issue(settings, env),
    );
    let result = match attempt.await {
        Ok(r) => r,
        // coverage: ignore-start takes ATTEMPT_TIMEOUT (10 minutes) of a stalled ACME server
        Err(_) => Err(Problem::new(
            "The ACME server didn't issue the certificate within 10 minutes.",
            "FerroSpot tries again later on its own. If this keeps happening, check the ACME \
             server's status page.",
        )),
        // coverage: ignore-end
    };
    env.challenges.clear();
    match result.and_then(|(cert_pem, key_pem)| {
        store(&cert_path, &key_path, &cert_pem, &key_pem)?;
        cert::from_pem(cert_pem.as_bytes(), key_pem.as_bytes())
    }) {
        Ok(loaded) => {
            tracing::info!(names = ?loaded.info.names, "ACME certificate issued");
            state.succeeded(settings);
            let next_renewal = renew_at(&loaded.info);
            Outcome {
                cert: Some(loaded),
                problem: None,
                next: RECHECK,
                next_renewal: Some(next_renewal),
            }
        }
        Err(problem) => {
            tracing::warn!(error = %problem.message, "ACME attempt failed");
            state.failed(settings, problem.clone(), env.retry_base);
            Outcome {
                cert: serve,
                problem: Some(problem),
                next: state.wait().min(RECHECK),
                next_renewal: Some(state.next_attempt),
            }
        }
    }
}

fn propagation(settings: &AcmeSettings) -> Duration {
    match (&settings.dns, settings.challenge) {
        (
            Some(DnsProvider::Rfc2136 {
                propagation_secs, ..
            }),
            AcmeChallenge::Dns01,
        ) => Duration::from_secs(u64::from(*propagation_secs)),
        _ => Duration::ZERO,
    }
}

fn load(cert_path: &Path, key_path: &Path) -> Result<Loaded, Problem> {
    let missing = || Problem::new("No stored certificate.", "");
    let c = std::fs::read(cert_path).map_err(|_| missing())?;
    let k = std::fs::read(key_path).map_err(|_| missing())?;
    cert::from_pem(&c, &k)
}

fn store(cert_path: &Path, key_path: &Path, cert_pem: &str, key_pem: &str) -> Result<(), Problem> {
    let fail = |e: std::io::Error| storage_problem(cert_path, &e);
    cert::write_private(key_path, key_pem.as_bytes()).map_err(fail)?;
    cert::write_private(cert_path, cert_pem.as_bytes()).map_err(fail)
}

fn storage_problem(path: &Path, e: &std::io::Error) -> Problem {
    Problem::new(
        format!(
            "FerroSpot can't save to {} ({}).",
            path.parent().unwrap_or(path).display(),
            e.kind()
        ),
        "Check that the /data volume is mounted and writable by the container's user \
         (uid 1000), and that the disk isn't full.",
    )
}

/// Read the stored TSIG secret, decoded.
pub fn dns_secret(dir: &Path) -> Option<Vec<u8>> {
    let text = std::fs::read_to_string(dir.join(DNS_SECRET_FILE)).ok()?;
    base64::engine::general_purpose::STANDARD
        .decode(text.trim())
        .ok()
}

/// Decode and check a TSIG secret as the UI sends it (base64, as in BIND's
/// and Knot's key files).
pub fn parse_dns_secret(text: &str) -> Result<Vec<u8>, &'static str> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(text.trim())
        .map_err(|_| "the secret must be base64, as in the DNS server's key file")?;
    if !(16..=128).contains(&bytes.len()) {
        return Err("the secret must be 16 to 128 bytes (22 to 172 base64 characters)");
    }
    Ok(bytes)
}

/// One full ACME order; returns (certificate chain PEM, key PEM).
async fn issue(settings: &AcmeSettings, env: Env<'_>) -> Result<(String, String), Problem> {
    let client = match settings.ca_file.as_deref() {
        Some(ca) => {
            let pem = cert::read_user_pem(env.user_dir, ca, "CA")?;
            Client::from_pem(&pem, || {
                tracing::warn!(file = ca, "the ACME CA file has no usable certificate");
                cert::user_file_problem("CA")
            })?
        }
        None => Client::new(env.system_ca)?,
    };
    let account = account(settings, env.dir, client).await?;
    let identifiers: Vec<Identifier> = settings
        .domains
        .iter()
        .map(|d| Identifier::Dns(d.clone()))
        .collect();
    let mut order = account
        .new_order(&NewOrder::new(&identifiers))
        .await
        .map_err(|e| acme_problem(settings, &e))?; // coverage: ignore ACME server failure at this step; acme_problem is unit-tested

    let dns = dns_server(settings, env.dir)?;
    let mut published: Vec<(String, String)> = Vec::new();
    let result = async {
        let ready_urls =
            publish_answers(&mut order, settings, env, dns.as_ref(), &mut published).await?;
        let wait = propagation(settings);
        if !wait.is_zero() {
            tokio::time::sleep(wait).await;
        }
        // The ACME server checks the answers from here until the order is
        // ready or has failed; only then is the HTTP-01 listener open.
        let check = async {
            mark_ready(&mut order, settings, &ready_urls).await?;
            order
                .poll_ready(&RetryPolicy::new().timeout(Duration::from_secs(180)))
                .await
                .map_err(|e| acme_problem(settings, &e))
        };
        let status = match settings.challenge {
            AcmeChallenge::Http01 => {
                challenge::during(settings.http01_port, env.listen_port, env.challenges, check)
                    .await?
            }
            AcmeChallenge::Dns01 => check.await?,
        };
        if status != OrderStatus::Ready {
            return Err(validation_problem(settings, &mut order).await); // coverage: ignore Pebble reports failed checks as an order error (acme_problem)
        }
        let key_pem = order
            .finalize()
            .await
            .map_err(|e| acme_problem(settings, &e))?; // coverage: ignore ACME server failure at this step; acme_problem is unit-tested
        let chain = order
            .poll_certificate(&RetryPolicy::new().timeout(Duration::from_secs(120)))
            .await
            .map_err(|e| acme_problem(settings, &e))?; // coverage: ignore ACME server failure at this step; acme_problem is unit-tested
        Ok((chain, key_pem))
    }
    .await;

    if let Some(server) = &dns {
        for (name, value) in &published {
            if let Err(p) = server.update(Change::Remove, name, value).await {
                tracing::warn!(record = %name, error = %p.message, "couldn't remove the dns-01 record"); // coverage: ignore needs the DNS server to fail between add and remove
            }
        }
    }
    result
}

fn challenge_type(settings: &AcmeSettings) -> ChallengeType {
    match settings.challenge {
        AcmeChallenge::Http01 => ChallengeType::Http01,
        AcmeChallenge::Dns01 => ChallengeType::Dns01,
    }
}

/// Serve (HTTP-01) or publish (DNS-01) the answer for every pending
/// authorisation; returns the challenge URLs to mark ready.
async fn publish_answers(
    order: &mut instant_acme::Order,
    settings: &AcmeSettings,
    env: Env<'_>,
    dns: Option<&rfc2136::Server>,
    published: &mut Vec<(String, String)>,
) -> Result<Vec<String>, Problem> {
    let mut ready_urls = Vec::new();
    let mut authorizations = order.authorizations();
    while let Some(authz) = authorizations.next().await {
        let mut authz = authz.map_err(|e| acme_problem(settings, &e))?;
        // coverage: ignore-start authorisation states and challenge types Pebble (with reuse off) never sends
        match authz.status {
            AuthorizationStatus::Valid => continue,
            AuthorizationStatus::Pending => {}
            _ => {
                return Err(Problem::new(
                    "The ACME server won't authorise one of the domains.",
                    "Check the domain names, then try again.",
                ));
            }
        }
        let challenge = authz.challenge(challenge_type(settings)).ok_or_else(|| {
            Problem::new(
                "The ACME server doesn't offer this challenge type.",
                "Choose the other challenge (http-01 or dns-01) in the HTTPS settings.",
            )
        })?;
        // coverage: ignore-end
        let key_auth = challenge.key_authorization();
        match dns {
            None => env.challenges.set(&challenge.token, key_auth.as_str()),
            Some(server) => {
                let Identifier::Dns(domain) = challenge.identifier().identifier else {
                    // coverage: ignore-start FerroSpot only orders DNS identifiers
                    return Err(Problem::new(
                        "The ACME server asked about something that isn't a domain name.",
                        "Report this as a bug.",
                    ));
                    // coverage: ignore-end
                };
                let name = format!("_acme-challenge.{domain}");
                let value = key_auth.dns_value();
                server.update(Change::Add, &name, &value).await?;
                published.push((name, value));
            }
        }
        ready_urls.push(challenge.url.clone());
    }
    Ok(ready_urls)
}

/// Tell the ACME server the answers are in place.
async fn mark_ready(
    order: &mut instant_acme::Order,
    settings: &AcmeSettings,
    ready_urls: &[String],
) -> Result<(), Problem> {
    let mut authorizations = order.authorizations();
    while let Some(authz) = authorizations.next().await {
        let mut authz = authz.map_err(|e| acme_problem(settings, &e))?;
        if let Some(mut challenge) = authz.challenge(challenge_type(settings))
            && ready_urls.contains(&challenge.url)
        {
            challenge
                .set_ready()
                .await
                .map_err(|e| acme_problem(settings, &e))?; // coverage: ignore ACME server failure at this step; acme_problem is unit-tested
        } // coverage: ignore only for authorisations that were already valid (Pebble's reuse is off)
    }
    Ok(())
}

/// The RFC 2136 server for dns-01, or `None` for http-01.
fn dns_server(settings: &AcmeSettings, dir: &Path) -> Result<Option<rfc2136::Server>, Problem> {
    let (
        AcmeChallenge::Dns01,
        Some(DnsProvider::Rfc2136 {
            server,
            port,
            zone,
            tsig_key_name,
            tsig_algorithm,
            propagation_secs: _,
        }),
    ) = (settings.challenge, &settings.dns)
    else {
        return Ok(None);
    };
    let secret = dns_secret(dir).ok_or_else(|| {
        Problem::new(
            "The TSIG secret for DNS updates isn't set.",
            "Enter the TSIG secret (base64, from your DNS server's key file) in the HTTPS \
             settings.",
        )
    })?;
    Ok(Some(rfc2136::Server {
        host: server.clone(),
        port: *port,
        zone: zone.clone(),
        key_name: tsig_key_name.clone(),
        algorithm: *tsig_algorithm,
        secret,
        limits: rfc2136::Limits::from_env(),
    }))
}

/// The stored account for this directory, or a new one.
async fn account(settings: &AcmeSettings, dir: &Path, client: Client) -> Result<Account, Problem> {
    let path = dir.join(account_file(&settings.directory_url));
    if let Ok(text) = std::fs::read_to_string(&path)
        && let Ok(credentials) = serde_json::from_str::<AccountCredentials>(&text)
    {
        return Account::builder_with_http(Box::new(client))
            .from_credentials(credentials)
            .await
            .map_err(|e| acme_problem(settings, &e)); // coverage: ignore ACME server failure at this step; acme_problem is unit-tested
    }
    let contact = settings
        .contact_email
        .as_ref()
        .map(|e| format!("mailto:{e}"));
    let contacts: Vec<&str> = contact.iter().map(String::as_str).collect();
    let (account, credentials) = Account::builder_with_http(Box::new(client))
        .create(
            &NewAccount {
                contact: &contacts,
                terms_of_service_agreed: settings.accept_terms,
                only_return_existing: false,
            },
            settings.directory_url.clone(),
            None,
        )
        .await
        .map_err(|e| acme_problem(settings, &e))?;
    let json = serde_json::to_vec(&credentials)
        .map_err(|_| Problem::new("The ACME account can't be saved.", "Report this as a bug."))?; // coverage: ignore serialising credentials can't fail
    cert::write_private(&path, &json).map_err(|e| storage_problem(&path, &e))?;
    Ok(account)
}

/// One account file per directory URL (production, staging, a private CA).
fn account_file(directory_url: &str) -> String {
    let digest = ::ring::digest::digest(&::ring::digest::SHA256, directory_url.as_bytes());
    let short = digest.as_ref()[..8]
        .iter()
        .fold(String::new(), |s, b| s + &format!("{b:02x}"));
    format!("acme/account-{short}.json")
}

// coverage: ignore-start Pebble reports a failed check as an order error (acme_problem); other CAs may only mark the order invalid
/// Why validation failed, from the challenges' own errors.
async fn validation_problem(settings: &AcmeSettings, order: &mut instant_acme::Order) -> Problem {
    let mut detail = None;
    let mut authorizations = order.authorizations();
    while let Some(Ok(authz)) = authorizations.next().await {
        if let Some(e) = authz.challenges.iter().find_map(|c| c.error.as_ref()) {
            detail = e.detail.clone();
            break;
        }
    }
    challenge_problem(settings, detail.as_deref())
}
// coverage: ignore-end

fn challenge_problem(settings: &AcmeSettings, detail: Option<&str>) -> Problem {
    if let Some(d) = detail {
        tracing::warn!(detail = %short(d), "the ACME server's domain check failed");
    }
    match settings.challenge {
        AcmeChallenge::Http01 => Problem::new(
            "The ACME server couldn't check the domain over HTTP.",
            format!(
                "Forward port 80 on your router to port {} of this station, the challenge \
                 port, which answers ACME checks and nothing else. Never forward the \
                 dashboard's port: its API has no password yet. Point the domain's DNS at \
                 your public address. Better still, use the dns-01 challenge, which needs no \
                 open port.",
                settings.http01_port
            ),
        ),
        AcmeChallenge::Dns01 => Problem::new(
            "The ACME server didn't find the DNS TXT record.",
            "Check that the zone and DNS server are the ones the domain really uses, and raise \
             the propagation wait if your DNS has secondary servers.",
        ),
    }
}

/// Plain words for an error from the ACME client. What the server or the
/// connection said goes to the log only: the directory URL comes from the
/// settings API, which has no login yet (#10), so the status must not
/// become a way to probe other servers.
fn acme_problem(settings: &AcmeSettings, e: &instant_acme::Error) -> Problem {
    let url = &settings.directory_url;
    match e {
        instant_acme::Error::Api(p) => {
            let kind = p
                .r#type
                .as_deref()
                .and_then(|t| t.rsplit(':').next())
                .unwrap_or("");
            let detail = p.detail.as_deref().map_or_else(String::new, short);
            tracing::warn!(%url, kind, %detail, "the ACME server refused a request");
            match kind {
                "rateLimited" => Problem::new(
                    "The ACME server's rate limit was reached.",
                    "Wait: FerroSpot tries again on its own, later each time.",
                ),
                "unauthorized" | "incorrectResponse" | "connection" | "dns" | "caa" | "tls" => {
                    challenge_problem(settings, Some(&detail))
                }
                "rejectedIdentifier" | "malformed" => Problem::new(
                    "The ACME server refused a domain name. The log has its reason.",
                    "Check the domain names in the HTTPS settings.",
                ),
                "invalidContact" => Problem::new(
                    "The ACME server refused the contact email.",
                    "Correct the email address, or leave it empty.",
                ),
                _ => Problem::new(
                    "The ACME server refused the request. The log has its reason.",
                    "Check the HTTPS settings; FerroSpot tries again on its own.",
                ),
            }
        }
        instant_acme::Error::Other(inner) => {
            tracing::warn!(%url, error = %inner, "can't reach the ACME server");
            Problem::new(
                format!("FerroSpot can't reach the ACME server at {url}."),
                "Check the hotspot's internet connection and DNS, and the directory URL. For a \
                 private ACME server, check the CA file. The log has the details.",
            )
        }
        _ => Problem::new(
            {
                tracing::warn!(%url, error = %e, "ACME request failed");
                "The ACME request failed. The log has the details."
            },
            "FerroSpot tries again on its own. If this keeps happening, check the ACME \
             server's status page.",
        ),
    }
}

/// At most 300 characters of a server's message, one line.
fn short(s: &str) -> String {
    let one_line: String = s
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(300)
        .collect();
    one_line.trim().to_owned()
}

#[cfg(test)]
#[path = "acme_tests.rs"]
pub(crate) mod tests;
