//! M17 link control (#273, decision 78).
//!
//! - **Live** ([`How::Live`], #819): while m17-gateway's control service
//!   (FerroSpot's patch 0002) answers on the socket the rendered INI names,
//!   a change goes to it ([`control`]): no restart, the modem stays open,
//!   and m17-gateway itself holds the change until no call is on air. Once
//!   it reports the link established (an unlink: no link), the change is
//!   saved as the startup link too (`[m17] reflector` and `module`,
//!   [`crate::apply::apply_m17_live_link`], #930) without restarting
//!   m17-gateway, so it is kept when the hotspot restarts. A refused or
//!   unanswered link saves nothing ([`super::settle`]).
//! - **Restart** ([`How::Restart`], the fallback): linking sets `[m17]
//!   reflector` and `module` in the config and m17-gateway restarts with it
//!   once no call is on air (the restart gate, #179). When that link is
//!   refused or never established, the earlier startup link is put back,
//!   without another restart (#930).
//!
//! The target is `<reflector> <module>` as m17-gateway's `/INFO` says it,
//! e.g. `M17-M17 C`: a reflector from `M17Hosts.txt` and a module `A`-`Z`.
//! Unlinking leaves the hotspot RF only. The result arrives as m17-gateway's
//! own `link` messages in the feed (#275; reason `remote` for a live change).

use std::path::PathBuf;

use axum::http::StatusCode;
use ferrospot_config::dstar_hosts::REFLECTORS_FILE;
use ferrospot_config::m17::{self, M17_GATEWAY_INI, M17_HOSTS_FILE, M17Reflector};
use ferrospot_config::model::Config;
use ferrospot_config::own_hosts::{m17_hosts, parse_m17};
use ferrospot_config::targets;
use serde_json::{Value, json};

use super::settle::Wanted;
use super::{Action, Capabilities, Context, How, LinkRequest, Plan, Provider, Refusal, Save, Then};
use crate::feed::Snapshot;

pub(super) mod control;

pub struct M17;

/// m17-gateway's control socket, when the rendered INI turns the service on
/// and it answers: the live path. `None` is the restart path.
fn live(ctx: &Context<'_>) -> Option<PathBuf> {
    let ini = std::fs::read_to_string(ctx.paths.rendered_dir.join(M17_GATEWAY_INI)).ok()?;
    control::socket_in(&ini).filter(|s| control::answers(s))
}

/// The snapshot field the M17 feed (#275) keeps m17-gateway's link in.
const STATE_FIELD: &str = "m17_gateway";

impl Provider for M17 {
    fn mode(&self) -> &'static str {
        "m17"
    }

    fn call_mode(&self) -> &'static str {
        "M17"
    }

    fn enabled(&self, config: &Config) -> bool {
        m17::enabled(config)
    }

    fn holds_until_idle(&self) -> bool {
        // m17-gateway waits for the channel to be clear itself, and the
        // restart path waits for the call to end (#179): a change never
        // cuts a call off.
        true
    }

    fn capabilities(&self, ctx: &Context<'_>) -> Capabilities {
        let (reflectors, own) = listed(
            parse_m17(&ctx.config.hostfiles.own.m17).unwrap_or_default(),
            downloaded(ctx).as_deref().map(m17::parse_hosts),
        );
        // Your own entries carry addresses, which a viewer's answer never
        // holds (decision 98); a viewer has no picker to tag anyway.
        let own = if ctx.viewer { Vec::new() } else { own };
        Capabilities {
            how: if live(ctx).is_some() {
                How::Live
            } else {
                How::Restart
            },
            reason: None,
            actions: vec![Action::Link, Action::Unlink],
            targets: json!({
                "kind": "m17-reflectors",
                "format": "<reflector> <module>",
                "reflectors": reflectors,
                "own": own,
                "modules": "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
                "current": {
                    "reflector": ctx.config.m17.reflector,
                    "module": ctx.config.m17.module,
                },
            }),
            // m17-gateway answers plain `ECHO` itself (FerroSpot's patch in
            // container/m17/patches, decision 117); it is set on the radio.
            parrot: Some(json!({ "how": "radio", "destination": "ECHO" })),
        }
    }

    fn state(&self, snapshot: &Snapshot) -> Value {
        // Read by name, so this works before and after the M17 feed's field
        // exists.
        serde_json::to_value(snapshot)
            .ok()
            .and_then(|mut v| v.get_mut(STATE_FIELD).map(Value::take))
            .map_or_else(|| json!({ "linked": null }), |g| json!({ "gateway": g }))
    }

    fn plan(&self, ctx: &Context<'_>, request: &LinkRequest) -> Result<Plan, Refusal> {
        let link = match request.action {
            Action::Unlink => None,
            Action::Link => Some(target(ctx, request.target.as_deref().unwrap_or(""))?),
            // A link is already the config's reflector: nothing more to keep.
            Action::Keep => return Err(Refusal::no_keep(self.call_mode())),
        };
        // The startup link with the change in it: the restart path applies
        // it. The live path saves it once m17-gateway has taken the change,
        // made again then from the config on disk (`keep`); this one checks
        // that the file can be changed at all.
        let toml = m17::with_link(
            ctx.config_text,
            link.as_ref().map(|(r, m)| (r.as_str(), m.as_str())),
        )
        .ok_or_else(Refusal::settings_file)?;
        if let Some(socket) = live(ctx) {
            let saved = link.clone();
            let keep: super::Keep = std::sync::Arc::new(move |text: &str| {
                m17::with_link(text, saved.as_ref().map(|(r, m)| (r.as_str(), m.as_str())))
            });
            let keep = Save {
                keep,
                wanted: Wanted(link.clone()),
            };
            let what = link.as_ref().map_or_else(
                || "unlink, live when idle".to_owned(),
                |(r, m)| format!("link to {r} {m}, live when idle"),
            );
            return Ok(Plan::Call {
                what,
                call: Box::new(move || {
                    // The result comes as m17-gateway's `link` message. An
                    // unlink the user asks for leaves no link to go back to
                    // if a later one is refused (#847).
                    let then: Then = if let Some((r, m)) = &link {
                        control::link(&socket, r, m)?;
                        Box::new(|_| {})
                    } else {
                        control::unlink(&socket)?;
                        Box::new(crate::feed::Feed::m17_unlinking)
                    };
                    Ok(then)
                }),
                keep: Some(keep),
            });
        }
        Ok(Plan::Config {
            toml,
            restore: link.and_then(|to| restore(ctx.config, to)),
        })
    }
}

/// On the restart path (#930): the startup link before linking to `to`, to
/// put back if `to` isn't established. Only while the config still links to
/// `to`: settings saved since stay as they are.
fn restore(config: &Config, to: (String, String)) -> Option<Save> {
    let before = config.m17.reflector.clone().zip(config.m17.module.clone());
    if before.as_ref() == Some(&to) {
        return None;
    }
    let target = to.clone();
    let keep: super::Keep = std::sync::Arc::new(move |text: &str| {
        let now = ferrospot_config::load_toml(text).ok()?.m17;
        (now.reflector.as_ref() == Some(&target.0) && now.module.as_ref() == Some(&target.1))
            .then(|| m17::with_link(text, before.as_ref().map(|(r, m)| (r.as_str(), m.as_str()))))
            .flatten()
    });
    Some(Save {
        keep,
        wanted: Wanted(Some(to)),
    })
}

/// The downloaded `M17Hosts.txt`, once the hotspot has it.
fn downloaded(ctx: &Context<'_>) -> Option<String> {
    std::fs::read_to_string(ctx.paths.hostfiles_dir.join(M17_HOSTS_FILE)).ok()
}

fn hosts(ctx: &Context<'_>) -> Option<Vec<M17Reflector>> {
    // Your own reflectors (#740) can be linked with no downloaded list.
    m17_hosts(&ctx.config.hostfiles.own.m17, downloaded(ctx).as_deref())
}

/// What the picker lists (#740): the names, and which of them are yours
/// (`own`: the name, your address, and whether it `replaces` a downloaded
/// entry). The downloaded list keeps its order; a reflector only you have
/// goes where its name sorts, so yours aren't a group at the top.
fn listed(
    mut own: Vec<M17Reflector>,
    downloaded: Option<Vec<M17Reflector>>,
) -> (Vec<String>, Vec<Value>) {
    let mut names: Vec<String> = downloaded
        .unwrap_or_default()
        .into_iter()
        .map(|r| r.name)
        .collect();
    own.sort_by(|a, b| a.name.cmp(&b.name));
    let mut tagged = Vec::with_capacity(own.len());
    for r in own {
        let replaces = names.contains(&r.name);
        if !replaces {
            let at = names
                .iter()
                .position(|n| *n > r.name)
                .unwrap_or(names.len());
            names.insert(at, r.name.clone());
        }
        tagged.push(json!({ "name": r.name, "address": r.address, "replaces": replaces }));
    }
    (names, tagged)
}

/// `<reflector> <module>` checked against the reflector list.
fn target(ctx: &Context<'_>, target: &str) -> Result<(String, String), Refusal> {
    let mut parts = target.split_whitespace();
    let (Some(reflector), Some(module), None) = (parts.next(), parts.next(), parts.next()) else {
        return Err(Refusal::target(
            "Choose a reflector and a module, like M17-M17 C.",
        ));
    };
    let reflector = reflector.to_ascii_uppercase();
    let module = module.to_ascii_uppercase();
    if !m17::is_module(&module) {
        return Err(Refusal::target(
            "A module is one letter, A to Z. Check the module and try again.",
        ));
    }
    let list = hosts(ctx).ok_or_else(|| {
        Refusal::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "The hotspot doesn't have its M17 reflector list yet. Wait a few minutes for it to download, then try again.",
        )
    })?;
    if !list.iter().any(|r| r.name == reflector) {
        return Err(Refusal::target(format!(
            "{reflector} isn't in the M17 reflector list. Choose a reflector from the list."
        )));
    }
    // A module the reflector doesn't have would drop the link and leave the
    // hotspot unlinked (#819), and one that takes only encrypted streams is
    // of no use to it (#971): both refused before anything is sent.
    if let Some(modules) = listed_modules(ctx, &reflector) {
        let clear: Vec<&str> = modules
            .iter()
            .filter(|(_, encrypted)| !encrypted)
            .map(|(letter, _)| letter.as_str())
            .collect();
        // Every module encrypted: there is a list, and nothing on it to use.
        if clear.is_empty() {
            return Err(Refusal::target(format!(
                "{reflector}'s modules are all encrypted, which the hotspot can't use. Nothing was changed: choose another reflector."
            )));
        }
        if !clear.contains(&module.as_str()) {
            let said = if modules
                .iter()
                .any(|(letter, encrypted)| *encrypted && *letter == module)
            {
                format!("{reflector}'s module {module} is encrypted, which the hotspot can't use")
            } else {
                format!("{reflector} has no module {module}")
            };
            return Err(Refusal::target(format!(
                "{said}; it lists {}. Nothing was changed: choose one of its modules.",
                clear.join(", ")
            )));
        }
    }
    Ok((reflector, module))
}

/// The modules `reflectors.json` lists for `reflector`, if it lists any,
/// each with whether it takes only encrypted streams. `None` (nothing to
/// check against) without the file, for a reflector it doesn't have or names
/// no modules for, and for one of your own entries, which may point
/// somewhere else.
fn listed_modules(ctx: &Context<'_>, reflector: &str) -> Option<Vec<(String, bool)>> {
    let own = parse_m17(&ctx.config.hostfiles.own.m17).unwrap_or_default();
    if own.iter().any(|r| r.name == reflector) {
        return None;
    }
    let text = std::fs::read_to_string(ctx.paths.hostfiles_dir.join(REFLECTORS_FILE)).ok()?;
    let listed = targets::m17(&text).ok()?;
    let modules: Vec<(String, bool)> = listed
        .into_iter()
        .find(|t| t.name == reflector)?
        .modules
        .iter()
        .map(|m| (m.letter.to_string(), m.encrypted))
        .collect();
    (!modules.is_empty()).then_some(modules)
}
