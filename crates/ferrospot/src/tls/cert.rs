//! Loading certificates and keys, and describing them for the status and
//! the log.

use std::path::Path;
use std::sync::Arc;

use serde::Serialize;
use tokio_rustls::rustls::pki_types::pem::PemObject as _;
use tokio_rustls::rustls::pki_types::{CertificateDer, PrivateKeyDer};
use tokio_rustls::rustls::sign::CertifiedKey;
use x509_parser::extensions::GeneralName;

use super::{Code, Problem};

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
    /// SHA-256 of the public key (`SubjectPublicKeyInfo`, DER), as
    /// colon-separated hex: the pin. It stays the same while the key does,
    /// across renewals and new names, unlike the fingerprint.
    pub spki_sha256: String,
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
            Code::KeyNotPem,
            "The key file doesn't contain a PEM private key.",
            "Choose the key file: its first line says BEGIN PRIVATE KEY (or BEGIN RSA or EC PRIVATE KEY).",
        )
    })?;
    let provider = super::crypto();
    let certified = CertifiedKey::from_der(chain, key, &provider).map_err(|e| {
        if matches!(e, tokio_rustls::rustls::Error::InconsistentKeys(_)) {
            Problem::new(
                Code::KeyMismatch,
                "The private key doesn't belong to the certificate.",
                "Choose the key file that was created together with this certificate.",
            )
        } else {
            Problem::new(
                Code::KeyUnsupported,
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
        Code::CertNotPem,
        "The certificate file doesn't contain a PEM certificate.",
        "Choose the certificate file: its first line says BEGIN CERTIFICATE.",
    )
}

/// Names, validity, fingerprint and issuer of a DER certificate.
pub fn describe(der: &CertificateDer<'_>) -> Result<CertInfo, Problem> {
    let (_, cert) = x509_parser::parse_x509_certificate(der.as_ref()).map_err(|_| {
        Problem::new(
            Code::CertUnreadable,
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
        spki_sha256: fingerprint(cert.public_key().raw),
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

/// Read a PEM file the HTTPS settings name (`cert_file`, `key_file`), by
/// its path inside the container. Symlinks are followed (certbot's `live`
/// folder is made of them), but the target must be a regular file of at
/// most 1 MB (decision 24 point 5). Every failure gives the same message;
/// the reason goes to the log only.
pub fn read_user_pem(path: &str, what: PemFile) -> Result<Vec<u8>, Problem> {
    read_file(Path::new(path)).map_err(|reason| {
        let word = what.word();
        tracing::warn!(file = path, %reason, "the HTTPS {word} file can't be used");
        user_file_problem(what)
    })
}

/// Which of the user's two files.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PemFile {
    Certificate,
    Key,
}

impl PemFile {
    fn word(self) -> &'static str {
        match self {
            Self::Certificate => "certificate",
            Self::Key => "key",
        }
    }
}

/// The one message for every unusable user file.
pub fn user_file_problem(what: PemFile) -> Problem {
    let code = match what {
        PemFile::Certificate => Code::CertFileUnusable,
        PemFile::Key => Code::KeyFileUnusable,
    };
    let what = what.word();
    Problem::new(
        code,
        format!("FerroSpot can't use this {what} file."),
        "Check the path as the container sees it, that the file is mounted into the \
         container and readable by its user (uid 1000), and that it is a PEM file of at \
         most 1 MB. The log says what is wrong.",
    )
}

fn read_file(path: &Path) -> Result<Vec<u8>, String> {
    use std::io::Read as _;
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
    check(&std::fs::metadata(path).map_err(|e| e.kind().to_string())?)?;
    let file = std::fs::File::open(path).map_err(|e| e.kind().to_string())?;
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

#[cfg(test)]
pub(crate) mod tests {
    use std::os::unix::fs::PermissionsExt as _;
    use std::path::PathBuf;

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
        // The pin is the hash of the key's SubjectPublicKeyInfo.
        let key_pair = rcgen::KeyPair::from_pem(&key).unwrap();
        assert_eq!(
            info.spki_sha256,
            fingerprint(&rcgen::PublicKeyData::subject_public_key_info(&key_pair))
        );
        assert_ne!(info.spki_sha256, info.fingerprint_sha256);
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
    fn user_files_must_be_small_regular_readable_files() {
        use std::os::unix::fs::symlink;
        let dir = temp_dir("user");
        std::fs::write(dir.join("cert.pem"), "pem").unwrap();
        std::fs::create_dir_all(dir.join("live")).unwrap();
        // certbot's layout: live/ holds symlinks into archive/.
        symlink(dir.join("cert.pem"), dir.join("live/fullchain.pem")).unwrap();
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

        let read =
            |name: &str| read_user_pem(dir.join(name).to_str().unwrap(), PemFile::Certificate);
        assert_eq!(read("cert.pem").unwrap(), b"pem");
        assert_eq!(read("live/fullchain.pem").unwrap(), b"pem");
        let generic = user_file_problem(PemFile::Certificate);
        assert_eq!(generic.code, Code::CertFileUnusable);
        let key = read_user_pem(dir.join("missing.pem").to_str().unwrap(), PemFile::Key);
        let key = key.unwrap_err();
        assert_eq!(key.code, Code::KeyFileUnusable);
        assert!(key.message.contains("key file"), "{key:?}");
        for bad in ["live", "fifo.pem", "big.pem", "missing.pem"] {
            assert_eq!(read(bad).unwrap_err(), generic, "{bad}");
        }
        // An unreadable file fails the same way as a missing one (root, as in
        // CI's container, reads it anyway).
        let as_root = std::fs::read(&unreadable).is_ok();
        let r = read("unreadable.pem");
        assert_eq!(r.as_ref().err(), (!as_root).then_some(&generic), "{r:?}");
        let _ = std::fs::remove_dir_all(dir);
    }
}
