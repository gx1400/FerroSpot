//! Station state in the snapshot (issue #37): what the modem reports about
//! itself, each network's login state, the radio settings and each mode's
//! state.
//!
//! MQTT shapes follow the pinned upstream `schema.json` files:
//! - `Modem` (`upstream/MMDVMHost/schema.json`): `open`, `protocol`,
//!   `description`, `cpu`, `modes`, `connection`, `port`, `speed`,
//!   `address`, `problem`, `unknown_protocol`, `overflows`, `polls`.
//! - `link` (`upstream/DMRGateway/schema.json`): `action` (`linking`,
//!   `unlinked`, `failed`), `reason`, `network`, `module`. `DMRGateway` sends
//!   `linking` once the network is logged in and `failed` with the reason
//!   (`auth` is a wrong password) when the master refuses it. There is no
//!   separate "linked" action: `linking` is the logged-in state, and stays
//!   the retained message for as long as the login lasts (#193). The
//!   `status` text `Logged into DMR Network: <name>` says the same.
//!   [`NetworkLink::state`] gives the plain state (`logged_in`, `unlinked`,
//!   `failed`), so clients never show upstream's `linking` as "in progress".
//! - `link` (`upstream/YSFClients/YSFGateway/schema.json`): `action`
//!   (`linking`, `relinking`, `unlinked`, `failed`), `reason`, `reflector`,
//!   `protocol`.
//!
//! MMDVM-Host publishes neither the frequencies, duplex nor which modes are
//! enabled, so those come from the applied config ([`Radio`],
//! [`ModeState::enabled`]), and so do the station facts the dashboard's
//! Radio card lists ([`StationSettings`]: DMR ID, the configured modem,
//! colour code, timeslots and each DMR network's master). It doesn't publish
//! the TCXO frequency either: `MMDVM_HS` firmware names it in its description
//! (`14.7456MHz`), which the web UI reads.

use std::collections::BTreeMap;

use ferrospot_config::model::{Config, LookupSite, Modem};
use serde::Serialize;
use serde_json::Value;

use crate::capabilities;
use crate::dmrid::Lookup;
use crate::dmrid::check::{IdCheck, check};

use super::{Snapshot, raw_str_of, sanitize_str, str_of, trimmed_str_of};

/// Most `DMRGateway` networks kept; messages naming more are dropped.
pub const MAX_NETWORKS: usize = 16;

/// Most entries kept from the modem's `modes` list.
const MAX_MODEM_MODES: usize = 8;

/// The modem, as MMDVM-Host's `Modem` message describes it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct ModemInfo {
    /// MMDVM protocol version (1 or 2).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub protocol: Option<u64>,
    /// Firmware description, as the modem answers `GET_VERSION`
    /// (upstream field `description`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub firmware: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu: Option<String>,
    /// Modes the modem's firmware supports. `None` until a full report.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modes: Option<Vec<String>>,
    /// How MMDVM-Host reaches it: `uart`, `udp`, `i2c` or `null`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub connection: Option<String>,
    /// Device path (UART), bus number (I2C) or UDP port.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub port: Option<String>,
    /// UART speed in baud.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speed: Option<u64>,
    /// UDP address.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    /// Protocol version the modem answered with that MMDVM-Host doesn't
    /// know (with `modem_problem` = `protocol`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unknown_protocol: Option<u64>,
    /// The latest overflow report, if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub overflows: Option<Overflows>,
}

/// How many of the modem's status replies flagged each overflow, out of
/// `polls` (MMDVM-Host reports at most every 10 s, only when there were any).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Overflows {
    pub adc: u64,
    pub dac: u64,
    pub rx: u64,
    pub tx: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub polls: Option<u64>,
    /// Timestamp of the report.
    pub at: String,
}

/// One `DMRGateway` network's link, from its latest `link` message (or the
/// `Logged into DMR Network` status text).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NetworkLink {
    /// Upstream's action: `linking` (logged in), `unlinked` or `failed`.
    pub action: String,
    /// The login state: `logged_in`, `unlinked`, `failed`, or `unknown`
    /// for an action the pinned schema doesn't list.
    pub state: String,
    /// Why: `network`, or for `failed` `login`, `auth` (wrong password),
    /// `config`, `session`, `closed`, `timeout`, `socket`, `lookup`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// XLX module linked, if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub module: Option<String>,
    /// Timestamp of the message.
    pub since: String,
}

/// `YSFGateway`'s link, from its latest `link` message.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct YsfGatewayLink {
    /// `linking`, `relinking`, `unlinked` or `failed`.
    pub action: String,
    /// `user`, `timer`, `remote`, `startup` or `established`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reflector: Option<String>,
    /// `fcs` or `ysf`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub protocol: Option<String>,
    /// The reflector's 5-digit YSF ID, from `YSFHosts.json` (#245,
    /// `feed/names.rs`); an FCS room has none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reflector_id: Option<String>,
    /// The reflector as `YSFHosts.json` spells it (`US-KCWide`), or the
    /// FCS room's name from `FCSRooms.txt`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reflector_name: Option<String>,
    /// The host file's description of a YSF reflector (often the place).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reflector_description: Option<String>,
    /// Timestamp of the message.
    pub since: String,
}

/// Radio settings from the applied config.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Radio {
    pub rx_frequency_hz: u64,
    pub tx_frequency_hz: u64,
    pub duplex: bool,
}

/// One mode's state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ModeState {
    /// Enabled in the applied config.
    pub enabled: bool,
    /// Whether the modem's firmware supports it; `None` until it says.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub supported: Option<bool>,
    /// Why an enabled mode can't work, from MMDVM-Host: the modem's
    /// `problem` (`no_version`, `protocol`, `config`, `freq`),
    /// `modem_closed`, `unsupported` (the firmware lacks it) or `error`
    /// (MMDVM-Host's error mode).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fault: Option<String>,
}

/// Station facts from the applied config, for the dashboard's Radio card
/// (#38). Public facts only: never a password or a network's options.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct StationSettings {
    pub dmr_id: u32,
    /// The configured modem: `serial` or `null` (no modem).
    pub modem: String,
    /// The configured serial port.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modem_port: Option<String>,
    /// DMR settings, while DMR is enabled.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dmr: Option<DmrSettings>,
    /// D-Star's callsign and module, while D-Star is on (#633, #637): a
    /// radio's RPT1 must be the callsign padded to 7, then the module.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dstar: Option<DstarStation>,
    /// `[web] lookup` (#304): where callsign lookup links go for browsers
    /// that haven't chosen in Display settings, anonymous viewers included.
    pub lookup: LookupSite,
    /// The IDs above against `RadioID`'s database (#441, `dmrid/check.rs`);
    /// absent while unknown: no database loaded yet, the download or DMR
    /// off. Owner-only (`auth/viewer.rs`), like the config's mistakes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub radioid: Option<IdCheck>,
    /// The callsign the IDs are checked against; `None` turns the check off.
    #[serde(skip)]
    pub check_as: Option<String>,
}

/// D-Star facts from the applied config; on air anyway (decision 53).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DstarStation {
    pub callsign: String,
    /// `[dstar] module`, `A` to `E`.
    pub module: String,
}

/// DMR settings from the applied config.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DmrSettings {
    pub color_code: u8,
    /// Timeslots the hotspot carries: both on a duplex hotspot, only TS2 on
    /// a simplex one (a simplex modem works one slot, which radios use as
    /// TS2).
    pub slots: Vec<u8>,
    /// The networks `DMRGateway` logs in to, in routing order.
    pub networks: Vec<DmrMaster>,
    /// Whether `groups.txt` names these networks' talkgroups (#245,
    /// `feed/names.rs` `applies`).
    #[serde(skip)]
    pub tg_names: bool,
    /// Where an RF private call to the parrot goes, per slot (#446,
    /// [`crate::links::parrot_routes`]): the web says so when nothing comes
    /// back from that network. Empty when no slot's route is known.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub parrot: Vec<ParrotRoute>,
}

/// The network an RF private call to the parrot reaches on one slot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ParrotRoute {
    pub slot: u8,
    /// The private-call ID (`BrandMeister`'s 9990).
    pub private_call: u32,
    /// The name `DMRGateway` reports the network by.
    pub network: String,
}

/// One DMR network and its master server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DmrMaster {
    /// The name `DMRGateway` reports it by (the key in `dmr_networks`).
    pub name: String,
    pub enabled: bool,
    /// Master server host name or address.
    pub address: String,
    pub port: u16,
    /// The ID it logs in with when not the station's DMR ID (an ESSID, e.g.
    /// `313713601`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<u32>,
}

impl StationSettings {
    #[must_use]
    pub fn from_config(config: &Config) -> Self {
        let dmr_id = config.station.dmr_id;
        let (modem, modem_port) = match &config.modem {
            Modem::Serial { port, .. } => ("serial", Some(port.clone())),
            Modem::Null => ("null", None),
            Modem::Sx1255(radio) => ("sx1255", Some(radio.spi_device.clone())),
        };
        let dmr = config.dmr.enabled.then(|| DmrSettings {
            color_code: config.dmr.color_code,
            slots: if config.station.duplex {
                vec![1, 2]
            } else {
                vec![2]
            },
            networks: config
                .dmr
                .networks
                .iter()
                .map(|n| DmrMaster {
                    name: n.name.clone(),
                    enabled: n.enabled,
                    address: n.address.clone(),
                    port: n.port,
                    id: Some(n.login_id(dmr_id)).filter(|&id| id != dmr_id),
                })
                .collect(),
            tg_names: super::names::applies(config),
            parrot: crate::links::parrot_routes(config)
                .into_iter()
                .map(|(slot, network)| ParrotRoute {
                    slot,
                    private_call: crate::links::PARROT_ID,
                    network,
                })
                .collect(),
        });
        // The download keeps the database current; a copy left on disk
        // after it was turned off may be old, so it doesn't count.
        let check_as = (config.hostfiles.dmr_ids.enabled && config.dmr.enabled)
            .then(|| config.station.callsign.clone());
        Self {
            dmr_id,
            modem: modem.to_owned(),
            modem_port,
            dmr,
            dstar: config.dstar.enabled.then(|| DstarStation {
                callsign: config.station.callsign.clone(),
                module: config.dstar.module.clone(),
            }),
            lookup: config.web.lookup,
            radioid: None,
            check_as,
        }
    }

    /// Check the station's IDs against the DMR ID database `ids` (#441).
    /// Returns whether the result changed.
    pub fn check_ids(&mut self, ids: &dyn Lookup) -> bool {
        let next = self.check_as.as_deref().and_then(|callsign| {
            let networks: Vec<(&str, u32)> = self
                .dmr
                .iter()
                .flat_map(|d| &d.networks)
                .filter(|n| n.enabled)
                .filter_map(|n| n.id.map(|id| (n.name.as_str(), id)))
                .collect();
            check(callsign, self.dmr_id, &networks, ids)
                .inspect_err(|e| tracing::warn!(error = %e, "DMR ID database: cannot check the station's IDs"))
                .ok()
        });
        let changed = self.radioid != next;
        self.radioid = next;
        changed
    }
}

/// What the snapshot takes from the applied config.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StationConfig {
    pub radio: Radio,
    /// MMDVM mode name → enabled.
    pub modes: BTreeMap<String, bool>,
    pub station: StationSettings,
}

impl StationConfig {
    #[must_use]
    pub fn from_config(config: &Config) -> Self {
        Self {
            radio: Radio {
                rx_frequency_hz: config.rf.rx_frequency_hz,
                tx_frequency_hz: config.rf.tx_frequency_hz,
                duplex: config.station.duplex,
            },
            // The modes FerroSpot configures, by MMDVM-Host's name for them.
            // M17 is listed only on a radio that runs it (the SX1255, where
            // DMR and YSF are always off), from the config alone; D-Star
            // (decision 79) only once it is on, so a hotspot without it shows
            // what it always did.
            modes: {
                let mut modes: BTreeMap<String, bool> = [
                    ("DMR".to_owned(), config.dmr.enabled),
                    ("YSF".to_owned(), config.ysf.enabled),
                ]
                .into();
                if matches!(config.modem, Modem::Sx1255(_)) {
                    modes.insert("M17".to_owned(), config.m17.enabled);
                }
                if config.dstar.enabled {
                    modes.insert("D-Star".to_owned(), true);
                }
                modes
            },
            station: StationSettings::from_config(config),
        }
    }
}

/// [`NetworkLink::state`] of a logged-in network.
const LOGGED_IN: &str = "logged_in";

/// `DMRGateway`'s status text once a network has accepted the login.
const LOGGED_IN_PREFIX: &str = "Logged into DMR Network: ";

/// The login state for an upstream `link` action: `linking` is what
/// `DMRGateway` sends once logged in (`writeJSONLink(name, true)`).
/// An action the pinned schema doesn't list reads `unknown`.
fn login_state(action: &str) -> String {
    match action {
        "linking" => LOGGED_IN,
        "unlinked" => "unlinked",
        "failed" => "failed",
        _ => "unknown",
    }
    .to_owned()
}

fn u64_of(v: &Value, key: &str) -> Option<u64> {
    v.get(key).and_then(Value::as_u64)
}

impl Snapshot {
    /// Set (or clear, without a valid config) what comes from the config.
    /// Returns whether anything changed.
    pub fn set_config(&mut self, config: Option<&StationConfig>) -> bool {
        let radio = config.map(|c| c.radio.clone());
        let mut changed = self.radio != radio;
        self.radio = radio;
        let station = config.map(|c| c.station.clone());
        changed |= self.station != station;
        // No D-Star, no notice about its headers (#633).
        if station.as_ref().is_none_or(|s| s.dstar.is_none()) {
            changed |= self.dstar_ignored.take().is_some();
        }
        self.station = station;
        let enabled: BTreeMap<String, bool> = config.map_or_default(|c| c.modes.clone());
        let before = self.modes.len();
        self.modes.retain(|m, _| enabled.contains_key(m));
        changed |= self.modes.len() != before;
        for (mode, on) in enabled {
            match self.modes.get_mut(&mode) {
                Some(state) if state.enabled == on => {}
                Some(state) => {
                    state.enabled = on;
                    changed = true;
                }
                None => {
                    self.modes.insert(
                        mode,
                        ModeState {
                            enabled: on,
                            supported: None,
                            fault: None,
                        },
                    );
                    changed = true;
                }
            }
        }
        self.refresh_modes() || changed
    }

    /// Fold the station-state parts of a `Modem` message body (the open
    /// state and problem are folded by the caller).
    pub(super) fn modem_info(&mut self, body: &Value, ts: &str) -> bool {
        let before = self.modem.clone();
        if body.get("description").is_some() || body.get("protocol").is_some() {
            // A full report (modem opened, or the reply to `modem`).
            let modes = body.get("modes").and_then(Value::as_array).map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .take(MAX_MODEM_MODES)
                    .map(sanitize_str)
                    .collect()
            });
            let port = match body.get("port") {
                Some(Value::String(s)) => Some(sanitize_str(s)),
                Some(Value::Number(n)) => n.as_u64().map(|p| p.to_string()),
                _ => None,
            };
            self.modem = Some(ModemInfo {
                protocol: u64_of(body, "protocol"),
                firmware: str_of(body, "description"),
                cpu: str_of(body, "cpu"),
                modes,
                connection: str_of(body, "connection"),
                port,
                speed: u64_of(body, "speed"),
                address: str_of(body, "address"),
                unknown_protocol: None,
                overflows: None,
            });
        }
        if body.get("problem").is_some() {
            self.modem.get_or_insert_default().unknown_protocol = u64_of(body, "unknown_protocol");
        }
        if let Some(o) = body.get("overflows") {
            self.modem.get_or_insert_default().overflows = Some(Overflows {
                adc: u64_of(o, "adc").unwrap_or_default(),
                dac: u64_of(o, "dac").unwrap_or_default(),
                rx: u64_of(o, "rx").unwrap_or_default(),
                tx: u64_of(o, "tx").unwrap_or_default(),
                polls: u64_of(body, "polls"),
                at: ts.to_owned(),
            });
        }
        let changed = self.modem != before;
        self.refresh_modes() || changed
    }

    /// Whether a network may be (or already is) in [`Snapshot::dmr_networks`].
    fn dmr_network_fits(&self, network: &str) -> bool {
        !network.is_empty()
            && (self.dmr_networks.contains_key(network) || self.dmr_networks.len() < MAX_NETWORKS)
    }

    /// Fold a `DMRGateway` `link` message.
    pub(super) fn dmr_link(&mut self, body: &Value, ts: &str) -> bool {
        let (Some(action), Some(network)) = (str_of(body, "action"), str_of(body, "network"))
        else {
            return false;
        };
        if !self.dmr_network_fits(&network) {
            return false;
        }
        let next = NetworkLink {
            state: login_state(&action),
            action,
            reason: str_of(body, "reason"),
            module: str_of(body, "module"),
            since: ts.to_owned(),
        };
        if self.dmr_networks.get(&network) == Some(&next) {
            return false;
        }
        self.dmr_networks.insert(network, next);
        true
    }

    /// Fold a `DMRGateway` `status` message. `Logged into DMR Network:
    /// <name>` marks that network logged in, also when its `link` message
    /// hasn't arrived (or never will, from a build without it).
    /// `DMRGateway is stopping` / `is starting` mark every network
    /// `unlinked` (reason `stopped` / `starting`): the gateway sends no
    /// `link` message when it stops, so its retained `linking` would
    /// otherwise claim a login that is gone. The failure texts are left to
    /// the `link` messages, which carry the reason.
    pub(super) fn dmr_status(&mut self, body: &Value, ts: &str) -> bool {
        let Some(message) = raw_str_of(body, "message") else {
            return false;
        };
        let restart = match message {
            "DMRGateway is stopping" => Some("stopped"),
            "DMRGateway is starting" => Some("starting"),
            _ => None,
        };
        if let Some(reason) = restart {
            let mut changed = false;
            for link in self.dmr_networks.values_mut() {
                if link.state != "unlinked" || link.reason.as_deref() != Some(reason) {
                    *link = NetworkLink {
                        action: "unlinked".to_owned(),
                        state: "unlinked".to_owned(),
                        reason: Some(reason.to_owned()),
                        module: None,
                        since: ts.to_owned(),
                    };
                    changed = true;
                }
            }
            return changed;
        }
        let Some(network) = message
            .strip_prefix(LOGGED_IN_PREFIX)
            .map(super::sanitize_trimmed)
        else {
            return false;
        };
        if !self.dmr_network_fits(&network) {
            return false;
        }
        if self
            .dmr_networks
            .get(&network)
            .is_some_and(|n| n.state == LOGGED_IN)
        {
            return false;
        }
        self.dmr_networks.insert(
            network,
            NetworkLink {
                action: "linking".to_owned(),
                state: LOGGED_IN.to_owned(),
                reason: Some("network".to_owned()),
                module: None,
                since: ts.to_owned(),
            },
        );
        true
    }

    /// Fold a `YSFGateway` `link` message.
    pub(super) fn ysf_gateway_link(
        &mut self,
        body: &Value,
        ts: &str,
        names: Option<&dyn super::TargetNames>,
    ) -> bool {
        let Some(action) = str_of(body, "action") else {
            return false;
        };
        // YSFGateway pads YSF reflector names to 16 characters (#192).
        let reflector = trimmed_str_of(body, "reflector");
        let found = reflector
            .as_deref()
            .zip(names)
            .and_then(|(r, names)| names.reflector(r))
            .unwrap_or_default();
        let next = Some(YsfGatewayLink {
            action,
            reason: str_of(body, "reason"),
            reflector,
            protocol: str_of(body, "protocol"),
            reflector_id: found.id,
            reflector_name: Some(found.name).filter(|n| !n.is_empty()),
            reflector_description: found.description,
            since: ts.to_owned(),
        });
        if self.ysf_gateway == next {
            return false;
        }
        self.ysf_gateway = next;
        true
    }

    /// Recompute each mode's `supported` and `fault` from the modem state
    /// and MMDVM-Host's mode.
    pub(super) fn refresh_modes(&mut self) -> bool {
        let supported_modes = self.modem.as_ref().and_then(|m| m.modes.as_ref());
        let modem_fault = match (self.modem_open, self.modem_problem.as_deref()) {
            (_, Some(problem)) => Some(problem.to_owned()),
            (Some(false), None) => Some("modem_closed".to_owned()),
            _ => None,
        };
        let host_error = self.mode.as_deref() == Some("error");
        let mut changed = false;
        for (name, state) in &mut self.modes {
            let supported = supported_modes.map(|m| m.iter().any(|x| x == name));
            let fault = if state.enabled {
                modem_fault
                    .clone()
                    .or_else(|| (supported == Some(false)).then(|| "unsupported".to_owned()))
                    .or_else(|| host_error.then(|| "error".to_owned()))
            } else {
                None
            };
            if state.supported != supported || state.fault != fault {
                state.supported = supported;
                state.fault = fault;
                changed = true;
            }
        }
        let kind = self.station.as_ref().map(|s| s.modem.as_str());
        let capabilities = capabilities::Capabilities(capabilities::all(capabilities::radio_of(
            kind,
            self.modem.as_ref(),
        )));
        if self.capabilities != capabilities {
            self.capabilities = capabilities;
            changed = true;
        }
        changed
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use ferrospot_sim::schema::Schema;
    use serde_json::json;

    use super::*;

    /// The pinned upstream schema for a service's `<service>/json` topic.
    fn schema(service: &str) -> Schema {
        let rel = match service {
            "mmdvm-host" => "MMDVMHost/schema.json",
            "dmr-gateway" => "DMRGateway/schema.json",
            "ysf-gateway" => "YSFClients/YSFGateway/schema.json",
            "mmdvm-display" => "MMDVM-Display/schema.json",
            other => panic!("no schema for {other}"), // coverage: ignore assertion arm, only reached when a test names an unknown service
        };
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../upstream")
            .join(rel);
        let text = std::fs::read_to_string(&path).unwrap_or_else(|e| {
            // coverage: ignore-start assertion arm, only reached when the upstream submodules are missing
            panic!(
                "{}: {e} (initialise submodules: git submodule update --init)",
                path.display()
            )
            // coverage: ignore-end
        });
        Schema::parse(&text).unwrap()
    }

    /// Apply a message after checking it against the pinned upstream schema,
    /// so every fixture here is a shape upstream really publishes.
    fn apply(s: &mut Snapshot, service: &str, msg: &Value) -> bool {
        let errs = schema(service).check(msg);
        assert!(
            errs.is_empty(),
            "{msg} does not match {service}'s schema: {errs:?}"
        );
        s.apply(service, &serde_json::to_vec(msg).unwrap(), "now")
    }

    #[test]
    fn sx1255_config_lists_m17_and_its_radio() {
        let text = include_str!("../../../../examples/sx1255.toml");
        let mut config = ferrospot_config::load_toml(text).unwrap();
        let station = StationConfig::from_config(&config);
        assert_eq!(
            station.modes,
            BTreeMap::from([
                ("DMR".to_owned(), false),
                ("M17".to_owned(), true),
                ("YSF".to_owned(), false),
            ])
        );
        assert_eq!(station.station.modem, "sx1255");
        assert_eq!(
            station.station.modem_port.as_deref(),
            Some("/dev/spidev0.0")
        );
        config.m17.enabled = false;
        assert_eq!(
            StationConfig::from_config(&config).modes.get("M17"),
            Some(&false)
        );
        // An MMDVM modem doesn't list M17 at all.
        let mmdvm = include_str!("../../../../examples/ferrospot.toml");
        let modes = StationConfig::from_config(&ferrospot_config::load_toml(mmdvm).unwrap()).modes;
        assert!(!modes.contains_key("M17"));
    }

    #[test]
    fn display_status_only_marks_the_display_as_heard() {
        let mut s = Snapshot::default();
        let status = json!({"status": {"timestamp": "2026-12-19 17:00:00.000", "message": "MMDVM-Display started"}});
        assert!(apply(&mut s, "mmdvm-display", &status));
        assert_eq!(
            s.services.get("mmdvm-display").map(String::as_str),
            Some("2026-12-19 17:00:00.000")
        );
        assert_eq!(s.services.len(), 1);
        // It reads MMDVM-Host's topics but can't speak for it (#217).
        s.apply(
            "mmdvm-display",
            br#"{"MMDVM":{"mode":"DMR","timestamp":"t2"},"Modem":{"open":false,"timestamp":"t2"}}"#,
            "now",
        );
        assert_eq!(s.mode, None);
        assert_eq!(s.modem_open, None);
        assert!(s.last_heard.is_empty());
    }

    fn config(dmr: bool, ysf: bool, duplex: bool) -> StationConfig {
        StationConfig {
            radio: Radio {
                rx_frequency_hz: 438_800_000,
                tx_frequency_hz: if duplex { 431_200_000 } else { 438_800_000 },
                duplex,
            },
            modes: [("DMR".to_owned(), dmr), ("YSF".to_owned(), ysf)].into(),
            station: StationSettings {
                dmr_id: 3_137_136,
                modem: "serial".to_owned(),
                modem_port: Some("/dev/ttyAMA0".to_owned()),
                dmr: dmr.then(|| DmrSettings {
                    color_code: 1,
                    slots: if duplex { vec![1, 2] } else { vec![2] },
                    networks: vec![DmrMaster {
                        name: "BrandMeister".to_owned(),
                        enabled: true,
                        address: "3104.master.brandmeister.network".to_owned(),
                        port: 62031,
                        id: Some(313_713_601),
                    }],
                    tg_names: true,
                    parrot: Vec::new(),
                }),
                dstar: None,
                lookup: LookupSite::Qrz,
                radioid: None,
                check_as: None,
            },
        }
    }

    fn uart_report() -> Value {
        json!({"Modem": {"timestamp": "t1", "open": true, "protocol": 2,
            "description": "MMDVM_HS_Hat-v1.6.1 (simulated)", "cpu": "STM32",
            "modes": ["DMR", "YSF"], "connection": "uart",
            "port": "/dev/ttyAMA0", "speed": 115_200}})
    }

    #[test]
    fn full_modem_report_fills_modem_info() {
        let mut s = Snapshot::default();
        assert!(apply(&mut s, "mmdvm-host", &uart_report()));
        let m = s.modem.clone().unwrap();
        assert_eq!(m.protocol, Some(2));
        assert_eq!(
            m.firmware.as_deref(),
            Some("MMDVM_HS_Hat-v1.6.1 (simulated)")
        );
        assert_eq!(m.cpu.as_deref(), Some("STM32"));
        assert_eq!(m.modes, Some(vec!["DMR".to_owned(), "YSF".to_owned()]));
        assert_eq!(m.connection.as_deref(), Some("uart"));
        assert_eq!(m.port.as_deref(), Some("/dev/ttyAMA0"));
        assert_eq!(m.speed, Some(115_200));
        // The same report again changes nothing.
        assert!(!apply(&mut s, "mmdvm-host", &uart_report()));
    }

    #[test]
    fn udp_modem_port_is_an_integer_upstream() {
        let mut s = Snapshot::default();
        let msg = json!({"Modem": {"timestamp": "t1", "open": true, "protocol": 1,
            "description": "MMDVM", "modes": ["DMR"], "connection": "udp",
            "address": "127.0.0.1", "port": 3335}});
        apply(&mut s, "mmdvm-host", &msg);
        let m = s.modem.unwrap();
        assert_eq!(m.port.as_deref(), Some("3335"));
        assert_eq!(m.address.as_deref(), Some("127.0.0.1"));
    }

    #[test]
    fn null_modem_report_has_no_port() {
        let mut s = Snapshot::default();
        // The simulator's modem, as MMDVM-Host reports a null modem.
        let mut msg = json!({"Modem": ferrospot_sim::scenario::modem_info()});
        apply(&mut s, "mmdvm-host", &msg);
        let m = s.modem.clone().unwrap();
        assert_eq!(m.connection.as_deref(), Some("null"));
        assert_eq!(
            (m.port, m.speed, m.address, m.cpu),
            (None, None, None, None)
        );
        // A report without `modes` leaves support unknown; a port that is
        // neither a string nor a positive integer is dropped.
        msg["Modem"].as_object_mut().unwrap().remove("modes");
        msg["Modem"]["port"] = json!(-1);
        s.apply("mmdvm-host", &serde_json::to_vec(&msg).unwrap(), "now");
        let m = s.modem.unwrap();
        assert_eq!(m.modes, None);
        assert_eq!(m.port, None);
    }

    #[test]
    fn incomplete_or_repeated_link_messages_change_nothing() {
        let mut s = Snapshot::default();
        for msg in [
            br#"{"link":{"timestamp":"t","network":"BrandMeister"}}"#.as_slice(),
            br#"{"link":{"timestamp":"t","action":"linking"}}"#,
            br#"{"link":{"timestamp":"t","action":"linking","network":""}}"#,
        ] {
            s.apply("dmr-gateway", msg, "now");
        }
        assert!(s.dmr_networks.is_empty());
        s.apply(
            "dmr-gateway",
            br#"{"link":{"timestamp":"t","action":"rebooting","network":"TGIF"}}"#,
            "now",
        );
        assert_eq!(s.dmr_networks["TGIF"].state, "unknown");
        let ok = json!({"link": {"timestamp": "t", "action": "linking", "network": "TGIF"}});
        assert!(apply(&mut s, "dmr-gateway", &ok));
        assert!(!apply(&mut s, "dmr-gateway", &ok), "same state again");

        s.apply("ysf-gateway", br#"{"link":{"timestamp":"t"}}"#, "now");
        assert_eq!(s.ysf_gateway, None);
        let y = json!({"link": {"timestamp": "t", "action": "unlinked", "reason": "user"}});
        assert!(apply(&mut s, "ysf-gateway", &y));
        assert!(!apply(&mut s, "ysf-gateway", &y), "same state again");
    }

    #[test]
    fn modem_drop_keeps_firmware_and_overflows_are_kept() {
        let mut s = Snapshot::default();
        apply(&mut s, "mmdvm-host", &uart_report());
        // A modem that stops answering: `open` false only.
        assert!(apply(
            &mut s,
            "mmdvm-host",
            &json!({"Modem": {"timestamp": "t2", "open": false}})
        ));
        assert_eq!(s.modem_open, Some(false));
        assert!(s.modem.as_ref().unwrap().firmware.is_some());
        apply(
            &mut s,
            "mmdvm-host",
            &json!({"Modem": {"timestamp": "t3", "open": true}}),
        );
        assert!(apply(
            &mut s,
            "mmdvm-host",
            &json!({"Modem": {"timestamp": "t4", "open": true,
                "overflows": {"adc": 3, "dac": 0, "rx": 1, "tx": 0}, "polls": 40}})
        ));
        let o = s.modem.as_ref().unwrap().overflows.clone().unwrap();
        assert_eq!((o.adc, o.dac, o.rx, o.tx, o.polls), (3, 0, 1, 0, Some(40)));
        assert_eq!(o.at, "t4");
        assert_eq!(s.modem_open, Some(true));
        assert!(s.modem.as_ref().unwrap().firmware.is_some());
    }

    const STATION: &str = r#"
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
color_code = 3
[[dmr.networks]]
name = "BM"
address = "3104.master.brandmeister.network"
password = "secret-not-in-snapshot"
id = 313713601
options = "TS2=91"
[[dmr.networks]]
name = "TGIF"
enabled = false
address = "tgif.network"
port = 62031
id = 3137136
[ysf]
enabled = false
"#;

    #[test]
    fn station_settings_come_from_the_config_without_secrets() {
        let config = ferrospot_config::load_toml(STATION).unwrap();
        let st = StationSettings::from_config(&config);
        assert_eq!(st.dmr_id, 3_137_136);
        assert_eq!(st.modem, "serial");
        assert_eq!(st.modem_port.as_deref(), Some("/dev/ttyAMA0"));
        assert_eq!(st.lookup, LookupSite::Qrz, "no [web] lookup: QRZ.com");
        let dmr = st.dmr.clone().unwrap();
        assert_eq!(dmr.color_code, 3);
        assert_eq!(dmr.slots, [1, 2], "duplex carries both slots");
        assert_eq!(dmr.networks.len(), 2);
        assert_eq!(dmr.networks[0].name, "BM");
        assert_eq!(dmr.networks[0].id, Some(313_713_601), "ESSID kept");
        assert!(dmr.networks[0].enabled);
        assert_eq!(
            dmr.networks[1].id, None,
            "the station's own ID is not repeated"
        );
        assert!(!dmr.networks[1].enabled);
        // A hotspot suffix is shown as the login it builds (#622), and
        // follows the station ID.
        let essid = STATION.replace("id = 313713601", "essid = 1");
        let mut suffixed = ferrospot_config::load_toml(&essid).unwrap();
        let from_essid = StationSettings::from_config(&suffixed).dmr.unwrap();
        assert_eq!(from_essid.networks[0].id, Some(313_713_601));
        suffixed.station.dmr_id = 1_234_567;
        let moved = StationSettings::from_config(&suffixed).dmr.unwrap();
        assert_eq!(moved.networks[0].id, Some(123_456_701));
        let json = serde_json::to_string(&st).unwrap();
        assert!(!json.contains("secret"), "{json}");
        assert!(!json.contains("TS2=91"), "{json}");

        // Simplex, no modem, DMR off.
        let simplex = STATION
            .replace("duplex = true", "duplex = false")
            .replace("tx_frequency_hz = 433650000", "tx_frequency_hz = 438650000")
            .replace(
                "kind = \"serial\"\nport = \"/dev/ttyAMA0\"",
                "kind = \"null\"",
            );
        let mut config = ferrospot_config::load_toml(&simplex).unwrap();
        let st = StationSettings::from_config(&config);
        assert_eq!((st.modem.as_str(), st.modem_port), ("null", None));
        assert_eq!(st.dmr.unwrap().slots, [2], "a simplex hotspot carries TS2");
        config.dmr.enabled = false;
        assert_eq!(StationSettings::from_config(&config).dmr, None);

        // The snapshot follows the config.
        let mut s = Snapshot::default();
        assert!(s.set_config(Some(&StationConfig::from_config(&config))));
        assert_eq!(s.station.as_ref().unwrap().dmr_id, 3_137_136);
        assert!(s.set_config(None));
        assert_eq!(s.station, None);
    }

    #[test]
    fn station_settings_say_where_the_parrot_call_goes() {
        let mut config = ferrospot_config::load_toml(STATION).expect("the station config loads");
        // BM passes no private calls: no route, and no key in the JSON.
        let st = StationSettings::from_config(&config);
        assert_eq!(st.dmr.as_ref().expect("DMR is on").parrot, []);
        let json = serde_json::to_value(&st).expect("station settings serialize");
        assert_eq!(json["dmr"].get("parrot"), None);
        config.dmr.networks[0].pass_all_pc = vec![2];
        let json = serde_json::to_value(StationSettings::from_config(&config))
            .expect("station settings serialize");
        assert_eq!(
            json["dmr"]["parrot"],
            json!([{ "slot": 2, "private_call": 9990, "network": "BM" }])
        );
    }

    #[test]
    fn modes_follow_config_modem_and_host() {
        let mut s = Snapshot::default();
        assert!(s.set_config(Some(&config(true, false, true))));
        assert!(!s.set_config(Some(&config(true, false, true))), "no change");
        assert_eq!(s.radio.as_ref().unwrap().tx_frequency_hz, 431_200_000);
        assert!(s.radio.as_ref().unwrap().duplex);
        assert_eq!(
            s.modes["DMR"],
            ModeState {
                enabled: true,
                supported: None,
                fault: None
            }
        );
        // The firmware only does DMR.
        let mut report = uart_report();
        report["Modem"]["modes"] = json!(["DMR"]);
        apply(&mut s, "mmdvm-host", &report);
        assert_eq!(s.modes["DMR"].supported, Some(true));
        assert_eq!(s.modes["YSF"].supported, Some(false));
        assert_eq!(s.modes["YSF"].fault, None, "disabled modes have no fault");
        assert!(s.set_config(Some(&config(true, true, true))));
        assert_eq!(s.modes["YSF"].fault.as_deref(), Some("unsupported"));

        // MMDVM-Host's error mode.
        apply(
            &mut s,
            "mmdvm-host",
            &json!({"MMDVM": {"timestamp": "t2", "mode": "error"}}),
        );
        assert_eq!(s.modes["DMR"].fault.as_deref(), Some("error"));
        apply(
            &mut s,
            "mmdvm-host",
            &json!({"MMDVM": {"timestamp": "t3", "mode": "idle"}}),
        );
        assert_eq!(s.modes["DMR"].fault, None);

        // The modem can't be set up: every enabled mode is faulted.
        apply(
            &mut s,
            "mmdvm-host",
            &json!({"Modem": {"timestamp": "t4", "open": false, "problem": "freq"}}),
        );
        assert_eq!(s.modes["DMR"].fault.as_deref(), Some("freq"));
        apply(
            &mut s,
            "mmdvm-host",
            &json!({"Modem": {"timestamp": "t5", "open": false}}),
        );
        assert_eq!(s.modes["DMR"].fault.as_deref(), Some("modem_closed"));

        // Without a config the config-derived state goes.
        assert!(s.set_config(None));
        assert_eq!(s.radio, None);
        assert!(s.modes.is_empty());
    }

    #[test]
    fn unknown_protocol_is_reported() {
        let mut s = Snapshot::default();
        s.set_config(Some(&config(true, true, false)));
        apply(
            &mut s,
            "mmdvm-host",
            &json!({"Modem": {"timestamp": "t1", "open": false, "problem": "protocol",
                "unknown_protocol": 3}}),
        );
        assert_eq!(s.modem_problem.as_deref(), Some("protocol"));
        assert_eq!(s.modem.as_ref().unwrap().unknown_protocol, Some(3));
        assert_eq!(s.modes["YSF"].fault.as_deref(), Some("protocol"));
    }

    #[test]
    fn dmr_network_auth_failure_then_login() {
        let mut s = Snapshot::default();
        let failed = json!({"link": {"timestamp": "t1", "action": "failed", "reason": "auth",
            "network": "BrandMeister"}});
        assert!(apply(&mut s, "dmr-gateway", &failed));
        let n = &s.dmr_networks["BrandMeister"];
        assert_eq!(n.action, "failed");
        assert_eq!(n.state, "failed");
        assert_eq!(n.reason.as_deref(), Some("auth"));
        assert_eq!(n.since, "t1");
        // DMRGateway sends `linking` once the master accepts the login.
        assert!(apply(
            &mut s,
            "dmr-gateway",
            &json!({"link": {"timestamp": "t2", "action": "linking", "reason": "network",
                "network": "BrandMeister"}})
        ));
        assert_eq!(s.dmr_networks["BrandMeister"].action, "linking");
        assert_eq!(s.dmr_networks["BrandMeister"].state, "logged_in");
        // XLX names the reflector and module.
        apply(
            &mut s,
            "dmr-gateway",
            &json!({"link": {"timestamp": "t3", "action": "linking", "reason": "network",
                "network": "XLX950", "module": "D"}}),
        );
        assert_eq!(s.dmr_networks["XLX950"].module.as_deref(), Some("D"));
        assert_eq!(s.dmr_networks.len(), 2);
        // A free-text status message doesn't change the link state.
        apply(
            &mut s,
            "dmr-gateway",
            &json!({"status": {"timestamp": "t4",
                "message": "Failed login into DMR Network: BrandMeister"}}),
        );
        assert_eq!(s.dmr_networks["BrandMeister"].action, "linking");
    }

    /// `dmr-gateway/json` messages as the Pi 5 test bed's `DMRGateway`
    /// published them on 2026-12-19 (`BrandMeister`, network name `BM`): a
    /// login, a restart, and the login after it (#193).
    const TEST_BED_LOGIN: &[&str] = &[
        r#"{"status":{"message":"Logged into DMR Network: BM","timestamp":"2026-12-19T04:30:34.623Z"}}"#,
        r#"{"link":{"action":"linking","network":"BM","reason":"network","timestamp":"2026-12-19T04:30:34.623Z"}}"#,
        r#"{"status":{"message":"DMRGateway is stopping","timestamp":"2026-12-19T05:43:19.684Z"}}"#,
        r#"{"status":{"message":"Logged into DMR Network: BM","timestamp":"2026-12-19T05:43:34.322Z"}}"#,
        r#"{"link":{"action":"linking","network":"BM","reason":"network","timestamp":"2026-12-19T05:43:34.322Z"}}"#,
    ];

    fn test_bed(i: usize) -> Value {
        serde_json::from_str(TEST_BED_LOGIN[i]).unwrap()
    }

    #[test]
    fn brandmeister_login_from_the_test_bed_reads_logged_in() {
        let mut s = Snapshot::default();
        assert!(apply(&mut s, "dmr-gateway", &test_bed(0)));
        let bm = s.dmr_networks["BM"].clone();
        assert_eq!(bm.state, "logged_in");
        assert_eq!(bm.action, "linking");
        assert_eq!(bm.since, "2026-12-19T04:30:34.623Z");
        // The `link` message right after it says the same: no change.
        assert!(!s.dmr_link(&test_bed(1)["link"], "2026-12-19T04:30:34.623Z"));
        apply(&mut s, "dmr-gateway", &test_bed(1));
        assert_eq!(s.dmr_networks["BM"], bm);
        let json = serde_json::to_value(&s).unwrap();
        assert_eq!(json["dmr_networks"]["BM"]["state"], "logged_in");

        // The gateway stops without a `link` message: no longer logged in.
        assert!(apply(&mut s, "dmr-gateway", &test_bed(2)));
        let bm = &s.dmr_networks["BM"];
        assert_eq!(
            (bm.state.as_str(), bm.reason.as_deref()),
            ("unlinked", Some("stopped"))
        );
        assert!(!apply(&mut s, "dmr-gateway", &test_bed(2)), "already down");
        let starting = json!({"status": {"timestamp": "t", "message": "DMRGateway is starting"}});
        assert!(apply(&mut s, "dmr-gateway", &starting));
        assert_eq!(s.dmr_networks["BM"].reason.as_deref(), Some("starting"));

        // And logs in again after the restart.
        assert!(apply(&mut s, "dmr-gateway", &test_bed(3)));
        assert_eq!(s.dmr_networks["BM"].state, "logged_in");
        apply(&mut s, "dmr-gateway", &test_bed(4));
        assert_eq!(s.dmr_networks["BM"].state, "logged_in");
        assert_eq!(s.dmr_networks["BM"].since, "2026-12-19T05:43:34.322Z");

        // FerroSpot starting later sees only the retained `link` message.
        let mut later = Snapshot::default();
        assert!(apply(&mut later, "dmr-gateway", &test_bed(4)));
        assert_eq!(later.dmr_networks["BM"].state, "logged_in");
    }

    #[test]
    fn other_dmr_gateway_status_texts_change_no_login_state() {
        let mut s = Snapshot::default();
        // A restart with no network known yet changes nothing.
        assert!(!s.dmr_status(&test_bed(2)["status"], "t"));
        for message in [
            "Opening DMR Network: BM",
            "Failed login into DMR Network: BM",
            "Logged into DMR Network: ",
            "Logged into DMR Network:  \u{1b} ",
        ] {
            let msg = json!({"status": {"timestamp": "t", "message": message}});
            assert!(!s.dmr_status(&msg["status"], "t"), "{message}");
        }
        assert!(!s.dmr_status(&json!({"timestamp": "t"}), "t"), "no message");
        assert!(s.dmr_networks.is_empty());
        // Only DMRGateway's status counts.
        s.apply("mmdvm-host", TEST_BED_LOGIN[0].as_bytes(), "now");
        assert!(s.dmr_networks.is_empty());
        // At the cap, a login of a network not yet known is dropped, one of
        // a known network is not.
        for i in 0..MAX_NETWORKS {
            let msg = json!({"link": {"timestamp": "t", "action": "failed",
                "network": format!("Net{i}")}});
            apply(&mut s, "dmr-gateway", &msg);
        }
        let login = |n: &str| json!({"timestamp": "t2", "message": format!("Logged into DMR Network: {n}")});
        assert!(!s.dmr_status(&login("BM"), "t2"));
        assert!(s.dmr_status(&login("Net3"), "t2"));
        assert_eq!(s.dmr_networks["Net3"].state, "logged_in");
        assert_eq!(s.dmr_networks.len(), MAX_NETWORKS);
    }

    #[test]
    fn dmr_networks_are_bounded_and_origin_checked() {
        let mut s = Snapshot::default();
        for i in 0..(MAX_NETWORKS + 4) {
            let msg = json!({"link": {"timestamp": "t", "action": "linking",
                "network": format!("Net{i}")}});
            apply(&mut s, "dmr-gateway", &msg);
        }
        assert_eq!(s.dmr_networks.len(), MAX_NETWORKS);
        // A known network is still updated at the cap.
        apply(
            &mut s,
            "dmr-gateway",
            &json!({"link": {"timestamp": "t", "action": "unlinked", "network": "Net0"}}),
        );
        assert_eq!(s.dmr_networks["Net0"].action, "unlinked");
        // Only DMRGateway's messages are DMR network state.
        let mut s = Snapshot::default();
        let spoof = br#"{"link":{"timestamp":"t","action":"failed","network":"BrandMeister"}}"#;
        s.apply("mmdvm-host", spoof, "now");
        s.apply("ysf-gateway", spoof, "now");
        assert!(s.dmr_networks.is_empty());
        // And only YSFGateway's are YSF link state.
        let mut s = Snapshot::default();
        s.apply(
            "dmr-gateway",
            br#"{"link":{"timestamp":"t","action":"linking","reflector":"FCS00120"}}"#,
            "now",
        );
        assert_eq!(s.ysf_gateway, None);
    }

    #[test]
    fn ysf_gateway_link_state() {
        let mut s = Snapshot::default();
        apply(
            &mut s,
            "ysf-gateway",
            &json!({"link": {"timestamp": "t1", "action": "linking", "reason": "startup",
                "reflector": "FCS00120", "protocol": "fcs"}}),
        );
        let y = s.ysf_gateway.clone().unwrap();
        assert_eq!(y.action, "linking");
        assert_eq!(y.reason.as_deref(), Some("startup"));
        assert_eq!(y.protocol.as_deref(), Some("fcs"));
        assert!(apply(
            &mut s,
            "ysf-gateway",
            &json!({"link": {"timestamp": "t2", "action": "failed", "reflector": "FCS00120"}})
        ));
        assert_eq!(s.ysf_gateway.as_ref().unwrap().action, "failed");
        assert_eq!(s.ysf_link, None);
    }

    /// #192: YSFGateway sends a YSF reflector's name padded to 16
    /// characters; the snapshot carries it without the padding.
    #[test]
    fn ysf_reflector_names_lose_their_padding() {
        let mut s = Snapshot::default();
        apply(
            &mut s,
            "ysf-gateway",
            &json!({"link": {"timestamp": "t1", "action": "linking", "reason": "startup",
                "reflector": "US-KCWIDE       ", "protocol": "ysf"}}),
        );
        assert_eq!(
            s.ysf_gateway.unwrap().reflector.as_deref(),
            Some("US-KCWIDE")
        );
        assert_eq!(s.ysf_link.as_deref(), Some("US-KCWIDE"));
    }

    #[test]
    fn strings_are_clamped() {
        let long = format!("\x1b[31m{}", "A".repeat(500));
        let mut s = Snapshot::default();
        let msg = json!({"Modem": {"timestamp": "t", "open": true, "protocol": 2,
            "description": long, "port": long, "modes": [long, "DMR"]}});
        s.apply("mmdvm-host", &serde_json::to_vec(&msg).unwrap(), "now");
        let link = json!({"link": {"timestamp": "t", "action": "failed", "network": long,
            "reason": long}});
        s.apply("dmr-gateway", &serde_json::to_vec(&link).unwrap(), "now");
        let m = s.modem.unwrap();
        let (name, net) = s.dmr_networks.iter().next().unwrap();
        for v in [
            m.firmware.as_deref().unwrap(),
            m.port.as_deref().unwrap(),
            m.modes.as_ref().unwrap()[0].as_str(),
            name.as_str(),
            net.reason.as_deref().unwrap(),
        ] {
            assert!(v.chars().count() <= super::super::MAX_FIELD_LEN);
            assert!(!v.chars().any(char::is_control));
        }
    }

    /// Fold a simulator scenario into a snapshot, as the feed does.
    fn replay(variant: ferrospot_sim::scenario::Variant, seconds: f64) -> Snapshot {
        let mut s = Snapshot::default();
        s.set_config(Some(&config(true, true, false)));
        for rec in ferrospot_sim::scenario::generate_variant(9, variant, seconds) {
            let (topic, payload) = rec.event.into_mqtt().unwrap();
            let service = topic.strip_suffix("/json").unwrap();
            s.apply(service, &serde_json::to_vec(&payload).unwrap(), "now");
        }
        s
    }

    #[test]
    fn simulated_network_auth_failure_shows_in_the_snapshot() {
        use ferrospot_sim::scenario::Variant;
        let s = replay(Variant::NetworkAuthFailure, 120.0);
        let bm = &s.dmr_networks["BrandMeister"];
        assert_eq!(
            (bm.action.as_str(), bm.reason.as_deref()),
            ("failed", Some("auth"))
        );
        let ok = replay(Variant::Normal, 120.0);
        assert_eq!(ok.dmr_networks["BrandMeister"].action, "linking");
        assert_eq!(ok.dmr_networks["BrandMeister"].state, "logged_in");
    }

    #[test]
    fn simulated_modem_fault_shows_in_the_snapshot() {
        use ferrospot_sim::scenario::Variant;
        // 30 s in: overflows reported, the modem is closed for 20 s.
        let down = replay(Variant::ModemFault, 40.0);
        assert_eq!(down.modem_open, Some(false));
        assert_eq!(down.modes["DMR"].fault.as_deref(), Some("modem_closed"));
        assert!(down.modem.as_ref().unwrap().overflows.is_some());
        assert!(down.modem.as_ref().unwrap().firmware.is_some());
        let back = replay(Variant::ModemFault, 60.0);
        assert_eq!(back.modem_open, Some(true));
        assert_eq!(back.modes["DMR"].fault, None);
    }

    /// The JSON the server sends, shared with the web `Snapshot` type's test
    /// (`web/src/feed.test.ts`), so both sides agree on the field names.
    /// Regenerate with `UPDATE_GOLDEN=1 cargo test`, then review the diff.
    #[test]
    fn snapshot_json_matches_the_web_fixture() {
        let mut s = Snapshot::default();
        s.set_config(Some(&config(true, true, true)));
        apply(&mut s, "mmdvm-host", &uart_report());
        apply(
            &mut s,
            "mmdvm-host",
            &json!({"Modem": {"timestamp": "2026-12-16T16:40:10.000Z", "open": true,
                "overflows": {"adc": 2, "dac": 0, "rx": 0, "tx": 1}, "polls": 40}}),
        );
        apply(
            &mut s,
            "mmdvm-host",
            &json!({"MMDVM": {"timestamp": "2026-12-16T16:40:00.000Z", "mode": "idle"}}),
        );
        apply(
            &mut s,
            "dmr-gateway",
            &json!({"link": {"timestamp": "2026-12-16T16:39:58.000Z", "action": "failed",
                "reason": "auth", "network": "BrandMeister"}}),
        );
        apply(
            &mut s,
            "ysf-gateway",
            &json!({"link": {"timestamp": "2026-12-16T16:39:59.000Z", "action": "linking",
                "reason": "startup", "reflector": "FCS00120", "protocol": "fcs"}}),
        );
        s.connected = true;
        s.host = Some("ferro-pi5".to_owned());
        s.radio_id = Some(crate::radio::RadioId::from_bytes([0x5a; 16]).to_string());
        s.radio_name = Some("ferro-pi5".to_owned());
        let mut text = serde_json::to_string_pretty(&s).unwrap();
        text.push('\n');
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../web/src/fixtures/station-snapshot.json");
        if std::env::var_os("UPDATE_GOLDEN").is_some() {
            // coverage: ignore-start runs only with UPDATE_GOLDEN=1, to regenerate the fixture
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, &text).unwrap();
            // coverage: ignore-end
        }
        let want = std::fs::read_to_string(&path).unwrap();
        assert_eq!(text, want, "regenerate with UPDATE_GOLDEN=1 cargo test");
    }

    /// Worst case: every string at its cap, every list at its cap. Sizes
    /// are of the compact JSON each SSE event carries.
    #[test]
    fn station_state_is_bounded() {
        let long = "W".repeat(500);
        let mut s = Snapshot::default();
        let base = serde_json::to_vec(&s).unwrap().len();
        s.set_config(Some(&StationConfig {
            radio: Radio {
                rx_frequency_hz: 2_000_000_000,
                tx_frequency_hz: 2_000_000_000,
                duplex: true,
            },
            modes: [("DMR".to_owned(), true), ("YSF".to_owned(), true)].into(),
            station: StationSettings {
                dmr_id: u32::MAX,
                modem: "serial".to_owned(),
                // At the validator's caps: port 256 bytes, name 32, host 253.
                modem_port: Some(long[..256].to_owned()),
                dmr: Some(DmrSettings {
                    color_code: 15,
                    slots: vec![1, 2],
                    networks: (0..16)
                        .map(|i| DmrMaster {
                            name: format!("{i:02}{}", &long[..30]),
                            enabled: true,
                            address: long[..253].to_owned(),
                            port: u16::MAX,
                            id: Some(u32::MAX),
                        })
                        .collect(),
                    tg_names: true,
                    parrot: [1, 2]
                        .map(|slot| ParrotRoute {
                            slot,
                            private_call: u32::MAX,
                            network: format!("00{}", &long[..30]),
                        })
                        .to_vec(),
                }),
                dstar: Some(DstarStation {
                    callsign: long[..16].to_owned(),
                    module: "E".to_owned(),
                }),
                // The longest value.
                lookup: LookupSite::Radioid,
                radioid: None,
                check_as: None,
            },
        }));
        // The ID check (#441): the station and every network, each listed
        // for another callsign (the database's are at most 12 bytes).
        s.station.as_mut().expect("set").radioid = Some(IdCheck {
            callsign: long[..8].to_owned(),
            ids: (0..17)
                .map(|i| crate::dmrid::check::IdResult {
                    id: 9_999_999,
                    network: (i > 0).then(|| format!("{i:02}{}", &long[..30])),
                    result: crate::dmrid::check::Verdict::Other,
                    listed: Some(long[..12].to_owned()),
                })
                .collect(),
        });
        let modem = json!({"Modem": {"timestamp": long, "open": false, "protocol": u64::MAX,
            "description": long, "cpu": long, "modes": vec![long.clone(); 50],
            "connection": long, "port": long, "speed": u64::MAX, "address": long,
            "problem": long, "unknown_protocol": u64::MAX,
            "overflows": {"adc": u64::MAX, "dac": u64::MAX, "rx": u64::MAX, "tx": u64::MAX},
            "polls": u64::MAX}});
        s.apply("mmdvm-host", &serde_json::to_vec(&modem).unwrap(), "now");
        for i in 0..100 {
            let link = json!({"link": {"timestamp": long, "action": long, "reason": long,
                "module": long, "network": format!("{i:03}{long}")}});
            s.apply("dmr-gateway", &serde_json::to_vec(&link).unwrap(), "now");
        }
        let ysf = json!({"link": {"timestamp": long, "action": long, "reason": long,
            "reflector": long, "protocol": long}});
        s.apply("ysf-gateway", &serde_json::to_vec(&ysf).unwrap(), "now");
        assert_eq!(s.dmr_networks.len(), MAX_NETWORKS);
        assert_eq!(
            s.modem.as_ref().unwrap().modes.as_ref().unwrap().len(),
            MAX_MODEM_MODES
        );
        let size = serde_json::to_vec(&s).unwrap().len();
        // The config's station facts are bounded by the validator; the rest
        // comes off the bus and is bounded here.
        let station = serde_json::to_vec(&s.station).unwrap().len();
        eprintln!(
            "snapshot without calls: empty {base} B, worst case {size} B ({station} B station facts)"
        );
        assert!(size - station <= 16 * 1024, "{size} B");
        assert!(station <= 8 * 1024, "{station} B");
    }
}
