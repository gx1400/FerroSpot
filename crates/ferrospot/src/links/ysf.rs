//! YSF link control: `YSFGateway`'s remote commands on
//! `ysf-gateway/command` (`[Remote Commands] Enable=1`, rendered with the
//! embedded broker). In the pinned `YSFClients` (`CYSFGateway::writeCommand`,
//! upstream/YSFClients/YSFGateway/YSFGateway.cpp):
//!
//! - `LinkYSF <id>` unlinks whatever is linked and links the YSF reflector
//!   with that 5-digit ID (`findById`, then `findByName`); an unknown one only
//!   logs a warning, so the ID is checked here first.
//! - `LinkFCS <room>` (5 digits: `00290` is room `FCS00290`) unlinks and
//!   links the FCS room.
//! - `UnLink` drops the link.
//!
//! `keep` (#610) sends nothing: it sets `ysf.startup` to the target and the
//! config is applied once no call is on air, so a restart comes back to it.
//!
//! Each sends `Link` messages on `ysf-gateway/json` (`linking`, `unlinked`,
//! `linked`), which the feed folds into `ysf_link` and the stream's `link`
//! event. Nothing transmits on RF: the gateway changes which reflector its
//! network side talks to.

use axum::http::StatusCode;
use ferrospot_config::hosts::{YsfHosts, parse_fcs_rooms};
use ferrospot_config::model::Config;
use serde_json::{Value, json};

use super::{
    Action, Capabilities, Context, EXTERNAL_BROKER, How, LinkRequest, Plan, Provider, Refusal,
    quiet,
};
use crate::feed::Snapshot;

pub struct Ysf;

pub const TOPIC: &str = "ysf-gateway/command";

/// The YSF reflector list in the host-file directory.
const HOSTS_FILE: &str = "YSFHosts.json";

impl Provider for Ysf {
    fn mode(&self) -> &'static str {
        "ysf"
    }

    fn call_mode(&self) -> &'static str {
        "YSF"
    }

    fn enabled(&self, config: &Config) -> bool {
        config.ysf.enabled
    }

    fn capabilities(&self, ctx: &Context<'_>) -> Capabilities {
        if !ctx.commands() {
            return Capabilities::unavailable(EXTERNAL_BROKER);
        }
        Capabilities {
            how: How::Live,
            reason: None,
            actions: vec![Action::Link, Action::Unlink, Action::Keep],
            // The same list as the startup picker (#353).
            targets: json!({
                "kind": "ysf-reflectors",
                "list": "/api/v1/hostfiles/ysf-reflectors",
            }),
            // YSF parrots are reflectors like any other: the picker searches
            // for them.
            parrot: Some(json!({ "how": "link", "search": "parrot" })),
        }
    }

    fn state(&self, snapshot: &Snapshot) -> Value {
        json!({
            "linked": snapshot.ysf_link,
            "gateway": snapshot.ysf_gateway,
        })
    }

    /// `YSFGateway` links `Startup` when it starts, and its inactivity timer
    /// (`InactivityTimeout`, upstream/YSFClients/YSFGateway/YSFGateway.cpp
    /// line 411) relinks it with `Revert=1`, else unlinks.
    fn returns(&self, ctx: &Context<'_>) -> Option<Value> {
        let ysf = &ctx.config.ysf;
        let startup = ysf.startup.as_deref().filter(|s| !s.is_empty());
        // The check Settings and the apply make: a reflector's name against
        // the host file; an FCS room isn't looked up.
        let found = startup
            .filter(|s| !s.to_ascii_uppercase().starts_with("FCS"))
            .and_then(|_| {
                let check = crate::apply::check_ysf_startup(ctx.config, ctx.paths);
                check.warning.is_none().then_some(check.error.is_none())
            });
        Some(json!({
            "startup": startup,
            "found": found,
            "quiet": quiet(ysf.inactivity_timeout_min, ysf.revert && startup.is_some()),
            "fixed": false,
        }))
    }

    fn plan(&self, ctx: &Context<'_>, request: &LinkRequest) -> Result<Plan, Refusal> {
        let target = request.target.as_deref().unwrap_or("").trim();
        let payload = match request.action {
            Action::Unlink => "UnLink".to_owned(),
            Action::Link => resolve(ctx, target)?.0,
            Action::Keep => {
                let startup = resolve(ctx, target)?.1;
                let toml = ferrospot_config::with_startup(ctx.config_text, "ysf", &startup)
                    .ok_or_else(Refusal::settings_file)?;
                return Ok(Plan::Config { toml });
            }
        };
        Ok(Plan::Command {
            topic: TOPIC,
            payloads: vec![payload],
            then: None,
        })
    }
}

/// `target` (an FCS room such as `FCS00290`, a reflector's 5-digit ID or its
/// `<country>-<name>`) as the command that links to it and as `ysf.startup`
/// writes it: the room, or the reflector's name from the host file (the
/// gateway links at start only by name).
fn resolve(ctx: &Context<'_>, target: &str) -> Result<(String, String), Refusal> {
    if target.is_empty() {
        return Err(Refusal::target("Choose a reflector or room to link to."));
    }
    let upper = target.to_ascii_uppercase();
    if let Some(room) = upper.strip_prefix("FCS") {
        if room.len() != 5 || !room.bytes().all(|b| b.is_ascii_digit()) {
            return Err(Refusal::target(
                "An FCS room is FCS and five digits, like FCS00290. Check the room and try again.",
            ));
        }
        let rooms = std::fs::read_to_string(&ctx.paths.fcs_rooms).unwrap_or_default();
        if !parse_fcs_rooms(&rooms).iter().any(|r| r.id == upper) {
            return Err(Refusal::target(format!(
                "{upper} isn't in the hotspot's list of FCS rooms. Choose a room from the list."
            )));
        }
        return Ok((format!("LinkFCS {room}"), upper));
    }
    let hosts = std::fs::read_to_string(ctx.paths.hostfiles_dir.join(HOSTS_FILE))
        .ok()
        .and_then(|text| YsfHosts::parse(&text).ok())
        .ok_or_else(|| {
            Refusal::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "The hotspot doesn't have its YSF reflector list yet. Wait a few minutes for it to download, then try again.",
            )
        })?;
    let found = hosts
        .reflectors()
        .iter()
        .find(|r| r.id == target)
        .or_else(|| hosts.find(target))
        .ok_or_else(|| {
            Refusal::target(format!(
                "{target} isn't in the YSF reflector list. Choose a reflector from the list."
            ))
        })?;
    Ok((format!("LinkYSF {}", found.id), found.name.clone()))
}
