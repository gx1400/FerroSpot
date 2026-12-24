//! Failed-attempt rate limiting: at most `max` attempts per key in a sliding
//! window. An attempt is counted when it starts ([`Limiter::reserve`], under
//! the lock), so requests sent in parallel can't all pass before the first
//! failure is recorded (#564). A successful sign-in clears the key.
//!
//! Memory stays bounded: at most [`MAX_KEYS`] keys. When the table is full,
//! expired keys go first, then the live key with the fewest attempts; a key
//! that has used up its attempts is never dropped, so other keys can't bring
//! it back under its limit inside the window.

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::lock;

/// Most keys (addresses or accounts) tracked at once.
pub const MAX_KEYS: usize = 1024;

#[derive(Debug)]
pub struct Limiter {
    max: usize,
    window: Duration,
    attempts: Mutex<HashMap<String, VecDeque<Instant>>>,
}

/// One counted attempt, to hand back with [`Limiter::release`] when the
/// request ends without trying the credentials.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Reservation(Instant);

impl Limiter {
    pub fn new(max: usize, window: Duration) -> Self {
        Self {
            max,
            window,
            attempts: Mutex::new(HashMap::new()),
        }
    }

    /// Count an attempt for `key`, or `Err(retry_after)` while `key` has
    /// used up its attempts (or the table is full of keys that have).
    pub fn reserve(&self, key: &str) -> Result<Reservation, Duration> {
        self.reserve_at(key, Instant::now())
    }

    pub fn reserve_at(&self, key: &str, now: Instant) -> Result<Reservation, Duration> {
        let mut map = lock(&self.attempts);
        if let Some(times) = map.get_mut(key) {
            self.expire(times, now);
            if times.len() >= self.max {
                return Err(self.retry_after(times, now));
            }
        } else if map.len() >= MAX_KEYS {
            self.make_room(&mut map, now)?;
        }
        map.entry(key.to_owned()).or_default().push_back(now);
        Ok(Reservation(now))
    }

    /// Hand back an attempt that never tried the credentials (another limit
    /// refused it, or the server was too busy to hash).
    pub fn release(&self, key: &str, r: Reservation) {
        let mut map = lock(&self.attempts);
        let Some(times) = map.get_mut(key) else {
            return;
        };
        if let Some(i) = times.iter().rposition(|&t| t == r.0) {
            times.remove(i);
        }
        if times.is_empty() {
            map.remove(key);
        }
    }

    /// Forget `key`'s attempts (after a successful login).
    pub fn clear(&self, key: &str) {
        lock(&self.attempts).remove(key);
    }

    /// Free one slot in a full table, or `Err(retry_after)` when every key
    /// has used up its attempts.
    fn make_room(
        &self,
        map: &mut HashMap<String, VecDeque<Instant>>,
        now: Instant,
    ) -> Result<(), Duration> {
        map.retain(|_, t| {
            self.expire(t, now);
            !t.is_empty()
        });
        if map.len() < MAX_KEYS {
            return Ok(());
        }
        let victim = map
            .iter()
            .filter(|(_, t)| t.len() < self.max)
            .min_by_key(|(_, t)| (t.len(), t.back().copied()))
            .map(|(k, _)| k.clone());
        if let Some(k) = victim {
            map.remove(&k);
            return Ok(());
        }
        Err(map
            .values()
            .map(|t| self.retry_after(t, now))
            .min()
            .unwrap_or(Duration::from_secs(1))) // coverage: ignore MAX_KEYS > 0, so the map is never empty here
    }

    fn retry_after(&self, times: &VecDeque<Instant>, now: Instant) -> Duration {
        let oldest = times.front().copied().unwrap_or(now);
        self.window
            .saturating_sub(now.saturating_duration_since(oldest))
            .max(Duration::from_secs(1))
    }

    fn expire(&self, times: &mut VecDeque<Instant>, now: Instant) {
        while times
            .front()
            .is_some_and(|&t| now.saturating_duration_since(t) >= self.window)
        {
            times.pop_front();
        }
    }

    #[cfg(test)]
    pub fn keys(&self) -> usize {
        lock(&self.attempts).len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_after_max_attempts_until_the_window_passes() {
        let l = Limiter::new(3, Duration::from_secs(60));
        let t0 = Instant::now();
        for i in 0..3 {
            assert!(
                l.reserve_at("a", t0 + Duration::from_secs(i)).is_ok(),
                "{i}"
            );
        }
        let wait = l.reserve_at("a", t0 + Duration::from_secs(10)).unwrap_err();
        assert_eq!(wait, Duration::from_secs(50));
        assert!(l.reserve_at("b", t0).is_ok(), "other keys are unaffected");
        // The refused attempt wasn't counted: the first one expires at 60 s.
        assert!(l.reserve_at("a", t0 + Duration::from_secs(60)).is_ok());
        assert_eq!(
            l.reserve_at("a", t0 + Duration::from_secs(60)).unwrap_err(),
            Duration::from_secs(1),
            "never says retry after 0 s"
        );
        l.clear("a");
        assert!(l.reserve_at("a", t0 + Duration::from_secs(61)).is_ok());
    }

    #[test]
    fn a_released_attempt_is_not_counted() {
        let l = Limiter::new(2, Duration::from_secs(60));
        let t0 = Instant::now();
        let first = l.reserve_at("a", t0).unwrap();
        let second = l.reserve_at("a", t0 + Duration::from_secs(1)).unwrap();
        assert!(l.reserve_at("a", t0 + Duration::from_secs(2)).is_err());
        l.release("a", second);
        assert!(l.reserve_at("a", t0 + Duration::from_secs(2)).is_ok());
        l.release("a", first);
        l.release("a", first); // twice is harmless
        l.release("gone", first);
        assert_eq!(l.keys(), 1);
        let only = l.reserve_at("b", t0).unwrap();
        l.release("b", only);
        assert_eq!(l.keys(), 1, "an emptied key is dropped");
    }

    #[test]
    fn key_count_stays_bounded() {
        let l = Limiter::new(2, Duration::from_secs(60));
        let t0 = Instant::now();
        for i in 0..MAX_KEYS {
            l.reserve_at(&format!("k{i}"), t0 + Duration::from_millis(i as u64))
                .unwrap();
        }
        assert_eq!(l.keys(), MAX_KEYS);
        // Full of live keys: the one with the fewest, oldest attempts goes.
        l.reserve_at("k1", t0 + Duration::from_secs(1)).unwrap();
        l.reserve_at("new", t0 + Duration::from_secs(1)).unwrap();
        assert_eq!(l.keys(), MAX_KEYS);
        assert!(
            l.reserve_at("k1", t0 + Duration::from_secs(1)).is_err(),
            "kept"
        );
        // k0 was dropped, so it starts again from nothing.
        l.reserve_at("k0", t0 + Duration::from_secs(1)).unwrap();
        l.reserve_at("k0", t0 + Duration::from_secs(1)).unwrap();
        // Once they've expired, they all go at once.
        l.reserve_at("later", t0 + Duration::from_secs(120))
            .unwrap();
        assert_eq!(l.keys(), 1);
    }

    #[test]
    fn other_keys_cannot_push_out_a_full_key() {
        let l = Limiter::new(2, Duration::from_secs(60));
        let t0 = Instant::now();
        l.reserve_at("victim", t0).unwrap();
        l.reserve_at("victim", t0).unwrap();
        for i in 0..MAX_KEYS * 2 {
            let _ = l.reserve_at(&format!("flood{i}"), t0 + Duration::from_secs(1));
        }
        assert!(
            l.reserve_at("victim", t0 + Duration::from_secs(30))
                .is_err(),
            "still at its limit inside the window"
        );

        // A table where every key is full refuses new keys until one expires.
        let l = Limiter::new(1, Duration::from_secs(60));
        for i in 0..MAX_KEYS {
            l.reserve_at(&format!("k{i}"), t0 + Duration::from_secs(i as u64 % 10))
                .unwrap();
        }
        let wait = l
            .reserve_at("new", t0 + Duration::from_secs(20))
            .unwrap_err();
        assert_eq!(wait, Duration::from_secs(40), "the soonest key to free up");
        assert!(l.reserve_at("new", t0 + Duration::from_secs(60)).is_ok());
    }
}
