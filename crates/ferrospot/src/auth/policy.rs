//! Who may call which API route (decision 53, #228): one table, deny by
//! default.
//!
//! Every `/api` route the server answers is a row of [`ROUTES`]; a request
//! that matches no row needs a session, like a [`Access::SignedIn`] row.
//! Routes are registered through [`RouterExt::api_route`], which refuses a
//! path without a row, so a new route can't be added without deciding who
//! may call it. `HEAD` counts as `GET`.
//!
//! Where a [`Access::Viewer`] route's full answer holds something only the
//! owner should see, the handler answers an anonymous viewer
//! ([`super::Principal::Viewer`]) with less, through [`super::viewer`].

use axum::Router;
use axum::http::Method;
use axum::routing::MethodRouter;

/// Who may call a route.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Access {
    /// Anyone, always: the health check and signing in itself.
    Public,
    /// Anyone while the anonymous view is on (`[auth] anonymous_view`) and
    /// an admin account exists; a session otherwise. Reads only.
    Viewer,
    /// A session (and, for a change, its CSRF token).
    SignedIn,
    /// `/metrics` (#299): a session, or a source address in
    /// `[metrics] allow`; never the anonymous view (`crate::metrics::gate`).
    Scrape,
}

/// One route of the API.
#[derive(Debug, Clone, Copy)]
pub struct Rule {
    pub method: &'static str,
    pub path: &'static str,
    pub access: Access,
}

const fn rule(method: &'static str, path: &'static str, access: Access) -> Rule {
    Rule {
        method,
        path,
        access,
    }
}

/// Every API route and who may call it.
pub const ROUTES: &[Rule] = &[
    rule("GET", "/api/v1/health", Access::Public),
    rule("GET", "/api/v1/auth/session", Access::Public),
    rule("POST", "/api/v1/auth/setup", Access::Public),
    rule("POST", "/api/v1/auth/login", Access::Public),
    // Logout checks the session's CSRF token itself, when there is one.
    rule("POST", "/api/v1/auth/logout", Access::Public),
    // Change your own password (#701): the session, its CSRF token and the
    // current password.
    rule("POST", "/api/v1/auth/password", Access::SignedIn),
    // The read-only dashboard. Viewers get the status and both live streams
    // without device paths and master addresses, and the typed stream
    // without its `config`, `apply` and `log` events.
    rule("GET", "/api/v1/status", Access::Viewer),
    rule("GET", "/api/v1/status/stream", Access::Viewer),
    rule("GET", "/api/v1/stream", Access::Viewer),
    rule("GET", "/api/v1/services", Access::Viewer),
    // Restart one managed service (#112). The `services:restart` scope once
    // API keys exist (#183); until then a session, never the anonymous view.
    rule("POST", "/api/v1/services/{name}/restart", Access::SignedIn),
    // Stop a restart waiting for a call to end (#126).
    rule(
        "DELETE",
        "/api/v1/services/{name}/restart",
        Access::SignedIn,
    ),
    // The System page (#126): how each service last ended, the update
    // sources, the server's own figures. Never anonymous.
    rule("GET", "/api/v1/system", Access::SignedIn),
    // Viewers get the build facts alone, not the update settings.
    rule("GET", "/api/v1/about", Access::Viewer),
    rule("POST", "/api/v1/about/check-update", Access::SignedIn),
    // Even masked, the config shows location, IDs and network setup; its
    // status names the settings that have mistakes.
    rule("GET", "/api/v1/config", Access::SignedIn),
    rule("PUT", "/api/v1/config", Access::SignedIn),
    rule("GET", "/api/v1/config/status", Access::SignedIn),
    rule("GET", "/api/v1/config/schema", Access::SignedIn),
    // The band plan the Radio page pairs frequencies from (#172).
    rule("GET", "/api/v1/config/band-plan", Access::SignedIn),
    rule("POST", "/api/v1/config/validate", Access::SignedIn),
    rule("POST", "/api/v1/config/preview", Access::SignedIn),
    // Settings → Security: the anonymous view on or off.
    rule("GET", "/api/v1/auth/settings", Access::SignedIn),
    rule("PUT", "/api/v1/auth/settings", Access::SignedIn),
    rule("GET", "/api/v1/https", Access::SignedIn),
    // Dashboard layouts (#296). Each account's own: a session, never a
    // viewer (nor, with #183, an API key). The station default: viewers
    // read it to start from; only a session (an admin) changes it.
    rule("GET", "/api/v1/me/layout", Access::SignedIn),
    rule("PUT", "/api/v1/me/layout", Access::SignedIn),
    rule("GET", "/api/v1/layout/default", Access::Viewer),
    rule("PUT", "/api/v1/layout/default", Access::SignedIn),
    // The YSF startup picker's reflector list (#353), part of Settings.
    rule("GET", "/api/v1/hostfiles/ysf-reflectors", Access::SignedIn),
    // The DMR talkgroup picker's names (#603), part of the link control.
    rule("GET", "/api/v1/hostfiles/dmr-talkgroups", Access::SignedIn),
    // The D-Star and M17 reflector pickers' lists (#603), likewise.
    rule(
        "GET",
        "/api/v1/hostfiles/dstar-reflectors",
        Access::SignedIn,
    ),
    rule("GET", "/api/v1/hostfiles/m17-reflectors", Access::SignedIn),
    // GPS (#284): viewers get the position only as precisely as
    // `[gps] location_precision` allows; the settings and the connection
    // test (which connects to a host the caller names) need a session.
    rule("GET", "/api/v1/gps", Access::Viewer),
    rule("GET", "/api/v1/gps/settings", Access::SignedIn),
    rule("PUT", "/api/v1/gps/settings", Access::SignedIn),
    rule("POST", "/api/v1/gps/test", Access::SignedIn),
    // Link control (#241): what each mode is linked to and what it can do
    // here is read-only and open to viewers (#509, decision 98: the Networks
    // page shows it signed out). Changing a link is the `links:control`
    // scope once API keys exist (#183); until then a session, never the
    // anonymous view, whatever `anonymous_view` says.
    rule("GET", "/api/v1/links", Access::Viewer),
    rule("POST", "/api/v1/links/{mode}", Access::SignedIn),
    // The M17 link test (#786): one short handshake with an address the
    // caller names, so like a link change.
    rule("POST", "/api/v1/links/m17/test", Access::SignedIn),
    // The first-run setup's modem probe (#127, decision 93): which serial
    // ports exist, and what answers on one. Opens hardware, so never the
    // anonymous view or `Viewer`; with #183's scopes both need
    // `config.radio:write`.
    rule("GET", "/api/v1/modem/ports", Access::SignedIn),
    rule("POST", "/api/v1/modem/probe", Access::SignedIn),
    // The first-run setup's progress (#127 part B): the station's settings
    // as the user is entering them, without secrets (decision 96). Never
    // the anonymous view.
    rule("GET", "/api/v1/setup/draft", Access::SignedIn),
    rule("PUT", "/api/v1/setup/draft", Access::SignedIn),
    rule("DELETE", "/api/v1/setup/draft", Access::SignedIn),
    // Prometheus metrics (#299): never anonymous, even with the anonymous
    // view on; a scraper from `[metrics] allow` needs no session until API
    // keys (#183). Answers 404 while `[metrics] enabled` is off.
    rule("GET", "/metrics", Access::Scrape),
];

/// Who may call `method` on `path`: its row in [`ROUTES`], or
/// [`Access::SignedIn`] without one (deny by default).
pub fn access(method: &Method, path: &str) -> Access {
    let method = if method == Method::HEAD {
        "GET"
    } else {
        method.as_str()
    };
    ROUTES
        .iter()
        .find(|r| matches(r.path, path) && r.method == method)
        .map_or(Access::SignedIn, |r| r.access)
}

/// Whether a request for `path` is a call of the route `pattern`, where a
/// `{name}` segment (axum's path parameter) stands for any one segment.
fn matches(pattern: &str, path: &str) -> bool {
    let mut want = pattern.split('/');
    let mut got = path.split('/');
    loop {
        match (want.next(), got.next()) {
            (None, None) => return true,
            (Some(w), Some(g)) if w == g || (w.starts_with('{') && !g.is_empty()) => {}
            _ => return false,
        }
    }
}

/// Whether [`ROUTES`] has a row for `path`.
pub fn knows(path: &str) -> bool {
    ROUTES.iter().any(|r| matches(r.path, path))
}

/// Route registration that keeps the router and [`ROUTES`] in step.
pub trait RouterExt<S> {
    /// [`Router::route`] for an API path (or `/metrics`), which must have a row in
    /// [`ROUTES`] (a missing one panics at startup, so every test catches it).
    #[must_use]
    fn api_route(self, path: &'static str, handler: MethodRouter<S>) -> Self;
}

impl<S: Clone + Send + Sync + 'static> RouterExt<S> for Router<S> {
    fn api_route(self, path: &'static str, handler: MethodRouter<S>) -> Self {
        assert!(knows(path), "{path} has no row in auth::policy::ROUTES");
        self.route(path, handler)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_rule_is_its_three_parts() {
        // `ROUTES` is built at compile time; this runs `rule` itself.
        let r = rule("PUT", "/api/v1/x", Access::SignedIn);
        assert_eq!(
            (r.method, r.path, r.access),
            ("PUT", "/api/v1/x", Access::SignedIn)
        );
    }

    #[test]
    fn a_path_parameter_stands_for_one_segment() {
        assert!(matches("/api/v1/links/{mode}", "/api/v1/links/ysf"));
        assert!(!matches("/api/v1/links/{mode}", "/api/v1/links/"));
        assert!(!matches("/api/v1/links/{mode}", "/api/v1/links"));
        assert!(!matches("/api/v1/links/{mode}", "/api/v1/links/ysf/x"));
        assert!(matches("/api/v1/links", "/api/v1/links"));
        assert_eq!(access(&Method::POST, "/api/v1/links/dmr"), Access::SignedIn);
        assert!(knows("/api/v1/links/{mode}") && knows("/api/v1/links/m17"));
    }
}
