//! Talkgroup names on DMR calls (#425): a group call in the status, the
//! stream and the history carries `to_name`, the name `groups.txt` has for
//! its talkgroup, so Activity and the pill sheets can show it to every
//! viewer without a call of their own.
//!
//! - The list is `BrandMeister`'s, so only a slot whose talkgroups reach
//!   `BrandMeister` under their own number is named ([`named_slots`]). A
//!   talkgroup on another network, or one a rule changes on the way, keeps
//!   its number alone: a wrong name is worse than none.
//! - The names are read from the file on the hotspot, whoever wrote it (the
//!   weekly download, or the user's own file with the download off), and
//!   read again when the file or the config changes ([`follow`]). They are
//!   kept in memory only while a slot qualifies: 24 bytes plus the name per
//!   talkgroup, under 100 KB for the 1,852 names of 2026.
//! - A call is named when it starts. Calls already listed are left as they
//!   are: they were heard under the config and the list of their time.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use ferrospot_config::Config;
use ferrospot_config::model::DmrNetwork;
use tokio::sync::watch;

use super::{GROUPS_FILE, Source, read_groups};
use crate::feed::Feed;

/// How often [`follow`] looks at the file's time stamp.
pub const POLL: Duration = Duration::from_mins(1);

/// A slot whose group calls are named.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Slot {
    pub slot: u8,
    /// Talkgroups on it that stand for another one: the radio-side
    /// talkgroup of each dynamic rule (`TGDynRewrite`'s `toTG`, TG 9 in the
    /// *Radio and web* preset), which carries whichever talkgroup was
    /// selected last.
    pub except: Vec<u32>,
}

/// The slots whose group calls carry `BrandMeister`'s own talkgroup numbers.
///
/// A slot counts when DMR is on, at least one enabled network carries its
/// talkgroups (`PassAllTG` or a `TGDynRewrite` rule), every network that
/// does is `BrandMeister`, and no enabled network renumbers its group calls
/// (`TGRewrite` or `TypeRewrite` from the slot, `SrcRewrite` to it).
/// Both slots in duplex, slot 2 in simplex (MMDVM-Host's simplex DMR).
#[must_use]
pub fn named_slots(config: &Config) -> Vec<Slot> {
    if !config.dmr.enabled {
        return Vec::new();
    }
    let enabled: Vec<&DmrNetwork> = config.dmr.networks.iter().filter(|n| n.enabled).collect();
    let slots: &[u8] = if config.station.duplex { &[1, 2] } else { &[2] };
    slots
        .iter()
        .filter_map(|&slot| {
            let s = u32::from(slot);
            let dynamic = |n: &DmrNetwork| n.tg_dyn_rewrite.iter().any(|r| r.first() == Some(&s));
            let renumbers = |n: &&DmrNetwork| {
                n.tg_rewrite.iter().any(|r| r[0] == s)
                    || n.type_rewrite.iter().any(|r| r[0] == s)
                    || n.src_rewrite.iter().any(|r| r[2] == s)
            };
            let carriers: Vec<&&DmrNetwork> = enabled
                .iter()
                .filter(|n| n.pass_all_tg.contains(&slot) || dynamic(n))
                .collect();
            if carriers.is_empty()
                || !carriers.iter().all(|n| n.is_brandmeister())
                || enabled.iter().any(renumbers)
            {
                return None;
            }
            let mut except: Vec<u32> = enabled
                .iter()
                .flat_map(|n| &n.tg_dyn_rewrite)
                .filter(|r| r.first() == Some(&s))
                .filter_map(|r| r.get(4).copied())
                .collect();
            except.sort_unstable();
            except.dedup();
            Some(Slot { slot, except })
        })
        .collect()
}

/// The names of a `groups.txt`, by talkgroup number.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Names(Vec<(u32, Box<str>)>);

impl Names {
    /// From [`read_groups`]' answer (sorted by number, each once).
    #[must_use]
    pub fn new(groups: Vec<(u32, String)>) -> Self {
        Self(
            groups
                .into_iter()
                .map(|(id, name)| (id, name.into_boxed_str()))
                .collect(),
        )
    }

    #[must_use]
    pub fn get(&self, talkgroup: u32) -> Option<&str> {
        let at = self
            .0
            .binary_search_by_key(&talkgroup, |(id, _)| *id)
            .ok()?;
        Some(&self.0[at].1)
    }
}

/// What the feed names DMR group calls with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Naming {
    pub slots: Vec<Slot>,
    pub names: Names,
}

impl Naming {
    /// The name of a call's destination: `to` as the feed writes a group
    /// call's (`TG 91`), on DMR slot `slot`. `None` for a private call, a
    /// slot that isn't named, a talkgroup that stands for another one and a
    /// talkgroup the list doesn't have.
    #[must_use]
    pub fn name(&self, slot: Option<u8>, to: &str) -> Option<&str> {
        let talkgroup: u32 = to.strip_prefix("TG ")?.parse().ok()?;
        let on = self.slots.iter().find(|s| Some(s.slot) == slot)?;
        if on.except.contains(&talkgroup) {
            return None;
        }
        self.names.get(talkgroup)
    }
}

/// The file's modification time and size, `None` when it can't be read.
type Stamp = Option<(SystemTime, u64)>;

async fn stamp(path: &Path) -> Stamp {
    let meta = tokio::fs::metadata(path).await.ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

async fn load(path: PathBuf) -> Option<Names> {
    tokio::task::spawn_blocking(move || {
        let body = std::fs::read(path).ok()?;
        read_groups(&body).map(Names::new)
    })
    .await
    .ok() // coverage: ignore only a panic in the parser gets here
    .flatten()
}

/// Keep `feed`'s talkgroup names in step with `groups.txt` in `dir` and the
/// slots the config names, until the config channel closes. The file is
/// looked at when the config changes and every `poll`, and read only when
/// its time stamp or the slots changed; with no slot to name, or no
/// readable file, the feed has no names and holds no list.
pub async fn follow(
    feed: Arc<Feed>,
    dir: PathBuf,
    mut source: watch::Receiver<Option<Source>>,
    poll: Duration,
) {
    let path = dir.join(GROUPS_FILE);
    let mut current: (Vec<Slot>, Stamp) = (Vec::new(), None);
    loop {
        let slots = source
            .borrow_and_update()
            .as_ref()
            .map_or_else(Vec::new, |s| s.named.clone());
        let stamp = if slots.is_empty() {
            None
        } else {
            stamp(&path).await
        };
        let next = (slots, stamp);
        if next != current {
            let naming = match next.1 {
                Some(_) => load(path.clone()).await.map(|names| {
                    Arc::new(Naming {
                        slots: next.0.clone(),
                        names,
                    })
                }),
                None => None,
            };
            feed.set_talkgroups(naming);
            current = next;
        }
        tokio::select! {
            changed = source.changed() => {
                if changed.is_err() {
                    return;
                }
            }
            () = tokio::time::sleep(poll) => {}
        }
    }
}

#[cfg(test)]
mod tests;
