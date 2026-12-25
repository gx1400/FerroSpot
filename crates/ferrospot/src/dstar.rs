//! D-Star (decision 79): the host files `DStarGateway` reads, written from
//! the `DVRef` snapshot by `ferrospot --dstar-hosts <dir>`, which the
//! `dstargateway` service runs before it starts the gateway.

pub mod gatewaylog;
pub mod remote;

use std::net::{Ipv4Addr, SocketAddr};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use anyhow::Context as _;
use ferrospot_config::dstar_hosts::{
    DCS_HOSTS_FILE, DEXTRA_HOSTS_FILE, REFLECTORS_FILE, from_reflectors_json,
};

/// `DStarGateway`'s remote control (loopback only, decision 79).
#[must_use]
pub fn remote_addr() -> SocketAddr {
    SocketAddr::from((
        Ipv4Addr::LOCALHOST,
        ferrospot_config::render::DSTAR_REMOTE_PORT,
    ))
}

/// How often the poller reads the links.
const POLL: Duration = Duration::from_secs(5);

/// Read `DStarGateway`'s links into the snapshot every [`POLL`] while
/// D-Star is on in the applied config, so the dashboard and the link
/// provider show links made from a radio too. `None` while off or when the
/// gateway doesn't answer (it starts a few seconds after FerroSpot). Its
/// log's new lines go into `dstar_gateway` at the same time (#634).
pub fn spawn_poller(paths: crate::apply::Paths, feed: Arc<crate::feed::Feed>) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(POLL);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut log = gatewaylog::Tail::new(Path::new(gatewaylog::LOG_DIR));
        loop {
            tick.tick().await;
            let (links, gateway) =
                poll_once(&paths, remote_addr(), &mut log, crate::gps::unix_ms()).await;
            feed.set_dstar_links(links);
            feed.set_dstar_gateway(gateway);
        }
    });
}

/// One poll while D-Star is on in the applied config: the links (`None`
/// with no password or no answer) and what the log's new lines add up to.
/// Both `None` while D-Star is off or there is no config.
async fn poll_once(
    paths: &crate::apply::Paths,
    addr: SocketAddr,
    log: &mut gatewaylog::Tail,
    now_ms: u64,
) -> (Option<Vec<remote::Link>>, Option<gatewaylog::GatewayStatus>) {
    let Some(config) = std::fs::read_to_string(&paths.config)
        .ok()
        .and_then(|text| ferrospot_config::load_toml(&text).ok())
        .filter(|c| c.dstar.enabled)
    else {
        return (None, None);
    };
    log.poll();
    let gateway = Some(log.parser.status(now_ms));
    (read_links(paths, &config, addr).await, gateway)
}

/// The config-status warning at `dstar.dplus` (#634): REF is on, and the
/// gateway reported that it has no REF host at all, so every REF link fails.
/// Unknown (D-Star off, no report yet) is no warning.
#[must_use]
pub fn ref_hosts_warning(
    config: &ferrospot_config::Config,
    gateway: Option<&gatewaylog::GatewayStatus>,
) -> Option<ferrospot_config::ValidationError> {
    let none =
        config.dstar.enabled && config.dstar.dplus && gateway.and_then(|g| g.ref_hosts) == Some(0);
    none.then(|| ferrospot_config::ValidationError {
        path: "dstar.dplus".to_owned(),
        list_line: None,
        message: REF_HOSTS_WARNING.to_owned(),
    })
}

/// The words of [`ref_hosts_warning`] (fs-ux's criteria on #634, line 17).
pub const REF_HOSTS_WARNING: &str = "REF reflectors are on, but no REF host list is loaded, \
    so links to REF reflectors will fail. Add DPlus_Hosts.txt to the custom host files, or \
    turn dplus off.";

/// The gateway's links, or `None` (no password, no answer).
async fn read_links(
    paths: &crate::apply::Paths,
    config: &ferrospot_config::Config,
    addr: SocketAddr,
) -> Option<Vec<remote::Link>> {
    let password = std::fs::read_to_string(paths.dstar_remote_pass()).ok()?;
    let remote = remote::Remote {
        addr,
        password: password.trim().to_owned(),
    };
    let rpt = crate::links::dstar_repeater(config);
    tokio::task::spawn_blocking(move || remote.status(&rpt).ok().map(|s| s.links))
        .await
        .ok()
        .flatten()
}

/// Write `DExtra_Hosts.txt` and `DCS_Hosts.txt` into `out_dir` from
/// `reflectors.json` in `hostfiles_dir`. Each file is written next to its
/// destination and renamed into place, so the gateway never reads half a
/// file. Returns the number of entries in each.
pub fn write_hosts(hostfiles_dir: &Path, out_dir: &Path) -> anyhow::Result<(usize, usize)> {
    let src = hostfiles_dir.join(REFLECTORS_FILE);
    let text = std::fs::read_to_string(&src)
        .with_context(|| format!("no reflector snapshot at {}", src.display()))?;
    let hosts =
        from_reflectors_json(&text).map_err(|why| anyhow::anyhow!("{}: {why}", src.display()))?;
    std::fs::create_dir_all(out_dir).with_context(|| format!("creating {}", out_dir.display()))?;
    for (name, body) in [
        (DEXTRA_HOSTS_FILE, &hosts.dextra),
        (DCS_HOSTS_FILE, &hosts.dcs),
    ] {
        let dest = out_dir.join(name);
        let tmp = out_dir.join(format!(".{name}.tmp"));
        std::fs::write(&tmp, body).with_context(|| format!("writing {}", tmp.display()))?;
        std::fs::rename(&tmp, &dest).with_context(|| format!("replacing {}", dest.display()))?;
    }
    Ok((hosts.dextra_count, hosts.dcs_count))
}

/// `--dstar-hosts`: [`write_hosts`], with one line for the service log.
pub fn hosts_cli(hostfiles_dir: &Path, out_dir: &Path) -> anyhow::Result<()> {
    let (dextra, dcs) = write_hosts(hostfiles_dir, out_dir)?;
    let msg = format!("D-Star host files: {dextra} DExtra (XRF), {dcs} DCS reflectors");
    tracing::info!("{msg}");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::apply::tests::TempLayout;

    const SNAPSHOT: &str = r#"{"lists": {"urf": {"entries": [
        {"designator": "757", "ipv4": "192.0.2.7", "modes": ["D-Star (DExtra)", "D-Star (DCS)"]}
    ]}}}"#;

    #[test]
    fn writes_both_files_from_the_snapshot() {
        let t = TempLayout::new("dstar-hosts");
        let dir = &t.root;
        std::fs::write(dir.join(REFLECTORS_FILE), SNAPSHOT).unwrap();
        let out = dir.join("hosts");
        assert_eq!(write_hosts(dir, &out).unwrap(), (1, 1));
        let dextra = std::fs::read_to_string(out.join(DEXTRA_HOSTS_FILE)).unwrap();
        assert!(dextra.ends_with("XRF757\t192.0.2.7\n"), "{dextra}");
        let dcs = std::fs::read_to_string(out.join(DCS_HOSTS_FILE)).unwrap();
        assert!(dcs.ends_with("DCS757\t192.0.2.7\n"), "{dcs}");
        // Again over the old files.
        hosts_cli(dir, &out).unwrap();
        assert_eq!(
            std::fs::read_dir(&out).unwrap().count(),
            2,
            "no temp file left"
        );
    }

    #[tokio::test]
    async fn the_poller_reads_links_only_while_d_star_is_on() {
        use remote::tests::{Fake, link_record};
        let t = TempLayout::new("dstar-poll");
        let fake = Fake::start("dstar-pw", link_record("XRF757 C", 0, 1), &[]);
        let full = include_str!("../../ferrospot-config/tests/fixtures/full.toml");
        std::fs::create_dir_all(t.paths.config.parent().unwrap()).unwrap();
        std::fs::write(&t.paths.config, full).unwrap();
        let logdir = t.root.join("log");
        std::fs::create_dir_all(&logdir).unwrap();
        std::fs::write(
            logdir.join("current"),
            "[2026-12-22 19:29:28] [INFO   ] D-Plus reply is OKRO\n",
        )
        .unwrap();
        let mut log = gatewaylog::Tail::new(&logdir);
        let off = poll_once(&t.paths, fake.addr, &mut log, 0).await;
        assert_eq!(off, (None, None), "D-Star off");
        std::fs::write(
            &t.paths.config,
            format!("{full}\n[dstar]\nenabled = true\n"),
        )
        .unwrap();
        let (links, gateway) = poll_once(&t.paths, fake.addr, &mut log, 0).await;
        assert_eq!(links.unwrap()[0].reflector, "XRF757 C");
        assert_eq!(gateway.unwrap().dplus_reply.as_deref(), Some("OKRO"));
        assert_eq!(fake.seen.lock().unwrap()[0], b"GRPN0CALL B");
        std::fs::remove_file(t.paths.dstar_remote_pass()).unwrap();
        let (links, gateway) = poll_once(&t.paths, fake.addr, &mut log, 0).await;
        assert_eq!(links, None, "no password");
        assert!(gateway.is_some(), "the log is still read");
    }

    #[test]
    fn the_ref_hosts_warning_needs_dplus_and_a_zero_count() {
        let full = include_str!("../../ferrospot-config/tests/fixtures/full.toml");
        let mut c = ferrospot_config::load_toml(full).unwrap();
        let zero = gatewaylog::GatewayStatus {
            ref_hosts: Some(0),
            ..Default::default()
        };
        let one = gatewaylog::GatewayStatus {
            ref_hosts: Some(1),
            ..Default::default()
        };
        assert_eq!(ref_hosts_warning(&c, Some(&zero)), None, "D-Star off");
        c.dstar.enabled = true;
        assert_eq!(ref_hosts_warning(&c, Some(&zero)), None, "dplus off");
        c.dstar.dplus = true;
        let w = ref_hosts_warning(&c, Some(&zero)).unwrap();
        assert_eq!(
            (w.path.as_str(), w.message.as_str()),
            ("dstar.dplus", REF_HOSTS_WARNING)
        );
        assert_eq!(ref_hosts_warning(&c, Some(&one)), None, "hosts loaded");
        let unknown = gatewaylog::GatewayStatus::default();
        assert_eq!(
            ref_hosts_warning(&c, Some(&unknown)),
            None,
            "not reported yet"
        );
        assert_eq!(ref_hosts_warning(&c, None), None);
    }

    #[test]
    fn the_remote_control_is_on_loopback() {
        assert_eq!(remote_addr().to_string(), "127.0.0.1:4242");
    }

    #[test]
    fn a_missing_or_bad_snapshot_is_an_error() {
        let t = TempLayout::new("dstar-hosts-bad");
        let dir = &t.root;
        let out = dir.join("hosts");
        let e = write_hosts(dir, &out).unwrap_err().to_string();
        assert!(e.starts_with("no reflector snapshot"), "{e}");
        std::fs::write(dir.join(REFLECTORS_FILE), "{}").unwrap();
        let e = write_hosts(dir, &out).unwrap_err().to_string();
        assert!(e.ends_with("no lists.urf.entries"), "{e}");
        // An output path that is a file can't be a directory.
        std::fs::write(dir.join(REFLECTORS_FILE), SNAPSHOT).unwrap();
        let blocker = dir.join("file");
        std::fs::write(&blocker, "").unwrap();
        let e = write_hosts(dir, &blocker).unwrap_err().to_string();
        assert!(e.starts_with("creating"), "{e}");
    }
}
