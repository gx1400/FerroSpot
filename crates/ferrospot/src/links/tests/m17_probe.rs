//! `POST /api/v1/links/m17/test` (#786 part A2) through the router, with
//! fake reflectors on loopback.

use std::time::Duration;

use super::super::m17_probe::tests::{Reply, reflector};
use super::super::m17_probe::{PATH as TEST_PATH, Tests, linked_name};
use super::*;
use crate::dmrid::fetch::AddressPolicy;
use crate::feed::M17GatewayLink;

impl Bed {
    /// A bed whose link tests may reach loopback and wait `wait`.
    async fn probing(tag: &str, config: &str, wait: Duration) -> Self {
        Self::with(tag, config, |s| {
            s.m17_tests.loopback = true;
            s.m17_tests.wait = wait;
        })
        .await
    }

    async fn probe(&self, body: &Value) -> (StatusCode, Value) {
        self.send(test_request(body, Some(&self.cookie), Some(&self.csrf)))
            .await
    }

    fn m17_hosts(&self, text: &str) {
        std::fs::write(self.t.paths.hostfiles_dir.join("M17Hosts.txt"), text).unwrap();
    }
}

fn test_request(body: &Value, cookie: Option<&str>, csrf: Option<&str>) -> Request<Body> {
    let mut req = Request::post(TEST_PATH).header(header::CONTENT_TYPE, "application/json");
    if let Some(c) = cookie {
        req = req.header(header::COOKIE, c);
    }
    if let Some(t) = csrf {
        req = req.header("x-csrf-token", t);
    }
    req.body(Body::from(body.to_string())).unwrap()
}

#[tokio::test]
async fn the_route_checks_its_input_then_tests_once_per_five_seconds() {
    let bed = Bed::probing("links-m17-test", EXAMPLE, Duration::from_secs(2)).await;
    let (port, fake) = reflector(Reply::Ackn).await;
    bed.m17_hosts(&format!("M17-M17 127.0.0.1 {port}\n"));
    let ok = json!({"address": "127.0.0.1", "port": port, "module": "c"});
    // Nothing checked here costs the one test.
    assert_eq!(
        bed.probe(&json!({"address": "x"})).await.0,
        StatusCode::BAD_REQUEST
    );
    for (body, field) in [
        (
            json!({"address": " ", "port": 17000, "module": "C"}),
            "address",
        ),
        (
            json!({"address": "-bad-", "port": 17000, "module": "C"}),
            "address",
        ),
        (
            json!({"address": "a.example", "port": 0, "module": "C"}),
            "port",
        ),
        (
            json!({"address": "a.example", "port": 65536, "module": "C"}),
            "port",
        ),
        (
            json!({"address": "a.example", "port": "1", "module": "C"}),
            "port",
        ),
        (
            json!({"address": "a.example", "port": 1, "module": "CD"}),
            "module",
        ),
        (
            json!({"address": "a.example", "port": 1, "module": ""}),
            "module",
        ),
    ] {
        let (status, answer) = bed.probe(&body).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{answer}");
        assert_eq!(answer["field"], field, "{answer}");
    }
    let (status, answer) = bed.probe(&ok).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(answer["result"], "ok");
    assert_eq!(answer["listed_as"], "M17-M17");
    assert!(answer["ms"].is_u64());
    assert_eq!(fake.await.unwrap().len(), 2, "CONN and DISC");
    let (status, answer) = bed.probe(&ok).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(answer["result"], "too_soon");
    let left = answer["retry_after_s"].as_u64().unwrap();
    assert!((1..=5).contains(&left), "{left}");
}

#[tokio::test]
async fn the_route_refuses_addresses_by_policy_and_needs_a_session_and_csrf() {
    let bed = Bed::probing("links-m17-test-policy", EXAMPLE, Duration::from_secs(1)).await;
    let body = json!({"address": "192.168.1.10", "port": 17000, "module": "C"});
    let (status, answer) = bed.probe(&body).await;
    assert_eq!(
        (status, &answer["result"]),
        (StatusCode::OK, &json!("private"))
    );
    assert_eq!(answer.get("ms"), None);
    let (status, _) = bed.send(test_request(&body, None, None)).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = bed.send(test_request(&body, Some(&bed.cookie), None)).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // With no valid config there is no callsign to test with.
    std::fs::write(&bed.t.paths.config, "not toml").unwrap();
    assert_eq!(bed.probe(&body).await.0, StatusCode::CONFLICT);
}

#[tokio::test]
async fn the_reflector_the_hotspot_is_linked_to_is_not_tested() {
    // Linked to M17-M17 C in the config, with no word from m17-gateway yet.
    let bed = Bed::probing(
        "links-m17-test-linked",
        &sx1255_linked(),
        Duration::from_secs(2),
    )
    .await;
    let (port, fake) = reflector(Reply::Ackn).await;
    bed.m17_hosts(&format!("M17-M17 127.0.0.1 {port}\n"));
    let (status, answer) = bed
        .probe(&json!({"address": "localhost", "port": port, "module": "A"}))
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(answer, json!({"result": "linked", "listed_as": "M17-M17"}));
    assert_eq!(fake.await.unwrap(), Vec::<Vec<u8>>::new(), "nothing sent");
}

#[test]
fn the_linked_reflector_is_m17_gateway_s_latest_word_else_the_config() {
    let linked = ferrospot_config::load_toml(&sx1255_linked()).unwrap();
    let off = ferrospot_config::load_toml(EXAMPLE).unwrap();
    let said = |action: &str, reflector: Option<&str>| M17GatewayLink {
        action: action.into(),
        reason: None,
        reflector: reflector.map(Into::into),
        module: None,
        since: String::new(),
    };
    assert_eq!(linked_name(None, &linked).as_deref(), Some("M17-M17"));
    assert_eq!(linked_name(None, &off), None, "M17 off");
    let to_xor = said("linking", Some("M17-XOR"));
    assert_eq!(
        linked_name(Some(&to_xor), &linked).as_deref(),
        Some("M17-XOR")
    );
    let unlinked = said("unlinked", Some("M17-M17"));
    assert_eq!(linked_name(Some(&unlinked), &linked), None);
}

#[test]
fn the_policy_follows_allow_local() {
    let tests = Tests::default();
    assert_eq!(tests.policy(false), AddressPolicy::PublicOnly);
    assert_eq!(tests.policy(true), AddressPolicy::OwnNetwork);
}
