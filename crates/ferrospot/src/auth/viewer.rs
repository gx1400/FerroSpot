//! What an anonymous viewer sees (decision 53, #228): the read-only
//! dashboard, without what only the owner should see.
//!
//! The status snapshot keeps calls, modes, frequencies, network names and
//! their login states, but loses the HAT ID EEPROM's `uuid` (#751, one
//! board's own id; the product and vendor stay) and where things are: the
//! modem's device path,
//! bus, SPI device or UDP port and address, and each DMR network's master
//! address and port (a private master's LAN address, for instance), and the
//! check of the station's IDs against `RadioID` (#441), which says which
//! settings have a mistake, as the config status does. The YSF and M17
//! reflector links name only the reflector (and M17's module), so they stay.
//! The typed stream
//! loses its `config` (which settings have mistakes), `apply` (what was
//! changed) and `log` events, and its `gps` event and snapshot part carry
//! the position only as precisely as `[gps] location_precision` allows.
//!
//! `health` keeps `under_voltage` (#443): it tells only that the hotspot is a
//! Raspberry Pi whose supply dipped, nothing about where it is or how it is
//! set up, and a visitor told the hotspot is flaky deserves the reason. It
//! keeps `clock_synced` (#442) for the same reason: it tells only that the
//! host's clock isn't set yet.

use axum::Extension;
use serde_json::Value;

use super::Principal;
use crate::stream::Kind;

/// Whether the request is an anonymous viewer's.
pub fn is_viewer(principal: Option<&Extension<Principal>>) -> bool {
    matches!(principal, Some(Extension(Principal::Viewer)))
}

/// Whether a viewer may get typed stream events of `kind`.
pub const fn may_see(kind: Kind) -> bool {
    !matches!(kind, Kind::Config | Kind::Apply | Kind::Log)
}

fn remove(v: &mut Value, key: &str) {
    if let Some(map) = v.as_object_mut() {
        map.remove(key);
    }
}

/// Remove the owner-only fields from a status snapshot, or from the typed
/// stream's `modem` event, which has the same `modem` and `station` keys.
pub fn redact_status(v: &mut Value) {
    if let Some(modem) = v.get_mut("modem") {
        remove(modem, "port");
        remove(modem, "address");
    }
    if let Some(hat) = v.get_mut("hat") {
        remove(hat, "uuid");
    }
    if let Some(station) = v.get_mut("station") {
        remove(station, "modem_port");
        remove(station, "radioid");
        if let Some(networks) = station
            .get_mut("dmr")
            .and_then(|d| d.get_mut("networks"))
            .and_then(Value::as_array_mut)
        {
            for network in networks {
                remove(network, "address");
                remove(network, "port");
            }
        }
    }
}

/// The typed stream's `snapshot` data for a viewer: the status and GPS
/// redacted, without the config status and logs.
pub fn redact_snapshot(v: &mut Value) {
    if let Some(status) = v.get_mut("status") {
        redact_status(status);
    }
    if let Some(gps) = v.get_mut("gps") {
        crate::gps::redact(gps);
    }
    remove(v, "config");
    remove(v, "logs");
}

/// [`redact_snapshot`] on serialised data; unreadable data becomes `{}`.
pub fn snapshot_data(data: &str) -> String {
    let mut v: Value = serde_json::from_str(data).unwrap_or_default();
    redact_snapshot(&mut v);
    v.to_string()
}

/// A typed stream event's data for a viewer: `None` for a kind viewers
/// don't get, the `modem` event redacted, anything else as it is.
pub fn event_data(kind: Kind, data: &str) -> Option<String> {
    if !may_see(kind) {
        return None;
    }
    if kind == Kind::Gps {
        return Some(crate::gps::viewer_data(data));
    }
    if kind != Kind::Modem {
        return Some(data.to_owned());
    }
    let mut v: Value = serde_json::from_str(data).unwrap_or_default();
    redact_status(&mut v);
    Some(v.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn status() -> Value {
        json!({
            "connected": true,
            "modem": { "firmware": "MMDVM_HS", "connection": "udp", "port": "3334", "address": "192.168.1.9" },
            "station": {
                "dmr_id": 3_131_234,
                "modem": "serial",
                "modem_port": "/dev/ttyAMA0",
                "dmr": { "color_code": 1, "slots": [2], "networks": [
                    { "name": "BM", "enabled": true, "address": "10.0.0.5", "port": 62031, "id": 313_123_401 }
                ] },
                "radioid": { "callsign": "N0CLL", "ids": [{ "id": 3_131_234, "result": "other", "listed": "N0CALL" }] }
            },
            "last_heard": [{ "from": "N0CALL" }]
        })
    }

    #[test]
    fn the_status_loses_paths_and_addresses_only() {
        let mut v = status();
        redact_status(&mut v);
        assert_eq!(
            v,
            json!({
                "connected": true,
                "modem": { "firmware": "MMDVM_HS", "connection": "udp" },
                "station": {
                    "dmr_id": 3_131_234,
                    "modem": "serial",
                    "dmr": { "color_code": 1, "slots": [2], "networks": [
                        { "name": "BM", "enabled": true, "id": 313_123_401 }
                    ] }
                },
                "last_heard": [{ "from": "N0CALL" }]
            })
        );
        // Nothing to remove: unchanged.
        let mut bare = json!({ "connected": false, "station": { "dmr_id": 1, "dmr": null } });
        let before = bare.clone();
        redact_status(&mut bare);
        assert_eq!(bare, before);
        let mut odd = json!({ "modem": 5, "station": "x" });
        redact_status(&mut odd);
        assert_eq!(odd, json!({ "modem": 5, "station": "x" }));
    }

    #[test]
    fn an_m17_hotspot_loses_the_spi_device_and_keeps_its_reflector() {
        // m17-gateway's link names a reflector and module, never an address
        // or port (#275), so a viewer sees it whole, as YSFGateway's.
        let link = json!({ "action": "linking", "reason": "established", "reflector": "M17-M17", "module": "C", "since": "t" });
        // The HAT ID EEPROM (#751) keeps the board and loses its UUID.
        let board = json!({ "product": "SX1255 HAT rev A", "product_id": "0x1255", "vendor": "M17 Foundation" });
        let mut hat = board.clone();
        hat["uuid"] = json!("00000000-0000-4000-8000-000000001255");
        let mut v = json!({
            "modem": { "firmware": "SX1255", "connection": "spi", "port": "/dev/spidev0.0" },
            "hat": hat,
            "m17_gateway": link,
        });
        redact_status(&mut v);
        assert_eq!(
            v,
            json!({ "modem": { "firmware": "SX1255", "connection": "spi" }, "hat": board, "m17_gateway": link })
        );
        let mut odd = json!({ "hat": "x" });
        redact_status(&mut odd);
        assert_eq!(odd, json!({ "hat": "x" }));
        let event = json!({ "ysf_link": null, "dmr_networks": {}, "ysf_gateway": null, "m17_gateway": link }).to_string();
        assert_eq!(event_data(Kind::Link, &event), Some(event));
    }

    #[test]
    fn the_snapshot_loses_config_and_logs() {
        let data = json!({ "status": status(), "config": { "valid": false }, "logs": ["x"], "services": [] })
            .to_string();
        let v: Value = serde_json::from_str(&snapshot_data(&data)).unwrap();
        assert!(v.get("config").is_none() && v.get("logs").is_none());
        assert!(v["status"]["station"].get("modem_port").is_none());
        assert_eq!(v["services"], json!([]));
        assert_eq!(snapshot_data("not json"), "null");
    }

    #[test]
    fn events_viewers_get() {
        for kind in [Kind::Config, Kind::Apply, Kind::Log] {
            assert!(event_data(kind, "{}").is_none(), "{kind:?}");
        }
        for kind in [Kind::Call, Kind::Link, Kind::Service, Kind::Health] {
            assert_eq!(event_data(kind, "{\"a\":1}").as_deref(), Some("{\"a\":1}"));
        }
        let health = json!({ "status": "ok", "broker_connected": true, "under_voltage": "seen" });
        assert_eq!(
            event_data(Kind::Health, &health.to_string()),
            Some(health.to_string())
        );
        let modem =
            json!({ "mode": "idle", "modem": status()["modem"], "station": status()["station"] });
        let v: Value =
            serde_json::from_str(&event_data(Kind::Modem, &modem.to_string()).unwrap()).unwrap();
        assert!(v["modem"].get("address").is_none());
        assert!(
            v["station"].get("radioid").is_none(),
            "the ID check is the owner's"
        );
        assert_eq!(v["mode"], "idle");
    }

    #[test]
    fn who_is_a_viewer() {
        assert!(is_viewer(Some(&Extension(Principal::Viewer))));
        assert!(!is_viewer(None));
    }
}
