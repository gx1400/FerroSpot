//! The `403` for a host that isn't allowed (#444): page, JSON, hostile hosts
//! and headers.

use super::*;
use crate::host::{Allowlist, check};
use axum::Router;
use axum::body::Body;
use axum::extract::Request;
use axum::routing::get;
use http_body_util::BodyExt as _;
use std::sync::Arc;
use tower::ServiceExt as _;

const BROWSER_ACCEPT: &str =
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,*/*;q=0.8";

fn app() -> Router {
    let allow = Arc::new(Allowlist::new(
        "127.0.0.1:8080".parse().expect("listen address"),
        "hotspot.lan",
    ));
    Router::new()
        .route("/", get(|| async { "dashboard" }))
        .route("/api/v1/health", get(|| async { "ok" }))
        .layer(axum::middleware::from_fn_with_state(allow, check))
}

/// Status, headers and body for `path` with `Host: host` and an optional
/// `Accept`.
async fn send(path: &str, host: &str, accept: Option<&str>) -> (StatusCode, HeaderMap, String) {
    let mut req = Request::get(path).header(header::HOST, host);
    if let Some(accept) = accept {
        req = req.header(header::ACCEPT, accept);
    }
    let res = app()
        .oneshot(req.body(Body::empty()).expect("request"))
        .await
        .expect("response");
    let status = res.status();
    let headers = res.headers().clone();
    let bytes = res.into_body().collect().await.expect("body").to_bytes();
    let body = String::from_utf8(bytes.to_vec()).expect("UTF-8 body");
    (status, headers, body)
}

fn assert_security_headers(headers: &HeaderMap) {
    assert_app_headers(headers);
    assert_eq!(headers[header::CACHE_CONTROL], "no-store");
    assert_eq!(headers[header::VARY], "Accept");
}

/// The app's own security headers (`app::set_security_headers`).
fn assert_app_headers(headers: &HeaderMap) {
    assert_eq!(headers[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
    assert_eq!(headers[header::X_FRAME_OPTIONS], "DENY");
    assert_eq!(headers[header::REFERRER_POLICY], "no-referrer");
    assert_eq!(
        headers[header::CONTENT_SECURITY_POLICY],
        crate::app::CSP_HEADER_VALUE
    );
}

#[tokio::test]
async fn a_browser_gets_a_page_naming_the_host_and_the_setting() {
    for (path, accept) in [
        ("/", Some(BROWSER_ACCEPT)),
        ("/", None),
        ("/settings", Some("*/*")),
        ("/api/v1/health", Some(BROWSER_ACCEPT)),
    ] {
        let (status, headers, body) = send(path, "192.168.1.50:8080", accept).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{path} {accept:?}");
        assert_eq!(headers[header::CONTENT_TYPE], "text/html; charset=utf-8");
        assert_security_headers(&headers);
        assert!(body.starts_with("<!DOCTYPE html>\n<html lang=\"en\">"));
        assert!(body.contains("<title>FerroSpot doesn't answer to this address yet</title>"));
        assert!(body.contains("<code>192.168.1.50:8080</code>"), "{body}");
        assert!(body.contains("<pre>Environment=FSP_ALLOWED_HOSTS=192.168.1.50</pre>"));
        assert!(body.contains("<pre>FSP_ALLOWED_HOSTS: 192.168.1.50</pre>"));
        assert!(body.contains("add it to <code>FSP_ALLOWED_HOSTS</code>"));
        assert!(body.contains("DNS rebinding"));
        // A name the user didn't choose, e.g. from a link, isn't to be added.
        assert!(body.contains(
            "<p>Only add a name or address you use for this hotspot yourself. If you got here from a link and don't recognise <code>192.168.1.50:8080</code>, don't add it.</p>"
        ));
        assert!(body.contains(&format!("<a href=\"{HELP_URL}\">{HELP_URL}</a>")));
        // Self-contained: nothing for the browser to fetch.
        for fetch in ["<script", "<link", "<img", "<style", "src=", "style="] {
            assert!(!body.contains(fetch), "{fetch}");
        }
    }
}

#[tokio::test]
async fn an_api_client_gets_json_naming_the_host_and_the_setting() {
    for accept in [
        None,
        Some("*/*"),
        Some("application/json"),
        Some("text/html;q=0"),
    ] {
        let (status, headers, body) = send("/api/v1/health", "evil.example:8080", accept).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{accept:?}");
        assert_eq!(headers[header::CONTENT_TYPE], "application/json");
        assert_security_headers(&headers);
        let json: serde_json::Value = serde_json::from_str(&body).expect("JSON body");
        assert_eq!(
            json,
            json!({
                "error": "unexpected Host header \"evil.example:8080\"; add it to FSP_ALLOWED_HOSTS if this is intended"
            })
        );
    }
}

#[tokio::test]
async fn each_bad_request_carries_the_security_headers() {
    let duplicate = Request::get("/")
        .header(header::HOST, "127.0.0.1:8080")
        .header(header::HOST, "evil.example:8080");
    let invalid = Request::get("/").header(
        header::HOST,
        HeaderValue::from_bytes(b"caf\xe9.example").expect("opaque header value"),
    );
    let mismatched =
        Request::get("http://evil.example:8080/").header(header::HOST, "127.0.0.1:8080");
    for (req, error) in [
        (duplicate, "duplicate Host header"),
        (invalid, "invalid Host header"),
        (mismatched, "Host header does not match request authority"),
    ] {
        let res = app()
            .oneshot(req.body(Body::empty()).expect("request"))
            .await
            .expect("response");
        assert_eq!(res.status(), StatusCode::BAD_REQUEST, "{error}");
        assert_app_headers(res.headers());
        assert_eq!(res.headers()[header::CONTENT_TYPE], "application/json");
        let bytes = res.into_body().collect().await.expect("body").to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&bytes).expect("JSON body");
        assert_eq!(json, json!({ "error": error }));
    }
}

#[tokio::test]
async fn allowed_hosts_still_pass() {
    for host in [
        "127.0.0.1:8080",
        "localhost:8080",
        "hotspot.lan",
        "HOTSPOT.lan:8080",
    ] {
        for (path, accept) in [("/", Some(BROWSER_ACCEPT)), ("/api/v1/health", None)] {
            let (status, _, body) = send(path, host, accept).await;
            assert_eq!(status, StatusCode::OK, "{host} {path}");
            assert!(!body.contains("FSP_ALLOWED_HOSTS"), "{host} {path}");
        }
    }
}

#[tokio::test]
async fn hostile_hosts_are_escaped_and_never_suggested() {
    let hostile = [
        "<script>alert(1)</script>",
        "\"><img src=x onerror=alert(1)>",
        "it's&\"quoted\"",
        "evil\t.example",
    ];
    for host in hostile {
        let (status, _, page) = send("/", host, Some(BROWSER_ACCEPT)).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{host:?}");
        for raw in ["<script", "<img", "\t", "onerror=alert(1)>", "it's"] {
            assert!(!page.contains(raw), "{host:?} echoed {raw:?}");
        }
        assert!(
            page.contains("<pre>Environment=FSP_ALLOWED_HOSTS=hotspot.local</pre>"),
            "{host:?}: a made-up example, not the hostile host"
        );
        assert!(page.contains("add the name or address you type to"));
        let (status, _, json) = send("/api/v1/health", host, None).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{host:?}");
        let json: serde_json::Value = serde_json::from_str(&json).expect("JSON body");
        let message = json["error"].as_str().expect("error message");
        assert!(!message.contains('\t'), "{message:?}");
    }
    let (_, _, page) = send("/", "<script>alert(1)</script>", None).await;
    assert!(page.contains("<code>&lt;script&gt;alert(1)&lt;/script&gt;</code>"));
    let (_, _, page) = send("/", "it's&\"quoted\"", None).await;
    assert!(page.contains("<code>it&#39;s&amp;&quot;quoted&quot;</code>"));
    let (_, _, page) = send("/", "evil\t.example", None).await;
    assert!(page.contains("<code>evil?.example</code>"));
}

#[tokio::test]
async fn a_very_long_host_is_cut() {
    let long = format!("{}.example", "a".repeat(5000));
    let (status, _, page) = send("/", &long, None).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert!(page.contains(&format!("<code>{}…</code>", "a".repeat(MAX_SHOWN))));
    assert!(!page.contains(&"a".repeat(MAX_SHOWN + 1)));
    assert!(
        page.contains("FSP_ALLOWED_HOSTS=hotspot.local"),
        "too long to suggest"
    );
    assert!(page.len() < 4096, "{}", page.len());
    let (_, _, json) = send("/api/v1/health", &long, None).await;
    assert!(json.len() < 300, "{}", json.len());
}

#[test]
fn shown_host_replaces_everything_but_printable_ascii() {
    assert_eq!(shown_host("hotspot.lan:8080"), "hotspot.lan:8080");
    assert_eq!(shown_host("a\u{0}b\nc\rd\u{1b}e\u{7f}f g"), "a?b?c?d?e?f?g");
    assert_eq!(shown_host("caf\u{e9}\u{202e}"), "caf??");
    assert_eq!(shown_host(&"x".repeat(MAX_SHOWN)), "x".repeat(MAX_SHOWN));
    assert_eq!(
        shown_host(&"é".repeat(MAX_SHOWN + 1)),
        format!("{}…", "?".repeat(MAX_SHOWN))
    );
}

#[test]
fn suggested_entry_is_a_plain_name_or_address_without_the_port() {
    assert_eq!(
        suggested_entry("Hotspot.Local:8080").as_deref(),
        Some("hotspot.local")
    );
    assert_eq!(suggested_entry("10.0.0.50").as_deref(), Some("10.0.0.50"));
    assert_eq!(
        suggested_entry("[FD00::1]:8080").as_deref(),
        Some("[fd00::1]")
    );
    for bad in ["", "a b", "<x>", "a_b", "x:http", &"a".repeat(254)] {
        assert_eq!(suggested_entry(bad), None, "{bad:?}");
    }
    assert_eq!(
        suggested_entry(&"a".repeat(253)).as_deref(),
        Some(&*"a".repeat(253))
    );
}

#[test]
fn prefers_html_weighs_the_listed_types() {
    for yes in [
        BROWSER_ACCEPT,
        "text/html",
        "TEXT/HTML ; q=1",
        "application/json;q=0.5, text/html",
        "text/html, application/json",
        "text/html;level=1;q=0.7, application/json;q=0.7",
        "text/html;q=bad",
    ] {
        assert!(prefers_html(yes), "{yes}");
    }
    for no in [
        "",
        "*/*",
        "text/*",
        "application/json",
        "text/html;q=0",
        "text/html;q=0.5, application/json",
        "text/event-stream",
    ] {
        assert!(!prefers_html(no), "{no}");
    }
}

#[test]
fn only_api_paths_can_answer_json() {
    let none = HeaderMap::new();
    for path in ["/", "/settings", "/apiary", "/assets/x.js"] {
        assert!(wants_html(&none, path), "{path}");
    }
    for path in ["/api", "/api/", "/api/v1/health"] {
        assert!(!wants_html(&none, path), "{path}");
    }
    let mut bad = HeaderMap::new();
    bad.insert(
        header::ACCEPT,
        HeaderValue::from_bytes(b"text/html\xff").expect("obs-text header"),
    );
    assert!(!wants_html(&bad, "/api/v1/health"), "unreadable Accept");
}

/// GitHub's anchor for a Markdown heading.
fn anchor(heading: &str) -> String {
    heading
        .trim()
        .to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_'))
        .map(|c| if c == ' ' { '-' } else { c })
        .collect()
}

#[test]
fn quick_start_has_the_linked_section() {
    let doc = include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../docs/quick-start.md"
    ));
    let (_, wanted) = HELP_URL.split_once('#').expect("anchor");
    assert!(
        HELP_URL.starts_with("https://github.com/gx1400/FerroSpot/blob/main/docs/quick-start.md#")
    );
    assert!(
        doc.lines()
            .filter_map(|l| l.strip_prefix('#'))
            .map(|l| anchor(l.trim_start_matches('#')))
            .any(|a| a == wanted),
        "no heading in docs/quick-start.md for #{wanted}"
    );
    // The page's warning against adding a name the user didn't choose is
    // in the section it links to as well.
    let words = doc.split_whitespace().collect::<Vec<_>>().join(" ");
    assert!(words.contains(
        "Only add a name or address you use for this hotspot yourself. If you got here from a link and don't recognise the name the page shows, don't add it."
    ));
}
