//! DMR link control: `DMRGateway`'s dynamic talkgroup control on
//! `dmr-gateway/dynamic` (`[Dynamic TG Control] Enable=1`, always rendered).
//! In the pinned DMRGateway (`CDMRGateway::processDynamicTGControl`,
//! upstream/DMRGateway/DMRGateway.cpp, and `CRewriteDynTGRF::tgChange`,
//! upstream/DMRGateway/RewriteDynTGRF.cpp):
//!
//! - `DynTG <slot> <tg>` selects talkgroup `tg` for every `TGDynRewrite`
//!   rule on `slot` whose range holds it, as a private call to `tg` from a
//!   radio would; `DynTG <slot> <disconnect PC>` clears it.
//!
//! That is the only talkgroup command the pinned programs have, and it only
//! acts on a `TGDynRewrite` rule: on such a slot the radio stays on the rule's
//! talkgroup (`to TG`, e.g. 9) and the gateway carries it to and from the
//! selected one. Nothing transmits on RF, and nothing is sent to the network
//! either: a network that subscribes talkgroups on traffic (`BrandMeister`'s
//! dynamic groups) starts sending the new talkgroup after the next key-up.
//! A slot that passes every talkgroup (`PassAllTG`) has no rule, so there the
//! radio picks the talkgroup by keying it up. `BrandMeister`'s **static**
//! talkgroups stay on a slot whatever the radio does; they are read from its
//! public API (`statics.rs`, #413) and listed per slot (`statics`). Changing
//! them is #352. A private call to 4000 drops a dynamic talkgroup only.
//!
//! `DMRGateway` doesn't report the selection, so FerroSpot remembers what it
//! set (`dmr_selected_tg` in the snapshot and the `link` event). A selection
//! made from the radio, or a gateway restart, isn't seen.
//!
//! **Parrot:** `BrandMeister`'s echo is a private call to 9990 from the radio
//! (the hotspot can't originate one); it plays the call back a few seconds
//! later. The capability says which slots carry private calls to it.

use std::collections::BTreeSet;

use ferrospot_config::model::{Config, DmrNetwork};
use serde_json::{Value, json};

use super::{
    Action, Capabilities, Context, EXTERNAL_BROKER, How, LinkRequest, Plan, Provider, Refusal,
};
use crate::feed::Snapshot;

pub struct Dmr;

pub const TOPIC: &str = "dmr-gateway/dynamic";

/// `BrandMeister`'s parrot (echo test) private-call ID.
pub const PARROT_ID: u32 = 9990;

/// One `TGDynRewrite` rule of an enabled network.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Rule<'a> {
    network: &'a str,
    slot: u8,
    from: u32,
    /// The last talkgroup of the range.
    to: u32,
    disc: u32,
    status: u32,
    exclude: &'a [u32],
}

impl Rule<'_> {
    fn holds(&self, tg: u32) -> bool {
        (self.from..=self.to).contains(&tg)
            && tg != self.disc
            && tg != self.status
            && !self.exclude.contains(&tg)
    }
}

/// The rules `DMRGateway` acts on: enabled networks, slots 1 and 2, a range
/// of at least one (it reads `slot,from,disc,status,toTG,range[,excl…]`).
fn rules(config: &Config) -> Vec<Rule<'_>> {
    config
        .dmr
        .networks
        .iter()
        .filter(|n| n.enabled)
        .flat_map(|n| {
            n.tg_dyn_rewrite.iter().filter_map(move |r| {
                let (&[slot, from, disc, status, _to_tg, range], exclude) =
                    r.split_first_chunk::<6>()?;
                let slot = u8::try_from(slot).ok().filter(|s| *s == 1 || *s == 2)?;
                let to = from.checked_add(range.checked_sub(1)?)?;
                Some(Rule {
                    network: &n.name,
                    slot,
                    from,
                    to,
                    disc,
                    status,
                    exclude,
                })
            })
        })
        .collect()
}

/// The slots the hotspot carries: both in duplex, slot 2 in simplex
/// (MMDVM-Host's simplex DMR is slot 2).
fn slots(config: &Config) -> Vec<u8> {
    if config.station.duplex {
        vec![1, 2]
    } else {
        vec![2]
    }
}

/// The parrot capability: the slots whose private calls go to a
/// `BrandMeister` network (`PassAllPC`), or `None` without one.
fn parrot(config: &Config) -> Option<Value> {
    let carried = slots(config);
    let bm: Vec<&DmrNetwork> = config
        .dmr
        .networks
        .iter()
        .filter(|n| n.enabled && n.is_brandmeister())
        .collect();
    let slots: BTreeSet<u8> = bm
        .iter()
        .flat_map(|n| n.pass_all_pc.iter().copied())
        .filter(|s| carried.contains(s))
        .collect();
    let network = bm.first()?;
    (!slots.is_empty()).then(|| {
        json!({
            "how": "radio",
            "private_call": PARROT_ID,
            "slots": slots,
            "network": network.name,
        })
    })
}

/// Whether `n` has a rewrite that takes an RF private call to `id` on
/// `slot`: a `PCRewrite` whose range holds it, or a `TGDynRewrite` on the
/// slot whose range, disconnect or status ID is it. Excluded talkgroups count
/// too: this only has to be sure where the call does *not* go.
fn rewrites_private(n: &DmrNetwork, slot: u8, id: u32) -> bool {
    let pc = n.pc_rewrite.iter().any(|&[from_slot, from, _, _, range]| {
        from_slot == u32::from(slot) && from <= id && id - from < range
    });
    let dynamic = n.tg_dyn_rewrite.iter().any(|r| match r.as_slice() {
        [s, from, disc, status, _, range, ..] => {
            *s == u32::from(slot)
                && (*disc == id || *status == id || (*from <= id && id - from < *range))
        }
        _ => false,
    });
    pc || dynamic
}

/// Where `DMRGateway` sends an RF private call to the parrot, per slot the
/// hotspot carries (#446): `(slot, network)` where that is a `BrandMeister`
/// network. `DMRGateway` (`CDMRGateway::run`) tries every enabled network's
/// rewrites first, then the first network in routing order that passes the
/// slot's private calls (`PassAllPC`). A slot where any enabled network has a
/// rewrite that takes the call is left out: FerroSpot doesn't model where a
/// rewritten call ends up, so it can't say who should answer.
#[must_use]
pub fn parrot_routes(config: &Config) -> Vec<(u8, String)> {
    let enabled: Vec<&DmrNetwork> = config.dmr.networks.iter().filter(|n| n.enabled).collect();
    slots(config)
        .into_iter()
        .filter(|&slot| !enabled.iter().any(|n| rewrites_private(n, slot, PARROT_ID)))
        .filter_map(|slot| {
            let first = enabled.iter().find(|n| n.pass_all_pc.contains(&slot))?;
            first.is_brandmeister().then(|| (slot, first.name.clone()))
        })
        .collect()
}

impl Provider for Dmr {
    fn mode(&self) -> &'static str {
        "dmr"
    }

    fn call_mode(&self) -> &'static str {
        "DMR"
    }

    fn enabled(&self, config: &Config) -> bool {
        config.dmr.enabled
    }

    fn capabilities(&self, ctx: &Context<'_>) -> Capabilities {
        let rules = rules(ctx.config);
        let duplex = ctx.config.station.duplex;
        let per_slot: Vec<Value> = slots(ctx.config)
            .into_iter()
            .map(|slot| {
                let on: Vec<&Rule> = rules.iter().filter(|r| r.slot == slot).collect();
                let mut entry = if on.is_empty() {
                    json!({ "slot": slot, "how": "radio" })
                } else {
                    let networks: BTreeSet<&str> = on.iter().map(|r| r.network).collect();
                    json!({
                        "slot": slot,
                        "how": "live",
                        "ranges": on.iter().map(|r| [r.from, r.to]).collect::<Vec<_>>(),
                        "networks": networks,
                    })
                };
                // `BrandMeister` lists a simplex hotspot's statics on slot 0.
                let statics: Vec<Value> = ctx
                    .statics
                    .iter()
                    .flat_map(|s| &s.talkgroups)
                    .filter(|s| s.slot == slot || (s.slot == 0 && !duplex))
                    .map(|s| json!({ "talkgroup": s.talkgroup, "name": s.name }))
                    .collect();
                if !statics.is_empty() {
                    entry["statics"] = Value::Array(statics);
                }
                entry
            })
            .collect();
        let live = per_slot.iter().any(|s| s["how"] == "live");
        let parrot = parrot(ctx.config);
        let mut caps = if !ctx.commands() {
            Capabilities::unavailable(EXTERNAL_BROKER)
        } else if live {
            Capabilities {
                how: How::Live,
                reason: None,
                actions: vec![Action::Link, Action::Unlink],
                targets: Value::Null,
                parrot: None,
            }
        } else {
            Capabilities::unavailable(
                "On this hotspot the talkgroup is picked from the radio: key up the talkgroup on its slot. To change it from here, add a dynamic talkgroup rule to the DMR network in Settings → Network logins.",
            )
        };
        caps.targets = json!({ "kind": "talkgroups", "slots": per_slot });
        if let Some(s) = ctx.statics {
            caps.targets["statics"] = json!({
                "network": s.network,
                "source": s.source,
                "fetched_at": s.fetched_at,
                "editable": s.editable,
            });
        }
        caps.parrot = parrot;
        caps
    }

    fn state(&self, snapshot: &Snapshot) -> Value {
        json!({
            "networks": snapshot.dmr_networks,
            "selected": snapshot.dmr_selected_tg,
        })
    }

    fn plan(&self, ctx: &Context<'_>, request: &LinkRequest) -> Result<Plan, Refusal> {
        let rules = rules(ctx.config);
        let carried = slots(ctx.config);
        let live: BTreeSet<u8> = rules
            .iter()
            .map(|r| r.slot)
            .filter(|s| carried.contains(s))
            .collect();
        let slot = match request.slot {
            Some(slot) if live.contains(&slot) => slot,
            Some(_) => {
                return Err(Refusal::target(
                    "That slot has no dynamic talkgroup rule, so its talkgroup is picked from the radio. Choose another slot.",
                ));
            }
            // One slot to change: no need to say which.
            None if live.len() == 1 => *live.first().unwrap_or(&2),
            None => return Err(Refusal::target("Choose slot 1 or slot 2.")),
        };
        let on: Vec<&Rule> = rules.iter().filter(|r| r.slot == slot).collect();
        let (payloads, selected) = match request.action {
            Action::Link => {
                let tg = request
                    .target
                    .as_deref()
                    .map(str::trim)
                    .and_then(|t| t.parse::<u32>().ok())
                    .ok_or_else(|| Refusal::target("Enter the talkgroup number, like 91."))?;
                if !on.iter().any(|r| r.holds(tg)) {
                    return Err(Refusal::target(format!(
                        "Talkgroup {tg} isn't one this slot can switch to. Choose a talkgroup in its range."
                    )));
                }
                (vec![format!("DynTG {slot} {tg}")], Some(tg))
            }
            Action::Unlink => {
                let discs: BTreeSet<u32> = on.iter().map(|r| r.disc).collect();
                let payloads = discs.iter().map(|d| format!("DynTG {slot} {d}")).collect();
                (payloads, None)
            }
        };
        Ok(Plan::Command {
            topic: TOPIC,
            payloads,
            then: Some(Box::new(move |feed| feed.set_dmr_selected(slot, selected))),
        })
    }
}

#[cfg(test)]
mod parrot_route_tests {
    use super::*;

    const CONFIG: &str = r#"
[station]
callsign = "N0CALL"
dmr_id = 3137136
duplex = true
[modem]
kind = "serial"
port = "/dev/ttyAMA0"
[rf]
rx_frequency_hz = 438650000
tx_frequency_hz = 433650000
[dmr]
enabled = true
[[dmr.networks]]
name = "TGIF"
enabled = false
address = "tgif.network"
pass_all_pc = [1, 2]
[[dmr.networks]]
name = "BM"
address = "3104.master.brandmeister.network"
password = "p"
pass_all_pc = [1, 2]
[[dmr.networks]]
name = "XLX"
address = "xlx.example.org"
password = "p"
pass_all_pc = [1, 2]
[ysf]
enabled = false
"#;

    fn config() -> Config {
        ferrospot_config::load_toml(CONFIG).expect("the test config loads")
    }

    fn route(slot: u8, network: &str) -> (u8, String) {
        (slot, network.to_owned())
    }

    #[test]
    fn the_first_enabled_network_passing_private_calls_takes_the_parrot() {
        let mut c = config();
        // TGIF is first but off: BM, not XLX after it.
        assert_eq!(parrot_routes(&c), [route(1, "BM"), route(2, "BM")]);
        // Simplex carries slot 2 only.
        c.station.duplex = false;
        assert_eq!(parrot_routes(&c), [route(2, "BM")]);
    }

    #[test]
    fn a_slot_that_reaches_another_network_first_has_no_route() {
        let mut c = config();
        c.dmr.networks[0].enabled = true;
        c.dmr.networks[0].pass_all_pc = vec![1];
        // TGIF takes slot 1's private calls before BM: no BM parrot there.
        assert_eq!(parrot_routes(&c), [route(2, "BM")]);
        // Not `BrandMeister` at all: no route.
        c.dmr.networks.remove(1);
        c.dmr.networks[0].pass_all_pc = vec![1, 2];
        assert_eq!(parrot_routes(&c), []);
    }

    #[test]
    fn a_rewrite_that_takes_the_parrot_call_leaves_the_slot_out() {
        let mut c = config();
        // A private-call rewrite on XLX for 9000-9999 on slot 1.
        c.dmr.networks[2].pc_rewrite = vec![[1, 9000, 1, 9000, 1000]];
        assert_eq!(parrot_routes(&c), [route(2, "BM")]);
        // Its range ends below 9990: the route stands.
        c.dmr.networks[2].pc_rewrite = vec![[1, 9000, 1, 9000, 990], [2, 1, 2, 1, 9]];
        assert_eq!(parrot_routes(&c), [route(1, "BM"), route(2, "BM")]);
        // A dynamic talkgroup rule whose range, disconnect or status ID is it.
        for rule in [
            vec![2, 1, 4000, 5000, 9, 9999],
            vec![2, 1, 9990, 5000, 9, 99],
            vec![2, 1, 4000, 9990, 9, 99, 7],
        ] {
            c.dmr.networks[1].tg_dyn_rewrite = vec![rule];
            assert_eq!(parrot_routes(&c), [route(1, "BM")]);
        }
        // On the other slot, below the parrot, or malformed: no effect.
        c.dmr.networks[1].tg_dyn_rewrite = vec![
            vec![1, 1, 4000, 5000, 9, 99],
            vec![2, 10_000, 4000, 5000, 9, 9],
            vec![2, 1],
        ];
        assert_eq!(parrot_routes(&c), [route(1, "BM"), route(2, "BM")]);
    }
}
