//! Browser sessions, kept in memory: a restart signs everyone out, and the
//! SD card sees no writes for them (#93). The map is keyed by the SHA-256 of
//! the session ID, so the IDs themselves are never stored.

use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use super::{AuthError, Identity, hex, lock, random_bytes};

/// A signed-in browser.
#[derive(Debug, Clone)]
pub struct Session {
    pub identity: Identity,
    /// Sent back in `X-CSRF-Token` with every request that changes something.
    pub csrf_token: String,
    created: Instant,
    last_seen: Instant,
}

#[derive(Debug)]
pub struct Sessions {
    idle: Duration,
    max_age: Duration,
    capacity: usize,
    map: Mutex<HashMap<[u8; 32], Session>>,
    /// Counts password changes; only changed while `map` is locked.
    epoch: AtomicU64,
}

fn key(id: &str) -> [u8; 32] {
    let digest = ring::digest::digest(&ring::digest::SHA256, id.as_bytes());
    let mut k = [0u8; 32];
    k.copy_from_slice(digest.as_ref());
    k
}

impl Sessions {
    pub fn new(idle: Duration, max_age: Duration, capacity: usize) -> Self {
        Self {
            idle,
            max_age,
            capacity,
            map: Mutex::new(HashMap::new()),
            epoch: AtomicU64::new(0),
        }
    }

    /// Read before a password is checked, for [`Sessions::create_since`].
    pub fn epoch(&self) -> u64 {
        self.epoch.load(Ordering::SeqCst)
    }

    /// Start a session (a fresh ID at every login, so a planted cookie is
    /// useless) for a sign-in whose password check began at `epoch`, or
    /// `None` when a password changed since: the check may have passed
    /// with the old password, and that sign-in must not outlive the change.
    pub fn create_since(
        &self,
        identity: Identity,
        epoch: u64,
    ) -> Result<Option<(String, Session)>, AuthError> {
        let now = Instant::now();
        let (id, session) = Self::fresh(identity, now)?;
        let mut map = lock(&self.map);
        if self.epoch() != epoch {
            return Ok(None);
        }
        self.insert(&mut map, &id, session.clone(), now);
        Ok(Some((id, session)))
    }

    /// End every session of `identity`'s account and start a new one for it
    /// (after a password change), in one step.
    pub fn replace_user(&self, identity: Identity) -> Result<(String, Session), AuthError> {
        let now = Instant::now();
        let (id, session) = Self::fresh(identity, now)?;
        let mut map = lock(&self.map);
        self.epoch.fetch_add(1, Ordering::SeqCst);
        let name = &session.identity.username;
        map.retain(|_, s| !s.identity.username.eq_ignore_ascii_case(name));
        self.insert(&mut map, &id, session.clone(), now);
        Ok((id, session))
    }

    fn fresh(identity: Identity, now: Instant) -> Result<(String, Session), AuthError> {
        let id = hex(&random_bytes::<32>()?);
        let session = Session {
            identity,
            csrf_token: hex(&random_bytes::<32>()?),
            created: now,
            last_seen: now,
        };
        Ok((id, session))
    }

    fn insert(&self, map: &mut HashMap<[u8; 32], Session>, id: &str, s: Session, now: Instant) {
        self.expire(map, now);
        while map.len() >= self.capacity {
            let Some(oldest) = map.iter().min_by_key(|(_, s)| s.last_seen).map(|(k, _)| *k) else {
                break; // coverage: ignore unreachable with capacity > 0
            };
            map.remove(&oldest);
        }
        map.insert(key(id), s);
    }

    /// Start a session whatever the epoch: returns its new ID (for the
    /// cookie) and the session.
    #[cfg(test)]
    pub fn create(&self, identity: Identity) -> Result<(String, Session), AuthError> {
        self.create_at(identity, Instant::now())
    }

    #[cfg(test)]
    pub fn create_at(
        &self,
        identity: Identity,
        now: Instant,
    ) -> Result<(String, Session), AuthError> {
        let (id, session) = Self::fresh(identity, now)?;
        self.insert(&mut lock(&self.map), &id, session.clone(), now);
        Ok((id, session))
    }

    /// The live session for `id`, marked as used now.
    pub fn get(&self, id: &str) -> Option<Session> {
        self.get_at(id, Instant::now())
    }

    pub fn get_at(&self, id: &str, now: Instant) -> Option<Session> {
        let mut map = lock(&self.map);
        let k = key(id);
        let s = map.get_mut(&k)?;
        if !self.live(s, now) {
            map.remove(&k);
            return None;
        }
        s.last_seen = now;
        Some(s.clone())
    }

    /// Whether `id` is a live session, without counting this as a use (the
    /// live stream checks it, and must not keep a session alive by itself).
    pub fn is_live(&self, id: &str) -> bool {
        self.is_live_at(id, Instant::now())
    }

    pub fn is_live_at(&self, id: &str, now: Instant) -> bool {
        lock(&self.map)
            .get(&key(id))
            .is_some_and(|s| self.live(s, now))
    }

    /// End the session (logout).
    pub fn remove(&self, id: &str) {
        lock(&self.map).remove(&key(id));
    }

    fn live(&self, s: &Session, now: Instant) -> bool {
        now.saturating_duration_since(s.last_seen) < self.idle
            && now.saturating_duration_since(s.created) < self.max_age
    }

    fn expire(&self, map: &mut HashMap<[u8; 32], Session>, now: Instant) {
        map.retain(|_, s| self.live(s, now));
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        lock(&self.map).len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::Role;

    fn admin() -> Identity {
        Identity {
            username: "admin".into(),
            role: Role::Admin,
            source: "local",
        }
    }

    #[test]
    fn sessions_expire_when_idle_and_at_the_maximum_age() {
        let s = Sessions::new(Duration::from_secs(10), Duration::from_secs(25), 8);
        let t0 = Instant::now();
        let (id, created) = s.create_at(admin(), t0).unwrap();
        assert_eq!(id.len(), 64);
        assert_eq!(created.csrf_token.len(), 64);
        assert_ne!(id, created.csrf_token);
        // Used every 9 s, it stays alive until the maximum age.
        for t in [9, 18] {
            let got = s.get_at(&id, t0 + Duration::from_secs(t)).unwrap();
            assert_eq!(got.identity, admin());
            assert_eq!(got.csrf_token, created.csrf_token);
        }
        assert!(s.is_live_at(&id, t0 + Duration::from_secs(24)));
        assert!(
            !s.is_live_at(&id, t0 + Duration::from_secs(28)),
            "peeking doesn't touch"
        );
        assert!(s.get_at(&id, t0 + Duration::from_secs(25)).is_none());
        assert_eq!(s.len(), 0, "an expired session is dropped");

        let (id, _) = s.create_at(admin(), t0).unwrap();
        assert!(
            s.get_at(&id, t0 + Duration::from_secs(10)).is_none(),
            "idle"
        );
        assert!(s.get_at("nope", t0).is_none());
    }

    #[test]
    fn a_password_change_ends_that_accounts_sessions_and_stale_sign_ins() {
        let s = Sessions::new(Duration::from_secs(10), Duration::from_secs(25), 8);
        let other = Identity {
            username: "other".into(),
            ..admin()
        };
        let (mine, _) = s.create(admin()).unwrap();
        let (theirs, _) = s.create(other.clone()).unwrap();
        let before = s.epoch();
        let renamed = Identity {
            username: "Admin".into(),
            ..admin()
        };
        let (new, _) = s.replace_user(renamed).unwrap();
        assert!(!s.is_live(&mine) && s.is_live(&theirs) && s.is_live(&new));
        // A sign-in checked before the change starts no session.
        assert!(s.create_since(other.clone(), before).unwrap().is_none());
        let (late, _) = s.create_since(other, s.epoch()).unwrap().unwrap();
        assert!(s.is_live(&late));
        assert_eq!(s.len(), 3);
    }

    #[test]
    fn logout_ends_the_session() {
        let s = Sessions::new(Duration::from_secs(10), Duration::from_secs(25), 8);
        let (id, _) = s.create(admin()).unwrap();
        assert!(s.get(&id).is_some());
        assert!(s.is_live(&id));
        s.remove(&id);
        assert!(s.get(&id).is_none());
        assert!(!s.is_live(&id));
    }

    #[test]
    fn the_least_recently_used_session_goes_when_full() {
        let sessions = Sessions::new(Duration::from_secs(100), Duration::from_secs(100), 2);
        let t0 = Instant::now();
        let at = |secs| t0 + Duration::from_secs(secs);
        let (first, _) = sessions.create_at(admin(), t0).unwrap();
        let (second, _) = sessions.create_at(admin(), at(1)).unwrap();
        assert!(sessions.get_at(&first, at(2)).is_some());
        let (third, _) = sessions.create_at(admin(), at(3)).unwrap();
        assert_eq!(sessions.len(), 2);
        assert!(sessions.get_at(&second, at(4)).is_none(), "idle longest");
        assert!(sessions.get_at(&first, at(4)).is_some());
        assert!(sessions.get_at(&third, at(4)).is_some());
        // Expired sessions are cleared before anything live is evicted.
        let (fourth, _) = sessions.create_at(admin(), at(200)).unwrap();
        assert_eq!(sessions.len(), 1);
        assert!(sessions.get_at(&fourth, at(200)).is_some());
    }
}
