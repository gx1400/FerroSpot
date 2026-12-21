//! The `403` for a host that isn't allowed (#444): it names the host the
//! request was sent to and the setting that allows it. Also the `400`s of
//! the same check (#453). The check runs outside the app's own header
//! layer, so both add the app's security headers themselves.
//!
//! A browser gets a small self-contained HTML page (it is served without the
//! app, so it loads nothing else); an API client keeps the JSON
//! `{"error": …}` it always got. The page is English only, like the server's
//! other text: it is made before the web app, and with it its translations,
//! can load.

use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{Html, IntoResponse, Response};
use serde_json::json;

/// Where the quick start says how to find the hotspot and allow its name.
/// `quick_start_has_the_linked_section` keeps the anchor in step with the
/// heading.
pub(super) const HELP_URL: &str = "https://github.com/gx1400/FerroSpot/blob/main/docs/quick-start.md#51-find-the-hotspot-on-your-network";

/// The most characters of the received host the answer repeats.
const MAX_SHOWN: usize = 100;

/// The answer to a request whose `host` isn't allowed: HTML for a browser,
/// JSON for anything else.
pub(super) fn forbidden(headers: &HeaderMap, path: &str, host: &str) -> Response {
    let shown = shown_host(host);
    let mut res = if wants_html(headers, path) {
        (StatusCode::FORBIDDEN, Html(page(&shown, host))).into_response()
    } else {
        (
            StatusCode::FORBIDDEN,
            axum::Json(json!({
                "error": format!(
                    "unexpected Host header \"{shown}\"; add it to FSP_ALLOWED_HOSTS if this is intended"
                )
            })),
        )
            .into_response()
    };
    let headers = res.headers_mut();
    crate::app::set_security_headers(headers);
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(header::VARY, HeaderValue::from_static("Accept"));
    res
}

/// The `400` for a `Host` the check can't use (duplicate, not visible ASCII,
/// or different from the URI's authority): the JSON `{"error": …}` with
/// the app's security headers.
pub(super) fn bad_request(error: &'static str) -> Response {
    let mut res = (
        StatusCode::BAD_REQUEST,
        axum::Json(json!({ "error": error })),
    )
        .into_response();
    crate::app::set_security_headers(res.headers_mut());
    res
}

/// A browser: any request outside the API, or one whose `Accept` prefers
/// `text/html` (a page opened at an API address).
fn wants_html(headers: &HeaderMap, path: &str) -> bool {
    let api = path == "/api" || path.starts_with("/api/");
    !api || headers
        .get(header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .is_some_and(prefers_html)
}

/// Whether `text/html` is listed with a weight above zero and no other
/// concrete type weighs more. Wildcards (`*/*`, `text/*`) don't count either
/// way: `fetch` and `curl` send `*/*`.
fn prefers_html(accept: &str) -> bool {
    let mut html = 0.0_f32;
    let mut other = 0.0_f32;
    for range in accept.split(',') {
        let mut parts = range.split(';');
        let kind = parts.next().unwrap_or_default().trim().to_ascii_lowercase();
        let q = parts
            .filter_map(|p| p.trim().strip_prefix("q="))
            .find_map(|q| q.trim().parse::<f32>().ok())
            .unwrap_or(1.0);
        if kind == "text/html" {
            html = html.max(q);
        } else if !kind.ends_with("/*") {
            other = other.max(q);
        }
    }
    html > 0.0 && html >= other
}

/// The received host as it is safe to repeat: printable ASCII only (anything
/// else, control characters included, becomes `?`), at most [`MAX_SHOWN`]
/// characters, with `…` when cut. HTML escaping comes on top of this.
fn shown_host(host: &str) -> String {
    let mut shown: String = host
        .chars()
        .take(MAX_SHOWN)
        .map(|c| if c.is_ascii_graphic() { c } else { '?' })
        .collect();
    if host.chars().nth(MAX_SHOWN).is_some() {
        shown.push('…');
    }
    shown
}

/// The entry to suggest for `host`: its name or address without the port
/// (an entry without a port matches any port), when it is a plain name or
/// address. Anything else gets a made-up example instead.
fn suggested_entry(host: &str) -> Option<String> {
    let (name, _) = super::split_host(host)?;
    let plain = name.len() <= 253
        && (name.starts_with('[')
            || name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-'));
    plain.then_some(name)
}

/// `&`, `<`, `>`, `"` and `'` as entities.
fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

/// The page. `shown` is [`shown_host`]'s copy of `host`.
fn page(shown: &str, host: &str) -> String {
    let shown = escape_html(shown);
    let (entry, which) = match suggested_entry(host) {
        Some(name) => (escape_html(&name), "it"),
        None => ("hotspot.local".to_owned(), "the name or address you type"),
    };
    format!(
        r#"<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>FerroSpot doesn't answer to this address yet</title>
</head>
<body>
<main>
<h1>FerroSpot doesn't answer to this address yet</h1>
<p>FerroSpot is running, but it only answers to the names and addresses in its <code>FSP_ALLOWED_HOSTS</code> setting, and <strong><code>{shown}</code></strong> isn't one of them.</p>
<h2>How to allow it</h2>
<p>On the Pi, add {which} to <code>FSP_ALLOWED_HOSTS</code>. No port is needed. If the line already lists other names, add it at the end after a comma.</p>
<ul>
<li><p>Quick-start setup (quadlet): in the <code>ferrospot</code> account's <code>~/.config/containers/systemd/ferrospot.container.d/10-local.conf</code>, under <code>[Container]</code>:</p>
<pre>Environment=FSP_ALLOWED_HOSTS={entry}</pre>
<p>then <code>sudo systemctl --machine=ferrospot@.host --user daemon-reload</code> and <code>sudo systemctl --machine=ferrospot@.host --user restart ferrospot</code>.</p></li>
<li><p>Compose: under <code>environment:</code> in <code>compose.yaml</code>:</p>
<pre>FSP_ALLOWED_HOSTS: {entry}</pre>
<p>then <code>podman compose up -d</code> (or <code>docker compose up -d</code>).</p></li>
</ul>
<p>Only add a name or address you use for this hotspot yourself. If you got here from a link and don't recognise <code>{shown}</code>, don't add it.</p>
<p>Then reload this page.</p>
<p>Why the check: it protects the dashboard from DNS rebinding, a trick that lets a web page on another site reach devices on your network. Don't use <code>FSP_ALLOWED_HOSTS=*</code>: that turns the protection off.</p>
<p>Step by step, and how to find the Pi's address: <a href="{HELP_URL}">{HELP_URL}</a></p>
</main>
</body>
</html>
"#
    )
}

#[cfg(test)]
mod tests;
