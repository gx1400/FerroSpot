//! Loading certificates and keys, describing them for the UI, and writing
//! private files under `/data/tls`.

use std::io::Write as _;
use std::os::unix::fs::{DirBuilderExt as _, OpenOptionsExt as _, PermissionsExt as _};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;
use tokio_rustls::rustls::pki_types::pem::PemObject as _;
use tokio_rustls::rustls::pki_types::{CertificateDer, PrivateKeyDer};
use tokio_rustls::rustls::sign::CertifiedKey;
use x509_parser::extensions::GeneralName;

use super::Problem;

/// Far above any real certificate chain or key.
const MAX_PEM_BYTES: u64 = 1024 * 1024;

/// A certificate ready to serve, and what the UI shows about it.
#[derive(Debug, Clone)]
pub struct Loaded {
    pub key: Arc<CertifiedKey>,
    pub info: CertInfo,
}

/// What the UI and the log show about a certificate. No secrets.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CertInfo {
    /// DNS names and IP addresses the certificate is valid for.
    pub names: Vec<String>,
    /// Validity, in seconds since 1970 (UTC).
    pub not_before: i64,
    pub not_after: i64,
    /// SHA-256 of the certificate (DER), as colon-separated hex.
    pub fingerprint_sha256: String,
    pub issuer: String,
    /// The certificate signs itself (no CA behind it).
    pub self_signed: bool,
}

/// Parse a PEM certificate chain and private key into something to serve.
pub fn from_pem(cert_pem: &[u8], key_pem: &[u8]) -> Result<Loaded, Problem> {
    let chain: Vec<CertificateDer<'static>> = CertificateDer::pem_slice_iter(cert_pem)
        .collect::<Result<_, _>>()
        .map_err(|_| no_certificate())?;
    let Some(leaf) = chain.first() else {
        return Err(no_certificate());
    };
    let info = describe(leaf)?;
    let key = PrivateKeyDer::from_pem_slice(key_pem).map_err(|_| {
        Problem::new(
            "The key file doesn't contain a PEM private key.",
            "Choose the key file: its first line says BEGIN PRIVATE KEY (or BEGIN RSA or EC PRIVATE KEY).",
        )
    })?;
    let provider = super::crypto();
    let certified = CertifiedKey::from_der(chain, key, &provider).map_err(|e| {
        if matches!(e, tokio_rustls::rustls::Error::InconsistentKeys(_)) {
            Problem::new(
                "The private key doesn't belong to the certificate.",
                "Choose the key file that was created together with this certificate.",
            )
        } else {
            Problem::new(
                "The private key type isn't supported.",
                "Use an RSA (2048 bits or more), ECDSA P-256/P-384 or Ed25519 key.",
            )
        }
    })?;
    Ok(Loaded {
        key: Arc::new(certified),
        info,
    })
}

fn no_certificate() -> Problem {
    Problem::new(
        "The certificate file doesn't contain a PEM certificate.",
        "Choose the certificate file: its first line says BEGIN CERTIFICATE.",
    )
}

/// Names, validity, fingerprint and issuer of a DER certificate.
pub fn describe(der: &CertificateDer<'_>) -> Result<CertInfo, Problem> {
    let (_, cert) = x509_parser::parse_x509_certificate(der.as_ref()).map_err(|_| {
        Problem::new(
            "The certificate can't be read.",
            "Check that the file holds a valid X.509 certificate in PEM format.",
        )
    })?;
    let mut names = Vec::new();
    if let Ok(Some(san)) = cert.subject_alternative_name() {
        for name in &san.value.general_names {
            match name {
                GeneralName::DNSName(n) => names.push((*n).to_owned()),
                GeneralName::IPAddress(b) => {
                    names.extend(ip_from_bytes(b).map(|ip| ip.to_string()));
                }
                _ => {}
            }
        }
    }
    let validity = cert.validity();
    Ok(CertInfo {
        names,
        not_before: validity.not_before.timestamp(),
        not_after: validity.not_after.timestamp(),
        fingerprint_sha256: fingerprint(der.as_ref()),
        issuer: cert.issuer().to_string(),
        self_signed: cert.issuer().as_raw() == cert.subject().as_raw(),
    })
}

fn ip_from_bytes(b: &[u8]) -> Option<std::net::IpAddr> {
    match b.len() {
        4 => <[u8; 4]>::try_from(b).ok().map(std::net::IpAddr::from),
        16 => <[u8; 16]>::try_from(b).ok().map(std::net::IpAddr::from),
        _ => None,
    }
}

/// SHA-256 as `AB:CD:...`, the form browsers show.
pub fn fingerprint(der: &[u8]) -> String {
    let digest = ::ring::digest::digest(&::ring::digest::SHA256, der);
    digest
        .as_ref()
        .iter()
        .map(|b| format!("{b:02X}"))
        .collect::<Vec<_>>()
        .join(":")
}

/// Read a PEM file the user named in the HTTPS settings (`cert_file`,
/// `key_file`, `acme.ca_file`), only from inside `dir` (`/config/tls`).
///
/// The settings API has no login yet (#10), so the name is untrusted: it
/// must resolve (symlinks included) to a regular file of at most 1 MB inside
/// `dir`. Every failure gives the same message, so the status can't tell
/// anyone whether some path exists; the reason goes to the log only.
pub fn read_user_pem(dir: &Path, configured: &str, what: &str) -> Result<Vec<u8>, Problem> {
    read_inside(dir, configured).map_err(|reason| {
        tracing::warn!(file = configured, %reason, "the HTTPS {what} file can't be used");
        user_file_problem(what)
    })
}

/// The one message for every unusable user file.
pub fn user_file_problem(what: &str) -> Problem {
    Problem::new(
        format!("FerroSpot can't use this {what} file."),
        format!(
            "Put it in {dir} (./config/tls on the host) as a PEM file of at most 1 MB that \
             the container's user (uid 1000) can read, and give its name in the HTTPS \
             settings. The log says what is wrong.",
            dir = ferrospot_config::USER_TLS_DIR
        ),
    )
}

fn read_inside(dir: &Path, configured: &str) -> Result<Vec<u8>, String> {
    use std::io::Read as _;
    let name = ferrospot_config::user_tls_name(configured)
        .ok_or_else(|| format!("not a file name inside {}", dir.display()))?;
    let base = dir
        .canonicalize()
        .map_err(|e| format!("folder {}: {}", dir.display(), e.kind()))?;
    let full = base
        .join(name)
        .canonicalize()
        .map_err(|e| e.kind().to_string())?;
    if !full.starts_with(&base) {
        return Err(format!("resolves outside {}", dir.display()));
    }
    let check = |meta: &std::fs::Metadata| {
        if !meta.is_file() {
            Err("not a regular file".to_owned())
        } else if meta.len() > MAX_PEM_BYTES {
            Err("larger than 1 MB".to_owned())
        } else {
            Ok(())
        }
    };
    // Checked before opening, so a FIFO or device is never opened.
    check(&std::fs::metadata(&full).map_err(|e| e.kind().to_string())?)?;
    let file = std::fs::File::open(&full).map_err(|e| e.kind().to_string())?;
    check(&file.metadata().map_err(|e| e.kind().to_string())?)?;
    let mut bytes = Vec::new();
    file.take(MAX_PEM_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.kind().to_string())?; // coverage: ignore needs the disk to fail mid-read
    if bytes.len() as u64 > MAX_PEM_BYTES {
        return Err("larger than 1 MB".to_owned()); // coverage: ignore only if the file grows between the checks and the read
    }
    Ok(bytes)
}

/// Read a PEM file FerroSpot itself chose (the system CA bundle), with
/// plain-language errors.
pub fn read_pem(path: &Path, what: &str) -> Result<Vec<u8>, Problem> {
    let shown = path.display();
    let meta = std::fs::metadata(path).map_err(|e| read_problem(what, path, &e))?;
    if !meta.is_file() {
        return Err(Problem::new(
            format!("The {what} path {shown} is not a file."),
            "Check the path in the HTTPS settings.",
        ));
    }
    if meta.len() > MAX_PEM_BYTES {
        return Err(Problem::new(
            format!("The {what} file {shown} is larger than 1 MB."),
            "Check that you chose a PEM file, not an archive or another file.",
        ));
    }
    std::fs::read(path).map_err(|e| read_problem(what, path, &e))
}

fn read_problem(what: &str, path: &Path, e: &std::io::Error) -> Problem {
    let shown = path.display();
    match e.kind() {
        std::io::ErrorKind::NotFound => Problem::new(
            format!("The {what} file {shown} doesn't exist."),
            "Check the path in the HTTPS settings. The file must be in a folder the container \
             can see, for example ./config on the host, which is /config inside.",
        ),
        std::io::ErrorKind::PermissionDenied => Problem::new(
            format!("FerroSpot isn't allowed to read the {what} file {shown}."),
            "Make the file readable by the container's user (uid 1000), for example with \
             chown 1000 on the host.",
        ),
        _ => Problem::new(
            format!("The {what} file {shown} can't be read ({}).", e.kind()),
            "Check the file and the path in the HTTPS settings.",
        ),
    }
}

/// Create `dir` (and parents) with mode 0700, and tighten it if it exists.
pub fn private_dir(dir: &Path) -> std::io::Result<()> {
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)?;
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
}

/// Write a file atomically with mode 0600: a new temporary file in the same
/// directory (`O_EXCL`), fsync, rename.
pub fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let dir = path
        .parent()
        .ok_or_else(|| std::io::Error::other("path has no parent"))?;
    private_dir(dir)?;
    let tmp = temp_name(path);
    let result = (|| {
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        std::fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

fn temp_name(path: &Path) -> PathBuf {
    static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(format!(".tmp-{}-{n}", std::process::id()));
    path.with_file_name(name)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A CA-less certificate and its key, as PEM.
    pub(crate) fn self_signed_pem(names: &[&str]) -> (String, String) {
        let names: Vec<String> = names.iter().map(|n| (*n).to_owned()).collect();
        let c = rcgen::generate_simple_self_signed(names).unwrap();
        (c.cert.pem(), c.signing_key.serialize_pem())
    }

    pub(crate) fn temp_dir(tag: &str) -> PathBuf {
        static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let d = std::env::temp_dir().join(format!("fsp-tls-{tag}-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    pub(crate) fn mode(path: &Path) -> u32 {
        std::fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[test]
    fn loads_and_describes_a_pair() {
        let (cert, key) = self_signed_pem(&["hotspot.lan", "192.168.1.5", "fd00::1"]);
        let loaded = from_pem(cert.as_bytes(), key.as_bytes()).unwrap();
        let info = &loaded.info;
        assert_eq!(info.names, ["hotspot.lan", "192.168.1.5", "fd00::1"]);
        assert!(info.not_after > info.not_before);
        assert!(info.self_signed);
        assert_eq!(info.fingerprint_sha256.len(), 32 * 3 - 1);
        let der = CertificateDer::from_pem_slice(cert.as_bytes()).unwrap();
        assert_eq!(info.fingerprint_sha256, fingerprint(der.as_ref()));
    }

    #[test]
    fn explains_bad_pairs() {
        let (cert, key) = self_signed_pem(&["a.lan"]);
        let (_, other_key) = self_signed_pem(&["b.lan"]);
        let msg = |r: Result<Loaded, Problem>| r.unwrap_err().message;
        assert!(msg(from_pem(b"", key.as_bytes())).contains("PEM certificate"));
        assert!(msg(from_pem(key.as_bytes(), key.as_bytes())).contains("PEM certificate"));
        assert!(msg(from_pem(cert.as_bytes(), cert.as_bytes())).contains("PEM private key"));
        assert!(msg(from_pem(cert.as_bytes(), other_key.as_bytes())).contains("doesn't belong"));
        let garbage = "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n";
        assert!(msg(from_pem(garbage.as_bytes(), key.as_bytes())).contains("can't be read"));
        let bad_b64 = "-----BEGIN CERTIFICATE-----\n!!!\n-----END CERTIFICATE-----\n";
        assert!(msg(from_pem(bad_b64.as_bytes(), key.as_bytes())).contains("PEM certificate"));
        let junk_key = format!(
            "-----BEGIN {0}-----\nAAAA\n-----END {0}-----\n",
            "PRIVATE KEY"
        );
        assert!(msg(from_pem(cert.as_bytes(), junk_key.as_bytes())).contains("isn't supported"));
    }

    #[test]
    fn other_or_no_alt_names_are_skipped() {
        let key = rcgen::KeyPair::generate().unwrap();
        let mut params = rcgen::CertificateParams::new(vec!["a.lan".to_owned()]).unwrap();
        params.subject_alt_names.push(rcgen::SanType::Rfc822Name(
            "op@example.org".try_into().unwrap(),
        ));
        let with_email = params.self_signed(&key).unwrap();
        let info = describe(with_email.der()).unwrap();
        assert_eq!(info.names, ["a.lan"]);
        let bare = rcgen::CertificateParams::new(Vec::<String>::new())
            .unwrap()
            .self_signed(&key)
            .unwrap();
        assert_eq!(describe(bare.der()).unwrap().names, Vec::<String>::new());
    }

    #[test]
    fn ip_bytes_of_other_lengths_are_skipped() {
        assert_eq!(ip_from_bytes(&[1, 2, 3]), None);
        assert_eq!(
            ip_from_bytes(&[10, 0, 0, 1]),
            Some(std::net::IpAddr::from([10, 0, 0, 1]))
        );
    }

    #[test]
    fn read_pem_explains_failures() {
        let d = temp_dir("read");
        let p = d.join("missing.pem");
        assert!(
            read_pem(&p, "certificate")
                .unwrap_err()
                .message
                .contains("doesn't exist")
        );
        assert!(
            read_pem(&d, "key")
                .unwrap_err()
                .message
                .contains("is not a file")
        );
        let big = d.join("big.pem");
        std::fs::write(&big, vec![b'a'; 1024 * 1024 + 1]).unwrap();
        assert!(
            read_pem(&big, "key")
                .unwrap_err()
                .message
                .contains("larger than 1 MB")
        );
        let ok = d.join("ok.pem");
        std::fs::write(&ok, "x").unwrap();
        assert_eq!(read_pem(&ok, "key").unwrap(), b"x");
        let denied = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        assert!(
            read_problem("key", &ok, &denied)
                .message
                .contains("isn't allowed")
        );
        let other = std::io::Error::from(std::io::ErrorKind::InvalidData);
        assert!(
            read_problem("key", &ok, &other)
                .message
                .contains("can't be read")
        );
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn user_files_are_read_only_from_their_folder() {
        use std::os::unix::fs::symlink;
        let root = temp_dir("user");
        let dir = root.join("tls");
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("cert.pem"), "pem").unwrap();
        std::fs::write(dir.join("sub/c.pem"), "sub").unwrap();
        std::fs::write(root.join("secret.toml"), "password = 1").unwrap();
        symlink(dir.join("cert.pem"), dir.join("inside-link.pem")).unwrap();
        symlink(root.join("secret.toml"), dir.join("escape.pem")).unwrap();
        symlink("/etc/hosts", dir.join("abs-escape.pem")).unwrap();
        std::fs::write(dir.join("big.pem"), vec![b'a'; 1024 * 1024 + 1]).unwrap();
        let fifo = dir.join("fifo.pem");
        assert!(
            std::process::Command::new("mkfifo")
                .arg(&fifo)
                .status()
                .unwrap()
                .success()
        );
        let unreadable = dir.join("unreadable.pem");
        std::fs::write(&unreadable, "pem").unwrap();
        std::fs::set_permissions(&unreadable, std::fs::Permissions::from_mode(0o000)).unwrap();

        let read = |name: &str| read_user_pem(&dir, name, "certificate");
        assert_eq!(read("cert.pem").unwrap(), b"pem");
        assert_eq!(read("/config/tls/sub/c.pem").unwrap(), b"sub");
        assert_eq!(read("inside-link.pem").unwrap(), b"pem");
        let generic = user_file_problem("certificate");
        for bad in [
            "../secret.toml",
            "sub/../../secret.toml",
            "/etc/hosts",
            "/config/tls/../secret.toml",
            "escape.pem",
            "abs-escape.pem",
            "sub",
            "fifo.pem",
            "big.pem",
            "missing.pem",
        ] {
            assert_eq!(read(bad).unwrap_err(), generic, "{bad}");
        }
        // An unreadable file fails the same way as a missing one (root, as in
        // CI's container, reads it anyway).
        let as_root = std::fs::read(&unreadable).is_ok();
        let r = read("unreadable.pem");
        assert_eq!(r.as_ref().err(), (!as_root).then_some(&generic), "{r:?}");
        // A missing folder too.
        assert_eq!(
            read_user_pem(&root.join("nope"), "cert.pem", "certificate").unwrap_err(),
            generic
        );
        assert!(generic.next_step.contains("/config/tls"));
        assert!(!generic.message.contains("cert.pem"));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn private_files_are_0600_in_a_0700_dir() {
        let d = temp_dir("write");
        let dir = d.join("tls");
        std::fs::create_dir(&dir).unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        let p = dir.join("key.pem");
        write_private(&p, b"one").unwrap();
        write_private(&p, b"two").unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"two");
        assert_eq!(mode(&p), 0o600);
        assert_eq!(mode(&dir), 0o700);
        assert_eq!(
            std::fs::read_dir(&dir).unwrap().count(),
            1,
            "no temp files left"
        );
        // A failed write leaves no temp file behind.
        let blocked = dir.join("sub");
        std::fs::create_dir(&blocked).unwrap();
        assert!(write_private(&blocked, b"x").is_err());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2);
        assert!(write_private(Path::new("/"), b"x").is_err());
        let _ = std::fs::remove_dir_all(d);
    }
}
