//! Dashboard feed (FR-9): subscribe to the services' MQTT JSON events and
//! keep a live status snapshot (mode, modem, per-service last seen, last
//! heard). Browsers get the snapshot and then every change over SSE.
//!
//! Event shapes follow the pinned MMDVM-Host and `YSFGateway` sources: each
//! message on `<service>/json` is an object with one top-level key (`DMR`,
//! `YSF`, `MMDVM`, `Modem`, `BER`, `RSSI`, `link`, `status`, …).

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::path::Path;
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use ferrospot_config::model::{DEFAULT_MQTT_TLS_PORT, Mqtt};
use serde::Serialize;
use serde_json::Value;
use tokio::sync::{broadcast, watch};

use self::tls::Tunnel;
use crate::dmrid::{Caller, Lookup};

#[cfg(test)]
mod caller_tests;
pub mod dstar_header;
mod m17;
pub mod names;
pub mod position;
mod station;
pub(crate) mod tls;
#[cfg(test)]
pub(crate) mod tls_tests;

pub use m17::M17GatewayLink;
pub use names::{HostNames, TargetNames};
pub use position::Position;
pub use station::{
    ModeState, ModemInfo, NetworkLink, Radio, StationConfig, StationSettings, YsfGatewayLink,
};

/// Entries kept in the last-heard list.
pub const LAST_HEARD_MAX: usize = 50;

/// Known FerroSpot services permitted in [`Snapshot::services`]; messages from
/// any other are dropped. These are the MQTT names that
/// `ferrospot_config::render` passes to `mqtt_section`, so a gateway added
/// there (P25, NXDN, M17) must be added here too. `mmdvm-display` (#217)
/// connects as its own account, `fsp-display` (`mqtt_section_as`, decision
/// 28); only the time of its last message is kept, for the Services card.
const KNOWN_SERVICES: &[&str] = &[
    "mmdvm-host",
    "dmr-gateway",
    "ysf-gateway",
    "mmdvm-display",
    "m17-gateway",
];

/// m17-gateway's retained state topics: `m17-gateway/state/<type>` for
/// these types, so a restarted feed has the link and modem at once (#275).
const M17_STATE: &str = "m17-gateway/state/";
const M17_STATE_TYPES: &[&str] = &["Modem", "MMDVM", "link", "status"];

/// Maximum length (in Unicode scalar values) of any ingested string field.
const MAX_FIELD_LEN: usize = 128;

/// Maximum incoming/outgoing MQTT packet size (aligned with embedded Mosquitto's
/// `max_packet_size 65536`).
const MAX_PACKET_SIZE: usize = 64 * 1024;

/// Minimum interval between warnings for the same broker connection error.
const WARN_INTERVAL: Duration = Duration::from_secs(60);

/// One call, from its start to its end.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Call {
    pub mode: String,
    /// `rf` (heard on the radio) or `network`.
    pub source: String,
    /// DMR slot, if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slot: Option<u8>,
    /// Callsign when known (YSF, or DMR ID lookup), else the numeric ID.
    pub from: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from_id: Option<u64>,
    /// The caller's first name, from the DMR ID database.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// City, state and country, from the DMR ID database.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    /// Whether the DMR ID database knows the caller; absent when there is
    /// no database yet.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lookup: Option<CallerLookup>,
    /// Talkgroup (`TG 91`), private call target, or for YSF the linked
    /// reflector (network calls) or the DG-ID (`DG-ID 0`).
    pub to: String,
    /// The talkgroup's name (#245, `feed/names.rs`); absent when unknown.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to_name: Option<String>,
    pub started: String,
    /// `None` while the call is active.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_s: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ber_pct: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub loss_pct: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rssi_dbm: Option<i64>,
    /// `start`, `end`, `lost`, `timeout`, `rejected`…
    pub state: String,
    /// Heard from the middle (MMDVM-Host's `late_entry`): the header was
    /// missed, so the duration is shorter than the transmission (#178).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub late_entry: bool,
    /// Where the caller is, when its radio sent a position during the call
    /// (#176, `feed/position.rs`); never looked up. Kept here but never
    /// serialised, so no status, stream event or history carries it: #176
    /// part A1b sends it with the issue's rule for anonymous viewers.
    #[serde(skip_serializing)]
    pub position: Option<Position>,
}

/// The DMR ID database's answer for a call's caller.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CallerLookup {
    Found,
    NotFound,
}

impl Call {
    /// Fill in the caller from the DMR ID database: by DMR ID, or for a
    /// call without one (YSF) by callsign. A lookup that fails to read the
    /// index leaves the call as it is. Returns whether anything changed.
    fn resolve(&mut self, ids: &dyn Lookup) -> bool {
        let found = match self.from_id {
            Some(id) => u32::try_from(id).ok().map_or(Ok(None), |id| ids.by_id(id)),
            None if self.from.is_empty() => return false,
            None => ids.by_callsign(&self.from),
        };
        let found = match found {
            Ok(found) => found,
            Err(e) => {
                tracing::debug!(error = %e, "DMR ID lookup failed");
                return false;
            }
        };
        let before = (self.lookup, self.name.clone(), self.location.clone());
        match found {
            Some(c) => self.found(&c),
            None => self.lookup = Some(CallerLookup::NotFound),
        }
        before != (self.lookup, self.name.clone(), self.location.clone())
    }

    fn found(&mut self, c: &Caller) {
        if self.from_id.is_some() {
            self.from = sanitize_str(&c.callsign);
        }
        self.name = Some(sanitize_str(&c.name)).filter(|n| !n.is_empty());
        self.location = c.location().map(|l| sanitize_str(&l));
        self.lookup = Some(CallerLookup::Found);
    }
}

/// Live status of the hotspot.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Snapshot {
    /// Whether the feed is connected to the broker.
    pub connected: bool,
    /// The hotspot's name: the host name it runs on (#186), so browser
    /// windows of two hotspots differ. `None` when it can't be read.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    /// This radio's stable id (#181, `crate::radio`), the same across
    /// restarts and upgrades: what a fleet hub (#45) tells radios apart by.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub radio_id: Option<String>,
    /// The radio's display name: the host name, until a setting can name it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub radio_name: Option<String>,
    /// The Pi HAT's ID EEPROM (#751, `crate::hat`), read once at start;
    /// `uuid` is the owner's (`auth/viewer.rs`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hat: Option<crate::hat::Hat>,
    /// MMDVM-Host mode (`idle`, `DMR`, `YSF`, …).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modem_open: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modem_problem: Option<String>,
    /// Reflector `YSFGateway` is linked to, if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ysf_link: Option<String>,
    /// m17-gateway's reflector link (`feed/m17.rs`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub m17_gateway: Option<M17GatewayLink>,
    /// What MMDVM-Host reports about the modem (see `feed/station.rs`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modem: Option<ModemInfo>,
    /// `DMRGateway` network name → its link (login) state.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub dmr_networks: BTreeMap<String, NetworkLink>,
    /// `YSFGateway`'s latest link message.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ysf_gateway: Option<YsfGatewayLink>,
    /// `DStarGateway`'s links (decision 79), read over its remote control
    /// every few seconds while D-Star is on; `None` while off or when it
    /// doesn't answer.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dstar_links: Option<Vec<crate::dstar::remote::Link>>,
    /// What `DStarGateway` logged about REF hosts, the `DPlus` login reply
    /// and the last link attempt (#634, `dstar/gatewaylog.rs`); `None`
    /// while D-Star is off.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dstar_gateway: Option<crate::dstar::gatewaylog::GatewayStatus>,
    /// The newest RF D-Star header MMDVM-Host ignored (#633,
    /// `feed/dstar_header.rs`), until a call from that callsign gets
    /// through or D-Star is turned off.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dstar_ignored: Option<dstar_header::DstarIgnored>,
    /// DMR slot → the talkgroup link control last selected there (#241;
    /// `DynTG`, only on a slot with a `TGDynRewrite` rule).
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub dmr_selected_tg: BTreeMap<u8, u32>,
    /// DMR slot → the name of the talkgroup selected there (#245), for the
    /// slots whose talkgroup the host file names.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub dmr_selected_tg_names: BTreeMap<u8, String>,
    /// Frequencies and duplex, from the applied config.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub radio: Option<Radio>,
    /// MMDVM mode name (`DMR`, `YSF`) → its state; from the applied config.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub modes: BTreeMap<String, ModeState>,
    /// Every mode FerroSpot knows → whether the radio can run it, and if not
    /// why (#419, `crate::capabilities`): from the applied `[modem] kind`
    /// and MMDVM-Host's report on the modem.
    pub capabilities: crate::capabilities::Capabilities,
    /// Station facts from the applied config (DMR ID, modem, DMR settings).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub station: Option<StationSettings>,
    /// The CW ID timer holds new network calls off for an ID due (#485).
    pub id_holdoff: bool,
    /// The CW ID timer cut a call still on air at the limit for the ID.
    pub id_cut: bool,
    /// Timestamp of the last message from each service.
    pub services: BTreeMap<String, String>,
    /// Newest first.
    pub last_heard: VecDeque<Call>,
}

/// Longest host name kept (a DNS label is at most 63 bytes, a full name 253).
const MAX_HOST_LEN: usize = 64;

/// The host name as the kernel reports it. With host networking (the compose
/// example and the quadlet) that is the Pi's own name; otherwise the
/// container's (`hostname:` in compose, `HostName=` in a quadlet).
#[must_use]
pub fn host_name() -> Option<String> {
    std::fs::read_to_string("/proc/sys/kernel/hostname")
        .ok()
        .and_then(|raw| clean_host_name(&raw))
}

/// A host name for display: control characters dropped, trimmed, at most
/// [`MAX_HOST_LEN`] characters; `None` if nothing is left.
fn clean_host_name(raw: &str) -> Option<String> {
    let name: String = raw
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_HOST_LEN)
        .collect();
    (!name.is_empty()).then_some(name)
}

fn sanitize_str(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_control())
        .take(MAX_FIELD_LEN)
        .collect()
}

fn sanitize_trimmed(s: &str) -> String {
    let trimmed: String = s
        .chars()
        .filter(|c| !c.is_control())
        .skip_while(|c| c.is_whitespace())
        .take(MAX_FIELD_LEN)
        .collect();
    trimmed.trim_end().to_owned()
}

/// The service that drives the radio and reports its mode and modem:
/// m17-gateway on an SX1255 radio (decision 51, `[modem] kind = "sx1255"`,
/// decision 78), MMDVM-Host on any other. The config decides, so a retained
/// m17-gateway state left from an earlier SX1255 setup can't take over an
/// MMDVM radio (#287). Until the station is known, both may.
fn owns_radio(station: Option<&StationSettings>, service: &str) -> bool {
    match station {
        None => matches!(service, "mmdvm-host" | "m17-gateway"),
        Some(s) if s.modem == "sx1255" => service == "m17-gateway",
        Some(_) => service == "mmdvm-host",
    }
}

fn raw_str_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn str_of(v: &Value, key: &str) -> Option<String> {
    raw_str_of(v, key).map(sanitize_str)
}

fn trimmed_str_of(v: &Value, key: &str) -> Option<String> {
    raw_str_of(v, key).map(sanitize_trimmed)
}

fn f64_of(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

/// What names the IDs in a message: the DMR ID database for callers, the
/// host files for talkgroups (`feed/names.rs`).
#[derive(Debug, Clone, Copy, Default)]
pub struct Sources<'a> {
    pub ids: Option<&'a dyn Lookup>,
    pub names: Option<&'a dyn TargetNames>,
}

impl Snapshot {
    /// Fold one `<service>/json` message into the snapshot. Returns whether
    /// anything changed.
    #[cfg(test)]
    pub fn apply(&mut self, service: &str, payload: &[u8], now: &str) -> bool {
        self.apply_with(service, payload, now, Sources::default())
    }

    /// The name of talkgroup `tg`, where the list fits the networks in use
    /// ([`names::applies`]).
    fn talkgroup_name(&self, names: Option<&dyn TargetNames>, tg: u64) -> Option<String> {
        let dmr = self.station.as_ref()?.dmr.as_ref()?;
        if !dmr.tg_names {
            return None;
        }
        names?.talkgroup(u32::try_from(tg).ok()?)
    }

    /// [`Snapshot::apply`], naming callers and talkgroups from
    /// `src`.
    pub fn apply_with(
        &mut self,
        service: &str,
        payload: &[u8],
        now: &str,
        src: Sources<'_>,
    ) -> bool {
        let ids = src.ids;
        if !KNOWN_SERVICES.contains(&service) {
            return false;
        }
        let Ok(Value::Object(top)) = serde_json::from_slice::<Value>(payload) else {
            return false;
        };
        if top.is_empty() {
            return false;
        }
        let ts = top
            .values()
            .find_map(|v| str_of(v, "timestamp"))
            .unwrap_or_else(|| sanitize_str(now));
        let mut changed = self.services.get(service).map(String::as_str) != Some(ts.as_str());
        if changed {
            self.services.insert(service.to_owned(), ts.clone());
        }
        for (kind, body) in &top {
            match kind.as_str() {
                "MMDVM" if owns_radio(self.station.as_ref(), service) => {
                    if let Some(mode) = str_of(body, "mode")
                        && self.mode.as_deref() != Some(mode.as_str())
                    {
                        self.mode = Some(mode);
                        self.refresh_modes();
                        changed = true;
                    }
                }
                "Modem" if owns_radio(self.station.as_ref(), service) => {
                    if let Some(open) = body.get("open").and_then(Value::as_bool) {
                        let problem = str_of(body, "problem");
                        if self.modem_open != Some(open) || self.modem_problem != problem {
                            self.modem_open = Some(open);
                            self.modem_problem = problem;
                            changed = true;
                        }
                        if self.modem_info(body, &ts) {
                            changed = true;
                        }
                    }
                }
                "DMR" if service == "mmdvm-host" => {
                    if self.dmr(body, &ts, src) {
                        changed = true;
                    }
                }
                "YSF" if service == "mmdvm-host" => {
                    if self.ysf(body, &ts, ids) {
                        changed = true;
                    }
                }
                "D-Star" if service == "mmdvm-host" => {
                    if self.dstar(body, &ts, ids) {
                        changed = true;
                    }
                }
                "link" if service == "dmr-gateway" => {
                    if self.dmr_link(body, &ts) {
                        changed = true;
                    }
                }
                "status" if service == "dmr-gateway" => {
                    if self.dmr_status(body, &ts) {
                        changed = true;
                    }
                }
                // YSFGateway's link actions (schema.json): linking, relinking,
                // unlinked, failed. There is no separate "linked" event.
                "link" if service == "ysf-gateway" => {
                    if self.ysf_gateway_link(body, &ts) {
                        changed = true;
                    }
                    match raw_str_of(body, "action") {
                        Some("linking" | "relinking") => {
                            // Padded to 16 characters by YSFGateway (#192).
                            let next = trimmed_str_of(body, "reflector");
                            if self.ysf_link != next {
                                self.ysf_link = next;
                                changed = true;
                            }
                        }
                        Some("unlinked" | "failed") if self.ysf_link.take().is_some() => {
                            changed = true;
                        }
                        _ => {}
                    }
                }
                // m17-gateway's call and link reports count only where the
                // config has its radio (or before the station is known).
                "M17" | "link"
                    if service == "m17-gateway"
                        && owns_radio(self.station.as_ref(), service)
                        && self.m17_gateway(kind, body, &ts, ids) =>
                {
                    changed = true;
                }
                _ => {}
            }
        }
        changed
    }

    /// Name the calls in the list that the database `ids` has not seen,
    /// once it is loaded or replaced. Returns whether any changed.
    fn resolve_callers(&mut self, ids: &dyn Lookup) -> bool {
        let mut changed = false;
        for c in &mut self.last_heard {
            if c.lookup.is_none() {
                changed |= c.resolve(ids);
            }
        }
        changed
    }

    fn start(&mut self, mut call: Call, ids: Option<&dyn Lookup>) {
        if let Some(ids) = ids {
            call.resolve(ids);
        }
        // A new start on the same mode/slot ends any call still marked active.
        for c in &mut self.last_heard {
            if c.duration_s.is_none() && c.mode == call.mode && c.slot == call.slot {
                c.state = "superseded".into();
            }
        }
        self.last_heard.push_front(call);
        self.last_heard.truncate(LAST_HEARD_MAX);
    }

    fn active(&mut self, mode: &str, slot: Option<u8>) -> Option<&mut Call> {
        self.last_heard
            .iter_mut()
            .find(|c| c.mode == mode && c.slot == slot && c.state == "start")
    }

    fn finish(&mut self, mode: &str, slot: Option<u8>, body: &Value, action: &str) -> bool {
        let Some(c) = self.active(mode, slot) else {
            return false;
        };
        action.clone_into(&mut c.state);
        c.duration_s = f64_of(body, "duration");
        c.ber_pct = f64_of(body, "ber");
        c.loss_pct = f64_of(body, "loss");
        c.rssi_dbm = body
            .get("rssi")
            .and_then(|r| r.get("ave"))
            .and_then(Value::as_i64);
        true
    }

    fn dmr(&mut self, body: &Value, ts: &str, sources: Sources<'_>) -> bool {
        let slot = body
            .get("slot")
            .and_then(Value::as_u64)
            .and_then(|s| u8::try_from(s).ok());
        let Some(action) = raw_str_of(body, "action") else {
            return false;
        };
        match action {
            "start" | "late_entry" => {
                let src = body.get("src_id").and_then(Value::as_u64);
                let info = str_of(body, "src_info").filter(|s| !s.trim().is_empty());
                let dst = body
                    .get("dst_id")
                    .and_then(Value::as_u64)
                    .unwrap_or_default();
                let group = raw_str_of(body, "group") == Some("yes");
                let to_name = group
                    .then(|| self.talkgroup_name(sources.names, dst))
                    .flatten();
                self.start(
                    Call {
                        mode: "DMR".into(),
                        source: str_of(body, "source").unwrap_or_default(),
                        slot,
                        from: info
                            .unwrap_or_else(|| src.map_or_else(String::new, |s| s.to_string())),
                        from_id: src,
                        name: None,
                        location: None,
                        lookup: None,
                        to: if group {
                            format!("TG {dst}")
                        } else {
                            dst.to_string()
                        },
                        to_name,
                        started: ts.to_owned(),
                        duration_s: None,
                        ber_pct: None,
                        loss_pct: None,
                        rssi_dbm: None,
                        state: "start".into(),
                        late_entry: action == "late_entry",
                        position: None,
                    },
                    sources.ids,
                );
                true
            }
            "end" | "lost" | "timeout" | "rejected" => self.finish("DMR", slot, body, action),
            _ => false,
        }
    }

    fn ysf(&mut self, body: &Value, ts: &str, ids: Option<&dyn Lookup>) -> bool {
        let Some(action) = raw_str_of(body, "action") else {
            return false;
        };
        match action {
            "start" | "late_entry" => {
                let dgid = body
                    .get("dg-id")
                    .and_then(Value::as_u64)
                    .unwrap_or_default();
                // MMDVM-Host's `reflector` is the network packet's gateway
                // field: the station or bridge that sent it, not the
                // reflector (#554). A network call is on the reflector
                // YSFGateway reports as linked; without one, the DG-ID.
                let source = str_of(body, "source").unwrap_or_default();
                let reflector = self.ysf_link.clone().filter(|_| source == "network");
                self.start(
                    Call {
                        mode: "YSF".into(),
                        source,
                        slot: None,
                        from: trimmed_str_of(body, "src_callsign").unwrap_or_default(),
                        from_id: None,
                        name: None,
                        location: None,
                        lookup: None,
                        to: reflector.unwrap_or_else(|| format!("DG-ID {dgid}")),
                        to_name: None,
                        started: ts.to_owned(),
                        duration_s: None,
                        ber_pct: None,
                        loss_pct: None,
                        rssi_dbm: None,
                        state: "start".into(),
                        late_entry: action == "late_entry",
                        position: None,
                    },
                    ids,
                );
                true
            }
            "end" | "lost" | "timeout" | "rejected" => self.finish("YSF", None, body, action),
            _ => false,
        }
    }

    /// MMDVM-Host's `D-Star` messages (decision 79): the caller as D-Star
    /// radios show it, MYCALL with its suffix (`N0CALL/ID51`), and URCALL as
    /// the target (`CQCQCQ`, or a command such as `XRF757CL`). A network
    /// call to everyone shows the reflector it came from instead of
    /// `CQCQCQ`.
    fn dstar(&mut self, body: &Value, ts: &str, ids: Option<&dyn Lookup>) -> bool {
        let Some(action) = raw_str_of(body, "action") else {
            return false;
        };
        match action {
            "start" | "late_entry" => {
                let call = trimmed_str_of(body, "src_callsign").unwrap_or_default();
                if raw_str_of(body, "source") == Some("rf") {
                    // Its ignored-header notice, if any, has done its job.
                    self.dstar_accepted(&call);
                }
                let from = match trimmed_str_of(body, "src_ext").filter(|e| !e.is_empty()) {
                    Some(ext) => format!("{call}/{ext}"),
                    None => call,
                };
                let urcall = trimmed_str_of(body, "dst_callsign").unwrap_or_default();
                let reflector = trimmed_str_of(body, "reflector").filter(|r| !r.is_empty());
                let to = match reflector {
                    Some(r) if urcall.is_empty() || urcall == "CQCQCQ" => r,
                    _ => urcall,
                };
                self.start(
                    Call {
                        mode: "D-Star".into(),
                        source: str_of(body, "source").unwrap_or_default(),
                        slot: None,
                        from,
                        from_id: None,
                        name: None,
                        location: None,
                        lookup: None,
                        to,
                        to_name: None,
                        started: ts.to_owned(),
                        duration_s: None,
                        ber_pct: None,
                        loss_pct: None,
                        rssi_dbm: None,
                        state: "start".into(),
                        late_entry: action == "late_entry",
                        position: None,
                    },
                    ids,
                );
                true
            }
            "end" | "lost" | "rejected" | "invalid" => self.finish("D-Star", None, body, action),
            _ => false,
        }
    }
}

/// Shared feed state: the snapshot, a channel announcing changes, and the
/// typed stream's events and history (#146).
#[derive(Debug)]
pub struct Feed {
    snapshot: Mutex<Snapshot>,
    changes: broadcast::Sender<()>,
    /// The DMR ID database, once one is loaded (`dmrid.rs`).
    callers: RwLock<Option<Arc<dyn Lookup>>>,
    /// Talkgroup names from the host files (`feed/names.rs`).
    names: RwLock<Option<Arc<dyn TargetNames>>>,
    hub: crate::stream::Hub,
    /// When each mode last had a call on air (#179).
    activity: Mutex<crate::apply::idle::Activity>,
    /// The restarts waiting for a call to end (#179).
    waits: crate::apply::idle::Waits,
    /// The broker connection link control publishes remote commands on
    /// (#241), while the feed is connected to the embedded broker.
    commander: Mutex<Option<rumqttc::AsyncClient>>,
    /// How many CW IDs MMDVM-Host reported sending, its own and those the
    /// CW ID timer asked for (decision 92, `crate::cw_id`).
    cw_ids: watch::Sender<u64>,
    /// The DMR slot MMDVM-Host named before its next GPS position line
    /// (#176, `feed/position.rs`).
    gps_slot: Mutex<Option<u8>>,
    /// When the D-Star notice was last announced (#633): a repeat of it
    /// within [`dstar_header::REPEAT_WINDOW`] only moves its time.
    dstar_ignored_sent: Mutex<Option<tokio::time::Instant>>,
}

/// Why [`Feed::command`] sent nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommandError {
    /// Not connected to the embedded broker (an external broker never takes
    /// commands, decision 11).
    NotConnected,
    /// The connection's queue is full or closed.
    Failed,
}

impl Default for Feed {
    fn default() -> Self {
        Self {
            snapshot: Mutex::new(Snapshot::default()),
            changes: broadcast::channel(64).0,
            callers: RwLock::new(None),
            names: RwLock::new(None),
            hub: crate::stream::Hub::default(),
            activity: Mutex::default(),
            waits: crate::apply::idle::Waits::default(),
            commander: Mutex::new(None),
            cw_ids: watch::Sender::new(0),
            gps_slot: Mutex::new(None),
            dstar_ignored_sent: Mutex::new(None),
        }
    }
}

impl Feed {
    pub fn snapshot(&self) -> Snapshot {
        self.snapshot
            .lock()
            .map_or_else(|_| Snapshot::default(), |s| s.clone())
    }

    pub fn subscribe(&self) -> broadcast::Receiver<()> {
        self.changes.subscribe()
    }

    /// Set what the snapshot takes from the applied config, with its IDs
    /// checked against the DMR ID database in use (#441).
    pub fn set_config(&self, config: Option<&StationConfig>) {
        self.update(|s| {
            // The database is read with the snapshot locked, so one that
            // `set_callers` installs meanwhile is either used here or checks
            // this config itself.
            let mut config = config.cloned();
            if let (Some(c), Some(ids)) = (config.as_mut(), self.callers()) {
                c.station.check_ids(ids.as_ref());
            }
            s.set_config(config.as_ref())
        });
    }

    /// Set the hotspot's name ([`host_name`]), which is also the radio's
    /// display name (#181).
    pub fn set_host(&self, host: Option<String>) {
        self.update(|s| {
            let changed = s.host != host;
            s.radio_name.clone_from(&host);
            s.host = host;
            changed
        });
    }

    /// Set what the HAT's ID EEPROM says ([`crate::hat::find`]).
    pub fn set_hat(&self, hat: Option<crate::hat::Hat>) {
        self.update(|s| {
            let changed = s.hat != hat;
            s.hat = hat;
            changed
        });
    }

    /// Set the radio's id (#181): in the status, and on the stream's `call`
    /// events and history.
    pub fn set_radio_id(&self, id: &crate::radio::RadioId) {
        self.hub.set_radio_id(id.as_str());
        self.update(|s| {
            let id = Some(id.to_string());
            let changed = s.radio_id != id;
            s.radio_id = id;
            changed
        });
    }

    /// Use the DMR ID database `ids` from now on, name the calls already
    /// listed that it knows, and check the station's IDs against it (#441).
    pub fn set_callers(&self, ids: Option<Arc<dyn Lookup>>) {
        if let Ok(mut slot) = self.callers.write() {
            slot.clone_from(&ids);
        } // coverage: ignore the else side needs a poisoned lock, and nothing panics while holding it
        if let Some(ids) = ids {
            self.update(|s| {
                let named = s.resolve_callers(ids.as_ref());
                let checked = s
                    .station
                    .as_mut()
                    .is_some_and(|st| st.check_ids(ids.as_ref()));
                named | checked
            });
        }
    }

    /// The modes with a call on air or one that ended less than `hang` ago
    /// (`apply/idle.rs`).
    pub fn busy_modes(&self, hang: Duration) -> BTreeSet<String> {
        let now = tokio::time::Instant::now();
        self.activity
            .lock()
            .map_or_else(|_| BTreeSet::new(), |a| a.busy(now, hang))
    }

    /// The restarts waiting for a call to end (`apply/idle.rs`).
    pub fn waits(&self) -> &crate::apply::idle::Waits {
        &self.waits
    }

    /// Set `DStarGateway`'s links (`crate::dstar`).
    pub fn set_dstar_links(&self, links: Option<Vec<crate::dstar::remote::Link>>) {
        self.update(|s| {
            let changed = s.dstar_links != links;
            s.dstar_links = links;
            changed
        });
    }

    /// `DStarGateway` reported that it has no REF host (#634).
    pub fn dstar_no_ref_hosts(&self) -> bool {
        self.snapshot
            .lock()
            .is_ok_and(|s| s.dstar_gateway.as_ref().and_then(|g| g.ref_hosts) == Some(0))
    }

    /// Set what `DStarGateway` logged (`crate::dstar::gatewaylog`).
    pub fn set_dstar_gateway(&self, gateway: Option<crate::dstar::gatewaylog::GatewayStatus>) {
        self.update(|s| {
            let changed = s.dstar_gateway != gateway;
            s.dstar_gateway = gateway;
            changed
        });
    }

    /// The DMR ID database in use, if any.
    pub fn callers(&self) -> Option<Arc<dyn Lookup>> {
        self.callers.read().ok().and_then(|ids| ids.clone())
    }

    /// Name talkgroups from `names` from now on (#245):
    /// calls that start and links that change after this.
    pub fn set_names(&self, names: Option<Arc<dyn TargetNames>>) {
        if let Ok(mut slot) = self.names.write() {
            *slot = names;
        } // coverage: ignore the else side needs a poisoned lock, and nothing panics while holding it
    }

    fn names(&self) -> Option<Arc<dyn TargetNames>> {
        self.names.read().ok().and_then(|names| names.clone())
    }

    pub fn hub(&self) -> &crate::stream::Hub {
        &self.hub
    }

    /// Publish a remote command (`payload` on `topic`, e.g.
    /// `ysf-gateway/command`) on the embedded broker (#241).
    pub fn command(&self, topic: &str, payload: &str) -> Result<(), CommandError> {
        let client = self
            .commander
            .lock()
            .ok()
            .and_then(|c| c.clone())
            .ok_or(CommandError::NotConnected)?;
        client
            .try_publish(
                topic,
                rumqttc::QoS::AtMostOnce,
                false,
                payload.as_bytes().to_vec(),
            )
            .map_err(|_| CommandError::Failed)
    }

    /// Changes each time MMDVM-Host reports a CW ID (decision 92).
    pub fn cw_ids(&self) -> watch::Receiver<u64> {
        self.cw_ids.subscribe()
    }

    /// What the CW ID timer needs to know about the air (decision 92).
    pub fn air(&self) -> crate::cw_id::Air {
        let s = self
            .snapshot
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        crate::cw_id::Air {
            connected: s.connected,
            in_call: s.last_heard.iter().any(|c| c.state == "start"),
            mode: s.mode.clone(),
        }
    }

    /// The CW ID timer's hold-off and cut (#485).
    pub fn set_cw_id(&self, holdoff: bool, cut: bool) {
        self.update(|s| {
            let before = (s.id_holdoff, s.id_cut);
            (s.id_holdoff, s.id_cut) = (holdoff, cut);
            before != (holdoff, cut)
        });
    }

    /// End the calls on air in `modes` as `lost`: the CW ID timer's
    /// hold-off has MMDVM-Host drop their frames, and it never publishes an
    /// RF call's end then (#485).
    pub fn end_calls(&self, modes: &[&str]) {
        self.update(|s| {
            let mut changed = false;
            for c in &mut s.last_heard {
                if c.state == "start" && modes.contains(&c.mode.as_str()) {
                    "lost".clone_into(&mut c.state);
                    changed = true;
                }
            }
            changed
        });
    }

    /// Mark the feed (dis)connected, as `run` does (tests that play
    /// traffic into the feed without a broker).
    #[cfg(test)]
    pub(crate) fn set_connected(&self, connected: bool) {
        self.update(|s| std::mem::replace(&mut s.connected, connected) != connected);
    }

    pub(crate) fn set_commander(&self, client: Option<rumqttc::AsyncClient>) {
        if let Ok(mut slot) = self.commander.lock() {
            *slot = client;
        } // coverage: ignore the else side needs a poisoned lock, and nothing panics while holding it
    }

    /// Remember the talkgroup link control set on DMR `slot` (`None`:
    /// cleared), so the `link` event shows it (#241). `DMRGateway` doesn't
    /// report its dynamic talkgroup itself.
    pub fn set_dmr_selected(&self, slot: u8, tg: Option<u32>) {
        let names = self.names();
        self.update(|s| {
            let name = tg.and_then(|tg| s.talkgroup_name(names.as_deref(), tg.into()));
            let before = (
                s.dmr_selected_tg.get(&slot).copied(),
                s.dmr_selected_tg_names.get(&slot).cloned(),
            );
            match tg {
                Some(tg) => s.dmr_selected_tg.insert(slot, tg),
                None => s.dmr_selected_tg.remove(&slot),
            };
            match &name {
                Some(name) => s.dmr_selected_tg_names.insert(slot, name.clone()),
                None => s.dmr_selected_tg_names.remove(&slot),
            };
            before != (tg, name)
        });
    }

    /// How a typed stream starts after `last_id` (see `stream.rs`).
    pub fn start_stream(
        &self,
        last_id: Option<&str>,
        topics: crate::stream::Topics,
    ) -> crate::stream::Start {
        let snapshot = self
            .snapshot
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        self.hub.start(&snapshot, last_id, topics)
    }

    /// A fresh `snapshot` event's sequence number and data.
    pub fn snapshot_event(&self, topics: crate::stream::Topics) -> (u64, String) {
        let snapshot = self
            .snapshot
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        self.hub.snapshot(&snapshot, topics)
    }

    /// Fold one `<service>/json` message into the snapshot, and keep
    /// MMDVM-Host's RSSI and BER samples for the typed stream (#146).
    pub(crate) fn apply(&self, service: &str, payload: &[u8], now: &str) {
        crate::metrics::global().feed_message(service);
        let ids = self.callers();
        let names = self.names();
        self.update(|s| {
            let src = Sources {
                ids: ids.as_deref(),
                names: names.as_deref(),
            };
            s.apply_with(service, payload, now, src)
        });
        if service != "mmdvm-host" {
            return;
        }
        if crate::cw_id::is_cw_id(payload) {
            self.cw_ids.send_modify(|n| *n = n.wrapping_add(1));
        }
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX));
        if let Some(sample) = crate::stream::parse_sample(payload, now_ms) {
            let snapshot = self
                .snapshot
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let active = snapshot.last_heard.iter().find(|c| {
                c.state == "start"
                    && c.mode == sample.mode
                    && (c.slot == sample.slot || sample.slot.is_none())
            });
            self.hub.sample(sample, active);
        }
    }

    /// Read one `<service>/log` line for a position a station sent (#176):
    /// it goes to the call on air it belongs to, quietly (see
    /// [`Feed::keep`]).
    pub(crate) fn log(&self, service: &str, payload: &[u8]) {
        if let Some((header, at)) = dstar_header::parse(service, payload) {
            self.dstar_ignored(header, &at);
            return;
        }
        let mut slot = self
            .gps_slot
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        match position::parse(service, payload) {
            Some(position::Line::DmrSlot(n)) => *slot = Some(n),
            Some(position::Line::Dmr(at)) => {
                let n = slot.take();
                drop(slot);
                self.keep(|s| s.dmr_position(n, at));
            }
            Some(position::Line::Ysf(callsign, at)) => {
                drop(slot);
                self.keep(|s| s.ysf_position(&callsign, at));
            }
            None => {}
        }
    }

    /// Show an ignored D-Star header (#633). A repeat of the notice on show
    /// (same kind, callsign and RPT1) within the window only moves its
    /// time, quietly: the next event or a reload carries it.
    fn dstar_ignored(&self, header: dstar_header::Header, at: &str) {
        let now = tokio::time::Instant::now();
        let mut sent = self
            .dstar_ignored_sent
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let repeat = sent.is_some_and(|t| now.duration_since(t) < dstar_header::REPEAT_WINDOW)
            && self
                .snapshot
                .lock()
                .is_ok_and(|s| s.dstar_ignored.as_ref().is_some_and(|d| d.same(&header)));
        if repeat {
            self.keep(|s| s.dstar_ignore(header, at));
            return;
        }
        let mut shown = false;
        self.update(|s| {
            shown = s.dstar_ignore(header, at);
            shown
        });
        if shown {
            *sent = Some(now);
        }
    }

    /// Change the snapshot without announcing it: no `call` update, no
    /// status. Positions aren't sent until #176 part A1b, and an update
    /// that looks like the last one would still tell every viewer that a
    /// station just sent its position.
    fn keep(&self, f: impl FnOnce(&mut Snapshot) -> bool) {
        let mut snapshot = self
            .snapshot
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        f(&mut snapshot);
    }

    fn update(&self, f: impl FnOnce(&mut Snapshot) -> bool) {
        let changed = self.snapshot.lock().is_ok_and(|mut s| {
            let before = s.clone();
            let changed = f(&mut s);
            if changed {
                // With the snapshot still locked: see `Hub::changed`.
                self.hub.changed(&before, &s);
                crate::metrics::global().observe(&before, &s);
                if let Ok(mut activity) = self.activity.lock() {
                    let now = tokio::time::Instant::now();
                    activity.observe(&on_air(&before), &on_air(&s), now);
                } // coverage: ignore the else side needs a poisoned lock, and nothing panics while holding it
            }
            changed
        });
        if changed {
            let _ = self.changes.send(());
        }
    }
}

/// The modes with a call on air in `s`.
fn on_air(s: &Snapshot) -> BTreeSet<&str> {
    s.last_heard
        .iter()
        .filter(|c| c.state == "start")
        .map(|c| c.mode.as_str())
        .collect()
}

/// How to reach the broker, derived from the config.
#[derive(Clone, PartialEq, Eq)]
pub struct BrokerTarget {
    pub host: String,
    pub port: u16,
    pub credentials: Option<(String, String)>,
    /// Topic prefix including the trailing `/`, or empty.
    pub prefix: String,
    /// MMDVM-Host has remote commands enabled (embedded broker only, see
    /// decision 11), so the feed may ask it for the modem info.
    pub remote_commands: bool,
    /// Connect over TLS (external broker only).
    pub tls: Option<Tls>,
}

/// TLS settings for an external broker.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tls {
    /// PEM file with the CA to trust, or `None` for the system's CA bundle.
    pub ca_file: Option<std::path::PathBuf>,
}

impl std::fmt::Debug for BrokerTarget {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let credentials = self
            .credentials
            .as_ref()
            .map(|(user, _)| (user.as_str(), "<redacted>"));
        f.debug_struct("BrokerTarget")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("credentials", &credentials)
            .field("prefix", &self.prefix)
            .field("remote_commands", &self.remote_commands)
            .field("tls", &self.tls)
            .finish()
    }
}

impl BrokerTarget {
    pub fn from_config(mqtt: &Mqtt, embedded_port: u16, internal_password: Option<String>) -> Self {
        match mqtt {
            Mqtt::Embedded => Self {
                host: "127.0.0.1".into(),
                port: embedded_port,
                credentials: internal_password
                    .map(|p| (ferrospot_config::render::INTERNAL_MQTT_USER.to_owned(), p)),
                prefix: String::new(),
                remote_commands: true,
                tls: None,
            },
            Mqtt::External {
                host,
                port,
                username,
                password,
                topic_prefix,
                tls,
                tls_port,
                ca_file,
            } => Self {
                host: host.clone(),
                port: if *tls {
                    tls_port.unwrap_or(DEFAULT_MQTT_TLS_PORT)
                } else {
                    *port
                },
                credentials: username.clone().zip(password.clone()),
                prefix: topic_prefix
                    .as_ref()
                    .map_or_else(String::new, |p| format!("{p}/")),
                remote_commands: false,
                tls: tls.then(|| Tls {
                    ca_file: ca_file.as_ref().map(Into::into),
                }),
            },
        }
    }

    /// Topic MMDVM-Host answers remote commands on.
    fn response_topic(&self) -> String {
        format!("{}mmdvm-host/response", self.prefix)
    }

    /// Service name from a topic like `<prefix>mmdvm-host/json`, or from
    /// one of m17-gateway's retained `<prefix>m17-gateway/state/<type>`
    /// topics, which carry the same messages as its `json` topic.
    fn service_of<'a>(&self, topic: &'a str) -> Option<&'a str> {
        let topic = topic.strip_prefix(self.prefix.as_str())?;
        if let Some(service) = topic.strip_suffix("/json") {
            return Some(service);
        }
        let kind = topic.strip_prefix(M17_STATE)?;
        M17_STATE_TYPES.contains(&kind).then_some("m17-gateway")
    }

    /// The topic filter for m17-gateway's retained state.
    fn m17_state_topic(&self) -> String {
        format!("{}{M17_STATE}+", self.prefix)
    }

    /// The topics with log lines (#28): every service's `<prefix>+/log`,
    /// and the embedded broker's own log (`$SYS` is never prefixed, and an
    /// external broker's log is not this hotspot's).
    fn log_topics(&self) -> Vec<String> {
        let mut topics = vec![format!("{}+/log", self.prefix)];
        if self.remote_commands {
            topics.push(format!("{MOSQUITTO_LOG}/+"));
        }
        topics
    }

    /// The G4KLX service of a `<prefix><service>/log` topic.
    fn log_service<'a>(&self, topic: &'a str) -> Option<&'a str> {
        topic
            .strip_prefix(self.prefix.as_str())?
            .strip_suffix("/log")
    }

    /// Hand a log topic's message to the log store; `false` when `topic` is
    /// not one.
    fn log_line(&self, topic: &str, payload: &[u8]) -> bool {
        if let Some(service) = self.log_service(topic) {
            crate::stream::log::g4klx(service, payload);
            return true;
        }
        if let Some(letter) = topic
            .strip_prefix(MOSQUITTO_LOG)
            .and_then(|t| t.strip_prefix('/'))
            .filter(|_| self.remote_commands)
        {
            crate::stream::log::mosquitto(letter, payload);
            return true;
        }
        false
    }
}

/// Where Mosquitto publishes its own log with `log_dest topic`.
const MOSQUITTO_LOG: &str = "$SYS/broker/log";

fn random_bytes_8() -> [u8; 8] {
    use std::hash::{BuildHasher as _, Hasher as _, RandomState};
    #[cfg(unix)]
    if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
        use std::io::Read as _;
        let mut buf = [0u8; 8];
        if f.read_exact(&mut buf).is_ok() {
            return buf;
        }
    }
    // Fallback when /dev/urandom is unavailable: OS-seeded RandomState.
    RandomState::new().build_hasher().finish().to_ne_bytes()
}

/// Generate a unique MQTT client ID with 64 bits of random hex suffix.
fn client_id() -> String {
    use std::fmt::Write as _;
    let bytes = random_bytes_8();
    let mut id = String::with_capacity("ferrospot-feed-".len() + 16);
    id.push_str("ferrospot-feed-");
    for b in bytes {
        let _ = write!(id, "{b:02x}");
    }
    id
}

/// Client options for `target`. With a TLS `tunnel`, `rumqttc` connects to
/// the tunnel's Unix socket instead of the broker.
fn mqtt_options(target: &BrokerTarget, tunnel: Option<&Path>) -> rumqttc::MqttOptions {
    let mut opts = if let Some(socket) = tunnel {
        let mut opts =
            rumqttc::MqttOptions::new(client_id(), socket.to_string_lossy(), target.port);
        opts.set_transport(rumqttc::Transport::unix());
        opts
    } else {
        rumqttc::MqttOptions::new(client_id(), target.host.clone(), target.port)
    };
    opts.set_keep_alive(Duration::from_secs(30));
    opts.set_max_packet_size(MAX_PACKET_SIZE, MAX_PACKET_SIZE);
    if let Some((user, pass)) = &target.credentials {
        opts.set_credentials(user, pass);
    }
    opts
}

/// Set up the MQTT client for `target`, behind a [`Tunnel`] if it uses TLS.
/// Nothing connects until the event loop is polled.
pub(crate) fn open(
    target: &BrokerTarget,
) -> std::io::Result<(Option<Tunnel>, rumqttc::AsyncClient, rumqttc::EventLoop)> {
    let tunnel = match &target.tls {
        Some(tls) => Some(Tunnel::start(tls::Endpoint {
            host: target.host.clone(),
            port: target.port,
            ca_file: tls.ca_file.clone(),
        })?),
        None => None,
    };
    let opts = mqtt_options(target, tunnel.as_ref().map(Tunnel::socket));
    let (client, mut events) = rumqttc::AsyncClient::new(opts, 32);
    if tunnel.is_some() {
        events
            .network_options
            .set_connection_timeout(tls::MQTT_CONNECT_TIMEOUT_SECS);
    }
    Ok((tunnel, client, events))
}

/// Sleep, or stop early when the config changes. Returns `false` when the
/// feed should end. The change stays marked as unseen for the caller.
pub(crate) async fn wait(
    target: &mut watch::Receiver<Option<BrokerTarget>>,
    delay: Duration,
) -> bool {
    tokio::select! {
        changed = target.changed() => {
            target.mark_changed();
            changed.is_ok()
        }
        () = tokio::time::sleep(delay) => true,
    }
}

/// Warns about connection errors: at once when the reason changes, otherwise
/// at most once per [`WARN_INTERVAL`].
#[derive(Default)]
pub(crate) struct ErrorLog(Option<(tokio::time::Instant, String)>);

impl ErrorLog {
    pub(crate) fn is_due(&mut self, error: &str) -> bool {
        let repeated = self
            .0
            .as_ref()
            .is_some_and(|(at, last)| last == error && at.elapsed() < WARN_INTERVAL);
        if !repeated {
            self.0 = Some((tokio::time::Instant::now(), error.to_owned()));
        }
        !repeated
    }

    fn report(&mut self, target: &BrokerTarget, error: &str) {
        let (host, port) = (&target.host, target.port);
        if self.is_due(error) {
            tracing::warn!(%host, port, %error, "feed: broker connection error");
        } else {
            tracing::debug!(%host, port, %error, "feed: broker connection error");
        }
    }
}

/// The reason to show the operator. If the tunnel failed, `rumqttc` knows only
/// that its socket closed. A refusal comes from the broker itself.
pub(crate) fn connection_error(
    error: &rumqttc::ConnectionError,
    tunnel: Option<&Tunnel>,
) -> String {
    let refused = matches!(error, rumqttc::ConnectionError::ConnectionRefused(_));
    tunnel
        .filter(|_| !refused)
        .and_then(Tunnel::take_error)
        .unwrap_or_else(|| error.to_string())
}

/// Run the feed forever. Reconnects with backoff; switches broker when
/// `target` changes (after a config apply).
pub async fn run(feed: Arc<Feed>, mut target: watch::Receiver<Option<BrokerTarget>>) {
    use rumqttc::{Event, Packet, QoS};
    loop {
        let Some(t) = target.borrow_and_update().clone() else {
            feed.update(|s| std::mem::replace(&mut s.connected, false));
            if target.changed().await.is_err() {
                return;
            }
            continue;
        };
        let (tunnel, client, mut events) = match open(&t) {
            Ok(connection) => connection,
            // coverage: ignore-start Tunnel::start fails only when its socket can't be bound (see feed/tls.rs)
            Err(e) => {
                tracing::warn!(error = %e, "feed: cannot create the local socket for TLS");
                feed.update(|s| std::mem::replace(&mut s.connected, false));
                if !wait(&mut target, Duration::from_secs(30)).await {
                    return;
                }
                continue;
            } // coverage: ignore-end
        };
        let topic = format!("{}+/json", t.prefix);
        let mut backoff = Duration::from_secs(1);
        let mut errors = ErrorLog::default();
        loop {
            tokio::select! {
                changed = target.changed() => {
                    feed.set_commander(None);
                    let _ = client.disconnect().await;
                    if changed.is_err() {
                        return;
                    }
                    break;
                }
                ev = events.poll() => match ev {
                    Ok(Event::Incoming(Packet::ConnAck(_))) => {
                        backoff = Duration::from_secs(1);
                        errors = ErrorLog::default();
                        if let Err(e) = client.subscribe(&topic, QoS::AtMostOnce).await {
                            tracing::warn!(error = %e, "feed: subscribe failed");
                        }
                        // m17-gateway's retained state, for the link and modem
                        // after a restart. It fails only as the one above does.
                        if let Err(e) = client.subscribe(t.m17_state_topic(), QoS::AtMostOnce).await {
                            tracing::warn!(error = %e, "feed: subscribe failed"); // coverage: ignore the request channel fails only once the event loop is gone
                        }
                        if t.remote_commands {
                            feed.set_commander(Some(client.clone()));
                            // MMDVM-Host publishes "Modem" only when it opens the
                            // modem; ask again so a reconnect doesn't lose it.
                            let reply = t.response_topic();
                            let command = format!("{}mmdvm-host/command", t.prefix);
                            if let Err(e) = client.subscribe(&reply, QoS::AtMostOnce).await {
                                tracing::warn!(error = %e, "feed: subscribe failed");
                            } else if let Err(e) =
                                client.publish(&command, QoS::AtMostOnce, false, "modem").await
                            {
                                tracing::warn!(error = %e, "feed: modem info request failed");
                            }
                        }
                        for log in t.log_topics() {
                            // coverage: ignore-start subscribe fails only once the event loop is gone
                            if let Err(e) = client.subscribe(&log, QoS::AtMostOnce).await {
                                tracing::warn!(error = %e, "feed: subscribe failed");
                            }
                            // coverage: ignore-end
                        }
                        tracing::info!(host = %t.host, port = t.port, %topic, tls = t.tls.is_some(), "feed: connected");
                        feed.update(|s| !std::mem::replace(&mut s.connected, true));
                    }
                    Ok(Event::Incoming(Packet::Publish(p))) => {
                        if t.remote_commands && p.topic == t.response_topic() {
                            if let Some(modem) = modem_reply(&p.payload) {
                                let now = now_rfc3339();
                                feed.apply("mmdvm-host", &modem, &now);
                            }
                        } else if t.log_line(&p.topic, &p.payload) {
                            // Kept for the Logs page (stream::log), and read
                            // for positions (#176).
                            if let Some(service) = t.log_service(&p.topic) {
                                feed.log(service, &p.payload);
                            }
                        } else if let Some(service) = t.service_of(&p.topic) {
                            let now = now_rfc3339();
                            feed.apply(service, &p.payload, &now);
                        }
                    }
                    Ok(_) => {}
                    Err(e) => {
                        feed.set_commander(None);
                        errors.report(&t, &connection_error(&e, tunnel.as_ref()));
                        feed.update(|s| std::mem::replace(&mut s.connected, false));
                        // A config change is picked up by the select above.
                        if !wait(&mut target, backoff).await {
                            return;
                        }
                        backoff = (backoff * 2).min(Duration::from_secs(30));
                    }
                }
            }
        }
    }
}

/// MMDVM-Host's reply to the `modem` remote command is the body of a
/// `Modem` message (its other replies are plain text such as `OK`/`KO`).
/// Returns it wrapped as a `Modem` message, or `None` for anything else.
fn modem_reply(payload: &[u8]) -> Option<Vec<u8>> {
    let body: Value = serde_json::from_slice(payload).ok()?;
    body.get("open")?.as_bool()?;
    serde_json::to_vec(&serde_json::json!({ "Modem": body })).ok()
}

fn now_rfc3339() -> String {
    let d = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    // Seconds since the epoch; the UI only needs ordering for this fallback.
    format!("@{}", d.as_secs())
}

#[cfg(test)]
mod tests {
    use super::*;

    const DMR_START: &str = r#"{"DMR":{"timestamp":"2026-12-16T16:40:00.000Z","source":"rf","action":"start","slot":2,"src_id":1234567,"dst_id":91,"group":"yes","src_info":"N0CALL"}}"#;
    const DMR_END: &str = r#"{"DMR":{"timestamp":"2026-12-16T16:40:05.000Z","action":"end","slot":2,"duration":5.1,"ber":0.4,"rssi":{"min":-60,"max":-50,"ave":-55}}}"#;

    #[test]
    fn host_name_is_cleaned_and_set_once() {
        assert_eq!(clean_host_name("ferro-pi5\n").as_deref(), Some("ferro-pi5"));
        assert_eq!(clean_host_name(" a\u{7}b ").as_deref(), Some("ab"));
        assert_eq!(clean_host_name(" \n"), None);
        assert_eq!(
            clean_host_name(&"x".repeat(300)).unwrap().len(),
            MAX_HOST_LEN
        );
        // The kernel's name, as on any Linux host running the tests.
        assert!(host_name().is_some_and(|n| !n.is_empty()));

        let feed = Feed::default();
        let mut rx = feed.subscribe();
        feed.set_host(Some("ferro-pi5".into()));
        assert_eq!(feed.snapshot().host.as_deref(), Some("ferro-pi5"));
        assert!(rx.try_recv().is_ok(), "a new name is a change");
        feed.set_host(Some("ferro-pi5".into()));
        assert!(rx.try_recv().is_err(), "the same name is not");
        let json = serde_json::to_value(feed.snapshot()).unwrap();
        assert_eq!(json["host"], "ferro-pi5");
        feed.set_host(None);
        let json = serde_json::to_value(feed.snapshot()).unwrap();
        assert!(json.get("host").is_none());
    }

    #[test]
    fn the_hat_reaches_the_status() {
        let feed = Feed::default();
        let mut rx = feed.subscribe();
        let hat = crate::hat::Hat {
            product: Some("SX1255 HAT rev A".into()),
            ..Default::default()
        };
        feed.set_hat(Some(hat.clone()));
        assert!(rx.try_recv().is_ok(), "a HAT is a change");
        feed.set_hat(Some(hat));
        assert!(rx.try_recv().is_err(), "the same HAT is not");
        let json = serde_json::to_value(feed.snapshot()).expect("json");
        assert_eq!(
            json["hat"],
            serde_json::json!({ "product": "SX1255 HAT rev A" })
        );
        feed.set_hat(None);
        let json = serde_json::to_value(feed.snapshot()).expect("json");
        assert!(json.get("hat").is_none(), "{json}");
    }

    #[test]
    fn the_radio_is_named_after_the_host() {
        let feed = Feed::default();
        feed.set_host(Some("ferro-pi5".into()));
        let json = serde_json::to_value(feed.snapshot()).expect("json");
        assert_eq!(json["radio_name"], "ferro-pi5");
        feed.set_host(None);
        let json = serde_json::to_value(feed.snapshot()).expect("json");
        assert!(json.get("radio_name").is_none(), "{json}");
    }

    #[test]
    fn modem_reply_is_wrapped_and_applied() {
        let reply = br#"{"timestamp":"t","open":true,"protocol":2,"description":"MMDVM_HS_Hat","modes":["DMR"]}"#;
        let wrapped = modem_reply(reply).unwrap();
        let mut s = Snapshot::default();
        s.apply("mmdvm-host", &wrapped, "now");
        assert_eq!(s.modem_open, Some(true));
        assert_eq!(modem_reply(b"OK"), None);
        assert_eq!(modem_reply(br#"{"timestamp":"t"}"#), None);
    }

    #[test]
    fn remote_commands_only_on_the_embedded_broker() {
        let embedded = BrokerTarget::from_config(&Mqtt::Embedded, 1883, None);
        assert!(embedded.remote_commands);
        assert_eq!(embedded.response_topic(), "mmdvm-host/response");
        let external = BrokerTarget::from_config(
            &Mqtt::External {
                host: "broker".into(),
                port: 1883,
                username: None,
                password: None,
                topic_prefix: Some("fsp/N0CALL".into()),
                tls: false,
                tls_port: None,
                ca_file: None,
            },
            1883,
            None,
        );
        assert!(!external.remote_commands);
        assert_eq!(external.response_topic(), "fsp/N0CALL/mmdvm-host/response");
    }

    #[test]
    fn dmr_call_start_and_end() {
        let mut s = Snapshot::default();
        assert!(s.apply("mmdvm-host", DMR_START.as_bytes(), "now"));
        assert_eq!(s.last_heard[0].state, "start");
        assert_eq!(s.last_heard[0].to, "TG 91");
        assert_eq!(s.last_heard[0].from, "N0CALL");
        s.apply("mmdvm-host", DMR_END.as_bytes(), "now");
        let c = &s.last_heard[0];
        assert_eq!(c.state, "end");
        assert_eq!(c.duration_s, Some(5.1));
        assert_eq!(c.ber_pct, Some(0.4));
        assert_eq!(c.rssi_dbm, Some(-55));
        assert_eq!(s.services["mmdvm-host"], "2026-12-16T16:40:05.000Z");
    }

    #[test]
    fn late_entry_calls_are_marked_and_serialised_only_when_late() {
        let mut s = Snapshot::default();
        s.apply("mmdvm-host", DMR_START.as_bytes(), "now");
        assert!(!s.last_heard[0].late_entry);
        let json = serde_json::to_value(&s.last_heard[0]).unwrap();
        assert!(json.get("late_entry").is_none());
        let late = DMR_START.replace(r#""start""#, r#""late_entry""#);
        s.apply("mmdvm-host", late.as_bytes(), "now");
        assert!(s.last_heard[0].late_entry);
        assert_eq!(s.last_heard[0].state, "start");
        let json = serde_json::to_value(&s.last_heard[0]).unwrap();
        assert_eq!(json["late_entry"], true);
        s.apply(
            "mmdvm-host",
            br#"{"YSF":{"timestamp":"t2","src_callsign":"N0CALL-DEREK","source":"rf","action":"late_entry","dg-id":0}}"#,
            "now",
        );
        assert!(s.last_heard[0].late_entry);
        assert_eq!(s.last_heard[0].from, "N0CALL-DEREK");
    }

    #[test]
    fn dmr_without_src_info_uses_id_and_private_calls_have_no_tg() {
        let mut s = Snapshot::default();
        let msg = DMR_START
            .replace(r#""N0CALL""#, r#""""#)
            .replace(r#""yes""#, r#""no""#);
        s.apply("mmdvm-host", msg.as_bytes(), "now");
        assert_eq!(s.last_heard[0].from, "1234567");
        assert_eq!(s.last_heard[0].to, "91");
    }

    #[test]
    fn ysf_call_mode_modem_and_link() {
        let mut s = Snapshot::default();
        s.apply(
            "mmdvm-host",
            br#"{"MMDVM":{"mode":"YSF","timestamp":"t1"}}"#,
            "now",
        );
        s.apply(
            "mmdvm-host",
            br#"{"Modem":{"open":false,"problem":"no reply","timestamp":"t1"}}"#,
            "now",
        );
        s.apply(
            "mmdvm-host",
            br#"{"YSF":{"timestamp":"t2","src_callsign":"N0CALL    ","source":"rf","action":"start","dg-id":0,"reflector":""}}"#,
            "now",
        );
        s.apply(
            "ysf-gateway",
            br#"{"link":{"action":"linking","protocol":"fcs","reason":"startup","reflector":"FCS00120","timestamp":"t3"}}"#,
            "now",
        );
        assert_eq!(s.mode.as_deref(), Some("YSF"));
        assert_eq!(s.modem_open, Some(false));
        assert_eq!(s.modem_problem.as_deref(), Some("no reply"));
        assert_eq!(s.last_heard[0].from, "N0CALL");
        assert_eq!(s.last_heard[0].to, "DG-ID 0");
        assert_eq!(s.ysf_link.as_deref(), Some("FCS00120"));
        s.apply(
            "ysf-gateway",
            br#"{"link":{"action":"failed","reflector":"FCS00120","timestamp":"t4"}}"#,
            "now",
        );
        assert_eq!(s.ysf_link, None, "a failed link is not shown as linked");
        s.apply(
            "ysf-gateway",
            br#"{"link":{"action":"relinking","protocol":"fcs","reflector":"FCS00290","timestamp":"t5"}}"#,
            "now",
        );
        assert_eq!(s.ysf_link.as_deref(), Some("FCS00290"));
    }

    /// A network call's Target is the linked reflector, not the gateway that
    /// MMDVM-Host puts in its `reflector` field (#554).
    #[test]
    fn a_network_ysf_call_is_on_the_linked_reflector() {
        let mut s = Snapshot::default();
        let net = br#"{"YSF":{"timestamp":"t2","src_callsign":"WA4IRU    ","source":"network","action":"start","dg-id":0,"reflector":"WA4IRU    "}}"#;
        // Not linked (yet): the DG-ID, never the gateway's callsign.
        s.apply("mmdvm-host", net, "now");
        assert_eq!(s.last_heard[0].to, "DG-ID 0");
        s.apply(
            "ysf-gateway",
            br#"{"link":{"action":"linking","protocol":"ysf","reason":"startup","reflector":"US-KCWIDE       ","timestamp":"t3"}}"#,
            "now",
        );
        s.apply("mmdvm-host", net, "now");
        let call = &s.last_heard[0];
        assert_eq!(
            (call.from.as_str(), call.to.as_str()),
            ("WA4IRU", "US-KCWIDE")
        );
        // A call from the hotspot's own radio keeps its DG-ID.
        s.apply(
            "mmdvm-host",
            br#"{"YSF":{"timestamp":"t4","src_callsign":"N0CALL","source":"rf","action":"start","dg-id":5,"reflector":""}}"#,
            "now",
        );
        assert_eq!(s.last_heard[0].to, "DG-ID 5");
    }

    #[test]
    fn last_heard_is_bounded_and_newest_first() {
        let mut s = Snapshot::default();
        for i in 0..(LAST_HEARD_MAX + 5) {
            let msg = DMR_START
                .replace("1234567", &i.to_string())
                .replace("N0CALL", "");
            s.apply("mmdvm-host", msg.as_bytes(), "now");
        }
        assert_eq!(s.last_heard.len(), LAST_HEARD_MAX);
        assert_eq!(s.last_heard[0].from_id, Some((LAST_HEARD_MAX + 4) as u64));
        // Only the newest call on the slot is still active.
        assert_eq!(
            s.last_heard.iter().filter(|c| c.state == "start").count(),
            1
        );
    }

    #[test]
    fn ignores_garbage() {
        let mut s = Snapshot::default();
        assert!(!s.apply("mmdvm-host", b"not json", "now"));
        assert!(!s.apply("mmdvm-host", b"[1,2]", "now"));
        assert!(s.services.is_empty());
    }

    #[test]
    fn broker_target_and_topics() {
        let ext = Mqtt::External {
            host: "broker.lan".into(),
            port: 1884,
            username: Some("u".into()),
            password: Some("p".into()),
            topic_prefix: Some("fsp/N0CALL".into()),
            tls: false,
            tls_port: None,
            ca_file: None,
        };
        let t = BrokerTarget::from_config(&ext, 1883, None);
        assert_eq!(t.prefix, "fsp/N0CALL/");
        assert_eq!(t.credentials, Some(("u".into(), "p".into())));
        assert_eq!(
            t.service_of("fsp/N0CALL/mmdvm-host/json"),
            Some("mmdvm-host")
        );
        assert_eq!(t.service_of("other/mmdvm-host/json"), None);
        // An external broker: the prefixed services' logs, not its own.
        assert_eq!(t.log_topics(), ["fsp/N0CALL/+/log"]);
        assert!(t.log_line("fsp/N0CALL/mmdvm-host/log", b"I: x"));
        assert!(!t.log_line("$SYS/broker/log/N", b"x"));
        assert!(!t.log_line("fsp/N0CALL/mmdvm-host/json", b"{}"));
        let emb = BrokerTarget::from_config(&Mqtt::Embedded, 18831, Some("pw".into()));
        assert_eq!(emb.port, 18831);
        assert_eq!(emb.service_of("ysf-gateway/json"), Some("ysf-gateway"));
        assert_eq!(emb.credentials.as_ref().unwrap().0, "fsp-internal");
        assert_eq!(emb.tls, None);
        assert_eq!(emb.log_topics(), ["+/log", "$SYS/broker/log/+"]);
        assert!(emb.log_line("$SYS/broker/log/W", b"1: x"));
        assert!(!emb.log_line("$SYS/broker/load/x", b"1"));
    }

    #[test]
    fn tls_uses_its_own_port() {
        let external = |extra: &str| {
            let json = format!(r#"{{"mode":"external","host":"b","port":1884{extra}}}"#);
            BrokerTarget::from_config(&serde_json::from_str(&json).unwrap(), 1883, None)
        };
        let plain = external("");
        assert_eq!((plain.port, plain.tls), (1884, None));
        let default = external(r#","tls":true"#);
        assert_eq!(default.port, 8883);
        assert_eq!(default.tls, Some(Tls { ca_file: None }));
        let custom = external(r#","tls":true,"tls_port":8884,"ca_file":"/config/ca.pem""#);
        assert_eq!(custom.port, 8884);
        assert_eq!(custom.tls.unwrap().ca_file, Some("/config/ca.pem".into()));
    }

    #[test]
    fn unknown_services_are_rejected() {
        let mut s = Snapshot::default();
        assert!(!s.apply(
            "rogue-sensor",
            br#"{"MMDVM":{"mode":"DMR","timestamp":"t1"}}"#,
            "now"
        ));
        assert!(!s.apply("homeassistant", DMR_START.as_bytes(), "now"));
        assert!(s.services.is_empty());
        assert_eq!(s.mode, None);
        assert!(s.last_heard.is_empty());
    }

    #[test]
    fn service_origin_is_enforced() {
        let mut s = Snapshot::default();
        // Non-mmdvm-host services cannot spoof MMDVM, Modem, DMR, or YSF events.
        s.apply(
            "ysf-gateway",
            br#"{"Modem":{"open":false,"problem":"spoofed","timestamp":"t1"}}"#,
            "now",
        );
        s.apply("ysf-gateway", DMR_START.as_bytes(), "now");
        s.apply(
            "dmr-gateway",
            br#"{"MMDVM":{"mode":"SPOOF","timestamp":"t2"}}"#,
            "now",
        );
        s.apply(
            "dmr-gateway",
            br#"{"YSF":{"timestamp":"t3","src_callsign":"N0CALL","source":"rf","action":"start","dg-id":0}}"#,
            "now",
        );
        // Non-ysf-gateway services cannot spoof YSF link state.
        s.apply(
            "mmdvm-host",
            br#"{"link":{"action":"linking","reflector":"SPOOF","timestamp":"t4"}}"#,
            "now",
        );

        assert_eq!(s.modem_open, None);
        assert_eq!(s.modem_problem, None);
        assert_eq!(s.mode, None);
        assert_eq!(s.ysf_link, None);
        assert!(s.last_heard.is_empty());

        // Legitimate origins are still accepted.
        assert!(s.apply(
            "mmdvm-host",
            br#"{"Modem":{"open":true,"timestamp":"t5"}}"#,
            "now"
        ));
        assert_eq!(s.modem_open, Some(true));
        assert!(s.apply("mmdvm-host", DMR_START.as_bytes(), "now"));
        assert_eq!(s.last_heard.len(), 1);
    }

    #[test]
    fn strings_are_clamped_and_control_chars_stripped() {
        let long = "A".repeat(MAX_FIELD_LEN + 40);
        let dirty = format!("ab\x00\x07\x1b\n\rcd{long}");
        let expected_prefix = "abcd";
        let expected_len = MAX_FIELD_LEN;

        let mut s = Snapshot::default();
        let mmdvm = serde_json::json!({
            "MMDVM": { "mode": dirty, "timestamp": dirty }
        });
        assert!(s.apply("mmdvm-host", &serde_json::to_vec(&mmdvm).unwrap(), "now"));
        let mode = s.mode.as_deref().unwrap();
        assert_eq!(mode.chars().count(), expected_len);
        assert!(mode.starts_with(expected_prefix));
        assert!(!mode.chars().any(char::is_control));

        let ts = &s.services["mmdvm-host"];
        assert_eq!(ts.chars().count(), expected_len);
        assert!(!ts.chars().any(char::is_control));

        let modem = serde_json::json!({
            "Modem": { "open": false, "problem": dirty, "timestamp": "t2" }
        });
        assert!(s.apply("mmdvm-host", &serde_json::to_vec(&modem).unwrap(), "now"));
        let problem = s.modem_problem.as_deref().unwrap();
        assert_eq!(problem.chars().count(), expected_len);
        assert!(!problem.chars().any(char::is_control));

        let link = serde_json::json!({
            "link": { "action": "linking", "reflector": dirty, "timestamp": "t3" }
        });
        assert!(s.apply("ysf-gateway", &serde_json::to_vec(&link).unwrap(), "now"));
        let ysf_link = s.ysf_link.as_deref().unwrap();
        assert_eq!(ysf_link.chars().count(), expected_len);
        assert!(!ysf_link.chars().any(char::is_control));

        let ysf_call = serde_json::json!({
            "YSF": {
                "timestamp": format!("\x1b[31m{long}"),
                "source": format!("rf\x00\n{long}"),
                "src_callsign": format!("  \x07N0CALL\n{long}  "),
                "reflector": format!("  \x1bFCS\r{long}  "),
                "action": "start",
                "dg-id": 0
            }
        });
        assert!(s.apply("mmdvm-host", &serde_json::to_vec(&ysf_call).unwrap(), "now"));
        let call = &s.last_heard[0];
        for field in [&call.source, &call.from, &call.started] {
            assert_eq!(field.chars().count(), expected_len);
            assert!(!field.chars().any(char::is_control));
        }
        assert!(call.from.starts_with("N0CALL"));
        // The `reflector` field is the sending gateway, never the Target
        // (#554); the linked reflector's name is clamped above.
        assert_eq!(call.to, "DG-ID 0");
    }

    #[test]
    fn noop_payloads_return_false() {
        let mut s = Snapshot::default();
        assert!(!s.apply("mmdvm-host", b"{}", "t1"));
        assert!(!s.apply("mmdvm-host", b"{}", "t2"));
        assert!(s.services.is_empty());

        let msg = br#"{"MMDVM":{"mode":"idle","timestamp":"t1"}}"#;
        assert!(s.apply("mmdvm-host", msg, "now"));
        // Exact duplicate does not trigger an SSE broadcast.
        assert!(!s.apply("mmdvm-host", msg, "now2"));
    }

    #[test]
    fn broker_target_debug_redacts_password() {
        let secret = "super-secret-mqtt-pass-9876";
        let target = BrokerTarget::from_config(&Mqtt::Embedded, 1883, Some(secret.into()));
        let dbg = format!("{target:?}");
        assert!(!dbg.contains(secret), "password leaked in Debug: {dbg}");
        assert!(dbg.contains("<redacted>"));
        assert!(dbg.contains("fsp-internal"));

        let anon = BrokerTarget::from_config(&Mqtt::Embedded, 1883, None);
        let anon_dbg = format!("{anon:?}");
        assert!(anon_dbg.contains("credentials: None"));
    }

    #[test]
    fn client_id_has_random_16_hex_suffix() {
        let a = client_id();
        let b = client_id();
        assert_ne!(a, b);
        for id in [&a, &b] {
            let suffix = id.strip_prefix("ferrospot-feed-").unwrap();
            assert_eq!(suffix.len(), 16);
            assert!(
                suffix
                    .bytes()
                    .all(|ch| matches!(ch, b'0'..=b'9' | b'a'..=b'f')),
                "expected lowercase hex suffix, got {suffix}"
            );
        }
    }

    #[test]
    fn mqtt_options_align_max_packet_size() {
        let target = BrokerTarget::from_config(&Mqtt::Embedded, 1883, None);
        let opts = mqtt_options(&target, None);
        assert_eq!(opts.max_packet_size(), MAX_PACKET_SIZE);
    }
}

#[cfg(test)]
pub(crate) mod coverage_tests;
