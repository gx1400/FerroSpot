//! Optional redirect from plain HTTP to HTTPS (`redirect_http`, off by
//! default). Applied to the HTTP listener only, and only while HTTPS is
//! serving. The health check is never redirected: container health checks
//! use plain HTTP.

use axum::Router;
use axum::extract::{Request, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use super::Https;

/// Wrap the HTTP router with the redirect.
pub fn layer(router: Router, https: Https) -> Router {
    router.layer(axum::middleware::from_fn_with_state(https, redirect))
}

async fn redirect(State(https): State<Https>, req: Request, next: Next) -> Response {
    let Some(port) = https.redirect_port() else {
        return next.run(req).await;
    };
    let path = req.uri().path();
    if path == "/api/v1/health" {
        return next.run(req).await;
    }
    // Only for names the Host check accepts; the rest get its 403.
    let Some(host) = req
        .headers()
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .filter(|h| https.allows_host(h))
    else {
        return next.run(req).await;
    };
    let name = strip_port(host);
    let authority = if port == 443 {
        name.to_owned()
    } else {
        format!("{name}:{port}")
    };
    let target = req
        .uri()
        .path_and_query()
        .map_or("/", axum::http::uri::PathAndQuery::as_str);
    match HeaderValue::try_from(format!("https://{authority}{target}")) {
        Ok(location) => (
            StatusCode::PERMANENT_REDIRECT,
            [(header::LOCATION, location)],
        )
            .into_response(),
        Err(_) => next.run(req).await, // coverage: ignore the Host check and Uri parsing already reject what HeaderValue refuses
    }
}

/// `host[:port]` or `[v6][:port]` without the port.
fn strip_port(host: &str) -> &str {
    if host.starts_with('[') {
        return host.find(']').map_or(host, |end| &host[..=end]);
    }
    host.rsplit_once(':').map_or(host, |(h, _)| h)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ports_are_stripped() {
        assert_eq!(strip_port("hotspot.lan:8080"), "hotspot.lan");
        assert_eq!(strip_port("hotspot.lan"), "hotspot.lan");
        assert_eq!(strip_port("[fd00::1]:8080"), "[fd00::1]");
        assert_eq!(strip_port("[fd00::1]"), "[fd00::1]");
        assert_eq!(strip_port("[broken"), "[broken");
    }
}
