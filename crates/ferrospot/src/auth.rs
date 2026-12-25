//! Local admin login (#10, decision 33, `docs/auth.md`): accounts, the
//! one-time setup code, sessions, CSRF tokens and login rate limiting.
//!
//! Who a person is comes from an [`IdentitySource`]. Today that is
//! [`LocalAccounts`] (Argon2id hashes in a file under `/data`); OIDC sign-in
//! (decision 35, #204) plugs in as another source and ends in the same
//! [`Sessions`]. The setup code ([`OneTimeCode`]) is generic over its
//! [`CodePurpose`], so the break-glass recovery code reuses it.
//!
//! Who may call which route is one table, [`policy::ROUTES`] (decision 53):
//! sign-in pages and the health check are open, the read-only dashboard is
//! open while `[auth] anonymous_view` is on, and everything else needs a
//! session.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;

mod code;
pub mod http;
pub mod keys;
mod limit;
pub mod policy;
pub mod scope;
mod session;
pub mod settings;
mod store;
pub mod viewer;

pub use code::{CodePurpose, OneTimeCode};
pub use limit::Limiter;
pub use session::{Session, Sessions};
pub use store::{LocalAccounts, PasswordParams};

/// How long a setup (or recovery) code stays valid.
pub const CODE_TTL: Duration = Duration::from_mins(30);
/// Wrong codes before a code is replaced by a new one.
pub const CODE_MAX_FAILURES: u32 = 5;
/// Sessions end after this long without a request.
pub const SESSION_IDLE: Duration = Duration::from_hours(12);
/// Sessions end this long after login, whatever happens.
pub const SESSION_MAX: Duration = Duration::from_hours(30 * 24);
/// Most sessions kept at once; the least recently used goes first.
pub const MAX_SESSIONS: usize = 64;
/// Failed logins (or codes) per source address within [`FAIL_WINDOW`].
pub const MAX_FAILS_PER_ADDRESS: usize = 10;
/// Failed logins per account within [`FAIL_WINDOW`], from all addresses.
pub const MAX_FAILS_PER_ACCOUNT: usize = 20;
/// Window of the login rate limits.
pub const FAIL_WINDOW: Duration = Duration::from_mins(15);
/// Most sign-ins (and setups) hashing or waiting to hash at once; more are
/// answered `503` with `Retry-After` instead of queueing (#564). Room for one
/// account's whole allowance, so the limits answer before this does.
pub const MAX_HASH_QUEUE: usize = 32;
const _: () = assert!(MAX_HASH_QUEUE >= MAX_FAILS_PER_ACCOUNT);
/// `Retry-After` when the hash queue is full.
pub const HASH_BUSY_RETRY: Duration = Duration::from_secs(5);
/// Shortest accepted password, in characters.
pub const MIN_PASSWORD_CHARS: usize = 12;
/// Longest accepted password, in bytes (bounds the hashing work).
pub const MAX_PASSWORD_BYTES: usize = 256;
/// Longest accepted user name.
pub const MAX_USERNAME_CHARS: usize = 32;

/// What a signed-in person may do. v0.1 has only the admin (decision 33's
/// presets arrive with API keys, #183).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Admin,
}

/// A signed-in person, whichever source vouched for them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Identity {
    pub username: String,
    pub role: Role,
    /// The identity source: `local` today, `oidc` later.
    pub source: &'static str,
}

#[derive(Debug, thiserror::Error)]
pub enum AuthError {
    #[error("an admin account already exists")]
    AdminExists,
    #[error("{0}")]
    Invalid(&'static str),
    #[error("account store: {0}")]
    Store(String),
}

/// Who a request acts as, for the handlers (in its extensions).
#[derive(Debug, Clone)]
pub enum Principal {
    /// A signed-in person, with a live session.
    User,
    /// Nobody signed in, reading the anonymous view (decision 53): only
    /// [`policy::Access::Viewer`] routes, never a change.
    Viewer,
}

/// Where people's identities come from (decision 35: pluggable).
///
/// The methods block (password hashing, file writes): call them from
/// `spawn_blocking`.
pub trait IdentitySource: Send + Sync + std::fmt::Debug {
    /// Whether an account that can administer the node exists.
    fn has_admin(&self) -> bool;
    /// Check a user name and password. `None` for a wrong name or password
    /// (the same work is done either way, so timing doesn't tell them apart).
    fn verify_password(&self, username: &str, password: &str) -> Option<Identity>;
    /// Create the first admin account. Refuses once an admin exists.
    fn create_admin(&self, username: &str, password: &str) -> Result<Identity, AuthError>;
    /// Replace `username`'s password with `new` when `current` is their
    /// password now. `Ok(false)` for a wrong `current`, and nothing changes.
    fn change_password(&self, username: &str, current: &str, new: &str) -> Result<bool, AuthError>;
    /// The role `username` has now, for the keys they made (#183): `None`
    /// once the account is gone, and for a source that has no keys.
    fn role_of(&self, _username: &str) -> Option<Role> {
        None
    }
}

/// The login state of the server.
#[derive(Debug)]
pub struct Auth {
    pub identities: Box<dyn IdentitySource>,
    pub sessions: Sessions,
    /// The setup code while no admin exists.
    setup: Mutex<Option<OneTimeCode>>,
    /// Failed attempts per source address.
    pub by_address: Limiter,
    /// Failed logins per account.
    pub by_account: Limiter,
    /// One password hash at a time: each takes ~19 MiB, and the floor board
    /// has 512 MB (NFR-1). The permit moves into the blocking hash, so a
    /// request dropped mid-hash doesn't free it before the hash ends.
    pub hashing: Arc<tokio::sync::Semaphore>,
    /// Bounds how many requests hold or wait for `hashing`
    /// ([`MAX_HASH_QUEUE`]); held by the hash the same way.
    pub hash_queue: Arc<tokio::sync::Semaphore>,
    /// `[auth] anonymous_view` of the config on disk (decision 53).
    anonymous_view: AtomicBool,
    /// Tests only: let every request through, so the route tests that predate
    /// login need no session.
    #[cfg(test)]
    pub open: bool,
}

impl Auth {
    pub fn new(identities: Box<dyn IdentitySource>) -> Self {
        Self {
            identities,
            sessions: Sessions::new(SESSION_IDLE, SESSION_MAX, MAX_SESSIONS),
            setup: Mutex::new(None),
            by_address: Limiter::new(MAX_FAILS_PER_ADDRESS, FAIL_WINDOW),
            by_account: Limiter::new(MAX_FAILS_PER_ACCOUNT, FAIL_WINDOW),
            hashing: Arc::new(tokio::sync::Semaphore::new(1)),
            hash_queue: Arc::new(tokio::sync::Semaphore::new(MAX_HASH_QUEUE)),
            anonymous_view: AtomicBool::new(true),
            #[cfg(test)]
            open: false,
        }
    }

    /// An in-memory account store with cheap hashing that lets every request
    /// through (the route tests from before #10).
    #[cfg(test)]
    pub fn for_tests() -> std::sync::Arc<Self> {
        let mut auth = Self::new(Box::new(LocalAccounts::in_memory(PasswordParams::TEST)));
        auth.open = true;
        std::sync::Arc::new(auth)
    }

    /// Whether first-run setup still has to create the admin.
    pub fn setup_required(&self) -> bool {
        !self.identities.has_admin()
    }

    /// Take `[auth] anonymous_view` from the config (at startup and after
    /// every apply); logs a change.
    pub fn set_anonymous_view(&self, on: bool) {
        if self.anonymous_view.swap(on, Ordering::Relaxed) != on {
            let state = if on { "on" } else { "off" };
            tracing::info!("anonymous read-only view: {state}");
        }
    }

    /// Whether people may read the dashboard without signing in: the
    /// setting is on and an admin exists. Before first-run setup the only
    /// page is the setup page (decision 41).
    pub fn anonymous_reads(&self) -> bool {
        self.anonymous_view.load(Ordering::Relaxed) && !self.setup_required()
    }

    /// Tests only: every request is let through ([`Auth::for_tests`]).
    #[cfg(test)]
    pub const fn is_open(&self) -> bool {
        self.open
    }

    /// Outside tests no request skips the checks.
    #[cfg(not(test))]
    #[expect(clippy::unused_self, reason = "the same call as in tests")]
    pub const fn is_open(&self) -> bool {
        false
    }

    /// Make sure a valid setup code exists while no admin does, logging a new
    /// one when needed (at startup, after it expired or was burned).
    pub fn ensure_setup_code(&self) {
        self.ensure_setup_code_at(Instant::now());
    }

    fn ensure_setup_code_at(&self, now: Instant) {
        if !self.setup_required() {
            return;
        }
        let mut setup = lock(&self.setup);
        if setup.as_ref().is_some_and(|c| c.usable_at(now)) {
            return;
        }
        match OneTimeCode::issue(CodePurpose::Setup, now) {
            Ok(code) => {
                code.log();
                *setup = Some(code);
            }
            // coverage: ignore-start needs a failing system random source
            Err(e) => tracing::error!(error = %e, "cannot create a setup code"),
            // coverage: ignore-end
        }
    }

    /// Check a setup code. A wrong one counts towards [`CODE_MAX_FAILURES`];
    /// a burned or expired code is replaced at once.
    pub fn check_setup_code(&self, input: &str) -> bool {
        self.check_setup_code_at(input, Instant::now())
    }

    fn check_setup_code_at(&self, input: &str, now: Instant) -> bool {
        let ok = {
            let mut setup = lock(&self.setup);
            setup.as_mut().is_some_and(|c| c.check_at(input, now))
        };
        if !ok {
            self.ensure_setup_code_at(now);
        }
        ok
    }

    /// Change the password of the account behind a session (#701): check
    /// `current`, store `new`, end every session of the account and start a
    /// new one for the caller. `Ok(None)` for a wrong `current`. Blocks; the
    /// caller runs all of it in one blocking task, so a request that goes
    /// away can't leave the old sessions alive beside the new password.
    pub fn change_password(
        &self,
        identity: Identity,
        current: &str,
        new: &str,
        client: &str,
    ) -> Result<Option<(String, Session)>, AuthError> {
        if !(self.identities).change_password(&identity.username, current, new)? {
            return Ok(None);
        }
        // As after a sign-in: the caller has shown the password.
        self.by_address.clear(client);
        self.by_account
            .clear(&identity.username.to_ascii_lowercase());
        tracing::info!(username = %identity.username, %client, "password changed, other sessions ended");
        self.sessions.replace_user(identity).map(Some)
    }

    /// The setup code is used up once the admin exists.
    pub fn finish_setup(&self) {
        *lock(&self.setup) = None;
    }

    #[cfg(test)]
    pub fn current_setup_code(&self) -> Option<String> {
        lock(&self.setup).as_ref().map(OneTimeCode::display)
    }
}

/// Lock a mutex, recovering from a panicked holder (the data stays usable:
/// every update here is a single assignment or map operation).
fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// `n` bytes from the system's secure random source.
pub fn random_bytes<const N: usize>() -> Result<[u8; N], AuthError> {
    use ring::rand::SecureRandom as _;
    let mut buf = [0u8; N];
    ring::rand::SystemRandom::new()
        .fill(&mut buf)
        .map_err(|_| AuthError::Store("system random source failed".into()))?; // coverage: ignore needs a failing system random source
    Ok(buf)
}

/// Lowercase hex.
pub fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    bytes
        .iter()
        .fold(String::with_capacity(bytes.len() * 2), |mut s, b| {
            let _ = write!(s, "{b:02x}");
            s
        })
}

/// Compare two byte strings without an early exit.
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Check a new account's user name and password against the rules.
pub fn check_new_credentials(username: &str, password: &str) -> Result<(), AuthError> {
    let name_chars = username.chars().count();
    if name_chars == 0 || name_chars > MAX_USERNAME_CHARS {
        return Err(AuthError::Invalid(
            "The user name must be 1 to 32 characters long.",
        ));
    }
    if !username
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    {
        return Err(AuthError::Invalid(
            "The user name may only use letters, digits, dots, dashes and underscores.",
        ));
    }
    check_new_password(password)
}

/// Check a new password against the rules.
pub fn check_new_password(password: &str) -> Result<(), AuthError> {
    if password.chars().count() < MIN_PASSWORD_CHARS {
        return Err(AuthError::Invalid(
            "The password must be at least 12 characters long.",
        ));
    }
    if password.len() > MAX_PASSWORD_BYTES {
        return Err(AuthError::Invalid(
            "The password must be at most 256 bytes long.",
        ));
    }
    if password.chars().any(char::is_control) {
        return Err(AuthError::Invalid(
            "The password must not contain control characters.",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests;
