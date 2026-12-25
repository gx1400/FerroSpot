//! Which services a config change restarts (FR-7). One mapping, used by the
//! apply, the reconcile at startup and the preview (#40), so a preview can't
//! promise a different set of restarts than the apply performs.
//!
//! A service restarts when a file it reads ([`MANAGED`]) changes on disk: the
//! rendered INI files, and `mqtt-mode` for the broker. Pure functions of the
//! planned contents and the contents on disk.

use std::collections::BTreeSet;

use super::{MANAGED, PlannedFile, SIDECARS};

/// Whether a managed file must be written or removed. `None` is a file that
/// doesn't exist (`previous`) or must not exist (`desired`).
pub(super) fn differs(previous: Option<&[u8]>, desired: Option<&str>) -> bool {
    previous != desired.map(str::as_bytes)
}

/// The managed files an apply of `planned` would write or remove.
pub(super) fn changed_files(planned: &[PlannedFile]) -> BTreeSet<&'static str> {
    planned
        .iter()
        .filter(|f| differs(f.previous.as_deref(), f.desired.as_deref()))
        .map(|f| f.name)
        .collect()
}

/// The services that read the `changed` files, in restart order (the broker
/// first). A changed sidecar ([`SIDECARS`]) restarts its file's service once.
pub(super) fn restart_order(changed: &BTreeSet<&str>) -> Vec<&'static str> {
    let sidecar = |name: &str| {
        SIDECARS
            .iter()
            .any(|(side, of)| *of == name && changed.contains(side))
    };
    MANAGED
        .iter()
        .filter(|(name, _)| changed.contains(name) || sidecar(name))
        .map(|(_, service)| *service)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn file(name: &'static str, previous: Option<&str>, desired: Option<&str>) -> PlannedFile {
        PlannedFile {
            name,
            path: PathBuf::from(name),
            previous: previous.map(|p| p.as_bytes().to_vec()),
            desired: desired.map(str::to_owned),
        }
    }

    #[test]
    fn a_file_differs_when_written_changed_or_removed() {
        assert!(!differs(None, None));
        assert!(!differs(Some(b"a"), Some("a")));
        assert!(differs(None, Some("a")));
        assert!(differs(Some(b"a"), Some("b")));
        assert!(differs(Some(b"a"), None));
    }

    #[test]
    fn only_changed_files_are_listed() {
        let planned = [
            file("mqtt-mode", Some("embedded\n"), Some("embedded\n")),
            file("MMDVM-Host.ini", Some("a"), Some("b")),
            file("DMRGateway.ini", Some("a"), None),
            file("YSFGateway.ini", None, None),
        ];
        assert_eq!(
            changed_files(&planned).into_iter().collect::<Vec<_>>(),
            ["DMRGateway.ini", "MMDVM-Host.ini"]
        );
    }

    #[test]
    fn restarts_follow_the_managed_order_whatever_the_input_order() {
        let changed: BTreeSet<&str> = ["YSFGateway.ini", "mqtt-mode", "MMDVM-Host.ini"].into();
        assert_eq!(
            restart_order(&changed),
            ["mosquitto", "mmdvm-host", "ysfgateway"]
        );
        let all: BTreeSet<&str> = MANAGED.iter().map(|(n, _)| *n).collect();
        assert_eq!(
            restart_order(&all),
            [
                "mosquitto",
                "mmdvm-host",
                "dmrgateway",
                "ysfgateway",
                "mmdvm-display",
                "dstargateway",
                "m17-gateway"
            ]
        );
        // Your own M17 reflectors restart m17-gateway, once with its INI.
        for changed in [
            BTreeSet::from(["M17Hosts-own.txt"]),
            BTreeSet::from(["M17Hosts-own.txt", "m17-gateway.ini"]),
        ] {
            assert_eq!(restart_order(&changed), ["m17-gateway"]);
        }
        assert_eq!(restart_order(&BTreeSet::new()), Vec::<&str>::new());
        assert_eq!(restart_order(&["unknown.ini"].into()), Vec::<&str>::new());
    }
}
