#![allow(clippy::unwrap_used)] // test helper outside #[test]

//! Every generated message must conform to the upstream schema files at the
//! pinned submodule commits. When an upstream bump changes the message
//! shapes, this test fails and points at the drift.

use std::path::PathBuf;

use ferrospot_sim::scenario;
use ferrospot_sim::schema::Schema;

fn upstream(rel: &str) -> Schema {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../upstream")
        .join(rel);
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| {
        panic!(
            "{}: {e} (initialise submodules: git submodule update --init)",
            path.display()
        )
    });
    Schema::parse(&text).unwrap()
}

#[test]
fn generated_traffic_conforms_to_upstream_schemas() {
    let mmdvm = upstream("MMDVMHost/schema.json");
    let ysfgw = upstream("YSFClients/YSFGateway/schema.json");
    let dmrgw = upstream("DMRGateway/schema.json");
    let mut checked = 0;
    let variants = [
        scenario::Variant::Normal,
        scenario::Variant::NetworkAuthFailure,
        scenario::Variant::ModemFault,
    ];
    for (seed, variant) in [1, 2, 3, 42]
        .into_iter()
        .flat_map(|s| variants.map(|v| (s, v)))
    {
        for rec in scenario::generate_variant(seed, variant, 3600.0) {
            let (topic, payload) = rec.event.as_mqtt().unwrap();
            let schema = match topic {
                "mmdvm-host/json" => &mmdvm,
                "ysf-gateway/json" => &ysfgw,
                "dmr-gateway/json" => &dmrgw,
                other => panic!("unexpected topic {other}"),
            };
            let errs = schema.check(payload);
            assert!(
                errs.is_empty(),
                "seed {seed} {variant:?} t={} {payload}: {errs:?}",
                rec.t
            );
            checked += 1;
        }
    }
    assert!(checked > 3000, "checked {checked} messages");
}

/// The M17 scenario against the shapes m17-gateway v0.11.7 publishes. No
/// upstream schema covers `link` and `status` yet, so this one is written
/// by hand from upstream's sources (see its `$comment`).
#[test]
fn generated_m17_traffic_conforms_to_m17_gateway_shapes() {
    let path =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/m17-gateway.schema.json");
    let schema = Schema::parse(&std::fs::read_to_string(path).unwrap()).unwrap();
    let mut kinds = std::collections::BTreeSet::new();
    for seed in [1, 2, 3, 42] {
        for rec in scenario::generate_variant(seed, scenario::Variant::M17, 3600.0) {
            let (topic, payload) = rec.event.as_mqtt().unwrap();
            assert_eq!(topic, "m17-gateway/json");
            let errs = schema.check(payload);
            assert!(
                errs.is_empty(),
                "seed {seed} t={} {payload}: {errs:?}",
                rec.t
            );
            kinds.extend(payload.as_object().unwrap().keys().cloned());
        }
    }
    let want = [
        "M17",
        "M17GNSS",
        "M17Packet",
        "MMDVM",
        "Modem",
        "link",
        "status",
    ];
    assert_eq!(kinds.into_iter().collect::<Vec<_>>(), want);
}
