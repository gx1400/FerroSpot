//! `GET /api/v1/hostfiles/ysf-reflectors` (#353): the list Settings →
//! Networks picks the YSF startup reflector from, parsed here so the browser
//! (a phone, NFR-1) never reads the host files itself.
//!
//! Each entry is what `ysf.startup` stores, as `YSFGateway` matches it at
//! start (`CYSFGateway::startupLinking`): a reflector's `<country>-<name>`
//! from `YSFHosts.json` (`ferrospot_config::hosts`, #192), or an FCS room
//! (`FCS00290`) from the `FCSRooms.txt` the image ships (decision 55).
//!
//! Compact on purpose (about 4,000 entries): arrays, not objects.
//!
//! ```json
//! {"ysf": {"state": "ok", "generated_at": "2026-12-19T03:00:00Z",
//!          "modified": 1766113200, "entries": [["32453", "US-KCWide", "Kansas City"]]},
//!  "fcs": {"state": "ok", "entries": [["FCS00290", "Room 90"]]}}
//! ```
//!
//! `state` is `ok`, `missing` or (YSF only) `unreadable`. `generated_at` is
//! the snapshot's `GENERATED_AT` when the host-file directory has one,
//! `modified` the host file's modification time (Unix seconds); the page
//! shows the list's age from them. The body is built again only when one of
//! the files changes (size or modification time), and carries an `ETag`, so
//! a page that asks again gets `304 Not Modified` without the list.
//! Signed in only: it is host-file data, but the picker is part of Settings.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::State as AxState;
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use ferrospot_config::hosts::{self, FcsRoom};
use serde_json::{Value, json};

use super::State;

pub(super) const PATH: &str = "/api/v1/hostfiles/ysf-reflectors";

/// The snapshot's generation time, beside the host files (`seed-hostfiles`).
pub(super) const GENERATED_AT_FILE: &str = "GENERATED_AT";

/// A file's modification time and size, `None` when it can't be read.
pub(super) type Stamp = Option<(SystemTime, u64)>;

pub(super) fn stamp(path: &Path) -> Stamp {
    let meta = std::fs::metadata(path).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

/// What the cached body was built from.
#[derive(Clone, PartialEq, Eq)]
struct Key {
    dir: PathBuf,
    fcs: PathBuf,
    stamps: [Stamp; 3],
}

/// The answer, built once per version of the files.
pub(super) struct Body {
    json: String,
    etag: String,
}

/// The list for `hostfiles_dir` and `fcs_rooms`, from the cache while no
/// file has changed.
fn body(hostfiles_dir: &Path, fcs_rooms: &Path) -> Arc<Body> {
    static CACHE: Mutex<Option<(Key, Arc<Body>)>> = Mutex::new(None);
    let ysf = hostfiles_dir.join(hosts::YSF_HOSTS_FILE);
    let generated = hostfiles_dir.join(GENERATED_AT_FILE);
    let key = Key {
        dir: hostfiles_dir.to_owned(),
        fcs: fcs_rooms.to_owned(),
        stamps: [stamp(&ysf), stamp(&generated), stamp(fcs_rooms)],
    };
    let mut cache = CACHE.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some((k, body)) = cache.as_ref()
        && *k == key
    {
        return Arc::clone(body);
    }
    let body = Arc::new(build(hostfiles_dir, fcs_rooms, &key.stamps));
    *cache = Some((key, Arc::clone(&body)));
    body
}

fn build(hostfiles_dir: &Path, fcs_rooms: &Path, stamps: &[Stamp; 3]) -> Body {
    let [ysf_stamp, _, _] = stamps;
    let parsed = crate::apply::ysf_hosts(hostfiles_dir);
    let ysf = match (&parsed, ysf_stamp) {
        (Some(h), _) => {
            let entries: Vec<Value> = h
                .reflectors()
                .iter()
                .map(|r| json!([r.id, r.name, r.description]))
                .collect();
            json!({ "state": "ok", "entries": entries })
        }
        (None, None) => json!({ "state": "missing", "entries": [] }),
        (None, Some(_)) => json!({ "state": "unreadable", "entries": [] }),
    };
    let mut ysf = ysf;
    ysf["generated_at"] = generated_at(hostfiles_dir).map_or(Value::Null, Value::from);
    ysf["modified"] = ysf_stamp
        .and_then(|(m, _)| m.duration_since(UNIX_EPOCH).ok())
        .map_or(Value::Null, |d| Value::from(d.as_secs()));
    let fcs = match std::fs::read_to_string(fcs_rooms) {
        Ok(text) => {
            let entries: Vec<Value> = hosts::parse_fcs_rooms(&text)
                .into_iter()
                .map(|FcsRoom { id, name }| json!([id, name]))
                .collect();
            json!({ "state": "ok", "entries": entries })
        }
        Err(_) => json!({ "state": "missing", "entries": [] }),
    };
    Body::new(json!({ "ysf": ysf, "fcs": fcs }).to_string())
}

impl Body {
    /// `json` with its `ETag`: a hash of the text.
    pub(super) fn new(json: String) -> Self {
        let digest = ring::digest::digest(&ring::digest::SHA256, json.as_bytes());
        let hex = digest.as_ref()[..12]
            .iter()
            .fold(String::with_capacity(24), |mut s, b| {
                use std::fmt::Write as _;
                let _ = write!(s, "{b:02x}");
                s
            });
        Self {
            etag: format!("\"{hex}\""),
            json,
        }
    }
}

/// `GENERATED_AT` as written by the host-file publisher: one RFC 3339 UTC
/// time. Anything else (or none) is left out, and the page falls back to the
/// file's modification time.
pub(super) fn generated_at(hostfiles_dir: &Path) -> Option<String> {
    let text = std::fs::read_to_string(hostfiles_dir.join(GENERATED_AT_FILE)).ok()?;
    let text = text.trim();
    let b = text.as_bytes();
    let shape = b.len() >= 20
        && b.len() <= 40
        && b[4] == b'-'
        && b[7] == b'-'
        && b[10] == b'T'
        && b[13] == b':'
        && b[16] == b':'
        && text.ends_with('Z')
        && b.iter().all(|c| c.is_ascii_digit() || b"-T:.Z".contains(c));
    shape.then(|| text.to_owned())
}

/// Whether `If-None-Match` names `etag` (or is `*`).
fn not_modified(headers: &HeaderMap, etag: &str) -> bool {
    headers
        .get_all(header::IF_NONE_MATCH)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .map(|tag| tag.trim().trim_start_matches("W/"))
        .any(|tag| tag == etag || tag == "*")
}

pub(super) async fn handler(AxState(state): AxState<Arc<State>>, headers: HeaderMap) -> Response {
    let dir = state.paths.hostfiles_dir.clone();
    let fcs = state.paths.fcs_rooms.clone();
    let Ok(body) = tokio::task::spawn_blocking(move || body(&dir, &fcs)).await else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response(); // coverage: ignore only a panic in the parser gets here
    };
    respond(&body, &headers)
}

pub(super) fn respond(body: &Body, headers: &HeaderMap) -> Response {
    let etag = HeaderValue::from_str(&body.etag).unwrap_or(HeaderValue::from_static("\"\"")); // coverage: ignore hex is always a valid header
    if not_modified(headers, &body.etag) {
        return (StatusCode::NOT_MODIFIED, [(header::ETAG, etag)]).into_response();
    }
    (
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/json"),
            ),
            (header::ETAG, etag),
        ],
        body.json.clone(),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use axum::body::Body as AxBody;
    use axum::http::Request;
    use http_body_util::BodyExt as _;
    use tower::ServiceExt as _;

    use super::*;
    use crate::apply::tests::{Recorder, TempLayout};

    const YSF: &str = r#"{"reflectors":[
        {"designator":"32453","country":"US","name":"KCWide","description":"Kansas City"},
        {"designator":"33333","country":"DE","name":"Germany","use_xx_prefix":true}
    ]}"#;
    const FCS: &str =
        "# rooms\nFCS00100;Repeater;FCS001 - Repeater;;;\nbroken\nFCS00290;Room 90;;\n";

    fn layout(tag: &str) -> TempLayout {
        let t = TempLayout::new(tag);
        std::fs::create_dir_all(&t.paths.hostfiles_dir).unwrap();
        t
    }

    async fn get(t: &TempLayout, if_none_match: Option<&str>) -> (StatusCode, HeaderMap, Vec<u8>) {
        let app = super::super::router(State::new(t.paths.clone(), Arc::new(Recorder::default())));
        let mut req = Request::get(PATH);
        if let Some(tag) = if_none_match {
            req = req.header(header::IF_NONE_MATCH, tag);
        }
        let res = app
            .oneshot(req.body(AxBody::empty()).unwrap())
            .await
            .unwrap();
        let status = res.status();
        let headers = res.headers().clone();
        let body = res.into_body().collect().await.unwrap().to_bytes().to_vec();
        (status, headers, body)
    }

    #[tokio::test]
    async fn serves_both_lists_parsed() {
        let t = layout("reflectors-ok");
        std::fs::write(t.paths.hostfiles_dir.join("YSFHosts.json"), YSF).unwrap();
        std::fs::write(
            t.paths.hostfiles_dir.join("GENERATED_AT"),
            "2026-12-19T03:00:00Z\n",
        )
        .unwrap();
        std::fs::write(&t.paths.fcs_rooms, FCS).unwrap();
        let (status, headers, body) = get(&t, None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(headers[header::CONTENT_TYPE], "application/json");
        // Revalidated, not stored for good like the rest of the API.
        assert_eq!(headers[header::CACHE_CONTROL], "private, no-cache");
        let v: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(v["ysf"]["state"], "ok");
        assert_eq!(v["ysf"]["generated_at"], "2026-12-19T03:00:00Z");
        assert!(v["ysf"]["modified"].as_u64().unwrap() > 1_700_000_000);
        assert_eq!(
            v["ysf"]["entries"],
            json!([
                ["32453", "US-KCWide", "Kansas City"],
                ["33333", "XX-Germany", ""]
            ])
        );
        assert_eq!(v["fcs"]["state"], "ok");
        assert_eq!(
            v["fcs"]["entries"],
            json!([["FCS00100", "Repeater"], ["FCS00290", "Room 90"]])
        );

        // The same files: the same tag, and no body when the page has it.
        let etag = headers[header::ETAG].to_str().unwrap().to_owned();
        for tag in [
            etag.clone(),
            format!("W/{etag}"),
            format!("\"x\", {etag}"),
            "*".into(),
        ] {
            let (status, headers, body) = get(&t, Some(&tag)).await;
            assert_eq!(status, StatusCode::NOT_MODIFIED, "{tag}");
            assert_eq!(headers[header::ETAG], etag.as_str());
            assert_eq!(body, Vec::<u8>::new());
        }
        let (status, ..) = get(&t, Some("\"other\"")).await;
        assert_eq!(status, StatusCode::OK);

        // A changed file: a new list and a new tag.
        std::fs::write(&t.paths.fcs_rooms, "FCS00300;Other;\n").unwrap();
        let (status, headers, body) = get(&t, Some(&etag)).await;
        assert_eq!(status, StatusCode::OK);
        assert_ne!(headers[header::ETAG], etag.as_str());
        let v: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(v["fcs"]["entries"], json!([["FCS00300", "Other"]]));
    }

    #[tokio::test]
    async fn says_which_file_is_missing_or_broken() {
        let t = layout("reflectors-missing");
        let (status, _, body) = get(&t, None).await;
        assert_eq!(status, StatusCode::OK);
        let v: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(v["ysf"]["state"], "missing");
        assert_eq!(v["ysf"]["generated_at"], Value::Null);
        assert_eq!(v["ysf"]["modified"], Value::Null);
        assert_eq!(v["ysf"]["entries"], json!([]));
        assert_eq!(v["fcs"]["state"], "missing");

        std::fs::write(t.paths.hostfiles_dir.join("YSFHosts.json"), "{").unwrap();
        std::fs::write(t.paths.hostfiles_dir.join("GENERATED_AT"), "yesterday\n").unwrap();
        let (_, _, body) = get(&t, None).await;
        let v: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(v["ysf"]["state"], "unreadable");
        assert_eq!(v["ysf"]["generated_at"], Value::Null);
        assert!(v["ysf"]["modified"].is_u64());
    }

    #[test]
    fn generated_at_must_be_an_rfc3339_utc_time() {
        let t = layout("reflectors-generated");
        let dir = &t.paths.hostfiles_dir;
        for (text, want) in [
            ("2026-12-19T03:00:00Z", Some("2026-12-19T03:00:00Z")),
            (
                " 2026-12-19T03:00:00.123Z\n",
                Some("2026-12-19T03:00:00.123Z"),
            ),
            ("2026-12-19 03:00:00Z", None),
            ("2026-12-19T03:00:00+01:00", None),
            ("2026-12-19T03:00:0aZ", None),
            ("2026-12-19T03", None),
            ("2026-12-19T03:00:00.000000000000000000000Z", None),
        ] {
            std::fs::write(dir.join(GENERATED_AT_FILE), text).unwrap();
            assert_eq!(generated_at(dir).as_deref(), want, "{text:?}");
        }
    }
}
