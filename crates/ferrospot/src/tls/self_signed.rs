//! `self_signed` mode: a certificate FerroSpot makes for itself on first
//! start, kept in `/data/tls/self-signed/` so it survives upgrades (the
//! browser's exception stays valid), and made again when the hotspot's
//! names or addresses change or it nears expiry.
//!
//! Names: `localhost`, the hostname, `<hostname>.local`, `127.0.0.1`, `::1`,
//! the host's own addresses and `extra_names`. Addresses come from
//! `/proc/net/fib_trie` (IPv4) and `/proc/net/if_inet6` (global IPv6); with
//! `network_mode: host` those are the host's.

use std::collections::BTreeSet;
use std::net::{IpAddr, Ipv6Addr};
use std::path::Path;
use std::time::Duration;

use ferrospot_config::model::Https;

use super::cert::{self, CertInfo, Loaded};
use super::{Outcome, Problem, now};

/// Validity of a generated certificate. Browsers accept up to 398 days.
const VALID_DAYS: i64 = 397;
/// Regenerate this long before expiry.
const RENEW_BEFORE_DAYS: i64 = 30;
/// How often names and addresses are checked for changes.
const RECHECK: Duration = Duration::from_secs(600);
const DAY: i64 = 86_400;

/// Make sure a current certificate for this host's names exists.
/// `current` is what is being served now.
pub fn refresh(https: &Https, dir: &Path, proc_root: &Path, current: Option<&CertInfo>) -> Outcome {
    let want = names(https, proc_root);
    let fresh = |info: &CertInfo| {
        same_names(&info.names, &want) && info.not_after - now() > RENEW_BEFORE_DAYS * DAY
    };
    let outcome = |cert, info: &CertInfo| Outcome {
        cert,
        problem: None,
        next: next_check(info),
        next_renewal: Some(info.not_after - RENEW_BEFORE_DAYS * DAY),
    };
    if let Some(info) = current.filter(|i| fresh(i)) {
        return outcome(None, info);
    }
    let cert_path = dir.join("self-signed/cert.pem");
    let key_path = dir.join("self-signed/key.pem");
    if let Ok(loaded) = load(&cert_path, &key_path)
        && fresh(&loaded.info)
    {
        let info = loaded.info.clone();
        return outcome(Some(loaded), &info);
    }
    match generate(&want).and_then(|(cert_pem, key_pem)| {
        store(&cert_path, &key_path, &cert_pem, &key_pem)?;
        cert::from_pem(cert_pem.as_bytes(), key_pem.as_bytes())
    }) {
        Ok(loaded) => {
            let (names, fingerprint) = (&loaded.info.names, &loaded.info.fingerprint_sha256);
            tracing::info!(?names, %fingerprint, "generated a self-signed HTTPS certificate");
            let info = loaded.info.clone();
            outcome(Some(loaded), &info)
        }
        Err(problem) => Outcome {
            cert: None,
            problem: Some(problem),
            next: RECHECK,
            next_renewal: None,
        },
    }
}

fn next_check(info: &CertInfo) -> Duration {
    let until_renewal = info.not_after - RENEW_BEFORE_DAYS * DAY - now();
    u64::try_from(until_renewal)
        .map_or(Duration::ZERO, Duration::from_secs)
        .min(RECHECK)
}

fn load(cert_path: &Path, key_path: &Path) -> Result<Loaded, Problem> {
    let c = std::fs::read(cert_path).map_err(|_| no_file())?;
    let k = std::fs::read(key_path).map_err(|_| no_file())?;
    // Tighten the key's mode in case something loosened it.
    let _ = std::fs::set_permissions(
        key_path,
        std::os::unix::fs::PermissionsExt::from_mode(0o600),
    );
    cert::from_pem(&c, &k)
}

fn no_file() -> Problem {
    Problem::new("No stored self-signed certificate.", "")
}

fn store(cert_path: &Path, key_path: &Path, cert_pem: &str, key_pem: &str) -> Result<(), Problem> {
    let fail = |e: std::io::Error| {
        Problem::new(
            format!(
                "The self-signed certificate can't be saved in {} ({}).",
                cert_path.parent().unwrap_or(cert_path).display(),
                e.kind()
            ),
            "Check that the /data volume is mounted and writable by the container's user \
             (uid 1000), and that the disk isn't full.",
        )
    };
    cert::write_private(key_path, key_pem.as_bytes()).map_err(fail)?;
    cert::write_private(cert_path, cert_pem.as_bytes()).map_err(fail)
}

/// A new ECDSA P-256 certificate and key (PEM) for `names`.
fn generate(names: &BTreeSet<String>) -> Result<(String, String), Problem> {
    let fail = |_| {
        Problem::new(
            "The self-signed certificate can't be created.",
            "Check the extra names in the HTTPS settings; if they look right, report this as a bug.",
        )
    };
    let mut params =
        rcgen::CertificateParams::new(names.iter().cloned().collect::<Vec<_>>()).map_err(fail)?;
    let host = names
        .iter()
        .find(|n| *n != "localhost" && n.parse::<IpAddr>().is_err())
        .map_or("hotspot", String::as_str);
    params
        .distinguished_name
        .push(rcgen::DnType::CommonName, format!("FerroSpot {host}"));
    let today = now() / DAY * DAY;
    let (y, m, d) = civil_from_days((today - DAY).div_euclid(DAY));
    params.not_before = rcgen::date_time_ymd(y, m, d);
    let (y, m, d) = civil_from_days((today + VALID_DAYS * DAY).div_euclid(DAY));
    params.not_after = rcgen::date_time_ymd(y, m, d);
    let key = rcgen::KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256).map_err(fail)?;
    let cert = params.self_signed(&key).map_err(fail)?;
    Ok((cert.pem(), key.serialize_pem()))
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
            // address, ifindex, prefix length, scope (00 = global), flags, name
            if f.len() >= 6
                && f[3] == "00"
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
    use crate::tls::cert::tests::{mode, temp_dir};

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
            extra_names: extra.iter().map(|n| (*n).to_owned()).collect(),
            ..Https::default()
        }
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
    fn generated_once_reused_and_regenerated_when_names_change() {
        let tmp = temp_dir("selfsigned");
        let proc_root = fake_proc(&tmp, "hotspot", "192.168.1.50");
        let tls = tmp.join("tls");
        let cfg = settings(&[]);

        let first = refresh(&cfg, &tls, &proc_root, None);
        let gen_a = first.cert.unwrap();
        assert!(gen_a.info.self_signed);
        assert!(gen_a.info.names.contains(&"hotspot.local".to_owned()));
        assert!(gen_a.info.names.contains(&"192.168.1.50".to_owned()));
        let validity = gen_a.info.not_after - gen_a.info.not_before;
        assert_eq!(validity, (VALID_DAYS + 1) * DAY);
        assert_eq!(
            first.next_renewal,
            Some(gen_a.info.not_after - RENEW_BEFORE_DAYS * DAY)
        );
        assert_eq!(first.next, RECHECK);
        assert_eq!(mode(&tls.join("self-signed/key.pem")), 0o600);
        assert_eq!(mode(&tls), 0o700);
        // The key never reaches the log-facing description.
        let key = std::fs::read_to_string(tls.join("self-signed/key.pem")).unwrap();
        assert!(!format!("{:?}", gen_a.info).contains(key.lines().nth(1).unwrap()));

        // Still current: nothing to do.
        assert!(
            refresh(&cfg, &tls, &proc_root, Some(&gen_a.info))
                .cert
                .is_none()
        );
        // A restart (nothing in memory) reuses the stored one: same fingerprint.
        let again = refresh(&cfg, &tls, &proc_root, None).cert.unwrap();
        assert_eq!(again.info.fingerprint_sha256, gen_a.info.fingerprint_sha256);

        // The address changes: gen_a new certificate.
        let proc_root = fake_proc(&tmp, "hotspot", "192.168.1.77");
        let gen_b = refresh(&cfg, &tls, &proc_root, Some(&gen_a.info))
            .cert
            .unwrap();
        assert_ne!(gen_b.info.fingerprint_sha256, gen_a.info.fingerprint_sha256);
        assert!(gen_b.info.names.contains(&"192.168.1.77".to_owned()));
        // An extra name: another one.
        let gen_c = refresh(
            &settings(&["hotspot.lan"]),
            &tls,
            &proc_root,
            Some(&gen_b.info),
        )
        .cert
        .unwrap();
        assert!(gen_c.info.names.contains(&"hotspot.lan".to_owned()));
        let _ = std::fs::remove_dir_all(tmp);
    }

    #[test]
    fn regenerated_near_expiry_and_after_tampering() {
        let tmp = temp_dir("expiry");
        let proc_root = fake_proc(&tmp, "hotspot", "10.0.0.1");
        let tls = tmp.join("tls");
        let cfg = settings(&[]);
        let gen_a = refresh(&cfg, &tls, &proc_root, None).cert.unwrap();
        let mut old = gen_a.info.clone();
        old.not_after = now() + DAY;
        let next = next_check(&old);
        assert_eq!(next, Duration::ZERO);
        // In memory it looks old, but the stored one is still good: reused.
        let reused = refresh(&cfg, &tls, &proc_root, Some(&old)).cert.unwrap();
        assert_eq!(
            reused.info.fingerprint_sha256,
            gen_a.info.fingerprint_sha256
        );
        // A stored key that no longer matches: made again.
        std::fs::write(
            tls.join("self-signed/key.pem"),
            rcgen::KeyPair::generate().unwrap().serialize_pem(),
        )
        .unwrap();
        let gen_b = refresh(&cfg, &tls, &proc_root, None).cert.unwrap();
        assert_ne!(gen_b.info.fingerprint_sha256, gen_a.info.fingerprint_sha256);
        let _ = std::fs::remove_dir_all(tmp);
    }

    #[test]
    fn a_read_only_data_dir_is_explained() {
        let d = temp_dir("ro");
        let proc_root = fake_proc(&d, "hotspot", "10.0.0.1");
        // A file where the directory should be.
        let tls = d.join("tls");
        std::fs::write(&tls, "").unwrap();
        let o = refresh(&settings(&[]), &tls, &proc_root, None);
        assert!(o.cert.is_none());
        let e = o.problem.unwrap();
        assert!(e.message.contains("can't be saved"), "{e:?}");
        assert!(e.next_step.contains("/data"));
        assert_eq!(o.next, RECHECK);
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn bad_names_fail_generation_plainly() {
        let names: BTreeSet<String> = ["bücher.lan".to_owned()].into();
        assert!(
            generate(&names)
                .unwrap_err()
                .message
                .contains("can't be created")
        );
    }

    #[test]
    fn dates_convert() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(19_723), (2024, 1, 1));
        assert_eq!(civil_from_days(19_782), (2024, 2, 29));
        assert_eq!(civil_from_days(-1), (1969, 12, 31));
    }
}
