//! Own certificate files: the user's certificate and key (renewed by
//! acme.sh, certbot, lego or a proxy), re-read when either file changes on
//! disk. A new pair is checked before it is served (it must parse, the key
//! must belong to the certificate, and the certificate must not have
//! expired); a bad one leaves the pair already being served in place.

use std::time::{Duration, SystemTime};

use ferrospot_config::model::Https;

use super::cert::PemFile;
use super::{Code, Outcome, Problem, cert};

/// What the files looked like when last read: path, and modification time
/// and size if the file exists.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Stamp {
    cert: (String, Option<(SystemTime, u64)>),
    key: (String, Option<(SystemTime, u64)>),
}

impl Stamp {
    fn of(cert: &str, key: &str) -> Self {
        // `metadata` follows symlinks, so a renewal that only repoints a
        // link (certbot's live/ folder) is noticed too.
        let meta = |p: &str| {
            std::fs::metadata(p)
                .ok()
                .map(|m| (m.modified().unwrap_or(SystemTime::UNIX_EPOCH), m.len()))
        };
        Self {
            cert: (cert.to_owned(), meta(cert)),
            key: (key.to_owned(), meta(key)),
        }
    }
}

/// Remembers the last read so unchanged files aren't parsed again.
#[derive(Debug, Default)]
pub struct Watch {
    last: Option<Stamp>,
    /// The problem with the files as last read, until they change.
    problem: Option<Problem>,
}

impl Watch {
    /// Load the files if they changed since the last call.
    pub fn refresh(&mut self, https: &Https, poll: Duration, now: i64) -> Outcome {
        let (Some(cert_file), Some(key_file)) = (&https.cert_file, &https.key_file) else {
            // The manager only calls this with both files set.
            return Outcome {
                cert: None,
                problem: None,
                next: poll,
            };
        };
        let stamp = Stamp::of(cert_file, key_file);
        if self.last.as_ref() == Some(&stamp) {
            return Outcome {
                cert: None,
                problem: self.problem.clone(),
                next: poll,
            };
        }
        let loaded = cert::read_user_pem(cert_file, PemFile::Certificate)
            .and_then(|c| {
                cert::read_user_pem(key_file, PemFile::Key).and_then(|k| cert::from_pem(&c, &k))
            })
            .and_then(|l| {
                if l.info.not_after < now {
                    Err(expired())
                } else {
                    Ok(l)
                }
            });
        // Remember failures too: the same broken files aren't re-read every
        // poll, but a change (a new mtime or size) is noticed. A renewal
        // that writes the key and certificate one after the other is caught
        // on the next poll after the second write.
        self.last = Some(stamp);
        self.problem = loaded.as_ref().err().cloned();
        Outcome {
            cert: loaded.ok(),
            problem: self.problem.clone(),
            next: poll,
        }
    }
}

fn expired() -> Problem {
    Problem::new(
        Code::FilesExpired,
        "The certificate in the certificate file has expired.",
        "Renew it (or check that your ACME client's renewals reach this file). Until then \
         FerroSpot keeps serving the certificate it already had, if any.",
    )
}
