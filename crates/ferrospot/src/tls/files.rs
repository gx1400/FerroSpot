//! `files` mode: the user's own certificate and key, re-read when either
//! file changes on disk.

use std::path::Path;
use std::time::{Duration, SystemTime};

use ferrospot_config::model::Https;

use super::{Outcome, Problem, cert};

/// What the files looked like when last read.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Stamp {
    cert: (String, Option<(SystemTime, u64)>),
    key: (String, Option<(SystemTime, u64)>),
}

impl Stamp {
    fn of(dir: &Path, cert: &str, key: &str) -> Self {
        let meta = |p: &str| {
            let name = ferrospot_config::user_tls_name(p)?;
            std::fs::metadata(dir.join(name))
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
    /// Load the files if they changed since the last call. A problem leaves
    /// the certificate already being served in place.
    pub fn refresh(&mut self, https: &Https, poll: Duration, dir: &Path) -> Outcome {
        let (Some(cert_file), Some(key_file)) = (&https.cert_file, &https.key_file) else {
            // Validation requires both in files mode.
            return Outcome {
                cert: None,
                problem: None,
                next: poll,
                next_renewal: None,
            };
        };
        let stamp = Stamp::of(dir, cert_file, key_file);
        if self.last.as_ref() == Some(&stamp) {
            return Outcome {
                cert: None,
                problem: self.problem.clone(),
                next: poll,
                next_renewal: None,
            };
        }
        let loaded = cert::read_user_pem(dir, cert_file, "certificate").and_then(|c| {
            cert::read_user_pem(dir, key_file, "key").and_then(|k| cert::from_pem(&c, &k))
        });
        // Remember failures too: the same broken files aren't re-read every
        // poll, but fixing them (a new mtime or size) is noticed.
        self.last = Some(stamp);
        self.problem = loaded.as_ref().err().cloned();
        Outcome {
            cert: loaded.ok(),
            problem: self.problem.clone(),
            next: poll,
            next_renewal: None,
        }
    }
}
