//! DMR ID database (#184, first slice of the host-file updater #11): who a
//! DMR ID belongs to (callsign, first name, city, state, country), from
//! `RadioID.net`'s daily `user.csv`, fetched directly by the hotspot (NFR-3,
//! decision 42).
//!
//! - [`index`]: the compact on-disk index and its streaming builder, which
//!   also renders MMDVM-Host's `DMRIds.dat`.
//! - [`fetch`]: the HTTP(S) download, conditional on the last `ETag`.
//! - [`updater`]: the daily schedule, sanity checks, atomic swap and the
//!   last good copy.
//!
//! - [`check`]: the station's own IDs against the database (#441).
//!
//! The feed asks [`Lookup`] when a call starts (`feed.rs`).

use std::io;
use std::path::Path;
use std::time::{Duration, Instant};

use anyhow::Context as _;

pub mod check;
pub mod fetch;
pub mod index;
#[cfg(test)]
pub(crate) mod tests;
pub mod updater;

pub use index::Index;
pub use updater::{Source, Updater};

/// Index file name in the host-file directory.
pub const INDEX_FILE: &str = "dmrids.idx";
/// What the last download returned (`ETag`, entry count, times).
pub const META_FILE: &str = "dmrids.json";
/// MMDVM-Host's ID file (`[DMR Id Lookup] File`).
pub const DAT_FILE: &str = "DMRIds.dat";

/// One entry of the database.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Caller {
    pub id: u32,
    pub callsign: String,
    pub name: String,
    pub city: String,
    pub state: String,
    pub country: String,
}

impl Caller {
    /// City, state and country, the empty ones left out.
    pub fn location(&self) -> Option<String> {
        let parts: Vec<&str> = [&self.city, &self.state, &self.country]
            .into_iter()
            .map(String::as_str)
            .filter(|s| !s.is_empty())
            .collect();
        (!parts.is_empty()).then(|| parts.join(", "))
    }
}

/// Who a DMR ID or callsign belongs to.
pub trait Lookup: Send + Sync + std::fmt::Debug {
    fn by_id(&self, id: u32) -> io::Result<Option<Caller>>;
    fn by_callsign(&self, callsign: &str) -> io::Result<Option<Caller>>;
}

impl Lookup for Index {
    fn by_id(&self, id: u32) -> io::Result<Option<Caller>> {
        Self::by_id(self, id)
    }

    fn by_callsign(&self, callsign: &str) -> io::Result<Option<Caller>> {
        Self::by_callsign(self, callsign)
    }
}

/// `ferrospot --lookup-dmr-id <ID|CALLSIGN|bench>...`: look entries up in
/// the database on disk and say how long each lookup took. `bench` times
/// 10,000 lookups spread over the whole index (half of them misses).
pub fn lookup_cli(dir: &Path, queries: &[String], out: &mut impl io::Write) -> anyhow::Result<()> {
    let path = dir.join(INDEX_FILE);
    let start = Instant::now();
    let index = Index::open(&path)
        .with_context(|| format!("no usable DMR ID database at {}", path.display()))?;
    writeln!(
        out,
        "{}: {} IDs, opened and checked in {:.1} ms",
        path.display(),
        index.len(),
        start.elapsed().as_secs_f64() * 1000.0
    )?;
    for q in queries {
        if q == "bench" {
            bench(&index, out)?;
            continue;
        }
        let start = Instant::now();
        let found = match q.parse::<u32>() {
            Ok(id) => index.by_id(id),
            Err(_) => index.by_callsign(q),
        }?;
        let us = start.elapsed().as_secs_f64() * 1e6;
        match found {
            Some(c) => writeln!(
                out,
                "{q}: {} {} {} {} ({us:.0} µs)",
                c.id,
                c.callsign,
                c.name,
                c.location().unwrap_or_default()
            )?,
            None => writeln!(out, "{q}: not in the database ({us:.0} µs)")?,
        }
    }
    Ok(())
}

fn bench(index: &Index, out: &mut impl io::Write) -> anyhow::Result<()> {
    const N: u32 = 10_000;
    let (mut total, mut worst, mut hits) = (Duration::ZERO, Duration::ZERO, 0);
    for i in 0..N {
        let entry = i as usize * index.len() / N as usize;
        // Even rounds look up an ID that is there, odd ones the next number.
        let id = index.id_at(entry)? + u32::from(i % 2 == 1);
        let start = Instant::now();
        hits += usize::from(index.by_id(id)?.is_some());
        let took = start.elapsed();
        total += took;
        worst = worst.max(took);
    }
    writeln!(
        out,
        "bench: {N} lookups ({hits} found), {:.1} µs each on average, {:.0} µs at most",
        total.as_secs_f64() * 1e6 / f64::from(N),
        worst.as_secs_f64() * 1e6
    )?;
    Ok(())
}
