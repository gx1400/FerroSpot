//! API keys for machines (#183, decision 33, `docs/auth.md`).
//!
//! A key is `fsp_<keyid>_<secret>`: the key id is public, the secret is 32
//! random bytes and is handed out once, by [`Keys::create`]. The file under
//! `/data` holds only `HMAC-SHA256(pepper, secret)`; the pepper is a second
//! file beside it. A key is refused without its pepper, after its expiry,
//! from an address outside its ranges, and once its creator is gone; what it
//! may do is its scopes less whatever its creator may no longer do.
#![cfg_attr(
    not(test),
    expect(dead_code, reason = "the bearer check (#183 part A2) uses it")
)]

use std::net::IpAddr;
use std::os::unix::fs::DirBuilderExt as _;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use ferrospot_config::cidr::Cidr;
use ring::hmac;
use serde::{Deserialize, Serialize};

use super::scope::ScopeSet;
use super::{AuthError, Identity, IdentitySource, constant_time_eq, hex, lock, random_bytes};

/// Every key starts with this, so secret scanners can find a leaked one.
pub const PREFIX: &str = "fsp_";
/// Days a key lasts unless its creator chooses otherwise.
pub const DEFAULT_EXPIRY_DAYS: u32 = 90;
/// The longest expiry that can be chosen, short of "never".
pub const MAX_EXPIRY_DAYS: u32 = 3650;
/// Most keys kept at once (NFR-1: the file is read and written whole).
pub const MAX_KEYS: usize = 64;
/// Longest key name, in characters.
pub const MAX_NAME_CHARS: usize = 64;
/// Most source ranges on one key.
pub const MAX_RANGES: usize = 16;
/// A key's last use reaches the file at most this often, in seconds (#93:
/// few SD-card writes); in memory it is always current.
const LAST_USED_SAVE_EVERY: u64 = 3600;
const VERSION: u32 = 1;
const DAY: u64 = 24 * 3600;
/// Compared with for an unknown key id; no HMAC is all zeros.
const NO_HASH: &str = "0000000000000000000000000000000000000000000000000000000000000000";

/// What the API and the UI may show of a key: everything but its hash.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeyInfo {
    /// The public key id, 8 hex digits.
    pub id: String,
    pub name: String,
    /// User name of the account that made it.
    pub creator: String,
    /// Unix seconds, like the other times here.
    pub created_at: u64,
    /// `None`: never expires, the creator's explicit choice.
    pub expires_at: Option<u64>,
    pub scopes: ScopeSet,
    /// Source ranges the key works from; empty means any address.
    #[serde(default)]
    pub ranges: Vec<String>,
    #[serde(default)]
    pub last_used_at: Option<u64>,
    #[serde(default)]
    pub last_used_from: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Record {
    #[serde(flatten)]
    info: KeyInfo,
    /// `HMAC-SHA256(pepper, secret)` in hex.
    hash: String,
    /// The last use that reached the file.
    #[serde(skip)]
    last_use_saved: u64,
}

#[derive(Serialize, Deserialize)]
struct KeysFile {
    version: u32,
    keys: Vec<Record>,
}

/// How long a new key lasts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Expiry {
    Days(u32),
    Never,
}

/// What the creator asks for.
#[derive(Debug, Clone)]
pub struct NewKey {
    pub name: String,
    pub scopes: ScopeSet,
    pub expiry: Expiry,
    pub ranges: Vec<String>,
}

/// A key that passed [`Keys::verify`], and what it may do now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Grant {
    pub id: String,
    pub name: String,
    pub creator: String,
    pub scopes: ScopeSet,
}

/// Why a key was refused. For the log and the audit record; the caller
/// answers every one of them the same way.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refused {
    /// Not `fsp_<keyid>_<secret>`.
    Malformed,
    /// No such key, or the wrong secret.
    Unknown,
    Expired,
    /// From an address outside the key's ranges.
    Address,
    /// Its creator is gone, or may do nothing the key was given.
    Creator,
    /// The pepper file is missing or unreadable: no key can be checked.
    Unavailable,
}

struct State {
    records: Vec<Record>,
    pepper: Option<hmac::Key>,
}

/// The keys of this node.
pub struct Keys {
    path: PathBuf,
    state: Mutex<State>,
}

impl std::fmt::Debug for Keys {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // No hashes and no pepper in a debug line.
        f.debug_struct("Keys")
            .field("path", &self.path)
            .finish_non_exhaustive()
    }
}

fn store<E: std::fmt::Display>(what: &str, path: &Path, e: E) -> AuthError {
    AuthError::Store(format!("{what} {}: {e}", path.display()))
}

/// Unpadded URL-safe base64 (RFC 4648 §5).
fn base64url(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().fold(0u32, |n, b| n << 8 | u32::from(*b)) << (8 * (3 - chunk.len()));
        for i in 0..=chunk.len() {
            out.push(char::from(ALPHABET[(n >> (18 - 6 * i) & 63) as usize]));
        }
    }
    out
}

/// The key id and secret of a well-formed key.
fn parse(key: &str) -> Option<(&str, &str)> {
    let (id, secret) = key.strip_prefix(PREFIX)?.split_once('_')?;
    let id_ok = id.len() == 8 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    let secret_ok = secret.len() == 43
        && (secret.bytes()).all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'));
    (id_ok && secret_ok).then_some((id, secret))
}

fn hash(pepper: &hmac::Key, secret: &str) -> String {
    hex(hmac::sign(pepper, secret.as_bytes()).as_ref())
}

impl Keys {
    /// Load the key file and the pepper beside it (`<name>.pepper`).
    /// Neither existing means no keys yet. A key file that can't be parsed
    /// is moved aside (`<name>.invalid`) and its keys are gone, which fails
    /// closed. A pepper that is missing or malformed while keys exist is not
    /// replaced: every key is refused until it is back ([`Keys::available`]).
    pub fn open(path: &Path) -> Result<Self, AuthError> {
        let records = match std::fs::read_to_string(path) {
            Ok(text) => match serde_json::from_str::<KeysFile>(&text) {
                Ok(file) if file.version == VERSION => file.keys,
                _ => {
                    let aside = path.with_extension("json.invalid");
                    let message = format!(
                        "API key file {} unreadable; moved to {}, every key is gone",
                        path.display(),
                        aside.display()
                    );
                    tracing::error!("{message}");
                    std::fs::rename(path, &aside).map_err(|e| store("moving", path, e))?;
                    Vec::new()
                }
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(e) => return Err(store("reading", path, e)),
        };
        let pepper_path = path.with_extension("pepper");
        let pepper = std::fs::read_to_string(&pepper_path)
            .ok()
            .map(|text| text.trim().to_owned())
            .filter(|p| p.len() == 64 && p.bytes().all(|b| b.is_ascii_hexdigit()))
            .map(|p| hmac::Key::new(hmac::HMAC_SHA256, p.as_bytes()));
        if pepper.is_none() && !records.is_empty() {
            let message = format!(
                "API key pepper {} missing or unreadable: every API key is refused",
                pepper_path.display()
            );
            tracing::error!("{message}");
        }
        Ok(Self {
            path: path.to_owned(),
            state: Mutex::new(State { records, pepper }),
        })
    }

    /// Whether keys can be checked: `false` while keys exist without their
    /// pepper.
    pub fn available(&self) -> bool {
        let state = lock(&self.state);
        state.pepper.is_some() || state.records.is_empty()
    }

    /// Every key, newest first, expired ones included.
    pub fn list(&self) -> Vec<KeyInfo> {
        let mut keys: Vec<_> = (lock(&self.state).records.iter())
            .map(|r| r.info.clone())
            .collect();
        keys.sort_by_key(|k| std::cmp::Reverse(k.created_at));
        keys
    }

    fn save(&self, records: &[Record]) -> Result<(), AuthError> {
        let dir = self.path.parent().unwrap_or_else(|| Path::new("."));
        (std::fs::DirBuilder::new().recursive(true).mode(0o700))
            .create(dir)
            .map_err(|e| store("creating", dir, e))?;
        let file = KeysFile {
            version: VERSION,
            keys: records.to_vec(),
        };
        let mut text =
            serde_json::to_string_pretty(&file).map_err(|e| AuthError::Store(e.to_string()))?; // coverage: ignore serialising plain strings can't fail
        text.push('\n');
        crate::apply::write_private(&self.path, text.as_bytes())
            .map_err(|e| AuthError::Store(e.to_string()))
    }

    /// Make a key for `creator`. Returns the whole key, which is shown once
    /// and never stored or logged, and what was recorded.
    pub fn create(
        &self,
        new: &NewKey,
        creator: &Identity,
        now: u64,
    ) -> Result<(String, KeyInfo), AuthError> {
        self.create_for(new, &creator.username, creator.role.scopes(), now)
    }

    fn create_for(
        &self,
        new: &NewKey,
        creator: &str,
        rights: ScopeSet,
        now: u64,
    ) -> Result<(String, KeyInfo), AuthError> {
        let name = new.name.trim();
        let chars = name.chars().count();
        if chars == 0 || chars > MAX_NAME_CHARS || name.chars().any(char::is_control) {
            return Err(AuthError::Invalid(
                "The key name must be 1 to 64 characters, without control characters.",
            ));
        }
        if new.scopes.is_empty() {
            return Err(AuthError::Invalid("Choose at least one scope."));
        }
        if !new.scopes.is_subset(rights) {
            return Err(AuthError::Invalid(
                "A key can't do more than the account that makes it.",
            ));
        }
        let expires_at = match new.expiry {
            Expiry::Never => None,
            Expiry::Days(days @ 1..=MAX_EXPIRY_DAYS) => Some(now + u64::from(days) * DAY),
            Expiry::Days(_) => {
                return Err(AuthError::Invalid(
                    "The expiry must be 1 to 3650 days, or never.",
                ));
            }
        };
        let ranges: Vec<String> = new.ranges.iter().map(|r| r.trim().to_owned()).collect();
        if ranges.len() > MAX_RANGES || ranges.iter().any(|r| Cidr::parse(r).is_err()) {
            return Err(AuthError::Invalid(
                "Allowed addresses: at most 16, each an address or a range such as 192.168.1.0/24.",
            ));
        }

        let mut state = lock(&self.state);
        let same_name = |r: &Record| {
            r.info.creator == creator && r.info.name.to_lowercase() == name.to_lowercase()
        };
        if state.records.iter().any(same_name) {
            return Err(AuthError::Invalid("You already have a key with this name."));
        }
        if state.records.len() >= MAX_KEYS {
            return Err(AuthError::Invalid(
                "There are 64 keys already. Revoke one first.",
            ));
        }
        if state.pepper.is_none() {
            // A new pepper would orphan every existing key for good.
            if !state.records.is_empty() {
                return Err(AuthError::Store(
                    "the API key pepper is missing or unreadable".into(),
                ));
            }
            let pepper = hex(&random_bytes::<32>()?);
            let path = self.path.with_extension("pepper");
            // The directory first: `save` hasn't run yet.
            self.save(&[])?;
            crate::apply::write_private(&path, format!("{pepper}\n").as_bytes())
                .map_err(|e| AuthError::Store(e.to_string()))?;
            state.pepper = Some(hmac::Key::new(hmac::HMAC_SHA256, pepper.as_bytes()));
        }
        let Some(pepper) = &state.pepper else {
            return Err(AuthError::Store("no pepper".into())); // coverage: ignore set just above
        };
        let mut id = hex(&random_bytes::<4>()?);
        while state.records.iter().any(|r| r.info.id == id) {
            id = hex(&random_bytes::<4>()?); // coverage: ignore needs two equal 32-bit draws
        }
        let secret = base64url(&random_bytes::<32>()?);
        let info = KeyInfo {
            id,
            name: name.to_owned(),
            creator: creator.to_owned(),
            created_at: now,
            expires_at,
            scopes: new.scopes,
            ranges,
            last_used_at: None,
            last_used_from: None,
        };
        let mut next = state.records.clone();
        next.push(Record {
            info: info.clone(),
            hash: hash(pepper, &secret),
            last_use_saved: 0,
        });
        self.save(&next)?;
        state.records = next;
        tracing::info!(key_id = %info.id, name = %info.name, creator, "API key created");
        Ok((format!("{PREFIX}{}_{secret}", info.id), info))
    }

    /// Remove a key, at once: it is refused from this call on, even if the
    /// file can't be written (the error then says so, since the key would be
    /// back after a restart). `Ok(false)`: no such key.
    pub fn revoke(&self, id: &str) -> Result<bool, AuthError> {
        let mut state = lock(&self.state);
        let before = state.records.len();
        state.records.retain(|r| r.info.id != id);
        if state.records.len() == before {
            return Ok(false);
        }
        tracing::info!(key_id = id, "API key revoked");
        self.save(&state.records).map(|()| true)
    }

    /// Check a key presented from `from` at `now`.
    pub fn verify(
        &self,
        key: &str,
        from: Option<IpAddr>,
        now: u64,
        accounts: &dyn IdentitySource,
    ) -> Result<Grant, Refused> {
        self.verify_for(key, from, now, |user| {
            accounts.role_of(user).map(super::Role::scopes)
        })
    }

    /// [`Keys::verify`], with what each creator may do now from `rights`.
    /// Expiry, address and creator are looked at only after the secret
    /// matched, so a caller without it learns nothing about a key.
    fn verify_for(
        &self,
        key: &str,
        from: Option<IpAddr>,
        now: u64,
        rights: impl Fn(&str) -> Option<ScopeSet>,
    ) -> Result<Grant, Refused> {
        let (id, secret) = parse(key).ok_or(Refused::Malformed)?;
        let mut state = lock(&self.state);
        let State { records, pepper } = &mut *state;
        let pepper = pepper.as_ref().ok_or(Refused::Unavailable)?;
        let presented = hash(pepper, secret);
        let found = records.iter_mut().find(|r| r.info.id == id);
        // An unknown key id costs the same comparison as a wrong secret.
        let stored = found.as_ref().map_or(NO_HASH, |r| r.hash.as_str());
        let matches = constant_time_eq(presented.as_bytes(), stored.as_bytes());
        let Some(record) = found.filter(|_| matches) else {
            return Err(Refused::Unknown);
        };
        let info = &mut record.info;
        if info.expires_at.is_some_and(|at| now >= at) {
            return Err(Refused::Expired);
        }
        let in_range =
            |ip| (info.ranges.iter()).any(|r| Cidr::parse(r).is_ok_and(|c| c.contains(ip)));
        if !info.ranges.is_empty() && !from.is_some_and(in_range) {
            return Err(Refused::Address);
        }
        let scopes = rights(&info.creator).map_or(ScopeSet::EMPTY, |r| r.intersection(info.scopes));
        if scopes.is_empty() {
            return Err(Refused::Creator);
        }
        info.last_used_at = Some(now);
        info.last_used_from = from.map(|ip| ip.to_string());
        let grant = Grant {
            id: info.id.clone(),
            name: info.name.clone(),
            creator: info.creator.clone(),
            scopes,
        };
        if now.saturating_sub(record.last_use_saved) >= LAST_USED_SAVE_EVERY {
            record.last_use_saved = now;
            if let Err(e) = self.save(records) {
                tracing::warn!("API key last use not saved: {e}");
            }
        }
        Ok(grant)
    }
}

#[cfg(test)]
mod tests;
