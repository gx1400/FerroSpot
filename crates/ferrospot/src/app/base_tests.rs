//! The web app under a base path (#205 part B): `index.html` rebased, the
//! rest as at the root.

use std::borrow::Cow;

use axum::body::Bytes;
use axum::http::{StatusCode, header};
use axum::response::Response;
use http_body_util::BodyExt as _;

use super::{rebase_html, serve_static_at};

/// Like the build's `index.html` (`web/vite.config.ts` writes root-relative
/// URLs).
const INDEX: &str = r#"<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <script src="/theme-init.js"></script>
    <script type="module" crossorigin src="/assets/index-AbC123.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/vendor-XyZ.js">
    <link rel="stylesheet" crossorigin href="/assets/index-Q1.css">
    <link rel="preconnect" href="//cdn.example">
  </head>
  <body><a href="https://example.net/">x</a></body>
</html>
"#;

async fn body(res: Response) -> Bytes {
    res.into_body().collect().await.unwrap().to_bytes()
}

fn lookup(p: &str) -> Option<Cow<'static, [u8]>> {
    match p {
        "index.html" => Some(Cow::Borrowed(INDEX.as_bytes())),
        "index.html.gz" => Some(Cow::Borrowed(&b"\x1f\x8bindex"[..])),
        "assets/index-AbC123.js" => Some(Cow::Borrowed(&b"js"[..])),
        "assets/index-AbC123.js.gz" => Some(Cow::Borrowed(&b"\x1f\x8bjs"[..])),
        _ => None,
    }
}

#[test]
fn index_html_moves_under_the_base_and_names_it() {
    let out = String::from_utf8(rebase_html(INDEX.as_bytes(), "/ferrospot")).unwrap();
    for want in [
        r#"<head>
    <meta name="ferrospot-base" content="/ferrospot/" />"#,
        r#"href="/ferrospot/favicon.svg""#,
        r#"<script src="/ferrospot/theme-init.js">"#,
        r#"crossorigin src="/ferrospot/assets/index-AbC123.js""#,
        r#"href="/ferrospot/assets/vendor-XyZ.js""#,
        r#"href="/ferrospot/assets/index-Q1.css""#,
        // Protocol-relative and absolute URLs are left alone.
        r#"href="//cdn.example""#,
        r#"href="https://example.net/""#,
    ] {
        assert!(out.contains(want), "{want} in {out}");
    }
    assert_eq!(out.matches("ferrospot-base").count(), 1);
    assert!(!out.contains("=\"/assets"), "{out}");
    // A page without a head just gets its URLs moved.
    let out = rebase_html(br#"<img src="/a.png">"#, "/b");
    assert_eq!(out, br#"<img src="/b/a.png">"#);
}

#[tokio::test]
async fn under_a_base_index_html_goes_out_rebased_and_uncompressed() {
    for path in ["/", "/activity", "/system/about"] {
        let res = serve_static_at(path, true, "/ferrospot", false, lookup);
        assert_eq!(res.status(), StatusCode::OK, "{path}");
        assert!(res.headers().get(header::CONTENT_ENCODING).is_none());
        // A cache in front keeps one copy per forwarded prefix, and checks.
        assert_eq!(res.headers()[header::VARY], "x-forwarded-prefix");
        assert_eq!(res.headers()[header::CACHE_CONTROL], "no-cache");
        assert!(
            res.headers()[header::CONTENT_TYPE]
                .to_str()
                .unwrap()
                .starts_with("text/html")
        );
        let html = String::from_utf8(body(res).await.to_vec()).unwrap();
        assert!(html.contains(r#"content="/ferrospot/""#), "{path}");
        assert!(html.contains(r#"src="/ferrospot/assets/index-AbC123.js""#));
    }
    // Hashed assets as at the root: the gzip copy, a year, immutable.
    let res = serve_static_at("/assets/index-AbC123.js", true, "/ferrospot", true, lookup);
    assert_eq!(res.headers()[header::CONTENT_ENCODING], "gzip");
    assert_eq!(
        res.headers()[header::CACHE_CONTROL],
        "public, max-age=31536000, immutable"
    );
    assert_eq!(res.headers()[header::VARY], "accept-encoding");
    assert_eq!(&body(res).await[..], b"\x1f\x8bjs");
}

#[tokio::test]
async fn at_the_root_index_html_is_served_as_built() {
    let res = serve_static_at("/activity", true, "", false, lookup);
    assert_eq!(res.headers()[header::CONTENT_ENCODING], "gzip");
    assert_eq!(res.headers()[header::VARY], "accept-encoding");
    assert_eq!(&body(res).await[..], b"\x1f\x8bindex");
    let res = serve_static_at("/", false, "", false, lookup);
    assert_eq!(&body(res).await[..], INDEX.as_bytes());
}

/// With a trusted proxy configured, the page may be asked for with a
/// forwarded prefix, so it varies with it even at the root.
#[tokio::test]
async fn behind_a_trusted_proxy_index_html_varies_with_the_prefix() {
    let res = serve_static_at("/", true, "", true, lookup);
    assert_eq!(
        res.headers()[header::VARY],
        "accept-encoding, x-forwarded-prefix"
    );
    assert_eq!(&body(res).await[..], b"\x1f\x8bindex");
    // Without a gzip copy: the prefix only.
    let plain = |p: &str| match p {
        "index.html" => Some(Cow::Borrowed(INDEX.as_bytes())),
        _ => None,
    };
    let res = serve_static_at("/", true, "", true, plain);
    assert_eq!(res.headers()[header::VARY], "x-forwarded-prefix");
    let res = serve_static_at("/", true, "", false, plain);
    assert!(res.headers().get(header::VARY).is_none());
}

/// The web app manifest (#713 part D), as `web/` has it: linked from
/// `index.html` with a root path, which moves under the base like the rest.
const SOURCE_INDEX: &str = include_str!("../../../../web/index.html");
const MANIFEST: &[u8] = include_bytes!("../../../../web/public/manifest.webmanifest");

fn with_manifest(p: &str) -> Option<Cow<'static, [u8]>> {
    match p {
        "index.html" => Some(Cow::Borrowed(SOURCE_INDEX.as_bytes())),
        "manifest.webmanifest" => Some(Cow::Borrowed(MANIFEST)),
        _ => None,
    }
}

#[tokio::test]
async fn the_manifest_is_linked_under_the_base_and_served_as_a_manifest() {
    let res = serve_static_at("/", true, "/ferrospot", false, with_manifest);
    let html = String::from_utf8(body(res).await.to_vec()).unwrap();
    assert!(
        html.contains(r#"<link rel="manifest" href="/ferrospot/manifest.webmanifest" />"#),
        "{html}"
    );
    // At the root and under a base: its own type, revalidated on each load
    // (an unhashed file from web/public), never cached for a year.
    for base in ["", "/ferrospot"] {
        let res = serve_static_at("/manifest.webmanifest", true, base, false, with_manifest);
        assert_eq!(res.status(), StatusCode::OK, "{base}");
        assert_eq!(
            res.headers()[header::CONTENT_TYPE],
            "application/manifest+json",
            "{base}"
        );
        assert_eq!(res.headers()[header::CACHE_CONTROL], "no-cache", "{base}");
        assert_eq!(&body(res).await[..], MANIFEST, "{base}");
    }
}

/// A browser fetches the manifest without the session cookie, so with the
/// anonymous view off it and its icons still load (like `favicon.svg`),
/// while the API stays closed. The files go through the real sign-in layer
/// (`require_login`); `extra` routes stand in for the embedded build, which
/// a test run may not have.
#[tokio::test]
async fn the_manifest_and_its_icons_load_without_a_session() {
    use std::sync::Arc;

    use axum::Router;
    use axum::body::Body;
    use axum::http::Request;
    use axum::routing::get;
    use tower::ServiceExt as _;

    use crate::apply::tests::{Recorder, TempLayout};
    use crate::auth::{Auth, LocalAccounts, PasswordParams};

    const FILES: [(&str, &[u8], &str); 4] = [
        (
            "manifest.webmanifest",
            MANIFEST,
            "application/manifest+json",
        ),
        (
            "icon-192.png",
            include_bytes!("../../../../web/public/icon-192.png"),
            "image/png",
        ),
        (
            "icon-512.png",
            include_bytes!("../../../../web/public/icon-512.png"),
            "image/png",
        ),
        (
            "icon-maskable-512.png",
            include_bytes!("../../../../web/public/icon-maskable-512.png"),
            "image/png",
        ),
    ];
    fn files(p: &str) -> Option<Cow<'static, [u8]>> {
        FILES
            .iter()
            .find(|(name, _, _)| *name == p)
            .map(|(_, data, _)| Cow::Borrowed(*data))
    }

    let t = TempLayout::new("manifest-public");
    let auth = Arc::new(Auth::new(Box::new(LocalAccounts::in_memory(
        PasswordParams::TEST,
    ))));
    auth.identities
        .create_admin("admin", "correct horse battery")
        .unwrap();
    let (_tx, rx) = tokio::sync::watch::channel(false);
    let state = super::State::with_shutdown(
        t.paths.clone(),
        Arc::new(Recorder::default()),
        rx,
        Arc::clone(&auth),
    );
    // After the state, which takes the setting from the (absent) config.
    auth.set_anonymous_view(false);
    assert!(!auth.anonymous_reads());
    let mut extra = Router::new();
    for (name, _, _) in FILES {
        extra = extra.route(
            &format!("/{name}"),
            get(|uri: axum::http::Uri| async move {
                serve_static_at(uri.path(), false, "", false, files)
            }),
        );
    }
    let app = super::router_with(state, extra);

    let get = |path: &str| Request::get(path).body(Body::empty()).unwrap();
    let res = app.clone().oneshot(get("/api/v1/status")).await.unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED, "the API is closed");
    for (name, data, mime) in FILES {
        let res = app.clone().oneshot(get(&format!("/{name}"))).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK, "{name}");
        assert_eq!(res.headers()[header::CONTENT_TYPE], mime, "{name}");
        assert_eq!(res.headers()[header::CACHE_CONTROL], "no-cache", "{name}");
        assert_eq!(&body(res).await[..], data, "{name}");
    }
}
