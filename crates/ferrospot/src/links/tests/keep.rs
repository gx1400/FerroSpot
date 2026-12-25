//! "Keep after restart" (#610): where each mode's link returns by itself
//! (`returns` in the list), and the `keep` action that makes a target the
//! startup link through the config apply.

use super::*;

const YSF: &str = "[ysf]\nenabled = true\n";

/// `EXAMPLE` with `ysf` in place of its `[ysf]` section's first lines.
fn with_ysf(ysf: &str) -> String {
    let config = EXAMPLE.replacen(YSF, ysf, 1);
    assert!(EXAMPLE.contains(YSF), "the example's [ysf] section moved");
    config
}

fn on_disk(bed: &Bed) -> Config {
    ferrospot_config::load_toml(&std::fs::read_to_string(&bed.t.paths.config).unwrap()).unwrap()
}

#[tokio::test]
async fn ysf_and_dstar_say_where_the_link_returns() {
    let bed = Bed::new("links-returns", EXAMPLE).await;
    let quiet = |minutes: u32, to: &str| json!({ "minutes": minutes, "to": to });
    // (the `[ysf]` settings, startup, found, quiet)
    let cases = [
        // The example: no startup, the default 10 minutes.
        ("", Value::Null, Value::Null, quiet(10, "unlink")),
        (
            "startup = \"US-KCWide\"\ninactivity_timeout_min = 15\nrevert = true\n",
            json!("US-KCWide"),
            json!(true),
            quiet(15, "startup"),
        ),
        // Without `revert` the quiet spell unlinks, also from the startup.
        (
            "startup = \"us-kcwide\"\n",
            json!("us-kcwide"),
            json!(true),
            quiet(10, "unlink"),
        ),
        // `revert` with nothing to go back to unlinks.
        (
            "revert = true\n",
            Value::Null,
            Value::Null,
            quiet(10, "unlink"),
        ),
        (
            "startup = \"US-Gone\"\ninactivity_timeout_min = 0\n",
            json!("US-Gone"),
            json!(false),
            Value::Null,
        ),
        // An FCS room isn't looked up.
        (
            "startup = \"FCS00290\"\ninactivity_timeout_min = 0\nrevert = true\n",
            json!("FCS00290"),
            Value::Null,
            Value::Null,
        ),
    ];
    for (ysf, startup, found, quiet) in cases {
        let config = with_ysf(&format!("[ysf]\nenabled = true\n{ysf}"));
        std::fs::write(&bed.t.paths.config, config).unwrap();
        let list = bed.list().await;
        assert_eq!(
            provider(&list, "ysf")["returns"],
            json!({ "startup": startup, "found": found, "quiet": quiet, "fixed": false }),
            "{ysf:?}"
        );
        // Modes with no startup link say nothing.
        assert_eq!(provider(&list, "dmr").get("returns"), None);
        assert_eq!(provider(&list, "dstar").get("returns"), None, "off");
        // A viewer gets the same answer (decision 98).
        let get = Request::get(PATH).body(Body::empty()).unwrap();
        assert_eq!(bed.send(get).await, (StatusCode::OK, list));
    }
    // Without the host file the startup can't be checked.
    std::fs::write(
        &bed.t.paths.config,
        with_ysf("[ysf]\nenabled = true\nstartup = \"US-KCWide\"\n"),
    )
    .unwrap();
    std::fs::remove_file(bed.t.paths.hostfiles_dir.join("YSFHosts.json")).unwrap();
    let list = bed.list().await;
    assert_eq!(provider(&list, "ysf")["returns"]["found"], Value::Null);

    // (the `[dstar]` settings, startup, quiet, fixed)
    let cases = [
        ("", Value::Null, Value::Null, false),
        (
            "startup = \"XRF757 C\"\nreconnect = \"30\"\n",
            json!("XRF757 C"),
            quiet(30, "startup"),
            false,
        ),
        (
            "reconnect = \"5\"\n",
            Value::Null,
            quiet(5, "unlink"),
            false,
        ),
        (
            "startup = \"DCS001 C\"\nreconnect = \"fixed\"\n",
            json!("DCS001 C"),
            Value::Null,
            true,
        ),
    ];
    for (dstar, startup, quiet, fixed) in cases {
        let config = format!("{EXAMPLE}\n[dstar]\nenabled = true\n{dstar}");
        std::fs::write(&bed.t.paths.config, config).unwrap();
        assert_eq!(
            provider(&bed.list().await, "dstar")["returns"],
            json!({ "startup": startup, "found": null, "quiet": quiet, "fixed": fixed }),
            "{dstar:?}"
        );
    }
}

#[tokio::test]
async fn ysf_keep_changes_only_the_startup_through_the_config_apply() {
    let start = with_ysf("[ysf]\nenabled = true\nstartup = \"US-KCWide\"\nrevert = true\n");
    let bed = Bed::new("links-keep-ysf", &start).await;
    let before = on_disk(&bed);
    let list = bed.list().await;
    assert_eq!(
        provider(&list, "ysf")["capabilities"]["actions"],
        json!(["link", "unlink", "keep"])
    );

    // A preview says what would change and restart, and changes nothing.
    let keep = json!({ "action": "keep", "target": "gr-hellas zone a", "preview": true });
    let (status, body) = bed.post("ysf", keep).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["valid"], true);
    assert_eq!(body["busy"], json!([]));
    assert!(!body["restarts"].as_array().unwrap().is_empty(), "{body}");
    let changes = body["changes"].as_array().unwrap();
    assert_eq!(changes.len(), 1, "{body}");
    assert!(changes[0].to_string().contains("ysf.startup"), "{body}");
    assert_eq!(on_disk(&bed), before);

    // The feed isn't connected: a command would answer 503, so nothing is
    // sent to the gateway. The name is written as the host file has it, the
    // way the gateway looks it up at start.
    for (target, startup) in [
        ("gr-hellas zone a", "GR-HELLAS Zone A"),
        ("32453", "US-KCWide"),
        (" fcs00290 ", "FCS00290"),
    ] {
        let (status, body) = bed
            .post("ysf", json!({ "action": "keep", "target": target }))
            .await;
        assert_eq!(status, StatusCode::OK, "{target}: {body}");
        assert_eq!(body["applied"], true);
        let mut want = before.clone();
        want.ysf.startup = Some(startup.into());
        assert_eq!(on_disk(&bed), want, "{target}");
        let ini = std::fs::read_to_string(bed.t.paths.rendered_dir.join("YSFGateway.ini")).unwrap();
        assert!(ini.contains(&format!("Startup={startup}\n")), "{ini}");
        let list = bed.list().await;
        assert_eq!(provider(&list, "ysf")["returns"]["startup"], startup);
    }
}

#[tokio::test]
async fn keep_refuses_what_it_cannot_keep_and_who_may_not_ask() {
    // DMR with a dynamic talkgroup rule, so its slot 2 is switched from here.
    let rule = BM.replace(
        "pass_all_pc = [2]\n",
        "tg_dyn_rewrite = [[2, 1, 4000, 5000, 9, 99]]\n",
    );
    let bed = Bed::new("links-keep-bad", &format!("{EXAMPLE}{rule}")).await;
    let before = std::fs::read_to_string(&bed.t.paths.config).unwrap();
    for (mode, body, says) in [
        ("ysf", json!({ "action": "keep" }), "Choose a reflector"),
        (
            "ysf",
            json!({ "action": "keep", "target": "US-Nowhere" }),
            "isn't in the YSF reflector list",
        ),
        (
            "ysf",
            json!({ "action": "keep", "target": "FCS00299", "preview": true }),
            "isn't in the hotspot's list of FCS rooms",
        ),
        // DMR's dynamic talkgroup has no startup setting.
        (
            "dmr",
            json!({ "action": "keep", "target": "91", "slot": 2 }),
            "DMR has no startup link to change from here",
        ),
        // A live change has nothing to preview, and isn't made.
        (
            "ysf",
            json!({ "action": "link", "target": "US-KCWide", "preview": true }),
            "nothing to preview",
        ),
    ] {
        let (status, answer) = bed.post(mode, body.clone()).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert!(answer["error"].as_str().unwrap().contains(says), "{answer}");
    }
    // Signed out it is refused like any change of the config.
    let post = |cookie: Option<&str>| {
        let mut req =
            Request::post(format!("{PATH}/ysf")).header(header::CONTENT_TYPE, "application/json");
        if let Some(cookie) = cookie {
            req = req.header(header::COOKIE, cookie);
        }
        req.body(Body::from(r#"{"action":"keep","target":"US-KCWide"}"#))
            .unwrap()
    };
    assert_eq!(bed.send(post(None)).await.0, StatusCode::UNAUTHORIZED);
    // Signed in without the CSRF token, too.
    let (status, _) = bed.send(post(Some(&bed.cookie))).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(
        std::fs::read_to_string(&bed.t.paths.config).unwrap(),
        before
    );

    // M17's link is the config's reflector already.
    let m17 = Bed::new("links-keep-m17", SX1255).await;
    let (status, answer) = m17
        .post("m17", json!({ "action": "keep", "target": "M17-M17 C" }))
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(
        answer["error"]
            .as_str()
            .unwrap()
            .starts_with("M17 has no startup link"),
        "{answer}"
    );
}

/// A live change asks before it cuts a call off; keeping changes the config,
/// which waits for the call instead, so it is never asked to confirm.
#[tokio::test]
async fn keep_is_not_asked_to_confirm_while_a_call_is_on_air() {
    let bed = Bed::new("links-keep-busy", EXAMPLE).await;
    bed.feed.apply(
        "mmdvm-host",
        br#"{"YSF":{"timestamp":"t","src_callsign":"N0CALL","source":"rf","action":"start","dg-id":0}}"#,
        "2026-12-20T20:00:00Z",
    );
    wait_for(&bed.feed, |s| {
        s.last_heard.iter().any(|c| c.state == "start")
    })
    .await;
    let keep = json!({ "action": "keep", "target": "US-KCWide", "preview": true });
    let (status, body) = bed.post("ysf", keep).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body.get("confirm_required"), None);
    // The preview names the call the restart would wait for.
    assert_eq!(body["busy"], json!(["YSF"]));
}

#[tokio::test]
async fn dstar_keep_sets_the_startup_reflector_without_the_remote_control() {
    let start = format!("{EXAMPLE}\n[dstar]\nenabled = true\nreconnect = \"30\"\n");
    let bed = Bed::new("links-keep-dstar", &start).await;
    let before = on_disk(&bed);
    assert_eq!(
        provider(&bed.list().await, "dstar")["capabilities"]["actions"],
        json!(["link", "unlink", "keep"])
    );
    // No control password is in place: a link would answer 503.
    let (status, body) = bed
        .post("dstar", json!({ "action": "keep", "target": "xrf757c" }))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["applied"], true);
    let mut want = before.clone();
    want.dstar.startup = Some("XRF757 C".into());
    assert_eq!(on_disk(&bed), want);
    assert_eq!(
        provider(&bed.list().await, "dstar")["returns"],
        json!({
            "startup": "XRF757 C",
            "found": null,
            "quiet": { "minutes": 30, "to": "startup" },
            "fixed": false,
        })
    );
    // The targets a link refuses are refused here too.
    for target in ["", "XRF75", "REF001 C"] {
        let (status, _) = bed
            .post("dstar", json!({ "action": "keep", "target": target }))
            .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{target:?}");
    }
    assert_eq!(on_disk(&bed), want);
}
