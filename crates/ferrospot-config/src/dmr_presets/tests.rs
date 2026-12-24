use super::*;

/// A `user.csv` in `RadioID`'s column layout with invented rows (`XX`
/// callsigns, "Test" names); nothing in it comes from `RadioID`'s file
/// (decision 113).
const USER_CSV: &str = include_str!("../../tests/fixtures/user-synthetic.csv");

fn bundled() -> Vec<Preset> {
    parse(PRESETS_TOML).unwrap()
}

fn preset(id: &str) -> Preset {
    bundled().into_iter().find(|p| p.id == id).unwrap()
}

fn net(name: &str) -> DmrNetwork {
    toml::from_str(&format!(
        "name = \"{name}\"\naddress = \"{name}.example.net\""
    ))
    .unwrap()
}

/// A one-preset file; `extra` lines go into the `[[network]]` table.
fn file(extra: &str) -> String {
    format!(
        "schema = 1\n[[network]]\nid = \"x\"\nname = \"X\"\nshort_name = \"X\"\n\
         description = \"An example.\"\nport = 62031\ndocs_site = \"X\"\n\
         docs_url = \"https://x.example\"\nid_rule = \"suffix\"\nprefix = 8\n\
         checked = \"2026-12-22\"\nsources = [\"https://x.example\"]\n{extra}\n\
         [[network.server]]\nlabel = \"X\"\naddress = \"x.example\"\n"
    )
}

#[test]
fn the_bundled_file_loads_with_its_eight_networks() {
    let ids: Vec<_> = presets().iter().map(|p| p.id.as_str()).collect();
    assert_eq!(
        ids,
        [
            "brandmeister",
            "tgif",
            "hamthings",
            "systemx",
            "amcomm",
            "adn",
            "bctrbo",
            "freedmr"
        ]
    );
    assert_eq!(presets(), bundled().as_slice());
    // Decision 110: DMR+ and DVSPh are left out, VKDMR waits for part 3.
    for gone in ["dmr+", "dvsph", "vkdmr"] {
        assert!(
            !PRESETS_TOML.contains(&format!("id = \"{gone}\"")),
            "{gone}"
        );
    }
    let servers: usize = presets().iter().map(|p| p.server.len()).sum();
    assert_eq!(servers, 143);
}

#[test]
fn a_broken_file_is_refused_with_the_reason() {
    assert!(parse(&file("password = \"user\"")).is_ok());
    let shared = "password = \"shared\"\nshared_password = \"p\"";
    assert!(parse(&file(shared)).is_ok());
    let cases = [
        (
            "password = \"user\"\nshared_password = \"p\"",
            "shared password",
        ),
        ("password = \"shared\"", "shared password"),
        (
            "password = \"user\"\nrecommended = \"y.example\"",
            "recommended address",
        ),
        (
            "password = \"user\"\nrecommend = \"spread\"",
            "number to spread",
        ),
        (
            "password = \"user\"\ndetect_hosts = [\"Y.example\"]",
            "Y.example isn't",
        ),
    ];
    for (extra, why) in cases {
        let err = parse(&file(extra)).unwrap_err();
        assert!(err.contains(why), "{extra}: {err}");
    }
    let help = format!(
        "password = \"user\"\npassword_help = \"{}\"",
        "a".repeat(101)
    );
    assert!(parse(&file(&help)).unwrap_err().contains("password help"));
    for (from, to, why) in [
        ("schema = 1", "schema = 2", "schema 2"),
        ("An example.", "a".repeat(61).as_str(), "description"),
        ("prefix = 8", "prefix = 1", "prefix"),
        ("2026-12-22", "22.12.2026", "date"),
        (
            "https://x.example\"\nid_rule",
            "http://x.example\"\nid_rule",
            "docs link",
        ),
        (
            "[[network.server]]\nlabel = \"X\"\naddress = \"x.example\"\n",
            "server = []\n",
            "no servers",
        ),
    ] {
        let err = parse(&file("password = \"user\"").replacen(from, to, 1)).unwrap_err();
        assert!(err.contains(why), "{to}: {err}");
    }
    assert!(parse("schema = 1\nnetwork = 3").is_err());
}

#[test]
fn no_host_is_in_two_presets() {
    let one = file("password = \"user\"");
    let twice = format!("{one}{}", one.replacen("schema = 1\n", "", 1));
    assert_eq!(parse(&twice).unwrap_err(), "x: the id is used twice");
    let other = one
        .replacen("schema = 1\n", "", 1)
        .replacen("id = \"x\"", "id = \"y\"", 1);
    assert_eq!(
        parse(&format!("{one}{other}")).unwrap_err(),
        "x.example is in both x and y"
    );
    let elsewhere = other.replacen("address = \"x.example\"", "address = \"y.example\"", 1);
    assert!(parse(&format!("{one}{elsewhere}")).is_ok());
    let by_suffix = elsewhere.replacen(
        "prefix = 8",
        "prefix = 8\ndetect_suffix = [\".example\"]",
        1,
    );
    assert_eq!(
        parse(&format!("{one}{by_suffix}")).unwrap_err(),
        "x.example is in both x and y"
    );
}

#[test]
fn a_stored_address_finds_its_preset_and_server() {
    let all = bundled();
    let (p, s) = detect(&all, " 3102.Master.BrandMeister.network. ").unwrap();
    assert_eq!(
        (p.id.as_str(), s.unwrap().label.as_str()),
        ("brandmeister", "United States 3102")
    );
    let (p, s) = detect(&all, "74.91.114.19").unwrap();
    assert_eq!(
        (p.id.as_str(), s.map(|s| s.number)),
        ("brandmeister", Some(Some(3102)))
    );
    let (p, s) = detect(&all, "9999.master.brandmeister.network").unwrap();
    assert_eq!(
        (p.id.as_str(), s),
        ("brandmeister", None),
        "the domain, not in the list"
    );
    assert_eq!(detect(&all, "tgif.network").unwrap().0.id, "tgif");
    assert_eq!(
        detect(&all, "2601.adn.systems").unwrap().1.unwrap().port,
        Some(55580)
    );
    assert!(detect(&all, "bm-master.example.net").is_none());
    assert!(detect(&all, "brandmeister.network").is_none());
}

#[test]
fn a_dmr_id_has_the_country_its_user_csv_lists() {
    let t = countries();
    assert_eq!(t.len(), 7, "310, 319, 234, 262, 213, 222, 530");
    assert_eq!(t.country_of(3_192_577), Some("United States"));
    assert_eq!(t.country_of(3102), Some("United States"), "a server number");
    assert_eq!(t.country_of(319_257_703), Some("United States"));
    assert_eq!(
        t.country_of(234_123),
        Some("United Kingdom"),
        "a repeater ID"
    );
    assert_eq!(t.country_of(1_234_567), None, "no country in the file");
    assert_eq!(t.country_of(4_540_001), None, "mixed: 3 of 5 Hong Kong");
    assert_eq!(t.country_of(5_050_001), None, "only 4 IDs");
    assert_eq!(t.country_of(999), None);
}

#[test]
fn a_prefix_needs_95_percent_and_five_ids_in_one_country() {
    let table = |here: u64, elsewhere: u64| {
        let mut count = CountryCount::default();
        for i in 0..here + elsewhere {
            let country = if i < here { " Italy " } else { "Malta" };
            count.add(&format!("{}", 2_220_000 + i), country);
        }
        count.finish().country_of(2_221_000).map(str::to_owned)
    };
    assert_eq!(table(19, 1).as_deref(), Some("Italy"), "exactly 95 %");
    assert_eq!(table(18, 1), None, "94.7 %");
    assert_eq!(table(5, 0).as_deref(), Some("Italy"));
    assert_eq!(table(4, 0), None);
}

#[test]
fn no_user_csv_means_no_country() {
    assert!(CountryTable::default().is_empty());
    assert!(CountryTable::from_user_csv("").is_empty());
    assert!(
        CountryTable::from_user_csv("RADIO_ID,CALLSIGN\n3100000,XX0AA\n").is_empty(),
        "no COUNTRY column"
    );
    assert!(
        CountryTable::from_user_csv("RADIO_ID,CALLSIGN,COUNTRY\n3100000\n").is_empty(),
        "a short row is skipped"
    );
    assert!(!countries().is_empty());
}

fn countries() -> CountryTable {
    CountryTable::from_user_csv(USER_CSV)
}

fn pick(id: &str, dmr_id: u32) -> Option<String> {
    pick_with(id, dmr_id, &countries())
}

fn pick_with(id: &str, dmr_id: u32, countries: &CountryTable) -> Option<String> {
    let p = preset(id);
    recommended_server(&p, dmr_id, countries).map(|s| s.address.clone())
}

#[test]
fn without_a_table_only_the_named_address_or_the_only_server_is_left() {
    let none = CountryTable::default();
    for id in [0, 2_340_001, 3_100_000] {
        assert_eq!(pick_with("brandmeister", id, &none), None, "{id}");
        assert_eq!(pick_with("adn", id, &none), None, "{id}");
        assert_eq!(
            pick_with("hamthings", id, &none).as_deref(),
            Some("2221.master.hamthings.it"),
            "{id}"
        );
        assert_eq!(
            pick_with("tgif", id, &none).as_deref(),
            Some("tgif.network")
        );
    }
}

#[test]
fn the_recommended_server_follows_the_teams_rule() {
    // One BrandMeister master in the country: it.
    assert_eq!(
        pick("brandmeister", 2_340_001).as_deref(),
        Some("2341.master.brandmeister.network")
    );
    // Several (US 3102, 3103, 3104): the DMR ID modulo 3.
    for (id, master) in [
        (3_100_001, "3104"),
        (3_100_000, "3103"),
        (3_192_576, "3102"),
    ] {
        assert_eq!(
            pick("brandmeister", id),
            Some(format!("{master}.master.brandmeister.network"))
        );
    }
    // Germany has two (2621, 2622): the DMR ID modulo 2.
    assert_eq!(
        pick("brandmeister", 2_620_000).as_deref(),
        Some("2621.master.brandmeister.network")
    );
    assert_eq!(
        pick("brandmeister", 2_620_001).as_deref(),
        Some("2622.master.brandmeister.network")
    );
    // None in the country, or no DMR ID yet: the user chooses.
    assert_eq!(pick("brandmeister", 1_234_567), None);
    assert_eq!(pick("brandmeister", 0), None);
    assert_eq!(pick("brandmeister", 4_540_001), None);
    // Regional labels: one in the country only, never a spread.
    assert_eq!(pick("adn", 2_130_001).as_deref(), Some("2131.adn.systems"));
    assert_eq!(pick("adn", 3_100_000), None);
    assert_eq!(pick("adn", 0), None);
    assert_eq!(pick("amcomm", 3_100_000), None);
    assert_eq!(
        pick("systemx", 5_300_001).as_deref(),
        Some("nzdmr.freestar.network")
    );
    // HamThings: the address its guide names when the country has several or none.
    assert_eq!(
        pick("hamthings", 3_100_000).as_deref(),
        Some("3101.master.hamthings.it")
    );
    assert_eq!(
        pick("hamthings", 2_220_001).as_deref(),
        Some("2221.master.hamthings.it")
    );
    assert_eq!(
        pick("hamthings", 2_340_001).as_deref(),
        Some("2221.master.hamthings.it")
    );
    // No clear country (Hong Kong 454 is mixed in the fixture) or no DMR ID yet:
    // still the address the network names.
    assert_eq!(countries().country_of(4_540_001), None);
    for id in [0, 4_540_001] {
        assert_eq!(
            pick("hamthings", id).as_deref(),
            Some("2221.master.hamthings.it"),
            "DMR ID {id}"
        );
    }
    // A single-server network: that server, ID or not.
    assert_eq!(pick("tgif", 0).as_deref(), Some("tgif.network"));
}

#[test]
fn a_prefix_rule_marks_a_prefixed_network() {
    let mut n = net("TGIF");
    assert!(!is_prefixed(&n));
    n.tg_rewrite = vec![[2, 5_000_001, 2, 1, 999_999]];
    assert!(is_prefixed(&n));
    n.pass_all_pc = vec![2];
    assert!(!is_prefixed(&n), "a pass-all keeps its place");
    n.pass_all_pc = vec![];
    for other in [
        [2, 5_000_001, 1, 1, 999_999],
        [2, 5_000_002, 2, 1, 999_999],
        [2, 9, 2, 9, 1],
    ] {
        n.tg_rewrite = vec![other];
        assert!(!is_prefixed(&n), "{other:?}");
    }
}

#[test]
fn a_prefix_that_meets_an_existing_rule_is_refused_with_the_rule() {
    let mut bm = net("BM");
    bm.pass_all_tg = vec![2];
    bm.tg_dyn_rewrite = vec![crate::model::web_switch_rule(2)];
    bm.type_rewrite = vec![[2, 9990, 2, 9990, 1]];
    let mut tgif = net("TGIF");
    tgif.tg_rewrite = vec![[2, 5_000_001, 2, 1, 999_999]];
    let mut dyn_rule = net("Mine");
    dyn_rule.tg_dyn_rewrite = vec![vec![1, 4_500_000, 4000, 5000, 9, 600_000], vec![2]];
    dyn_rule.pc_rewrite = vec![[2, 8_000_001, 2, 1, 999_999]];
    let nets = [bm, tgif, dyn_rule];
    assert_eq!(
        prefix_conflict(&nets, &[2], 8),
        None,
        "PCRewrite and the web rule don't count"
    );
    assert_eq!(
        prefix_conflict(&nets, &[2], 5).as_deref(),
        Some(
            "TGIF's rule TGRewrite=2,5000001,2,1,999999 already takes talkgroups 5000001–5999999 on slot 2."
        )
    );
    assert_eq!(
        prefix_conflict(&nets, &[2], 4),
        None,
        "slot 1's rule is on another slot"
    );
    assert_eq!(
        prefix_conflict(&nets, &[1, 2], 4).as_deref(),
        Some(
            "Mine's rule TGDynRewrite=1,4500000,4000,5000,9,600000 already takes talkgroups 4500000–5099999 on slot 1."
        )
    );
    assert_eq!(allocate_prefix(&nets, &[1, 2], 5), Ok(6));
    assert_eq!(allocate_prefix(&nets, &[2], 8), Ok(8));
    let mut full = net("Full");
    full.tg_rewrite = vec![[2, 1, 2, 1, 16_777_215]];
    assert_eq!(
        allocate_prefix(&[full], &[2], 5).unwrap_err(),
        "Full's rule TGRewrite=2,1,2,1,16777215 already takes talkgroups 1–16777215 on slot 2."
    );
}

#[test]
fn a_pick_becomes_a_network() {
    let bm = preset("brandmeister");
    let first = preset_network(&bm, &bm.server[28], &[], &[1, 2]).unwrap();
    assert_eq!(
        (first.name.as_str(), first.address.as_str()),
        ("BM", "3103.master.brandmeister.network")
    );
    assert_eq!(
        (first.pass_all_tg.clone(), first.pass_all_pc.clone()),
        (vec![1, 2], vec![1, 2])
    );
    assert_eq!(
        (first.password.clone(), first.id, first.port),
        (None, None, 62031)
    );
    let fdmr = preset("freedmr");
    let italy = fdmr.server.iter().find(|s| s.number == Some(2221)).unwrap();
    let later = preset_network(&fdmr, italy, &[first], &[1, 2]).unwrap();
    assert_eq!(
        later.password.as_deref(),
        Some("PASSWORD"),
        "the server's own shared value"
    );
    assert_eq!(
        later.tg_rewrite,
        [[1, 8_000_001, 1, 1, 999_999], [2, 8_000_001, 2, 1, 999_999]]
    );
    assert!(later.pass_all_tg.is_empty() && is_prefixed(&later));
    let mut full = net("Full");
    full.tg_rewrite = vec![[2, 1, 2, 1, 16_777_215]];
    assert!(preset_network(&fdmr, italy, &[full], &[2]).is_err());
}
