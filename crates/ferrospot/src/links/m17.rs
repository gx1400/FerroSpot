//! M17 link control (#273, decision 78): m17-gateway has no command topic
//! (#280), so linking sets `[m17] reflector` and `module` in the config and
//! m17-gateway restarts with it once no call is on air (the restart gate,
//! #179): [`How::Restart`], "applies after a short restart".
//!
//! The target is `<reflector> <module>` as m17-gateway's `/INFO` says it,
//! e.g. `M17-M17 C`: a reflector from `M17Hosts.txt` and a module `A`-`Z`.
//! Unlinking clears both, so the hotspot runs RF only. The result arrives as
//! m17-gateway's own `link` messages in the feed (#275).

use axum::http::StatusCode;
use ferrospot_config::m17::{self, M17_HOSTS_FILE, M17Reflector};
use ferrospot_config::model::Config;
use ferrospot_config::own_hosts::{m17_hosts, parse_m17};
use serde_json::{Value, json};

use super::{Action, Capabilities, Context, How, LinkRequest, Plan, Provider, Refusal};
use crate::feed::Snapshot;

pub struct M17;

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

    fn capabilities(&self, ctx: &Context<'_>) -> Capabilities {
        let (reflectors, own) = listed(
            parse_m17(&ctx.config.hostfiles.own.m17).unwrap_or_default(),
            downloaded(ctx).as_deref().map(m17::parse_hosts),
        );
        // Your own entries carry addresses, which a viewer's answer never
        // holds (decision 98); a viewer has no picker to tag anyway.
        let own = if ctx.viewer { Vec::new() } else { own };
        Capabilities {
            how: How::Restart,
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
        };
        let toml = m17::with_link(
            ctx.config_text,
            link.as_ref().map(|(r, m)| (r.as_str(), m.as_str())),
        )
        .ok_or_else(|| {
            Refusal::new(
                StatusCode::CONFLICT,
                "The hotspot's settings file can't be changed from here. Fix it in Settings first.",
            )
        })?;
        Ok(Plan::Config { toml })
    }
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
    Ok((reflector, module))
}
