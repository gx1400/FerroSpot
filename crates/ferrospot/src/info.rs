//! Environmental info for MMDVM-Display (decision 28): answers its requests on
//! `<prefix>mmdvm-info/command` with the JSON G4KLX MMDVM-Info would publish
//! on `<prefix>mmdvm-info/json`, so the image doesn't need MMDVM-Info.
//!
//! MMDVM-Display asks every 15 s for `Addresses` (the idle screen shows the
//! IP address) and, until it has them, for `Config MMDVM-Host` (callsign, ID,
//! frequencies, enabled modes) and `Config DMRGateway` (the location). Each
//! `Addresses` answer is followed by a `CPU` message (temperature, clock,
//! load), which MMDVM-Info sends on a timer instead. Unlike MMDVM-Info, the
//! config answers carry only the keys MMDVM-Display reads, from the rendered
//! INI files: never a password or a network's `Options`.
//!
//! Nothing is published unless asked, so with no display this is one idle
//! MQTT connection.

use std::path::{Path, PathBuf};
use std::time::Duration;

use ferrospot_config::render::INFO_MQTT_NAME;
use serde_json::{Map, Value, json};
use tokio::sync::watch;

use crate::feed::{BrokerTarget, ErrorLog, connection_error, open, wait};
use crate::host_addrs::Iface;

/// The keys to pass on, by INI section.
type Keys = &'static [(&'static str, &'static [&'static str])];

/// The keys of each `MMDVM-Host.ini` section that MMDVM-Display reads
/// (`parseHostConfig`), and nothing else.
const HOST_KEYS: Keys = &[
    ("General", &["Callsign", "Id", "Duplex"]),
    ("Modem", &["RXFrequency", "TXFrequency"]),
    ("D-Star", &["Enable"]),
    ("DMR", &["Enable"]),
    ("System Fusion", &["Enable"]),
    ("P25", &["Enable"]),
    ("NXDN", &["Enable"]),
    ("D-Star Network", &["Enable"]),
    ("DMR Network", &["Enable"]),
    ("System Fusion Network", &["Enable"]),
    ("P25 Network", &["Enable"]),
    ("NXDN Network", &["Enable"]),
];

/// `DMRGateway.ini`: only the location (`parseGatewayConfig`).
const GATEWAY_KEYS: Keys = &[("Info", &["Location"])];

/// The config files MMDVM-Display may ask for, by the name it asks with.
const CONFIGS: &[(&str, &str, Keys)] = &[
    ("MMDVM-Host", "MMDVM-Host.ini", HOST_KEYS),
    ("DMRGateway", "DMRGateway.ini", GATEWAY_KEYS),
];

/// Where the host's own facts are read; tests point it at a directory.
#[derive(Debug, Clone)]
pub struct Sources {
    /// The rendered INI files.
    pub rendered_dir: PathBuf,
    /// `/` in the container: `sys/class/thermal/...`, `proc/loadavg` and
    /// `proc/net/route` are read below it.
    pub root: PathBuf,
}

impl Sources {
    #[must_use]
    pub fn new(rendered_dir: PathBuf) -> Self {
        Self {
            rendered_dir,
            root: PathBuf::from("/"),
        }
    }
}

/// The values of `keys` in an INI file's text, as MMDVM-Info reads them:
/// strings, with one pair of surrounding double quotes removed.
fn ini_subset(text: &str, keys: Keys) -> Map<String, Value> {
    let mut out = Map::new();
    let mut wanted: Option<(&str, &[&str])> = None;
    for line in text.lines() {
        if let Some(name) = line.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
            wanted = keys.iter().find(|(s, _)| *s == name).copied();
            continue;
        }
        let Some((section, names)) = wanted else {
            continue;
        };
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        if !names.contains(&key) {
            continue;
        }
        let value = value
            .strip_prefix('"')
            .and_then(|v| v.strip_suffix('"'))
            .unwrap_or(value);
        let entry = out
            .entry(section)
            .or_insert_with(|| Value::Object(Map::new()));
        entry[key] = Value::String(value.to_owned());
    }
    out
}

/// The answer to `Config <name>`, or `None` for a config it may not have.
fn config_answer(name: &str, src: &Sources) -> Option<Value> {
    let (_, file, keys) = CONFIGS.iter().find(|(n, _, _)| *n == name)?;
    let text = std::fs::read_to_string(src.rendered_dir.join(file)).ok()?;
    let subset = ini_subset(&text, keys);
    (!subset.is_empty()).then(|| json!({ name: subset }))
}

/// A number from the first word of a file (`/sys` values, `/proc/loadavg`).
fn read_number(path: &Path) -> Option<f64> {
    std::fs::read_to_string(path)
        .ok()?
        .split_whitespace()
        .next()?
        .parse()
        .ok()
}

/// `{"CPU": {...}}` with what can be read: temperature in °C, clock in MHz,
/// 1-minute load. MMDVM-Info leaves a value out the same way.
fn cpu(src: &Sources) -> Value {
    let mut cpu = Map::new();
    let at = |p: &str| src.root.join(p);
    if let Some(t) = read_number(&at("sys/class/thermal/thermal_zone0/temp")).filter(|t| *t > 0.0) {
        cpu.insert("temperature".into(), json!(t / 1000.0));
    }
    let freq = read_number(&at("sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_cur_freq"))
        .or_else(|| read_number(&at("sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq")));
    if let Some(khz) = freq.filter(|f| *f > 0.0) {
        cpu.insert("frequency".into(), json!(khz / 1000.0));
    }
    if let Some(load) = read_number(&at("proc/loadavg")) {
        cpu.insert("load".into(), json!(load));
    }
    json!({ "CPU": cpu })
}

/// The interface of the IPv4 default route in `/proc/net/route`.
fn default_interface(route: &str) -> Option<&str> {
    route.lines().skip(1).find_map(|line| {
        let mut fields = line.split_whitespace();
        let iface = fields.next()?;
        (fields.next()? == "00000000").then_some(iface)
    })
}

/// `{"Addresses": [...]}`: the default route's interface and its addresses
/// (`crate::host_addrs`, the list `/simple` shows), or the first interface
/// of that list when the default route's isn't in it. MMDVM-Display shows
/// the first entry, so there is one: MMDVM-Info lists every interface by
/// name, and with host networking `cni0` or `podman0` sort before `wlan0`.
fn addresses(default: Option<&str>, list: &[Iface]) -> Value {
    let entry = list
        .iter()
        .find(|i| Some(i.name.as_str()) == default)
        .or_else(|| list.first());
    json!({ "Addresses": entry.into_iter().collect::<Vec<_>>() })
}

fn host_addresses(src: &Sources) -> Value {
    let route = std::fs::read_to_string(src.root.join("proc/net/route")).unwrap_or_default();
    addresses(
        default_interface(&route),
        &crate::host_addrs::read().unwrap_or_default(),
    )
}

/// The messages that answer one command, in order.
fn answer(command: &[u8], src: &Sources) -> Vec<Value> {
    let Ok(command) = std::str::from_utf8(command) else {
        return Vec::new();
    };
    match command.trim() {
        "Addresses" => vec![host_addresses(src), cpu(src)],
        other => other
            .strip_prefix("Config ")
            .and_then(|name| config_answer(name, src))
            .into_iter()
            .collect(),
    }
}

/// Answer info requests forever. Reconnects with backoff; switches broker
/// when `target` changes (after a config apply), like the feed.
pub async fn run(mut target: watch::Receiver<Option<BrokerTarget>>, src: Sources) {
    use rumqttc::{Event, Packet, QoS};
    loop {
        let Some(t) = target.borrow_and_update().clone() else {
            if target.changed().await.is_err() {
                return;
            }
            continue;
        };
        let (tunnel, client, mut events) = match open(&t) {
            Ok(connection) => connection,
            // coverage: ignore-start Tunnel::start fails only when its socket can't be bound (see feed/tls.rs)
            Err(e) => {
                tracing::warn!(error = %e, "info: cannot create the local socket for TLS");
                if !wait(&mut target, Duration::from_secs(30)).await {
                    return;
                }
                continue;
            } // coverage: ignore-end
        };
        let command = format!("{}{INFO_MQTT_NAME}/command", t.prefix);
        let reply = format!("{}{INFO_MQTT_NAME}/json", t.prefix);
        let mut backoff = Duration::from_secs(1);
        let mut errors = ErrorLog::default();
        loop {
            tokio::select! {
                changed = target.changed() => {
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
                        if let Err(e) = client.subscribe(&command, QoS::AtMostOnce).await {
                            tracing::warn!(error = %e, "info: subscribe failed"); // coverage: ignore the request channel fails only once the event loop is gone
                        }
                    }
                    Ok(Event::Incoming(Packet::Publish(p))) if p.topic == command => {
                        for message in answer(&p.payload, &src) {
                            if let Err(e) = client
                                .publish(&reply, QoS::AtMostOnce, false, message.to_string())
                                .await
                            {
                                tracing::warn!(error = %e, "info: publish failed"); // coverage: ignore the request channel fails only once the event loop is gone
                            }
                        }
                    }
                    Ok(_) => {}
                    Err(e) => {
                        let error = connection_error(&e, tunnel.as_ref());
                        let (host, port) = (&t.host, t.port);
                        if errors.is_due(&error) {
                            tracing::warn!(%host, port, %error, "info: broker connection error");
                        } else {
                            tracing::debug!(%host, port, %error, "info: broker connection error");
                        }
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

#[cfg(test)]
mod tests;
