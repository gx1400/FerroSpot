//! Self-signed mode (`[web.tls] self_signed`, #102 part B): a certificate
//! FerroSpot makes for itself, for people without their own certificate
//! files. Browsers warn until the user accepts it once.
//!
//! It lives in `<tls dir>/self-signed/` (`/data/tls/self-signed/` in the
//! container), so it survives upgrades. It is made again when the
//! hotspot's names or addresses change, when it nears expiry, and when the
//! stored certificate is missing or unusable, but **the key stays the
//! same**: an existing `key.pem` is reused and only the certificate is
//! re-issued. Its SPKI hash (the pin, [`super::cert::CertInfo::spki_sha256`])
//! therefore survives renewals, new names and restarts, so pins
//! (decision 33's hub links) keep working. Browsers remember an accepted
//! certificate, not a key, so they warn again after each re-issue. Only a
//! missing or unreadable key makes a new one.
//!
//! Names: `localhost`, the hostname, `<hostname>.local`, `127.0.0.1`, `::1`,
//! the host's own addresses and `extra_names`. Addresses come from
//! `/proc/net/fib_trie` (IPv4) and `/proc/net/if_inet6` (global IPv6); with
//! `network_mode: host` those are the host's.

use std::collections::BTreeSet;
use std::io::Write as _;
use std::net::{IpAddr, Ipv6Addr};
use std::os::unix::fs::{DirBuilderExt as _, OpenOptionsExt as _, PermissionsExt as _};
use std::path::Path;
use std::time::Duration;

use ferrospot_config::model::Https;

use super::cert::{self, CertInfo, Loaded};
use super::{Code, Outcome, Problem};

/// Validity of a generated certificate. Browsers accept up to 398 days.
const VALID_DAYS: i64 = 397;
/// Make a new certificate this long before expiry.
const RENEW_BEFORE_DAYS: i64 = 30;
/// How often names and addresses are checked for changes.
pub const RECHECK: Duration = Duration::from_secs(600);
const DAY: i64 = 86_400;

/// Logged when a certificate was made (with its names, fingerprint and pin).
const MADE: &str = "made a self-signed HTTPS certificate";
/// Logged when the stored key can't be read and a new one replaces it.
const KEY_REPLACED: &str = "the stored self-signed key can't be read; making a new one \
    (pins to the old key stop matching)";

/// Make sure a current certificate for this host's names exists.
/// `current` is the self-signed certificate being served now, if any.
pub fn refresh(
    https: &Https,
    dir: &Path,
    proc_root: &Path,
    current: Option<&CertInfo>,
    now: i64,
) -> Outcome {
    let want = names(https, proc_root);
    let fresh = |info: &CertInfo| {
        same_names(&info.names, &want) && info.not_after - now > RENEW_BEFORE_DAYS * DAY
    };
    let outcome = |cert, info: &CertInfo| Outcome {
        cert,
        problem: None,
        next: next_check(info, now),
    };
    if let Some(info) = current.filter(|i| fresh(i)) {
        return outcome(None, info);
    }
    let folder = dir.join("self-signed");
    let cert_path = folder.join("cert.pem");
    let key_path = folder.join("key.pem");
    // A key that exists but can't be read (not UTF-8, no permission) is
    // replaced with the warning in `make`, like one that doesn't parse.
    let stored_key = match std::fs::read_to_string(&key_path) {
        Ok(pem) => Some(pem),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => Some(String::new()),
    };
    if let Some(key_pem) = &stored_key
        && let Ok(c) = std::fs::read(&cert_path)
        && let Ok(loaded) = cert::from_pem(&c, key_pem.as_bytes())
        && fresh(&loaded.info)
    {
        tighten(&folder, &key_path);
        let info = loaded.info.clone();
        return outcome(Some(loaded), &info);
    }
    match make(
        &want,
        stored_key.as_deref(),
        &folder,
        &cert_path,
        &key_path,
        now,
    ) {
        Ok(loaded) => {
            let info = &loaded.info;
            let (names, fingerprint, spki_sha256) =
                (&info.names, &info.fingerprint_sha256, &info.spki_sha256);
            tracing::info!(?names, %fingerprint, %spki_sha256, "{MADE}");
            let info = loaded.info.clone();
            outcome(Some(loaded), &info)
        }
        Err(problem) => Outcome {
            cert: None,
            problem: Some(problem),
            next: RECHECK,
        },
    }
}

/// Issue a certificate for `names` with the stored key (or a new one if
/// there is none or it can't be read), save both, and load the result.
fn make(
    names: &BTreeSet<String>,
    stored_key: Option<&str>,
    folder: &Path,
    cert_path: &Path,
    key_path: &Path,
    now: i64,
) -> Result<Loaded, Problem> {
    let save = |e: std::io::Error| {
        Problem::new(
            Code::SelfSignedSave,
            format!(
                "The self-signed certificate can't be saved in {} ({}).",
                folder.display(),
                e.kind()
            ),
            "Check that the /data volume is mounted and writable by the container's user \
             (uid 1000), and that the disk isn't full.",
        )
        .with("folder", &folder.display())
        .with("detail", &e.kind())
    };
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(folder)
        .map_err(save)?;
    let kept = stored_key.and_then(|pem| rcgen::KeyPair::from_pem(pem).ok());
    if stored_key.is_some() && kept.is_none() {
        let file = key_path.display();
        tracing::warn!(%file, "{KEY_REPLACED}");
    }
    let new_key = kept.is_none();
    let key = match kept {
        Some(k) => k,
        None => rcgen::KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256)
            .map_err(|_| generate_failed())?, // coverage: ignore ring's P-256 key generation only fails without an RNG
    };
    let cert_pem = issue(names, &key, now)?;
    let key_pem = key.serialize_pem();
    if new_key {
        write_private(key_path, key_pem.as_bytes()).map_err(save)?;
    }
    write_private(cert_path, cert_pem.as_bytes()).map_err(save)?;
    tighten(folder, key_path);
    cert::from_pem(cert_pem.as_bytes(), key_pem.as_bytes())
}

/// A certificate for `names`, signed by `key`, valid from yesterday for
/// [`VALID_DAYS`].
fn issue(names: &BTreeSet<String>, key: &rcgen::KeyPair, now: i64) -> Result<String, Problem> {
    let mut params = rcgen::CertificateParams::new(names.iter().cloned().collect::<Vec<_>>())
        .map_err(|_| generate_failed())?;
    let host = names
        .iter()
        .find(|n| *n != "localhost" && n.parse::<IpAddr>().is_err())
        .map_or("hotspot", String::as_str);
    params
        .distinguished_name
        .push(rcgen::DnType::CommonName, format!("FerroSpot {host}"));
    let today = now.div_euclid(DAY);
    let (y, m, d) = civil_from_days(today - 1);
    params.not_before = rcgen::date_time_ymd(y, m, d);
    let (y, m, d) = civil_from_days(today + VALID_DAYS);
    params.not_after = rcgen::date_time_ymd(y, m, d);
    let cert = params.self_signed(key).map_err(|_| generate_failed())?; // coverage: ignore signing with a valid P-256 key doesn't fail
    Ok(cert.pem())
}

fn generate_failed() -> Problem {
    Problem::new(
        Code::SelfSignedMake,
        "The self-signed certificate can't be made.",
        "Check the extra names in the HTTPS settings; if they look right, report this as a bug.",
    )
}

/// Write `bytes` to `path` with mode 0600, replacing it atomically.
fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = path.with_extension("tmp");
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&tmp)?;
    f.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    f.write_all(bytes)?;
    f.sync_all()?;
    std::fs::rename(&tmp, path)
}

/// Keep the key at 0600 and its folder at 0700 in case something loosened
/// them.
fn tighten(folder: &Path, key_path: &Path) {
    let _ = std::fs::set_permissions(key_path, std::fs::Permissions::from_mode(0o600));
    let _ = std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o700));
}

fn next_check(info: &CertInfo, now: i64) -> Duration {
    let until_renewal = info.not_after - RENEW_BEFORE_DAYS * DAY - now;
    u64::try_from(until_renewal)
        .map_or(Duration::ZERO, Duration::from_secs)
        .min(RECHECK)
}

/// Days since 1970-01-01 to (year, month, day), proleptic Gregorian
/// (Howard Hinnant's algorithm).
fn civil_from_days(days: i64) -> (i32, u8, u8) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    (
        i32::try_from(y).unwrap_or(i32::MAX),
        u8::try_from(m).unwrap_or(1),
        u8::try_from(d).unwrap_or(1),
    )
}

fn same_names(have: &[String], want: &BTreeSet<String>) -> bool {
    let have: BTreeSet<String> = have.iter().map(|n| normalise(n)).collect();
    have == *want
}

fn normalise(name: &str) -> String {
    name.parse::<IpAddr>()
        .map_or_else(|_| name.to_ascii_lowercase(), |ip| ip.to_string())
}

/// Every name the certificate should cover, normalised and sorted.
pub fn names(https: &Https, proc_root: &Path) -> BTreeSet<String> {
    let mut out: BTreeSet<String> = ["localhost", "127.0.0.1", "::1"]
        .into_iter()
        .map(str::to_owned)
        .collect();
    if let Some(host) = hostname(proc_root) {
        out.insert(format!("{host}.local"));
        out.insert(host);
    }
    out.extend(addresses(proc_root).iter().map(ToString::to_string));
    out.extend(https.extra_names.iter().map(|n| normalise(n)));
    out
}

fn hostname(proc_root: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(proc_root.join("sys/kernel/hostname")).ok()?;
    let name = raw.trim().to_ascii_lowercase();
    let ok = !name.is_empty()
        && name != "localhost"
        && name.len() <= 253
        && name.split('.').all(|l| {
            !l.is_empty()
                && l.len() <= 63
                && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                && !l.starts_with('-')
                && !l.ends_with('-')
        });
    ok.then_some(name)
}

/// The host's own unicast addresses, without loopback and link-local ones.
fn addresses(proc_root: &Path) -> BTreeSet<IpAddr> {
    let mut out = BTreeSet::new();
    if let Ok(trie) = std::fs::read_to_string(proc_root.join("net/fib_trie")) {
        let mut last: Option<IpAddr> = None;
        for line in trie.lines() {
            let line = line.trim_start_matches([' ', '|', '+', '-']).trim();
            if let Ok(ip) = line.parse::<IpAddr>() {
                last = Some(ip);
            } else if line.starts_with("/32 host LOCAL")
                && let Some(ip) = last
                && !ip.is_loopback()
            {
                out.insert(ip);
            }
        }
    }
    if let Ok(v6) = std::fs::read_to_string(proc_root.join("net/if_inet6")) {
        for line in v6.lines() {
            let f: Vec<&str> = line.split_whitespace().collect();
            // address, ifindex, prefix length, scope (00 = global), flags, name.
            // Temporary (privacy) addresses (IFA_F_TEMPORARY, 0x01) are left
            // out: they rotate about daily and would re-issue the certificate
            // each time, so browsers would warn again.
            if f.len() >= 6
                && f[3] == "00"
                && u8::from_str_radix(f[4], 16).is_ok_and(|flags| flags & 0x01 == 0)
                && f[5] != "lo"
                && let Some(ip) = parse_hex_v6(f[0])
            {
                out.insert(IpAddr::V6(ip));
            }
        }
    }
    out
}

fn parse_hex_v6(hex: &str) -> Option<Ipv6Addr> {
    if hex.len() != 32 {
        return None;
    }
    u128::from_str_radix(hex, 16).ok().map(Ipv6Addr::from)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::tls::cert::tests::temp_dir;
    use crate::tls::now;

    const TRIE: &str = "Main:
  +-- 0.0.0.0/0 3 0 5
     |-- 0.0.0.0
        /0 universe UNICAST
     +-- 127.0.0.0/8 2 0 2
        +-- 127.0.0.0/31 1 0 0
           |-- 127.0.0.1
              /32 host LOCAL
     +-- 192.168.1.0/24 2 0 2
        |-- 192.168.1.0
           /24 link UNICAST
        |-- 192.168.1.50
           /32 host LOCAL
        |-- 192.168.1.255
           /32 link BROADCAST
Local:
  +-- 0.0.0.0/0 3 0 5
        |-- 192.168.1.50
           /32 host LOCAL
";
    const IF_INET6: &str = "\
00000000000000000000000000000001 01 80 10 80       lo
20010db8000000000000000000000050 02 40 00 00     eth0
20010db80000000000000000000000aa 02 40 00 01     eth0
fe800000000000000000000000000050 02 40 20 80     eth0
zz 02 40 00 00     eth0
";

    /// A fake `/proc` with a hostname and addresses.
    pub(crate) fn fake_proc(dir: &Path, hostname: &str, ipv4: &str) -> std::path::PathBuf {
        let root = dir.join("proc");
        std::fs::create_dir_all(root.join("sys/kernel")).unwrap();
        std::fs::create_dir_all(root.join("net")).unwrap();
        std::fs::write(root.join("sys/kernel/hostname"), format!("{hostname}\n")).unwrap();
        std::fs::write(
            root.join("net/fib_trie"),
            TRIE.replace("192.168.1.50", ipv4),
        )
        .unwrap();
        std::fs::write(root.join("net/if_inet6"), IF_INET6).unwrap();
        root
    }

    fn settings(extra: &[&str]) -> Https {
        Https {
            self_signed: true,
            extra_names: extra.iter().map(|n| (*n).to_owned()).collect(),
            ..Https::default()
        }
    }

    fn mode(p: &Path) -> u32 {
        std::fs::metadata(p).unwrap().permissions().mode() & 0o777
    }

    #[test]
    fn names_come_from_the_host_and_settings() {
        let d = temp_dir("names");
        let proc_root = fake_proc(&d, "Pi-Star", "192.168.1.50");
        let got: Vec<String> = names(&settings(&["Hotspot.LAN", "FD00::0001"]), &proc_root)
            .into_iter()
            .collect();
        assert_eq!(
            got,
            [
                "127.0.0.1",
                "192.168.1.50",
                "2001:db8::50",
                "::1",
                "fd00::1",
                "hotspot.lan",
                "localhost",
                "pi-star",
                "pi-star.local"
            ]
        );
        // Nothing readable: the fixed names only.
        let none: Vec<String> = names(&settings(&[]), &d.join("missing"))
            .into_iter()
            .collect();
        assert_eq!(none, ["127.0.0.1", "::1", "localhost"]);
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn odd_hostnames_are_skipped() {
        let d = temp_dir("hostname");
        for bad in ["", "localhost", "bad_name", "-x", "a..b", &"a".repeat(64)] {
            let p = fake_proc(&d, bad, "10.0.0.1");
            assert_eq!(hostname(&p), None, "{bad:?}");
        }
        assert_eq!(parse_hex_v6("1234"), None);
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn made_once_then_reused_and_reissued_with_the_same_key() {
        let tmp = temp_dir("selfsigned");
        let proc_root = fake_proc(&tmp, "hotspot", "192.168.1.50");
        let tls = tmp.join("tls");
        let cfg = settings(&[]);
        let t = now();

        crate::app::security_tests::capture_logs();
        let first = refresh(&cfg, &tls, &proc_root, None, t);
        assert_eq!(first.problem, None);
        let gen_a = first.cert.unwrap();
        // The log names the fingerprint and the pin, never the key.
        let logged = crate::app::security_tests::take_logs();
        assert!(
            logged.contains("made a self-signed HTTPS certificate"),
            "{logged}"
        );
        assert!(logged.contains(&gen_a.info.fingerprint_sha256), "{logged}");
        assert!(logged.contains(&gen_a.info.spki_sha256), "{logged}");
        assert!(!logged.contains("PRIVATE KEY"), "{logged}");
        assert!(gen_a.info.self_signed);
        assert!(gen_a.info.names.contains(&"hotspot.local".to_owned()));
        assert!(gen_a.info.names.contains(&"192.168.1.50".to_owned()));
        assert_eq!(
            gen_a.info.not_after - gen_a.info.not_before,
            (VALID_DAYS + 1) * DAY
        );
        assert!(gen_a.info.not_before <= t);
        assert_eq!(first.next, RECHECK);
        let folder = tls.join("self-signed");
        assert_eq!(mode(&folder.join("key.pem")), 0o600);
        assert_eq!(mode(&folder.join("cert.pem")), 0o600);
        assert_eq!(mode(&folder), 0o700);
        // The key never reaches the log-facing description.
        let key = std::fs::read_to_string(folder.join("key.pem")).unwrap();
        assert!(!format!("{:?}", gen_a.info).contains(key.lines().nth(1).unwrap()));

        // Still current: nothing to do.
        let same = refresh(&cfg, &tls, &proc_root, Some(&gen_a.info), t);
        assert!(same.cert.is_none());
        assert_eq!(same.problem, None);
        // A restart (nothing in memory) reuses the stored certificate.
        let again = refresh(&cfg, &tls, &proc_root, None, t).cert.unwrap();
        assert_eq!(again.info.fingerprint_sha256, gen_a.info.fingerprint_sha256);

        // The address changes: a new certificate, the same key and pin.
        let proc_root = fake_proc(&tmp, "hotspot", "192.168.1.77");
        let gen_b = refresh(&cfg, &tls, &proc_root, Some(&gen_a.info), t)
            .cert
            .unwrap();
        assert_ne!(gen_b.info.fingerprint_sha256, gen_a.info.fingerprint_sha256);
        assert_eq!(gen_b.info.spki_sha256, gen_a.info.spki_sha256);
        assert!(gen_b.info.names.contains(&"192.168.1.77".to_owned()));
        assert_eq!(
            std::fs::read_to_string(folder.join("key.pem")).unwrap(),
            key
        );
        // An extra name: re-issued again, still the same pin.
        let gen_c = refresh(
            &settings(&["hotspot.lan"]),
            &tls,
            &proc_root,
            Some(&gen_b.info),
            t,
        )
        .cert
        .unwrap();
        assert!(gen_c.info.names.contains(&"hotspot.lan".to_owned()));
        assert_eq!(gen_c.info.spki_sha256, gen_a.info.spki_sha256);
        let _ = std::fs::remove_dir_all(tmp);
    }

    #[test]
    fn renewal_and_a_lost_certificate_keep_the_key() {
        let tmp = temp_dir("renew");
        let proc_root = fake_proc(&tmp, "hotspot", "10.0.0.1");
        let tls = tmp.join("tls");
        let folder = tls.join("self-signed");
        let cfg = settings(&[]);
        let t = now();
        let gen_a = refresh(&cfg, &tls, &proc_root, None, t).cert.unwrap();
        // A year on, within the renewal window: re-issued with the same key.
        let later = gen_a.info.not_after - DAY;
        let mut old = gen_a.info.clone();
        old.not_after = later + DAY;
        assert_eq!(next_check(&old, later), Duration::ZERO);
        let renewed = refresh(&cfg, &tls, &proc_root, Some(&gen_a.info), later)
            .cert
            .unwrap();
        assert!(renewed.info.not_after > gen_a.info.not_after);
        assert_eq!(renewed.info.spki_sha256, gen_a.info.spki_sha256);
        // The certificate file is lost or doesn't match: re-issued, same key.
        std::fs::remove_file(folder.join("cert.pem")).unwrap();
        let reissued = refresh(&cfg, &tls, &proc_root, None, t).cert.unwrap();
        assert_eq!(reissued.info.spki_sha256, gen_a.info.spki_sha256);
        let (other, _) = crate::tls::cert::tests::self_signed_pem(&["x.lan"]);
        std::fs::write(folder.join("cert.pem"), other).unwrap();
        let mismatched = refresh(&cfg, &tls, &proc_root, None, t).cert.unwrap();
        assert_eq!(mismatched.info.spki_sha256, gen_a.info.spki_sha256);
        // A loosened key mode is tightened again when it is reused.
        std::fs::set_permissions(
            folder.join("key.pem"),
            std::fs::Permissions::from_mode(0o644),
        )
        .unwrap();
        refresh(&cfg, &tls, &proc_root, None, t).cert.unwrap();
        assert_eq!(mode(&folder.join("key.pem")), 0o600);
        let _ = std::fs::remove_dir_all(tmp);
    }

    #[test]
    fn an_unreadable_key_is_replaced() {
        let tmp = temp_dir("badkey");
        let proc_root = fake_proc(&tmp, "hotspot", "10.0.0.1");
        let tls = tmp.join("tls");
        let cfg = settings(&[]);
        let t = now();
        let gen_a = refresh(&cfg, &tls, &proc_root, None, t).cert.unwrap();
        std::fs::write(tls.join("self-signed/key.pem"), "not a key").unwrap();
        crate::app::security_tests::capture_logs();
        let gen_b = refresh(&cfg, &tls, &proc_root, None, t).cert.unwrap();
        assert_ne!(gen_b.info.spki_sha256, gen_a.info.spki_sha256);
        let logged = crate::app::security_tests::take_logs();
        assert!(
            logged.contains("stored self-signed key can't be read"),
            "{logged}"
        );
        assert!(logged.contains("key.pem"), "{logged}");
        // The new key is stored and used from then on.
        let gen_c = refresh(&cfg, &tls, &proc_root, None, t).cert.unwrap();
        assert_eq!(gen_c.info.fingerprint_sha256, gen_b.info.fingerprint_sha256);
        // A key file that can't be read at all (here: not UTF-8) is replaced
        // with the same warning, never silently.
        std::fs::write(tls.join("self-signed/key.pem"), [0xff, 0xfe, 0x00]).unwrap();
        let folder = tls.join("self-signed");
        std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o755)).unwrap();
        crate::app::security_tests::capture_logs();
        let gen_d = refresh(&cfg, &tls, &proc_root, None, t).cert.unwrap();
        assert_ne!(gen_d.info.spki_sha256, gen_c.info.spki_sha256);
        // A loosened folder is tightened again.
        assert_eq!(mode(&folder), 0o700);
        let logged = crate::app::security_tests::take_logs();
        assert!(
            logged.contains("stored self-signed key can't be read"),
            "{logged}"
        );
        let _ = std::fs::remove_dir_all(tmp);
    }

    #[test]
    fn a_read_only_data_dir_is_explained() {
        let d = temp_dir("ro");
        let proc_root = fake_proc(&d, "hotspot", "10.0.0.1");
        // A file where the directory should be.
        let tls = d.join("tls");
        std::fs::write(&tls, "").unwrap();
        let o = refresh(&settings(&[]), &tls, &proc_root, None, now());
        assert!(o.cert.is_none());
        let e = o.problem.unwrap();
        assert!(e.message.contains("can't be saved"), "{e:?}");
        assert!(e.next_step.contains("/data"));
        assert_eq!(o.next, RECHECK);
        // A folder that exists but where the files can't be written.
        let tls = d.join("tls2");
        std::fs::create_dir_all(tls.join("self-signed/key.tmp")).unwrap();
        let o = refresh(&settings(&[]), &tls, &proc_root, None, now());
        assert!(o.problem.unwrap().message.contains("can't be saved"));
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn bad_names_fail_plainly() {
        let d = temp_dir("badname");
        let proc_root = fake_proc(&d, "hotspot", "10.0.0.1");
        let o = refresh(
            &settings(&["bücher.lan"]),
            &d.join("tls"),
            &proc_root,
            None,
            now(),
        );
        assert!(o.cert.is_none());
        assert!(o.problem.unwrap().message.contains("can't be made"));
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn dates_convert() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(19_723), (2024, 1, 1));
        assert_eq!(civil_from_days(19_782), (2024, 2, 29));
        assert_eq!(civil_from_days(-1), (1969, 12, 31));
    }
}
