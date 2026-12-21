//! `Host` header allowlist (defence against DNS rebinding, issue #22).
//!
//! A page on an attacker's domain can re-point that domain at `127.0.0.1`;
//! the victim's browser then treats the API as same-origin and could read
//! `GET /api/v1/config` (no secrets since decision 36, but still the whole
//! station setup) or apply a new config. The
//! browser still sends the attacker's hostname in `Host` (or HTTP/2
//! `:authority`), so rejecting unknown hosts closes the hole. Kept after
//! authentication exists, as cheap defence in depth.
//!
//! Allowed by default: `127.0.0.1`, `localhost` and `[::1]` on the listen
//! port (an omitted port matching port 80, or 443 over TLS), plus the listen
//! address itself when it is a specific IP. More names come from
//! `FSP_ALLOWED_HOSTS` (comma-separated; an entry without a port matches any
//! port, e.g. a reverse-proxy hostname). `*` disables the allowlist check.
//! Duplicate `Host` headers, a `Host` that isn't visible ASCII and a `Host`
//! that differs from the URI `:authority` are rejected with `400 Bad
//! Request` ([`reject::bad_request`]).
//! With HTTPS on (#100), the HTTPS port's loopback names and the
//! certificate's names are added at runtime ([`Allowlist::set_runtime`]).
//! Those count only for requests that came in over TLS (marked with
//! [`ViaTls`] by the HTTPS listener): a certificate's public name, e.g. an
//! ACME domain, must never open the plain HTTP listener's API.
//! Requests without a `Host` header pass: browsers always send one.
//! Behind a trusted reverse proxy ([`crate::proxy`], #205) the forwarded host
//! is checked as well as `Host`, and `[web] public_url`'s host always passes.
//! A host that isn't allowed gets `403 Forbidden`, which names it and the
//! setting to change: a page for a browser, JSON for an API client
//! ([`reject`], #444).

use std::net::{IpAddr, Ipv6Addr, SocketAddr};
use std::sync::{Arc, RwLock};

use axum::extract::{Request, State};
use axum::http::header;
use axum::middleware::Next;
use axum::response::Response;

mod reject;

/// The host a request was sent to, set by [`check`] as a request extension so
/// that later middleware doesn't parse the headers again. Absent when the
/// request named no host, or (with `*`) one that can't be parsed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Authority {
    /// Lowercase host name, or an IP address (IPv6 in brackets).
    pub host: String,
    pub port: Option<u16>,
}

/// (lowercase host, optional port). `None` matches any port. A host
/// starting with `*.` matches exactly one more label.
pub type Entry = (String, Option<u16>);

/// Request extension set by FerroSpot's own HTTPS listener
/// (`tls::listener::Server`) on every request it serves, and by nothing
/// else. It is the one marker for "this request came in over TLS to this
/// server" (decision 24): the `Host` check reads it here, and the session
/// cookie gets `Secure` from it (`auth::http::Client`). A TLS-terminating
/// proxy's `X-Forwarded-Proto` never sets it, not even from a trusted proxy
/// (decision 68): that is [`crate::proxy::Resolved::https`].
#[derive(Debug, Clone, Copy)]
pub struct ViaTls;

/// Hosts the server answers to.
#[derive(Debug, Default)]
pub struct Allowlist {
    any: bool,
    entries: Vec<Entry>,
    /// Entries that change while running (HTTPS port and certificate
    /// names). They apply to requests over TLS only.
    runtime: RwLock<Vec<Entry>>,
}

impl Allowlist {
    /// Defaults for `listen` plus the comma-separated `extra` entries.
    #[must_use]
    pub fn new(listen: SocketAddr, extra: &str) -> Self {
        let port = listen.port();
        let mut entries = vec![
            ("127.0.0.1".to_owned(), Some(port)),
            ("localhost".to_owned(), Some(port)),
            ("[::1]".to_owned(), Some(port)),
        ];
        let ip = listen.ip();
        if !ip.is_unspecified() && !ip.is_loopback() {
            entries.push((format_ip(ip), Some(port)));
        }
        let mut any = false;
        for item in extra.split(',').map(str::trim).filter(|s| !s.is_empty()) {
            if item == "*" {
                any = true;
            } else if let Some(entry) = split_host(item) {
                entries.push(entry);
            } else {
                tracing::warn!(entry = item, "ignoring invalid FSP_ALLOWED_HOSTS entry");
            }
        }
        Self {
            any,
            entries,
            runtime: RwLock::default(),
        }
    }

    /// Replace the entries added while running.
    pub fn set_runtime(&self, entries: Vec<Entry>) {
        *self
            .runtime
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = entries;
    }

    /// An entry for a hostname or IP address (IPv6 without brackets), or
    /// `None` if it is neither.
    #[must_use]
    pub fn entry(name: &str, port: Option<u16>) -> Option<Entry> {
        let host = match name.parse::<IpAddr>() {
            Ok(ip) => format_ip(ip),
            Err(_) => name.to_ascii_lowercase(),
        };
        let bare = host.strip_prefix("*.").unwrap_or(&host);
        split_host(bare)
            .filter(|(_, p)| p.is_none())
            .map(|_| (host, port))
    }

    /// Whether the check is disabled (`*`).
    #[must_use]
    pub fn allows_any(&self) -> bool {
        self.any
    }

    /// Whether a `Host` header value is acceptable, for a request that came
    /// in over TLS (`tls`) or plain HTTP.
    #[must_use]
    pub fn allows(&self, host_header: &str, tls: bool) -> bool {
        self.allows_at(host_header, if tls { 443 } else { 80 }, tls)
    }

    /// [`Allowlist::allows`] with the port an omitted one stands for
    /// (`default_port`) given apart from `tls`: behind a TLS-terminating
    /// proxy the browser's scheme and FerroSpot's own TLS differ, and the
    /// certificate's names still count only over FerroSpot's own TLS.
    #[must_use]
    pub fn allows_at(&self, host_header: &str, default_port: u16, tls: bool) -> bool {
        if self.any {
            return true;
        }
        let Some((host, port)) = split_host(host_header) else {
            return false;
        };
        let matches =
            |(h, p): &Entry| host_matches(h, &host) && port_matches(*p, port, default_port);
        self.entries.iter().any(matches)
            || (tls && self.runtime.read().is_ok_and(|r| r.iter().any(matches)))
    }
}

/// An omitted port is the scheme's default (`default_port`): 80 for HTTP,
/// 443 for HTTPS.
fn port_matches(expected: Option<u16>, actual: Option<u16>, default_port: u16) -> bool {
    match (expected, actual) {
        (None, _) => true,
        (Some(expected), None) => expected == default_port,
        (Some(expected), Some(actual)) => expected == actual,
    }
}

fn host_matches(pattern: &str, host: &str) -> bool {
    match pattern.strip_prefix("*.") {
        Some(base) => host
            .split_once('.')
            .is_some_and(|(label, rest)| !label.is_empty() && rest == base),
        None => pattern == host,
    }
}

fn format_ip(ip: IpAddr) -> String {
    match ip {
        IpAddr::V4(v4) => v4.to_string(),
        IpAddr::V6(v6) => format!("[{v6}]"),
    }
}

fn parse_port(p: &str) -> Option<u16> {
    (!p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
        .then(|| p.parse().ok())
        .flatten()
}

/// Split `host[:port]` / `[v6][:port]`, lowercasing the host and canonicalising
/// bracketed IPv6 addresses. `None` if malformed.
pub(crate) fn split_host(value: &str) -> Option<(String, Option<u16>)> {
    let value = value.trim().to_ascii_lowercase();
    if value.is_empty() || value.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return None;
    }
    if value.starts_with('[') {
        let end = value.find(']')?;
        let addr: Ipv6Addr = value[1..end].parse().ok()?;
        let rest = &value[end + 1..];
        let port = match rest.strip_prefix(':') {
            Some(p) => Some(parse_port(p)?),
            None if rest.is_empty() => None,
            None => return None,
        };
        Some((format!("[{addr}]"), port))
    } else {
        let (host, port) = match value.split_once(':') {
            Some((h, p)) => (h, Some(parse_port(p)?)),
            None => (value.as_str(), None),
        };
        (!host.is_empty() && !host.contains(['/', '@', ':', '[', ']']))
            .then(|| (host.to_owned(), port))
    }
}

/// Middleware: reject requests with a duplicate, malformed, mismatched or
/// non-allowlisted `Host` / `:authority`, and pass the accepted one on as
/// [`Authority`].
///
/// Behind a trusted reverse proxy ([`crate::proxy`]) the forwarded host is
/// checked too and passed on, and an omitted port is the browser's scheme's
/// default. The public URL's host (`[web] public_url`)
/// is accepted on any port.
pub async fn check(State(allow): State<Arc<Allowlist>>, mut req: Request, next: Next) -> Response {
    let tls = req.extensions().get::<ViaTls>().is_some();
    let resolved = crate::proxy::Resolved::of(req.extensions());
    let mut host_headers = req.headers().get_all(header::HOST).iter();
    let host_header = host_headers.next();
    if host_headers.next().is_some() {
        tracing::warn!(
            path = %req.uri().path(),
            "rejected request with duplicate Host headers"
        );
        return reject::bad_request("duplicate Host header");
    }

    let host_str = if let Some(v) = host_header {
        let Ok(s) = v.to_str() else {
            tracing::warn!(
                path = %req.uri().path(),
                "rejected request with invalid Host header"
            );
            return reject::bad_request("invalid Host header");
        };
        Some(s)
    } else {
        None
    };

    let uri_authority = req
        .uri()
        .authority()
        .map(axum::http::uri::Authority::as_str);

    if let (Some(h), Some(a)) = (host_str, uri_authority)
        && !h.eq_ignore_ascii_case(a)
    {
        tracing::warn!(
            host = h,
            authority = a,
            path = %req.uri().path(),
            "rejected request with mismatched Host header and URI authority"
        );
        return reject::bad_request("Host header does not match request authority");
    }

    let direct = host_str.or(uri_authority);
    let authority = resolved.forwarded_host.as_deref().or(direct);
    let default_port = if resolved.https() { 443 } else { 80 };
    let allowed = |h: &str| {
        allow.allows_at(h, default_port, tls)
            || split_host(h).is_some_and(|(h, _)| resolved.is_public_host(&h))
    };
    // Behind a trusted proxy both the forwarded host and the proxy's own
    // `Host` must pass: a proxy that appends a client's `X-Forwarded-Host`
    // still has to send an allowed `Host`.
    if let Some(effective) = [resolved.forwarded_host.as_deref(), direct]
        .into_iter()
        .flatten()
        .find(|h| !allowed(h))
    {
        tracing::warn!(
            host = effective,
            path = %req.uri().path(),
            "rejected request with unexpected Host header"
        );
        return reject::forbidden(req.headers(), req.uri().path(), effective);
    }

    if let Some((host, port)) = authority.and_then(split_host) {
        req.extensions_mut().insert(Authority { host, port });
    }
    next.run(req).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::Router;
    use axum::body::Body;
    use axum::http::{StatusCode, Version};
    use axum::routing::get;
    use tower::ServiceExt as _;

    fn listen(s: &str) -> SocketAddr {
        s.parse().unwrap()
    }

    #[test]
    fn loopback_defaults_on_listen_port() {
        let a = Allowlist::new(listen("127.0.0.1:8080"), "");
        for ok in [
            "127.0.0.1:8080",
            "localhost:8080",
            "LOCALHOST:8080",
            "[::1]:8080",
        ] {
            assert!(a.allows(ok, false), "{ok}");
        }
        for bad in [
            "evil.example:8080",
            "127.0.0.1:9999",
            "localhost",
            "127.0.0.1.evil.example:8080",
            "",
            "localhost:8080/x",
            "user@localhost:8080",
            "localhost:+8080",
            "[::1]:+8080",
            "::1",
            "2001:db8::1",
            "[not-ipv6]:8080",
            "[127.0.0.1]:8080",
            "[]",
        ] {
            assert!(!a.allows(bad, false), "{bad}");
        }
    }

    #[test]
    fn omitted_port_means_443_over_tls_and_80_over_http() {
        let a = Allowlist::new(listen("127.0.0.1:80"), "");
        assert!(a.allows("localhost", false));
        assert!(!a.allows("localhost", true), "TLS default is 443, not 80");
        a.set_runtime(vec![
            ("localhost".to_owned(), Some(443)),
            ("hotspot.lan".to_owned(), Some(8443)),
        ]);
        assert!(a.allows("localhost", true));
        assert!(a.allows("localhost:443", true));
        assert!(a.allows("hotspot.lan:8443", true));
        assert!(
            !a.allows("hotspot.lan", true),
            "omitted port is 443, not 8443"
        );
        assert!(
            !a.allows("hotspot.lan:8443", false),
            "runtime names need TLS"
        );
    }

    #[test]
    fn port_80_allows_omitted_port() {
        let a = Allowlist::new(listen("127.0.0.1:80"), "");
        for ok in [
            "127.0.0.1",
            "127.0.0.1:80",
            "localhost",
            "localhost:80",
            "[::1]",
            "[::1]:80",
        ] {
            assert!(a.allows(ok, false), "{ok}");
        }
        assert!(!a.allows("localhost:8080", false));
        assert!(!a.allows("evil.example", false));
    }

    #[test]
    fn specific_listen_ip_is_allowed() {
        let a = Allowlist::new(listen("192.168.1.50:8080"), "");
        assert!(a.allows("192.168.1.50:8080", false));
        assert!(!a.allows("192.168.1.51:8080", false));
        let unspecified = Allowlist::new(listen("0.0.0.0:8080"), "");
        assert!(!unspecified.allows("0.0.0.0:8080", false));
    }

    #[test]
    fn extra_entries_with_and_without_port() {
        let a = Allowlist::new(
            listen("127.0.0.1:8080"),
            " FerroSpot.nas.example , 10.0.0.5:9000,[fd00::1]:8080, bad entry , 2001:db8::1, [not-ipv6]:8080, host:+8080 ",
        );
        assert!(a.allows("ferrospot.nas.example", false));
        assert!(a.allows("ferrospot.nas.example:443", false));
        assert!(a.allows("10.0.0.5:9000", false));
        assert!(!a.allows("10.0.0.5:9001", false));
        assert!(a.allows("[fd00::1]:8080", false));
        assert!(!a.allows("bad", false));
        assert!(!a.allows("2001:db8::1", false));
        assert!(!a.allows("[2001:db8::1]", false));
        assert!(!a.allows("[not-ipv6]:8080", false));
        assert!(!a.allows("host:8080", false));
    }

    #[test]
    fn star_disables_the_check() {
        let a = Allowlist::new(listen("127.0.0.1:8080"), "*");
        assert!(a.allows_any());
        assert!(a.allows("anything.example", false));
    }

    fn app_with(extra: &str) -> Router {
        let allow = Arc::new(Allowlist::new(listen("127.0.0.1:8080"), extra));
        Router::new()
            .route("/api/v1/health", get(|| async { "ok" }))
            .layer(axum::middleware::from_fn_with_state(allow, check))
    }

    async fn status_for(req: Request) -> StatusCode {
        app_with("").oneshot(req).await.unwrap().status()
    }

    #[tokio::test]
    async fn middleware_rejects_foreign_host() {
        let foreign = Request::get("/api/v1/health")
            .header(header::HOST, "evil.example:8080")
            .body(Body::empty())
            .unwrap();
        assert_eq!(status_for(foreign).await, StatusCode::FORBIDDEN);

        let local = Request::get("/api/v1/health")
            .header(header::HOST, "127.0.0.1:8080")
            .body(Body::empty())
            .unwrap();
        assert_eq!(status_for(local).await, StatusCode::OK);
    }

    #[tokio::test]
    async fn middleware_passes_requests_without_a_host() {
        for version in [Version::HTTP_10, Version::HTTP_11] {
            let req = Request::get("/api/v1/health")
                .version(version)
                .body(Body::empty())
                .unwrap();
            assert_eq!(status_for(req).await, StatusCode::OK, "{version:?}");
        }
    }

    #[tokio::test]
    async fn middleware_passes_on_the_parsed_authority() {
        async fn seen(extra: &str, uri: &str, host: Option<&str>) -> Option<Authority> {
            let allow = Arc::new(Allowlist::new(listen("127.0.0.1:8080"), extra));
            let (tx, rx) = std::sync::mpsc::channel();
            let app = Router::new()
                .fallback(move |req: Request| async move {
                    tx.send(req.extensions().get::<Authority>().cloned())
                        .unwrap();
                })
                .layer(axum::middleware::from_fn_with_state(allow, check));
            let mut req = Request::get(uri);
            if let Some(host) = host {
                req = req.header(header::HOST, host);
            }
            let res = app.oneshot(req.body(Body::empty()).unwrap()).await.unwrap();
            assert_eq!(res.status(), StatusCode::OK);
            rx.try_recv().unwrap()
        }
        let local = Authority {
            host: "localhost".into(),
            port: Some(8080),
        };
        assert_eq!(
            seen("", "/", Some("LOCALHOST:8080")).await,
            Some(local.clone())
        );
        assert_eq!(seen("", "http://localhost:8080/", None).await, Some(local));
        assert_eq!(seen("", "/", None).await, None);
        // `*` lets a malformed host through, but never as a parsed authority.
        assert_eq!(seen("*", "/", Some("a b")).await, None);
    }

    #[tokio::test]
    async fn middleware_rejects_duplicate_host_headers() {
        let dup = Request::get("/api/v1/health")
            .header(header::HOST, "127.0.0.1:8080")
            .header(header::HOST, "evil.example:8080")
            .body(Body::empty())
            .unwrap();
        assert_eq!(status_for(dup).await, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn middleware_validates_uri_authority_and_checks_consistency() {
        // HTTP/2 style: authority in URI, no Host header.
        let h2_ok = Request::get("http://127.0.0.1:8080/api/v1/health")
            .version(Version::HTTP_2)
            .body(Body::empty())
            .unwrap();
        assert_eq!(status_for(h2_ok).await, StatusCode::OK);

        let h2_foreign = Request::get("http://evil.example:8080/api/v1/health")
            .version(Version::HTTP_2)
            .body(Body::empty())
            .unwrap();
        assert_eq!(status_for(h2_foreign).await, StatusCode::FORBIDDEN);

        // Both Host and URI authority present and matching (case-insensitive).
        let both_match = Request::get("http://localhost:8080/api/v1/health")
            .header(header::HOST, "LOCALHOST:8080")
            .body(Body::empty())
            .unwrap();
        assert_eq!(status_for(both_match).await, StatusCode::OK);

        // Both present and disagreeing -> 400.
        let mismatch = Request::get("http://evil.example:8080/api/v1/health")
            .header(header::HOST, "127.0.0.1:8080")
            .body(Body::empty())
            .unwrap();
        assert_eq!(status_for(mismatch).await, StatusCode::BAD_REQUEST);
    }

    #[test]
    fn runtime_entries_are_added_and_replaced() {
        let a = Allowlist::new(listen("127.0.0.1:8080"), "");
        assert!(!a.allows("127.0.0.1:8443", true));
        a.set_runtime(vec![
            Allowlist::entry("127.0.0.1", Some(8443)).unwrap(),
            Allowlist::entry("Hotspot.Example.org", None).unwrap(),
            Allowlist::entry("fd00::5", Some(8443)).unwrap(),
            Allowlist::entry("*.example.net", None).unwrap(),
        ]);
        assert!(a.allows("127.0.0.1:8443", true));
        assert!(a.allows("hotspot.example.org", true));
        assert!(a.allows("hotspot.example.org:8443", true));
        assert!(a.allows("[fd00::5]:8443", true));
        assert!(a.allows("a.example.net:8443", true));
        assert!(!a.allows("example.net", true));
        assert!(!a.allows("a.b.example.net", true));
        assert!(!a.allows(".example.net", true));
        // Over plain HTTP, runtime names never count: a public certificate
        // name must not reach the plain listener's API.
        for name in [
            "hotspot.example.org",
            "hotspot.example.org:8080",
            "a.example.net",
        ] {
            assert!(!a.allows(name, false), "{name}");
        }
        // The static list holds on both.
        assert!(a.allows("localhost:8080", false) && a.allows("localhost:8080", true));
        a.set_runtime(Vec::new());
        assert!(!a.allows("hotspot.example.org", true));
        assert!(a.allows("localhost:8080", false));
    }

    #[tokio::test]
    async fn certificate_names_pass_the_check_over_tls_only() {
        let allow = Arc::new(Allowlist::new(listen("127.0.0.1:8080"), ""));
        allow.set_runtime(vec![Allowlist::entry("hotspot.example.org", None).unwrap()]);
        let app = Router::new()
            .route("/api/v1/config", get(|| async { "secret config" }))
            .layer(axum::middleware::from_fn_with_state(
                Arc::clone(&allow),
                check,
            ));
        let req = |tls: bool| {
            let mut r = axum::http::Request::get("/api/v1/config")
                .header(header::HOST, "hotspot.example.org:8080")
                .body(Body::empty())
                .unwrap();
            if tls {
                r.extensions_mut().insert(ViaTls);
            }
            r
        };
        let plain = app.clone().oneshot(req(false)).await.unwrap();
        assert_eq!(plain.status(), StatusCode::FORBIDDEN);
        let tls = app.oneshot(req(true)).await.unwrap();
        assert_eq!(tls.status(), StatusCode::OK);
    }

    #[test]
    fn entry_refuses_things_that_are_not_names() {
        for bad in ["", "a b", "x:80", "user@x", "a/b"] {
            assert_eq!(Allowlist::entry(bad, None), None, "{bad}");
        }
        assert_eq!(
            Allowlist::entry("10.0.0.1", Some(1)),
            Some(("10.0.0.1".into(), Some(1)))
        );
    }
}

#[cfg(test)]
mod coverage_tests;
