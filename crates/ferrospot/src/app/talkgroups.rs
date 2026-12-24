//! `GET /api/v1/hostfiles/dmr-talkgroups` (#603): `BrandMeister`'s
//! talkgroup names for the web's DMR talkgroup picker, from the host file
//! the hotspot already keeps (`groups.txt`, `crate::talkgroups`). The
//! browser makes no call to `BrandMeister` and needs no key (decision 109).
//!
//! Compact on purpose (about 1,900 names): arrays, not objects.
//!
//! ```json
//! {"state": "ok", "fetched_at": 1766113200, "checked_at": 1766113200,
//!  "entries": [[91, "World-wide"], [3100, "USA Nationwide"]]}
//! ```
//!
//! `state` is `ok`, `missing` (not downloaded yet, or the download is off
//! or not needed) or `unreadable`. `fetched_at` and `checked_at` (Unix
//! seconds) are when the copy was downloaded and last confirmed current,
//! from `talkgroups.json`; for a copy without it, the file's modification
//! time. Both are null without a copy. Entries are sorted by number.
//!
//! The body is built again only when a file changes, and carries an `ETag`
//! like the reflector list (`reflectors.rs`), so a page that asks again gets
//! `304 Not Modified`. Signed in only, like the reflector list: the picker
//! is part of the link control, which viewers don't get.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::UNIX_EPOCH;

use axum::extract::State as AxState;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};

use super::State;
use super::reflectors::{Body, Stamp, respond, stamp};
use crate::talkgroups::{GROUPS_FILE, META_FILE};

pub(super) const PATH: &str = "/api/v1/hostfiles/dmr-talkgroups";

/// What the cached body was built from.
#[derive(Clone, PartialEq, Eq)]
struct Key {
    dir: PathBuf,
    stamps: [Stamp; 2],
}

type Cache = Mutex<Option<(Key, Arc<Body>)>>;

/// The list for `hostfiles_dir`, from the cache while no file has changed.
fn body(hostfiles_dir: &Path) -> Arc<Body> {
    static CACHE: Cache = Mutex::new(None);
    cached(&CACHE, hostfiles_dir)
}

fn cached(cache: &Cache, hostfiles_dir: &Path) -> Arc<Body> {
    let key = Key {
        dir: hostfiles_dir.to_owned(),
        stamps: [
            stamp(&hostfiles_dir.join(GROUPS_FILE)),
            stamp(&hostfiles_dir.join(META_FILE)),
        ],
    };
    let mut cache = cache.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some((k, body)) = cache.as_ref()
        && *k == key
    {
        return Arc::clone(body);
    }
    let body = Arc::new(build(hostfiles_dir, key.stamps[0]));
    *cache = Some((key, Arc::clone(&body)));
    body
}

fn build(hostfiles_dir: &Path, groups_stamp: Stamp) -> Body {
    let Some((modified, _)) = groups_stamp else {
        return Body::new(
            json!({ "state": "missing", "fetched_at": null, "checked_at": null, "entries": [] })
                .to_string(),
        );
    };
    let (fetched, checked) = crate::talkgroups::read_meta(hostfiles_dir)
        .filter(|m| m.fetched > 0)
        .map_or_else(
            || {
                let at = modified
                    .duration_since(UNIX_EPOCH)
                    .map_or(0, |d| d.as_secs());
                (at, at)
            },
            |m| (m.fetched, m.checked.max(m.fetched)),
        );
    let parsed = std::fs::read(hostfiles_dir.join(GROUPS_FILE))
        .ok()
        .and_then(|b| crate::talkgroups::read_groups(&b));
    let (state, entries) = parsed.map_or_else(
        || ("unreadable", Vec::new()),
        |groups| {
            let rows = groups
                .into_iter()
                .map(|(id, name)| json!([id, name]))
                .collect();
            ("ok", rows)
        },
    );
    Body::new(
        json!({
            "state": state,
            "fetched_at": fetched,
            "checked_at": checked,
            "entries": Value::Array(entries),
        })
        .to_string(),
    )
}

pub(super) async fn handler(AxState(state): AxState<Arc<State>>, headers: HeaderMap) -> Response {
    let dir = state.paths.hostfiles_dir.clone();
    let Ok(body) = tokio::task::spawn_blocking(move || body(&dir)).await else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response(); // coverage: ignore only a panic in the parser gets here
    };
    respond(&body, &headers)
}

#[cfg(test)]
mod tests {
    use axum::body::Body as AxBody;
    use axum::http::{Request, header};
    use http_body_util::BodyExt as _;
    use tower::ServiceExt as _;

    use super::*;
    use crate::apply::tests::{Recorder, TempLayout};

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

    fn json_of(body: &[u8]) -> Value {
        serde_json::from_slice(body).unwrap()
    }

    #[tokio::test]
    async fn serves_the_names_sorted_with_the_download_time() {
        let t = layout("dmr-tg-ok");
        let dir = &t.paths.hostfiles_dir;
        std::fs::write(
            dir.join(GROUPS_FILE),
            "{\n\"3100\": \"USA Nationwide\",\n\"91\": \"World-wide\"\n}\n",
        )
        .unwrap();
        std::fs::write(
            dir.join(META_FILE),
            r#"{"url":"https://api.brandmeister.network/v2/talkgroup","entries":2,
                "fetched":1766000000,"checked":1766100000,"slot":5}"#,
        )
        .unwrap();
        let (status, headers, body) = get(&t, None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(headers[header::CONTENT_TYPE], "application/json");
        // Revalidated, not stored for good like the rest of the API.
        assert_eq!(headers[header::CACHE_CONTROL], "private, no-cache");
        assert_eq!(
            json_of(&body),
            json!({
                "state": "ok",
                "fetched_at": 1_766_000_000,
                "checked_at": 1_766_100_000,
                "entries": [[91, "World-wide"], [3100, "USA Nationwide"]],
            })
        );

        // The same files: the same tag, and no body when the page has it.
        let etag = headers[header::ETAG].to_str().unwrap().to_owned();
        let (status, headers, body) = get(&t, Some(&etag)).await;
        assert_eq!(status, StatusCode::NOT_MODIFIED);
        assert_eq!(headers[header::ETAG], etag.as_str());
        assert_eq!(body, Vec::<u8>::new());

        // A weekly check rewrites only talkgroups.json: a new tag.
        std::fs::write(
            dir.join(META_FILE),
            r#"{"url":"x","entries":2,"fetched":1766000000,"checked":1766700000,"slot":5}"#,
        )
        .unwrap();
        let (status, headers, body) = get(&t, Some(&etag)).await;
        assert_eq!(status, StatusCode::OK);
        assert_ne!(headers[header::ETAG], etag.as_str());
        assert_eq!(json_of(&body)["checked_at"], 1_766_700_000);
    }

    /// The body is built once per version of the files (its own cache here:
    /// the shared one is raced by the parallel tests above).
    #[test]
    fn the_body_is_built_again_only_when_a_file_changes() {
        let t = layout("dmr-tg-cache");
        let dir = &t.paths.hostfiles_dir;
        std::fs::write(dir.join(GROUPS_FILE), r#"{"91":"World-wide"}"#).unwrap();
        let cache: Cache = Mutex::new(None);
        let first = cached(&cache, dir);
        assert!(Arc::ptr_eq(&first, &cached(&cache, dir)));
        std::fs::write(dir.join(GROUPS_FILE), r#"{"91":"World-wide","9":"Local"}"#).unwrap();
        assert!(!Arc::ptr_eq(&first, &cached(&cache, dir)));
    }

    #[tokio::test]
    async fn a_copy_without_its_meta_file_dates_from_the_file() {
        let t = layout("dmr-tg-nometa");
        let dir = &t.paths.hostfiles_dir;
        std::fs::write(dir.join(GROUPS_FILE), r#"{"91":"World-wide"}"#).unwrap();
        let (_, _, body) = get(&t, None).await;
        let v = json_of(&body);
        assert_eq!(v["state"], "ok");
        let at = v["fetched_at"].as_u64().unwrap();
        assert!(at > 1_700_000_000, "{v}");
        assert_eq!(v["checked_at"], at);
        assert_eq!(v["entries"], json!([[91, "World-wide"]]));

        // A meta file that never downloaded (only the weekly slot) is no date.
        std::fs::write(dir.join(META_FILE), r#"{"slot":5}"#).unwrap();
        let (_, _, body) = get(&t, None).await;
        assert_eq!(json_of(&body)["fetched_at"], at);
    }

    #[tokio::test]
    async fn says_when_there_is_no_list_or_it_is_broken() {
        let t = layout("dmr-tg-missing");
        let (status, _, body) = get(&t, None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            json_of(&body),
            json!({ "state": "missing", "fetched_at": null, "checked_at": null, "entries": [] })
        );

        // The user's own file in the line form MMDVM-Display also reads.
        let groups = t.paths.hostfiles_dir.join(GROUPS_FILE);
        std::fs::write(
            &groups,
            "# mine\n3100  USA\tNationwide\n91 World-wide\nx y\n91 Dup\n",
        )
        .unwrap();
        let (_, _, body) = get(&t, None).await;
        let v = json_of(&body);
        assert_eq!(v["state"], "ok");
        assert_eq!(
            v["entries"],
            json!([[91, "World-wide"], [3100, "USA Nationwide"]])
        );

        std::fs::write(&groups, "{\"91\": ").unwrap();
        let (_, _, body) = get(&t, None).await;
        let v = json_of(&body);
        assert_eq!(v["state"], "unreadable");
        assert_eq!(v["entries"], json!([]));
        assert!(v["fetched_at"].is_u64());
    }
}
