//! Local accounts: user names and Argon2id password hashes in a JSON file
//! under `/data` (mode 0600, written atomically). Only the hashes are kept.

use std::os::unix::fs::DirBuilderExt as _;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use argon2::password_hash::phc::PasswordHash;
use argon2::password_hash::{PasswordHasher as _, PasswordVerifier as _};
use argon2::{Algorithm, Argon2, Params, Version};
use serde::{Deserialize, Serialize};

use super::{
    AuthError, Identity, IdentitySource, Role, check_new_credentials, check_new_password, hex,
    lock, random_bytes,
};

/// Argon2id cost for new hashes. Verification uses the cost stored in each
/// hash, so changing this later needs no migration.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PasswordParams {
    /// Memory in KiB.
    pub memory_kib: u32,
    pub iterations: u32,
    pub lanes: u32,
}

impl PasswordParams {
    /// OWASP's Argon2id baseline (19 MiB, 2 passes, 1 lane): about 0.2 s on
    /// the floor board (NFR-1), with one hash at a time.
    pub const DEFAULT: Self = Self {
        memory_kib: 19 * 1024,
        iterations: 2,
        lanes: 1,
    };
    /// Fast, for tests only.
    #[cfg(test)]
    pub const TEST: Self = Self {
        memory_kib: 64,
        iterations: 1,
        lanes: 1,
    };

    fn hasher(self) -> Result<Argon2<'static>, AuthError> {
        let params = Params::new(self.memory_kib, self.iterations, self.lanes, None)
            .map_err(|e| AuthError::Store(format!("Argon2 parameters: {e}")))?;
        Ok(Argon2::new(Algorithm::Argon2id, Version::V0x13, params))
    }
}

/// The file's current format.
const VERSION: u32 = 1;

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct AccountsFile {
    version: u32,
    accounts: Vec<Account>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Account {
    username: String,
    role: Role,
    /// PHC string: `$argon2id$v=19$m=…,t=…,p=…$salt$hash`.
    password_hash: String,
    /// Unix seconds.
    created_at: u64,
}

/// Accounts stored on this node.
#[derive(Debug)]
pub struct LocalAccounts {
    /// `None`: in memory only (tests).
    path: Option<PathBuf>,
    params: PasswordParams,
    accounts: Mutex<Vec<Account>>,
    /// Hash checked for an unknown user name, so a wrong name takes as long
    /// as a wrong password.
    dummy: OnceLock<String>,
}

impl LocalAccounts {
    /// Load the accounts file. A missing file means no accounts yet. A file
    /// that can't be parsed is moved aside (`<name>.invalid`) and setup runs
    /// again with a new setup code, so a damaged file can't lock the owner
    /// out (NFR-12).
    pub fn open(path: &Path, params: PasswordParams) -> Result<Self, AuthError> {
        let accounts = match std::fs::read_to_string(path) {
            Ok(text) => match serde_json::from_str::<AccountsFile>(&text) {
                Ok(file) if file.version == VERSION => file.accounts,
                parsed => {
                    let aside = path.with_extension("json.invalid");
                    let reason = match parsed {
                        Ok(file) => format!("unknown version {}", file.version),
                        Err(e) => e.to_string(),
                    };
                    let message = format!(
                        "account file {} unreadable ({reason}); moved to {}, first-run setup runs again",
                        path.display(),
                        aside.display()
                    );
                    tracing::error!("{message}");
                    std::fs::rename(path, &aside)
                        .map_err(|e| AuthError::Store(format!("moving {}: {e}", path.display())))?;
                    Vec::new()
                }
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(e) => {
                return Err(AuthError::Store(format!("reading {}: {e}", path.display())));
            }
        };
        Ok(Self {
            path: Some(path.to_owned()),
            params,
            accounts: Mutex::new(accounts),
            dummy: OnceLock::new(),
        })
    }

    #[cfg(test)]
    pub fn in_memory(params: PasswordParams) -> Self {
        Self {
            path: None,
            params,
            accounts: Mutex::new(Vec::new()),
            dummy: OnceLock::new(),
        }
    }

    fn hash(&self, password: &str) -> Result<String, AuthError> {
        // 16 bytes from the OS CSPRNG (`ring`); the PHC string stores them as
        // unpadded base64, exactly as argon2 0.5 did.
        let salt = random_bytes::<16>()?;
        self.params
            .hasher()?
            .hash_password_with_salt(password.as_bytes(), &salt)
            .map(|h| h.to_string())
            .map_err(|e| AuthError::Store(format!("hashing: {e}"))) // coverage: ignore valid parameters never fail
    }

    fn save(&self, accounts: &[Account]) -> Result<(), AuthError> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        let dir = path.parent().unwrap_or_else(|| Path::new("."));
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)
            .map_err(|e| AuthError::Store(format!("creating {}: {e}", dir.display())))?;
        let file = AccountsFile {
            version: VERSION,
            accounts: accounts.to_vec(),
        };
        let mut text =
            serde_json::to_string_pretty(&file).map_err(|e| AuthError::Store(e.to_string()))?; // coverage: ignore serialising plain strings can't fail
        text.push('\n');
        crate::apply::write_private(path, text.as_bytes())
            .map_err(|e| AuthError::Store(e.to_string()))
    }
}

/// `true` when `password` matches the PHC string `stored`.
fn verify(stored: &str, password: &str) -> bool {
    PasswordHash::new(stored).is_ok_and(|parsed| {
        // The cost comes from the hash itself, not from `Argon2::default()`.
        Argon2::default()
            .verify_password(password.as_bytes(), &parsed)
            .is_ok()
    })
}

impl IdentitySource for LocalAccounts {
    fn has_admin(&self) -> bool {
        lock(&self.accounts).iter().any(|a| a.role == Role::Admin)
    }

    fn verify_password(&self, username: &str, password: &str) -> Option<Identity> {
        let found = lock(&self.accounts)
            .iter()
            .find(|a| a.username.eq_ignore_ascii_case(username))
            .cloned();
        let Some(account) = found else {
            let dummy = self.dummy.get_or_init(|| {
                let pw = random_bytes::<16>().map_or_else(|_| String::new(), |b| hex(&b));
                self.hash(&pw).unwrap_or_default()
            });
            let _ = verify(dummy, password);
            return None;
        };
        verify(&account.password_hash, password).then_some(Identity {
            username: account.username,
            role: account.role,
            source: "local",
        })
    }

    fn create_admin(&self, username: &str, password: &str) -> Result<Identity, AuthError> {
        check_new_credentials(username, password)?;
        if self.has_admin() {
            return Err(AuthError::AdminExists);
        }
        let password_hash = self.hash(password)?;
        let mut accounts = lock(&self.accounts);
        // Checked again under the lock: two setups may race.
        if accounts.iter().any(|a| a.role == Role::Admin) {
            return Err(AuthError::AdminExists); // coverage: ignore needs two setups racing past the first check
        }
        let created_at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        let mut next = accounts.clone();
        next.push(Account {
            username: username.to_owned(),
            role: Role::Admin,
            password_hash,
            created_at,
        });
        self.save(&next)?;
        *accounts = next;
        tracing::info!(username, "admin account created");
        Ok(Identity {
            username: username.to_owned(),
            role: Role::Admin,
            source: "local",
        })
    }

    fn change_password(&self, username: &str, current: &str, new: &str) -> Result<bool, AuthError> {
        check_new_password(new)?;
        let found = lock(&self.accounts)
            .iter()
            .find(|a| a.username.eq_ignore_ascii_case(username))
            .cloned();
        let Some(old) = found.filter(|a| verify(&a.password_hash, current)) else {
            return Ok(false);
        };
        let password_hash = self.hash(new)?;
        let mut accounts = lock(&self.accounts);
        let mut next = accounts.clone();
        // The hash `current` was checked against must still be the stored
        // one: another change may have finished while this one hashed.
        let Some(account) = next
            .iter_mut()
            .find(|a| a.username == old.username && a.password_hash == old.password_hash)
        else {
            return Ok(false); // coverage: ignore needs two changes racing past the check
        };
        account.password_hash = password_hash;
        self.save(&next)?;
        *accounts = next;
        Ok(true)
    }

    fn role_of(&self, username: &str) -> Option<Role> {
        let accounts = lock(&self.accounts);
        let found = accounts.iter().find(|a| a.username == username);
        found.map(|a| a.role)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt as _;

    const PW: &str = "correct horse battery";

    fn dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("fsp-accounts-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn create_persists_a_private_argon2id_hash() {
        let d = dir("create");
        let path = d.join("secrets/accounts.json");
        let store = LocalAccounts::open(&path, PasswordParams::TEST).unwrap();
        assert!(!store.has_admin());
        let id = store.create_admin("admin", PW).unwrap();
        assert_eq!(id.username, "admin");
        assert_eq!(id.source, "local");

        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("$argon2id$v=19$m=64,t=1,p=1$"), "{text}");
        assert!(!text.contains(PW));
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        let dmode = std::fs::metadata(path.parent().unwrap())
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(dmode, 0o700);

        // Read back by a new process.
        let again = LocalAccounts::open(&path, PasswordParams::DEFAULT).unwrap();
        assert!(again.has_admin());
        assert_eq!(
            again.verify_password("ADMIN", PW).unwrap().username,
            "admin"
        );
        assert!(again.verify_password("admin", "wrong password!").is_none());
        assert!(again.verify_password("nobody", PW).is_none());
        assert!(
            again.verify_password("nobody", PW).is_none(),
            "dummy hash reused"
        );
        assert!(matches!(
            again.create_admin("second", PW),
            Err(AuthError::AdminExists)
        ));
    }

    #[test]
    fn new_hashes_use_the_configured_cost() {
        let store = LocalAccounts::in_memory(PasswordParams::DEFAULT);
        let h = store.hash(PW).unwrap();
        assert!(h.starts_with("$argon2id$v=19$m=19456,t=2,p=1$"), "{h}");
        assert!(verify(&h, PW));
        assert!(!verify("not a phc string", PW));
    }

    /// Hashes stored before the argon2 0.6 upgrade keep working, so nobody
    /// has to set up their account again (NFR-12). Made by argon2 0.5.3 with
    /// `PasswordParams::DEFAULT` and the fixed salt `ferrospot-0.5.3!`.
    #[test]
    fn hashes_made_by_argon2_0_5_still_verify() {
        const OLD: &str = "$argon2id$v=19$m=19456,t=2,p=1$ZmVycm9zcG90LTAuNS4zIQ$vx5pSmPS98490hMAt0VOmG+WLEV+IyUxW92+HPZRt2w";
        assert!(verify(OLD, PW));
        assert!(!verify(OLD, "wrong password!"));

        // Same salt and cost through the new hasher: byte-identical output.
        let again = PasswordParams::DEFAULT
            .hasher()
            .unwrap()
            .hash_password_with_salt(PW.as_bytes(), b"ferrospot-0.5.3!")
            .unwrap()
            .to_string();
        assert_eq!(again, OLD);
    }

    #[test]
    fn bad_parameters_and_credentials_are_refused() {
        let store = LocalAccounts::in_memory(PasswordParams {
            memory_kib: 1,
            iterations: 1,
            lanes: 1,
        });
        assert!(matches!(
            store.create_admin("admin", PW),
            Err(AuthError::Store(_))
        ));
        assert!(matches!(
            store.create_admin("ad min", PW),
            Err(AuthError::Invalid(_))
        ));
        assert!(!store.has_admin());
        // An unknown user still costs a hash attempt, even when it can't be made.
        assert!(store.verify_password("x", PW).is_none());
    }

    #[test]
    fn a_damaged_file_is_moved_aside_and_setup_runs_again() {
        crate::app::security_tests::capture_logs();
        for (tag, content) in [
            ("garbage", "{ not json"),
            ("version", r#"{"version": 99, "accounts": []}"#),
        ] {
            let d = dir(tag);
            std::fs::create_dir_all(&d).unwrap();
            let path = d.join("accounts.json");
            std::fs::write(&path, content).unwrap();
            let store = LocalAccounts::open(&path, PasswordParams::TEST).unwrap();
            assert!(!store.has_admin(), "{tag}");
            assert!(!path.exists());
            assert_eq!(
                std::fs::read_to_string(d.join("accounts.json.invalid")).unwrap(),
                content
            );
            assert!(
                crate::app::security_tests::take_logs().contains("unreadable"),
                "{tag}"
            );
        }
    }

    #[test]
    fn unreadable_files_and_unwritable_dirs_are_errors() {
        let d = dir("unreadable");
        std::fs::create_dir_all(d.join("accounts.json")).unwrap();
        // A directory where the file should be: reading fails (not NotFound).
        let err = LocalAccounts::open(&d.join("accounts.json"), PasswordParams::TEST).unwrap_err();
        assert!(err.to_string().contains("reading"), "{err}");

        // The parent turned into a file: saving fails and nothing is kept.
        let blocker = d.join("sub");
        let store =
            LocalAccounts::open(&blocker.join("accounts.json"), PasswordParams::TEST).unwrap();
        std::fs::write(&blocker, "").unwrap();
        let err = store.create_admin("admin", PW).unwrap_err();
        assert!(err.to_string().contains("creating"), "{err}");
        assert!(!store.has_admin());

        // The target is a directory: the atomic write fails at the rename.
        let store = LocalAccounts {
            path: Some(d.join("accounts.json")),
            ..LocalAccounts::in_memory(PasswordParams::TEST)
        };
        assert!(store.create_admin("admin", PW).is_err());
        assert!(!store.has_admin());
    }

    #[test]
    fn a_file_that_cannot_be_moved_aside_is_an_error() {
        let d = dir("stuck");
        std::fs::create_dir_all(&d).unwrap();
        let path = d.join("accounts.json");
        std::fs::write(&path, "{").unwrap();
        // `accounts.json.invalid` exists as a non-empty directory: rename fails.
        std::fs::create_dir_all(d.join("accounts.json.invalid/x")).unwrap();
        let err = LocalAccounts::open(&path, PasswordParams::TEST).unwrap_err();
        assert!(err.to_string().contains("moving"), "{err}");
    }
}
