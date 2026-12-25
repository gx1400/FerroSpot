//! D-Star link control (decision 79): `DStarGateway`'s remote control on
//! loopback (`crate::dstar::remote`), not MQTT, so each change is a
//! [`Plan::Call`].
//!
//! - `link` with a target such as `XRF757 C`, `DCS001 C` or `XLX020 A`
//!   (`REF001 C` only with `[dstar] dplus`): `LNK`, no automatic reconnect.
//!   The gateway drops any other link first and links over the protocol the
//!   name says. A reflector its host files don't list only logs a warning, so
//!   the state afterwards shows whether it took.
//! - `unlink`: `UNL` for each link the gateway reports.
//! - `keep` (#610) sends nothing: it sets `dstar.startup` to the target and
//!   the config is applied once no call is on air ([`Plan::Config`]).
//!
//! After either, the provider reads the links again and puts them in the
//! snapshot, so the stream's `link` event (`dstar_links`) follows at once.
//! On RF the gateway announces the change in its voice; nothing else is
//! transmitted.

use axum::http::StatusCode;
use ferrospot_config::model::{Config, DstarReconnect};
use ferrospot_config::validate::is_dstar_reflector;
use serde_json::{Value, json};

use super::{
    Action, Capabilities, Context, How, LinkRequest, Plan, Provider, Refusal, Then, quiet,
};
use crate::dstar::remote::{Remote, protocol_number};
use crate::feed::Snapshot;

pub struct Dstar;

/// Where a test's fake gateway listens instead.
#[cfg(test)]
pub(crate) static TEST_ADDR: std::sync::Mutex<Option<std::net::SocketAddr>> =
    std::sync::Mutex::new(None);

pub(super) fn addr() -> std::net::SocketAddr {
    #[cfg(test)]
    if let Some(a) = *TEST_ADDR.lock().unwrap() {
        return a;
    }
    crate::dstar::remote_addr()
}

/// The repeater callsign the gateway knows the hotspot by: the station
/// callsign padded to 7 characters, then the module letter.
pub fn dstar_repeater(config: &Config) -> String {
    format!("{:<7}{}", config.station.callsign, config.dstar.module)
}

const NO_PASSWORD: &str = "The D-Star gateway's control password is missing, so nothing was changed. Restart the FerroSpot container to create it, then try again.";

fn failed(e: &crate::dstar::remote::Error) -> String {
    format!(
        "The D-Star gateway didn't take the change ({e}). Check that DStarGateway is running in System, then try again."
    )
}

impl Provider for Dstar {
    fn mode(&self) -> &'static str {
        "dstar"
    }

    fn call_mode(&self) -> &'static str {
        "D-Star"
    }

    fn enabled(&self, config: &Config) -> bool {
        config.dstar.enabled
    }

    fn capabilities(&self, ctx: &Context<'_>) -> Capabilities {
        let mut prefixes = vec!["XRF", "DCS", "XLX"];
        if ctx.config.dstar.dplus {
            prefixes.push("REF");
        }
        Capabilities {
            how: How::Live,
            reason: None,
            actions: vec![Action::Link, Action::Unlink, Action::Keep],
            targets: json!({
                "kind": "dstar-reflectors",
                "format": "three letters, three letters or digits, a space and the module: XRF757 C",
                "prefixes": prefixes,
            }),
            // The gateway's own echo: URCALL `       E`, then the radio hears
            // its transmission played back.
            parrot: Some(json!({ "how": "urcall", "urcall": "       E" })),
        }
    }

    fn state(&self, snapshot: &Snapshot) -> Value {
        json!({ "links": snapshot.dstar_links })
    }

    /// The gateway links `reflector` at start (`reflectorAtStartup`), and its
    /// reconnect timer (`reflectorReconnect`, `CRepeaterHandler::clockInt`,
    /// upstream/DStarGateway/Common/RepeaterHandler.cpp line 1384) relinks it
    /// after that many minutes, or unlinks when there is none; `fixed` keeps
    /// it linked whatever is asked.
    fn returns(&self, ctx: &Context<'_>) -> Option<Value> {
        let dstar = &ctx.config.dstar;
        let minutes = dstar.reconnect.as_str().parse().unwrap_or(0);
        Some(json!({
            "startup": dstar.startup,
            // No D-Star host file is checked for the startup reflector.
            "found": null,
            "quiet": quiet(minutes, dstar.startup.is_some()),
            "fixed": dstar.reconnect == DstarReconnect::Fixed,
        }))
    }

    fn plan(&self, ctx: &Context<'_>, request: &LinkRequest) -> Result<Plan, Refusal> {
        let target = match request.action {
            Action::Link => Some(target(ctx, request.target.as_deref().unwrap_or(""))?),
            Action::Unlink => None,
            Action::Keep => {
                let startup = target(ctx, request.target.as_deref().unwrap_or(""))?;
                let toml = ferrospot_config::with_startup(ctx.config_text, "dstar", &startup)
                    .ok_or_else(Refusal::settings_file)?;
                return Ok(Plan::Config { toml });
            }
        };
        let password = std::fs::read_to_string(ctx.paths.dstar_remote_pass())
            .map(|p| p.trim().to_owned())
            .ok()
            .filter(|p| !p.is_empty())
            .ok_or_else(|| Refusal::new(StatusCode::SERVICE_UNAVAILABLE, NO_PASSWORD))?;
        let remote = Remote {
            addr: addr(),
            password,
        };
        let rpt = dstar_repeater(ctx.config);
        let what = target.as_ref().map_or_else(
            || format!("unlink {}", rpt.trim()),
            |t| format!("link {} to {t}", rpt.trim()),
        );
        Ok(Plan::Call {
            what,
            call: Box::new(move || change(&remote, &rpt, target.as_deref())),
        })
    }
}

/// Carry the change out and read the links back.
fn change(remote: &Remote, rpt: &str, target: Option<&str>) -> Result<Then, String> {
    if let Some(t) = target {
        remote.link(rpt, t).map_err(|e| failed(&e))?;
    } else {
        let status = remote.status(rpt).map_err(|e| failed(&e))?;
        for l in &status.links {
            remote
                .unlink(rpt, protocol_number(l.protocol), &l.reflector)
                .map_err(|e| failed(&e))?;
        }
    }
    // The link takes a moment; the poller catches up if this read is early.
    let links = remote.status(rpt).ok().map(|s| s.links);
    Ok(Box::new(move |feed| feed.set_dstar_links(links)))
}

/// `target` as the gateway names it, or why not.
fn target(ctx: &Context<'_>, target: &str) -> Result<String, Refusal> {
    let t = target.trim().to_ascii_uppercase();
    if t.is_empty() {
        return Err(Refusal::target(
            "Choose a reflector and module to link to, like XRF757 C.",
        ));
    }
    // `XRF757C` as radios type it: put the space in. Only ASCII is sliced by
    // bytes: a wider character across byte 6 would panic (#566), and
    // `is_dstar_reflector` refuses it below anyway.
    let t = if t.len() == 7 && t.is_ascii() && !t.contains(' ') {
        format!("{} {}", &t[..6], &t[6..])
    } else {
        t
    };
    if !is_dstar_reflector(&t) {
        return Err(Refusal::target(format!(
            "{t} isn't a D-Star reflector module. Write it like XRF757 C, DCS001 C or XLX020 A."
        )));
    }
    if t.starts_with("REF") && !ctx.config.dstar.dplus {
        return Err(Refusal::target(
            "REF reflectors need DPlus, which is off on this hotspot (and a callsign registered for it). Choose an XRF, DCS or XLX reflector.",
        ));
    }
    Ok(t)
}
