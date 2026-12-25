//! The updater end to end: a scripted server, a temporary host-file
//! directory, a real feed and a recording service manager.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::watch;

use super::super::updater::{Meta, Source, Timing, Updater, next_daily};
use super::super::{DAT_FILE, INDEX_FILE, META_FILE};
use super::fetch_tests::{Reply, Server, ok, status};
use super::{TempDir, csv_rows, install};
use crate::apply::tests::Recorder;
use crate::dmrid::fetch::{AddressPolicy, Timeouts};
use crate::feed::Feed;

fn timing() -> Timing {
    Timing {
        first: (Duration::from_millis(5), Duration::from_millis(15)),
        retry: Duration::from_millis(40),
        retry_max: Duration::from_millis(120),
        poll: Duration::from_millis(20),
        idle: crate::apply::idle::Policy {
            hang: Duration::from_millis(30),
            bound: Duration::from_millis(300),
            poll: Duration::from_millis(5),
        },
        wake: Duration::from_millis(100),
        fetch: Timeouts {
            connect: Duration::from_secs(5),
            response: Duration::from_secs(5),
            idle: Duration::from_secs(5),
            body: Duration::from_secs(10),
        },
    }
}

fn source(url: &str) -> Source {
    Source {
        enabled: true,
        url: url.into(),
        callsign: "N0CALL".into(),
        dmr: true,
        addresses: AddressPolicy::Any,
    }
}

/// The example config with `[hostfiles.dmr_ids]` as given.
fn config(dmr_ids: &str) -> ferrospot_config::Config {
    let text = format!(
        "{}\n[hostfiles.dmr_ids]\n{dmr_ids}\n",
        crate::apply::tests::EXAMPLE
    );
    ferrospot_config::load_toml(&text).unwrap()
}

/// `allow_local` decides where a source of your own is downloaded from
/// (#741); without the key, as in a config from before it, any address.
#[test]
fn the_config_sets_where_the_download_may_go() {
    let mirror = "url = \"https://mirror.example.org/user.csv\"";
    for (dmr_ids, want) in [
        (mirror.to_owned(), AddressPolicy::Any),
        (
            format!("{mirror}\nallow_local = false"),
            AddressPolicy::PublicOnly,
        ),
        (
            format!("{mirror}\nallow_local = true"),
            AddressPolicy::OwnNetwork,
        ),
    ] {
        let src = Source::from_config(&config(&dmr_ids));
        assert_eq!(src.addresses, want, "{dmr_ids}");
    }
}

/// A source held to public addresses is never fetched from a local one:
/// the server here, on loopback, sees no request, and no file appears.
#[tokio::test]
async fn a_public_only_source_is_not_fetched_from_a_local_address() {
    let server = Server::always(ok(&csv_rows(4), "\"a\"")).await;
    for addresses in [AddressPolicy::PublicOnly, AddressPolicy::OwnNetwork] {
        let src = Source {
            addresses,
            ..source(&server.url("/"))
        };
        let rig = Rig::start_in(TempDir::new("public-only"), Some(src), Recorder::default());
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(server.count(), 0, "{addresses:?}");
        assert!(!rig.dir.0.join(DAT_FILE).exists(), "{addresses:?}");
    }
}

struct Rig {
    dir: TempDir,
    feed: Arc<Feed>,
    services: Arc<Recorder>,
    tx: watch::Sender<Option<Source>>,
    task: tokio::task::JoinHandle<()>,
}

impl Rig {
    fn start_in(dir: TempDir, src: Option<Source>, services: Recorder) -> Self {
        Self::start_at(dir, None, src, services)
    }

    fn start_at(dir: TempDir, sub: Option<&str>, src: Option<Source>, services: Recorder) -> Self {
        let feed = Arc::new(Feed::default());
        let services = Arc::new(services);
        let (tx, rx) = watch::channel(src);
        let path = sub.map_or_else(|| dir.0.clone(), |s| dir.0.join(s));
        let updater = Updater::new(path, Arc::clone(&feed), Arc::clone(&services) as _)
            .with_timing(timing(), None);
        let task = tokio::spawn(updater.run(rx));
        Self {
            dir,
            feed,
            services,
            tx,
            task,
        }
    }

    fn restarts(&self) -> Vec<String> {
        self.services.restarted.lock().unwrap().clone()
    }

    /// The saved meta data (the default until there is a file).
    fn meta(&self) -> Meta {
        std::fs::read(self.dir.0.join(META_FILE))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    fn lookup(&self, id: u32) -> Option<String> {
        self.feed.callers()?.by_id(id).ok()?.map(|c| c.callsign)
    }
}

async fn eventually(what: &str, mut f: impl FnMut() -> bool) {
    for _ in 0..500 {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("timed out waiting for {what}");
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

/// A copy on disk as a past download left it.
fn seed(dir: &Path, rows: usize, meta: &Meta) {
    let (_, built) = install(dir, csv_rows(rows).as_bytes());
    built.dat.install(&dir.join(DAT_FILE)).unwrap();
    std::fs::write(dir.join(META_FILE), serde_json::to_vec(meta).unwrap()).unwrap();
}

const DMR_START: &[u8] = br#"{"DMR":{"timestamp":"t1","source":"network","action":"start","slot":2,"src_id":1000003,"dst_id":91,"group":"yes"}}"#;
const DMR_END: &[u8] = br#"{"DMR":{"timestamp":"t2","source":"network","action":"end","slot":2,"duration":1.0,"loss":0.0,"ber":0.0}}"#;

#[test]
fn daily_time_is_06_utc_plus_jitter() {
    let day = 86_400;
    let midnight = 20_000 * day;
    assert_eq!(next_daily(midnight, 0), midnight + 6 * 3600);
    assert_eq!(
        next_daily(midnight + 6 * 3600, 0),
        midnight + day + 6 * 3600
    );
    assert_eq!(
        next_daily(midnight + 7 * 3600, 60),
        midnight + day + 6 * 3600 + 60
    );
    assert_eq!(
        next_daily(midnight, 900 + 5),
        midnight + 6 * 3600 + 5,
        "at most 15 minutes"
    );
    assert_eq!(next_daily(0, 0), 6 * 3600);
}

#[tokio::test]
async fn first_start_downloads_installs_and_restarts_mmdvm_host_once() {
    let s = Server::always(ok(&csv_rows(30), "\"v1\"")).await;
    let rig = Rig::start_in(
        TempDir::new("first"),
        Some(source(&s.url("/user.csv"))),
        Recorder::default(),
    );
    // A call on air when the file arrives: the restart waits for its end.
    rig.feed.apply("mmdvm-host", DMR_START, "t1");
    eventually("the index", || rig.lookup(1_000_003).is_some()).await;
    assert_eq!(rig.lookup(1_000_003).as_deref(), Some("K1AB"));
    // The call already listed got its callsign.
    assert_eq!(rig.feed.snapshot().last_heard[0].from, "K1AB");
    let head = s.request(0);
    assert!(head.contains("user-agent: ferrospot/"), "{head}");
    assert!(head.contains("; n0call)"), "{head}");
    let dat = std::fs::read_to_string(rig.dir.0.join(DAT_FILE)).unwrap();
    assert!(dat.contains("1000003\tK1AB\tName1\n"), "{dat}");
    assert!(dat.starts_with("# DMR IDs from RadioID.net"), "{dat}");
    let meta = rig.meta();
    assert_eq!((meta.entries, meta.etag.as_deref()), (30, Some("\"v1\"")));
    assert!(meta.checked >= now() - 60);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(rig.restarts().is_empty(), "not during a call");
    rig.feed.apply("mmdvm-host", DMR_END, "t2");
    eventually("the restart", || rig.restarts() == ["mmdvm-host"]).await;
    // Nothing more until tomorrow.
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!((s.count(), rig.restarts().len()), (1, 1));
    drop(rig.tx);
    rig.task.await.unwrap();
}

/// A call longer than the gate's bound: the wait gives up, is listed for
/// the System page meanwhile, and the next poll waits again (#179).
#[tokio::test]
async fn a_long_call_defers_the_restart_past_the_bound_and_it_retries() {
    let s = Server::always(ok(&csv_rows(30), "\"v1\"")).await;
    let rig = Rig::start_in(
        TempDir::new("long-call"),
        Some(source(&s.url("/user.csv"))),
        Recorder::default(),
    );
    rig.feed.apply("mmdvm-host", DMR_START, "t1");
    eventually("the index", || rig.lookup(1_000_003).is_some()).await;
    eventually("the listed wait", || {
        rig.feed.waits().list().first().is_some_and(|w| {
            w.job == "dmr_ids" && w.services == ["mmdvm-host"] && w.modes == ["DMR"]
        })
    })
    .await;
    // Past the 300 ms bound and a poll: still no restart, waiting again.
    tokio::time::sleep(Duration::from_millis(700)).await;
    assert!(rig.restarts().is_empty(), "not during a call");
    rig.feed.apply("mmdvm-host", DMR_END, "t2");
    eventually("the restart", || rig.restarts() == ["mmdvm-host"]).await;
    eventually("no wait listed", || rig.feed.waits().list().is_empty()).await;
}

#[tokio::test]
async fn a_current_copy_is_used_without_downloading() {
    let s = Server::always(ok(&csv_rows(5), "\"v2\"")).await;
    let dir = TempDir::new("current");
    let url = s.url("/user.csv");
    seed(
        &dir.0,
        10,
        &Meta {
            url: url.clone(),
            entries: 10,
            checked: now(),
            ..Meta::default()
        },
    );
    let rig = Rig::start_in(dir, Some(source(&url)), Recorder::default());
    eventually("the index", || rig.lookup(1_000_000).is_some()).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!((s.count(), rig.restarts().len()), (0, 0));
}

#[tokio::test]
async fn a_missing_dmrids_dat_is_written_again() {
    for dmr in [true, false] {
        let dir = TempDir::new("redat");
        let meta = Meta {
            url: "https://radioid.net/static/user.csv".into(),
            entries: 10,
            checked: now(),
            ..Meta::default()
        };
        seed(&dir.0, 10, &meta);
        std::fs::remove_file(dir.0.join(DAT_FILE)).unwrap();
        let src = Source {
            dmr,
            enabled: false,
            ..source(&meta.url)
        };
        let rig = Rig::start_in(dir, Some(src), Recorder::default());
        eventually("DMRIds.dat", || rig.dir.0.join(DAT_FILE).is_file()).await;
        let dat = std::fs::read_to_string(rig.dir.0.join(DAT_FILE)).unwrap();
        assert!(dat.contains("downloaded from radioid.net"), "{dat}");
        if dmr {
            eventually("the restart", || rig.restarts() == ["mmdvm-host"]).await;
        } else {
            tokio::time::sleep(Duration::from_millis(100)).await;
            assert!(rig.restarts().is_empty(), "DMR is off");
        }
    }
    // The restart that should load it fails: logged, not retried.
    let dir = TempDir::new("redat-fail");
    seed(&dir.0, 3, &Meta::default());
    std::fs::remove_file(dir.0.join(DAT_FILE)).unwrap();
    let rig = Rig::start_in(
        dir,
        Some(Source {
            enabled: false,
            ..source("https://radioid.net/")
        }),
        Recorder {
            fail: Some("mmdvm-host"),
            ..Recorder::default()
        },
    );
    eventually("DMRIds.dat", || rig.dir.0.join(DAT_FILE).is_file()).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(rig.restarts().is_empty(), "the restart failed");
    // Without meta data the banner names RadioID.net.
    let dir = TempDir::new("redat-nometa");
    seed(&dir.0, 3, &Meta::default());
    std::fs::remove_file(dir.0.join(META_FILE)).unwrap();
    std::fs::remove_file(dir.0.join(DAT_FILE)).unwrap();
    let rig = Rig::start_in(dir, None, Recorder::default());
    eventually("DMRIds.dat", || rig.dir.0.join(DAT_FILE).is_file()).await;
    // DMRIds.dat can't be written: a directory is in the way.
    let dir = TempDir::new("redat-blocked");
    seed(&dir.0, 3, &Meta::default());
    std::fs::remove_file(dir.0.join(DAT_FILE)).unwrap();
    std::fs::create_dir_all(dir.0.join(DAT_FILE).join("x")).unwrap();
    let rig = Rig::start_in(
        dir,
        None,
        Recorder {
            fail: Some("mmdvm-host"),
            ..Recorder::default()
        },
    );
    eventually("the index", || rig.lookup(1_000_000).is_some()).await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(rig.restarts(), Vec::<String>::new(), "the restart failed");
}

#[tokio::test]
async fn unchanged_upstream_answers_304_and_the_check_time_moves() {
    let s = Server::start(|_, head| {
        if head.contains("if-none-match: \"v1\"") {
            status(304, "")
        } else {
            ok("nope", "\"x\"")
        }
    })
    .await;
    let dir = TempDir::new("304");
    let url = s.url("/user.csv");
    seed(
        &dir.0,
        10,
        &Meta {
            url: url.clone(),
            etag: Some("\"v1\"".into()),
            entries: 10,
            checked: 1000,
            ..Meta::default()
        },
    );
    let rig = Rig::start_in(dir, Some(source(&url)), Recorder::default());
    eventually("the check", || rig.meta().checked > 1000).await;
    assert_eq!(rig.meta().etag.as_deref(), Some("\"v1\""));
    assert_eq!(s.count(), 1);
}

#[tokio::test]
async fn a_sharp_drop_is_refused_and_retried_with_backoff() {
    let s = Server::always(ok(&csv_rows(50), "\"small\"")).await;
    let dir = TempDir::new("drop");
    let url = s.url("/user.csv");
    seed(
        &dir.0,
        100,
        &Meta {
            url: url.clone(),
            entries: 100,
            checked: 0,
            ..Meta::default()
        },
    );
    let rig = Rig::start_in(dir, Some(source(&url)), Recorder::default());
    eventually("three attempts", || s.count() >= 3).await;
    assert_eq!(rig.meta().entries, 100, "the last good copy stays");
    assert_eq!(
        rig.feed
            .callers()
            .unwrap()
            .by_id(1_000_297)
            .unwrap()
            .unwrap()
            .callsign,
        "K99AB"
    );
}

#[tokio::test]
async fn rate_limits_and_failures_are_retried() {
    let s = Server::start(|n, _| match n {
        0 => status(429, "Retry-After: 0\r\n"),
        1 => status(500, ""),
        _ => ok(&csv_rows(3), "\"v\""),
    })
    .await;
    let rig = Rig::start_in(
        TempDir::new("retry"),
        Some(source(&s.url("/u.csv"))),
        Recorder::default(),
    );
    eventually("the index", || rig.lookup(1_000_000).is_some()).await;
    assert_eq!(s.count(), 3);
}

#[tokio::test]
async fn follows_the_config() {
    let a = Server::always(ok(&csv_rows(4), "\"a\"")).await;
    let b = Server::always(ok(&csv_rows(8), "\"b\"")).await;
    let rig = Rig::start_in(TempDir::new("config"), None, Recorder::default());
    tokio::time::sleep(Duration::from_millis(50)).await;
    rig.tx.send_replace(Some(Source {
        enabled: false,
        ..source(&a.url("/"))
    }));
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(a.count(), 0, "off: no download");
    rig.tx.send_replace(Some(source(&a.url("/"))));
    eventually("a", || rig.meta().entries == 4).await;
    // Same URL, other station: nothing new to download.
    rig.tx.send_replace(Some(Source {
        callsign: "N0ONE".into(),
        ..source(&a.url("/"))
    }));
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(a.count(), 1);
    rig.tx.send_replace(Some(source(&b.url("/"))));
    eventually("b", || rig.meta().entries == 8).await;
    // A copy from another URL is replaced without the drop check.
    rig.tx.send_replace(Some(source(&a.url("/again"))));
    eventually("a again", || rig.meta().entries == 4).await;
    assert!(!b.request(0).contains("if-none-match"));
    drop(rig.tx);
    rig.task.await.unwrap();
}

#[tokio::test]
async fn bad_urls_and_unwritable_directories_are_reported() {
    let rig = Rig::start_in(
        TempDir::new("badurl"),
        Some(source("ftp://x/")),
        Recorder::default(),
    );
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(rig.feed.callers().is_none());
    // The host-file directory is under a file.
    let s = Server::always(ok(&csv_rows(3), "\"v\"")).await;
    let dir = TempDir::new("nodir");
    std::fs::write(dir.0.join("file"), "x").unwrap();
    let rig = Rig::start_at(
        dir,
        Some("file/hostfiles"),
        Some(source(&s.url("/"))),
        Recorder::default(),
    );
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert_eq!(
        s.count(),
        0,
        "no download into a directory that can't exist"
    );
    assert!(rig.feed.callers().is_none());
}

#[tokio::test]
async fn install_and_save_failures_keep_running() {
    // The index's place is taken by a directory: the swap fails.
    let s = Server::always(ok(&csv_rows(3), "\"v\"")).await;
    let dir = TempDir::new("noinstall");
    std::fs::create_dir_all(dir.0.join(INDEX_FILE).join("x")).unwrap();
    let rig = Rig::start_in(dir, Some(source(&s.url("/"))), Recorder::default());
    eventually("two attempts", || s.count() >= 2).await;
    assert!(rig.feed.callers().is_none());
    // A 304 whose check time can't be saved.
    let s = Server::always(status(304, "")).await;
    let dir = TempDir::new("nometa");
    std::fs::create_dir_all(dir.0.join(META_FILE).join("x")).unwrap();
    let _rig = Rig::start_in(dir, Some(source(&s.url("/"))), Recorder::default());
    eventually("the check", || s.count() >= 1).await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(s.count(), 1, "a 304 counts as checked");
}

#[tokio::test]
async fn a_damaged_copy_is_replaced() {
    let s = Server::always(ok(&csv_rows(6), "\"v\"")).await;
    let dir = TempDir::new("damaged");
    std::fs::write(dir.0.join(INDEX_FILE), b"FSPDMRI1 but nothing else").unwrap();
    let rig = Rig::start_in(dir, Some(source(&s.url("/"))), Recorder::default());
    eventually("the new index", || rig.lookup(1_000_015).is_some()).await;
    let _ = Reply::Close;
}
