//! `GET /api/v1/hostfiles/dstar-reflectors` and `/m17-reflectors` (#603):
//! the lists the web's reflector picker shows for D-Star and M17, read from
//! the files the hotspot already keeps. The browser calls nobody else.
//!
//! Compact like the YSF list (`reflectors.rs`): arrays, not objects.
//!
//! ```json
//! {"state": "ok", "generated_at": "2026-12-19T03:00:00Z", "modified": 1766113200,
//!  "entries": [["XRF757", "XRF757 Spain", "ES", "About it", [["A", "ENG"], ["C", ""]]]]}
//! {"state": "ok", "generated_at": null, "modified": 1766113200,
//!  "entries": [["M17-002", "CumbriaCQ.com M17", "GB", "About it", "AC", "D"]]}
//! ```
//!
//! **D-Star:** an entry per name the hotspot wrote into `DStarGateway`'s
//! host files from `reflectors.json` (`ferrospot_config::dstar_hosts`):
//! `[name, listed name, country, description, [[module, its name], ...]]`.
//! `state` is `ok`, `missing` or `unreadable`. REF and XLX names and the
//! user's own host files aren't listed; link control still takes them typed.
//!
//! **M17:** an entry per name in `M17Hosts.txt`, which is what M17 link
//! control accepts (`links/m17.rs`): `[name, listed name, country,
//! description, modules, encrypted modules]`, the last two as letters
//! (`"AC"`, `"D"`). `state` is `ok` or `missing`. The details come from
//! `reflectors.json`; without it, or for a name it doesn't have, they are
//! empty strings.
//!
//! Listed names and descriptions are plain text
//! (`ferrospot_config::targets::plain_text`), countries ISO 3166-1 alpha-2
//! or empty. `generated_at` and `modified` are as in the YSF list. Each body
//! is built again only when one of its files changes and carries an `ETag`.
//! Signed in only: the picker is part of the link control.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::UNIX_EPOCH;

use axum::extract::State as AxState;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use ferrospot_config::dstar_hosts::REFLECTORS_FILE;
use ferrospot_config::m17::{M17_HOSTS_FILE, parse_hosts};
use ferrospot_config::targets::{self, Target};
use serde_json::{Value, json};

use super::State;
use super::reflectors::{Body, GENERATED_AT_FILE, Stamp, generated_at, respond, stamp};

pub(super) const DSTAR_PATH: &str = "/api/v1/hostfiles/dstar-reflectors";
pub(super) const M17_PATH: &str = "/api/v1/hostfiles/m17-reflectors";

/// What a cached body was built from: the directory, and the stamps of
/// `reflectors.json`, `GENERATED_AT` and `M17Hosts.txt`.
type Key = (PathBuf, [Stamp; 3]);
type Cache = Mutex<Option<(Key, Arc<Body>)>>;

/// `build`'s answer for `hostfiles_dir`, from `cache` while no file has
/// changed.
fn cached(
    cache: &Cache,
    hostfiles_dir: &Path,
    build: fn(&Path, &[Stamp; 3]) -> Value,
) -> Arc<Body> {
    let key: Key = (
        hostfiles_dir.to_owned(),
        [REFLECTORS_FILE, GENERATED_AT_FILE, M17_HOSTS_FILE].map(|f| stamp(&hostfiles_dir.join(f))),
    );
    let mut cache = cache.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some((k, body)) = cache.as_ref()
        && *k == key
    {
        return Arc::clone(body);
    }
    let body = Arc::new(Body::new(build(hostfiles_dir, &key.1).to_string()));
    *cache = Some((key, Arc::clone(&body)));
    body
}

/// The answer's frame: the list's state and age around its entries.
fn frame(state: &str, dir: &Path, list: Stamp, entries: &[Value]) -> Value {
    json!({
        "state": state,
        "generated_at": generated_at(dir),
        "modified": list
            .and_then(|(m, _)| m.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs()),
        "entries": entries,
    })
}

fn dstar(dir: &Path, stamps: &[Stamp; 3]) -> Value {
    let [snapshot, _, _] = *stamps;
    let parsed = std::fs::read_to_string(dir.join(REFLECTORS_FILE))
        .ok()
        .and_then(|text| targets::dstar(&text).ok());
    let (state, entries): (&str, Vec<Value>) = match (parsed, snapshot) {
        (Some(list), _) => {
            let rows = list
                .into_iter()
                .map(|t| {
                    let modules: Vec<Value> = t
                        .modules
                        .iter()
                        .map(|m| json!([m.letter, m.name]))
                        .collect();
                    json!([t.name, t.title, t.country, t.description, modules])
                })
                .collect();
            ("ok", rows)
        }
        (None, None) => ("missing", Vec::new()),
        (None, Some(_)) => ("unreadable", Vec::new()),
    };
    frame(state, dir, snapshot, &entries)
}

fn m17(dir: &Path, stamps: &[Stamp; 3]) -> Value {
    let [_, _, hosts] = *stamps;
    let Ok(text) = std::fs::read_to_string(dir.join(M17_HOSTS_FILE)) else {
        return frame("missing", dir, None, &[]);
    };
    let details: Vec<Target> = std::fs::read_to_string(dir.join(REFLECTORS_FILE))
        .ok()
        .and_then(|text| targets::m17(&text).ok())
        .unwrap_or_default();
    let entries: Vec<Value> = parse_hosts(&text)
        .into_iter()
        .map(|host| {
            let Some(t) = details.iter().find(|t| t.name == host.name) else {
                return json!([host.name, "", "", "", "", ""]);
            };
            let letters = |encrypted: bool| -> String {
                t.modules
                    .iter()
                    .filter(|m| m.encrypted == encrypted)
                    .map(|m| m.letter)
                    .collect()
            };
            json!([
                t.name,
                t.title,
                t.country,
                t.description,
                letters(false),
                letters(true)
            ])
        })
        .collect();
    frame("ok", dir, hosts, &entries)
}

async fn answer(
    state: &State,
    headers: &HeaderMap,
    cache: &'static Cache,
    build: fn(&Path, &[Stamp; 3]) -> Value,
) -> Response {
    let dir = state.paths.hostfiles_dir.clone();
    let Ok(body) = tokio::task::spawn_blocking(move || cached(cache, &dir, build)).await else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response(); // coverage: ignore only a panic in the parser gets here
    };
    respond(&body, headers)
}

pub(super) async fn dstar_handler(
    AxState(state): AxState<Arc<State>>,
    headers: HeaderMap,
) -> Response {
    static CACHE: Cache = Mutex::new(None);
    answer(&state, &headers, &CACHE, dstar).await
}

pub(super) async fn m17_handler(
    AxState(state): AxState<Arc<State>>,
    headers: HeaderMap,
) -> Response {
    static CACHE: Cache = Mutex::new(None);
    answer(&state, &headers, &CACHE, m17).await
}

#[cfg(test)]
mod tests {
    use axum::body::Body as AxBody;
    use axum::http::{Request, header};
    use http_body_util::BodyExt as _;
    use tower::ServiceExt as _;

    use super::*;
    use crate::apply::tests::{Recorder, TempLayout};

    const SNAPSHOT: &str = r#"{"format": 1, "lists": {
      "ysf": {"entries": [{"designator": "32453"}]},
      "urf": {"entries": [
        {"designator": "757", "name": "XRF757 Spain", "country": "ES", "ipv4": "192.0.2.7",
         "description": "<b>Spain</b> &amp; friends",
         "modules": [{"module": "C", "description": "HISPANO"}, {"module": "A"}],
         "modes": ["D-Star (DExtra)", "D-Star (DCS)"]},
        {"designator": "000", "ipv4": "192.0.2.9", "modes": ["YSF"]}
      ]},
      "m17": {"entries": [
        {"designator": "002", "name": "CumbriaCQ.com M17", "country": "GB",
         "description": "<p>More info on <a href=\"https://example.org\">the site</a></p>",
         "modules": [{"module": "A", "encrypted": false}, {"module": "D", "encrypted": true},
                     {"module": "C", "encrypted": false}]},
        {"designator": "999", "name": "Not in the host file"}
      ]}}}"#;
    const M17_HOSTS: &str = "# M17Hosts.txt\nM17-002 192.0.2.2 17000\nM17-M17 192.0.2.3 17000\n";

    fn layout(tag: &str) -> TempLayout {
        let t = TempLayout::new(tag);
        std::fs::create_dir_all(&t.paths.hostfiles_dir).unwrap();
        t
    }

    async fn get(t: &TempLayout, path: &str, etag: Option<&str>) -> (StatusCode, HeaderMap, Value) {
        let app = super::super::router(State::new(t.paths.clone(), Arc::new(Recorder::default())));
        let mut req = Request::get(path);
        if let Some(tag) = etag {
            req = req.header(header::IF_NONE_MATCH, tag);
        }
        let res = app
            .oneshot(req.body(AxBody::empty()).unwrap())
            .await
            .unwrap();
        let (status, headers) = (res.status(), res.headers().clone());
        let body = res.into_body().collect().await.unwrap().to_bytes();
        let json = serde_json::from_slice(&body).unwrap_or(Value::Null);
        (status, headers, json)
    }

    #[tokio::test]
    async fn dstar_lists_what_the_host_files_get() {
        let t = layout("targets-dstar");
        let dir = &t.paths.hostfiles_dir;
        std::fs::write(dir.join(REFLECTORS_FILE), SNAPSHOT).unwrap();
        std::fs::write(dir.join(GENERATED_AT_FILE), "2026-12-19T03:00:00Z\n").unwrap();
        let (status, headers, v) = get(&t, DSTAR_PATH, None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(headers[header::CONTENT_TYPE], "application/json");
        assert_eq!(headers[header::CACHE_CONTROL], "private, no-cache");
        assert_eq!(v["state"], "ok");
        assert_eq!(v["generated_at"], "2026-12-19T03:00:00Z");
        assert!(v["modified"].as_u64().unwrap() > 1_700_000_000);
        let modules = json!([["A", ""], ["C", "HISPANO"]]);
        assert_eq!(
            v["entries"],
            json!([
                ["XRF757", "XRF757 Spain", "ES", "Spain & friends", modules],
                ["DCS757", "XRF757 Spain", "ES", "Spain & friends", modules]
            ])
        );

        // The page has this copy: no body. A changed file: a new one.
        let etag = headers[header::ETAG].to_str().unwrap().to_owned();
        let (status, _, v) = get(&t, DSTAR_PATH, Some(&etag)).await;
        assert_eq!((status, v), (StatusCode::NOT_MODIFIED, Value::Null));
        std::fs::write(
            dir.join(REFLECTORS_FILE),
            r#"{"lists": {"urf": {"entries": []}}}"#,
        )
        .unwrap();
        let (status, headers, v) = get(&t, DSTAR_PATH, Some(&etag)).await;
        assert_eq!(status, StatusCode::OK);
        assert_ne!(headers[header::ETAG], etag.as_str());
        assert_eq!((&v["state"], &v["entries"]), (&json!("ok"), &json!([])));
    }

    #[tokio::test]
    async fn m17_lists_the_host_file_with_details_from_the_snapshot() {
        let t = layout("targets-m17");
        let dir = &t.paths.hostfiles_dir;
        std::fs::write(dir.join(M17_HOSTS_FILE), M17_HOSTS).unwrap();

        // No snapshot: the names still list, so they can still be linked.
        let (status, headers, v) = get(&t, M17_PATH, None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(headers[header::CACHE_CONTROL], "private, no-cache");
        assert_eq!(v["state"], "ok");
        assert_eq!(v["generated_at"], Value::Null);
        assert!(v["modified"].as_u64().unwrap() > 1_700_000_000);
        assert_eq!(
            v["entries"],
            json!([
                ["M17-002", "", "", "", "", ""],
                ["M17-M17", "", "", "", "", ""]
            ])
        );
        let etag = headers[header::ETAG].to_str().unwrap().to_owned();

        // With it: details for the names it has, and only host-file names.
        std::fs::write(dir.join(REFLECTORS_FILE), SNAPSHOT).unwrap();
        let (status, _, v) = get(&t, M17_PATH, Some(&etag)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            v["entries"],
            json!([
                [
                    "M17-002",
                    "CumbriaCQ.com M17",
                    "GB",
                    "More info on the site",
                    "AC",
                    "D"
                ],
                ["M17-M17", "", "", "", "", ""]
            ])
        );
    }

    #[tokio::test]
    async fn says_when_a_list_is_missing_or_broken() {
        let t = layout("targets-missing");
        let dir = &t.paths.hostfiles_dir;
        for path in [DSTAR_PATH, M17_PATH] {
            let (status, _, v) = get(&t, path, None).await;
            assert_eq!(status, StatusCode::OK, "{path}");
            assert_eq!(
                v,
                json!({"state": "missing", "generated_at": null, "modified": null, "entries": []}),
                "{path}"
            );
        }
        // A snapshot that can't be read: D-Star says so, M17 lists by name.
        std::fs::write(dir.join(REFLECTORS_FILE), "{").unwrap();
        std::fs::write(dir.join(M17_HOSTS_FILE), M17_HOSTS).unwrap();
        let (_, _, v) = get(&t, DSTAR_PATH, None).await;
        assert_eq!(v["state"], "unreadable");
        assert!(v["modified"].is_u64());
        assert_eq!(v["entries"], json!([]));
        let (_, _, v) = get(&t, M17_PATH, None).await;
        assert_eq!(v["state"], "ok");
        assert_eq!(v["entries"][0], json!(["M17-002", "", "", "", "", ""]));
    }

    #[test]
    fn a_body_is_built_again_only_when_a_file_changes() {
        let t = layout("targets-cache");
        let dir = &t.paths.hostfiles_dir;
        let cache: Cache = Mutex::new(None);
        let first = cached(&cache, dir, m17);
        assert!(Arc::ptr_eq(&first, &cached(&cache, dir, m17)));
        std::fs::write(dir.join(M17_HOSTS_FILE), M17_HOSTS).unwrap();
        assert!(!Arc::ptr_eq(&first, &cached(&cache, dir, m17)));
    }
}
