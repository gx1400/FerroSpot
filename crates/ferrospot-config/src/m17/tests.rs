use super::*;
use crate::model::{M17, Mqtt};
use crate::render::{Runtime, render_all};

const EXAMPLE: &str = include_str!("../../../../examples/sx1255.toml");
const MMDVM_EXAMPLE: &str = include_str!("../../../../examples/ferrospot.toml");

fn rt() -> Runtime {
    let mut rt = Runtime::new("test-internal-password");
    rt.m17_mqtt_password = "test-m17-password".into();
    rt
}

fn example() -> Config {
    crate::load_toml(EXAMPLE).expect("the SX1255 example is valid")
}

fn radio(config: &mut Config) -> &mut Sx1255 {
    match &mut config.modem {
        Modem::Sx1255(radio) => radio,
        _ => unreachable!("the example is an SX1255 config"),
    }
}

fn paths(config: &Config) -> Vec<String> {
    crate::validate(config)
        .into_iter()
        .map(|e| e.path)
        .collect()
}

#[test]
fn example_renders_expected_ini() {
    let ini = m17_gateway_ini(&example(), &rt()).unwrap().unwrap();
    let golden = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/golden/m17-gateway.ini");
    // Regenerate with `UPDATE_GOLDEN=1 cargo test`, then review the diff.
    if std::env::var_os("UPDATE_GOLDEN").is_some() {
        std::fs::write(golden, &ini).unwrap();
    }
    assert_eq!(ini, std::fs::read_to_string(golden).unwrap());
}

#[test]
fn the_example_is_receive_only_until_tx_is_tested() {
    // Transmitting on the shield is untested (#278) and FerroSpot can't turn
    // m17-gateway's transmitter off (#279), so the example a user copies
    // links nothing and announces nothing (#502).
    let config = example();
    assert_eq!((config.m17.reflector, config.m17.module), (None, None));
    assert!(!config.m17.announce_links);
    assert!(!config.station.duplex);
}

#[test]
fn a_linked_reflector_renders_its_name_module_and_announcements() {
    let mut config = example();
    config.m17.reflector = Some("M17-M17".into());
    config.m17.module = Some("C".into());
    config.m17.announce_links = true;
    let ini = m17_gateway_ini(&config, &rt()).unwrap().unwrap();
    assert!(
        ini.contains("[Reflector]\nName=M17-M17\nModule=C\nAnnounceLinks=true\n"),
        "{ini}"
    );
}

#[test]
fn sx1255_renders_m17_gateway_and_no_mmdvm_host() {
    let files = render_all(&example(), &rt()).unwrap();
    let names: Vec<_> = files.iter().map(|f| f.name).collect();
    assert_eq!(names, [M17_GATEWAY_INI]);
    assert!(enabled(&example()));
}

#[test]
fn defaults_are_upstreams_and_optional_keys_render() {
    let mut config = crate::load_toml(
        "[station]\ncallsign = \"N0CALL\"\ndmr_id = 1234567\n\
         [modem]\nkind = \"sx1255\"\n\
         [rf]\nrx_frequency_hz = 433475000\ntx_frequency_hz = 433475000\n\
         [m17]\nenabled = true\n",
    )
    .expect("an SX1255 config with every radio key left out is valid");
    assert_eq!(*radio(&mut config), Sx1255::default());
    assert_eq!(config.m17.module, None);
    let ini = m17_gateway_ini(&config, &rt()).unwrap().unwrap();
    assert!(ini.contains("[Reflector]\nName=\nModule=\nAnnounceLinks=true\n"));
    assert!(ini.contains("LNAGain=24\nPGAGain=0\nDACGain=-3\nMixerGain=-11.5\n"));
    assert!(!ini.contains("ALSA"));
    radio(&mut config).alsa_capture_device = Some("hw:SX1255,0".into());
    radio(&mut config).alsa_playback_device = Some("hw:SX1255,1".into());
    config.m17.callsign = Some("N0CALL H".into());
    let ini = m17_gateway_ini(&config, &rt()).unwrap().unwrap();
    assert!(ini.contains("ALSACaptureDevice=hw:SX1255,0\nALSAPlaybackDevice=hw:SX1255,1\n"));
    assert!(ini.contains("[General]\nCallsign=N0CALL H\n"));
}

#[test]
fn nothing_renders_without_m17_or_the_radio() {
    let mut config = example();
    config.m17.enabled = false;
    assert_eq!(m17_gateway_ini(&config, &rt()).unwrap(), None);
    assert!(!enabled(&config));
    let mmdvm = crate::load_toml(MMDVM_EXAMPLE).unwrap();
    assert_eq!(m17_gateway_ini(&mmdvm, &rt()).unwrap(), None);
    let names: Vec<_> = render_all(&mmdvm, &rt())
        .unwrap()
        .iter()
        .map(|f| f.name)
        .collect();
    assert!(names.contains(&"MMDVM-Host.ini"));
    assert!(!names.contains(&M17_GATEWAY_INI));
}

#[test]
fn external_broker_uses_its_login_and_prefix() {
    let mut config = example();
    config.mqtt = Mqtt::External {
        host: "broker.example".into(),
        port: 1884,
        username: Some("user".into()),
        password: Some("pass".into()),
        topic_prefix: Some("hs1".into()),
        tls: false,
        tls_port: None,
        ca_file: None,
    };
    let ini = m17_gateway_ini(&config, &rt()).unwrap().unwrap();
    assert!(ini.contains(
        "[MQTT]\nEnable=true\nHost=broker.example\nPort=1884\nAuth=true\nUsername=user\n\
         Password=pass\nKeepalive=60\nName=hs1/m17-gateway\nLogLevel=INFO\n"
    ));
    if let Mqtt::External { username, .. } = &mut config.mqtt {
        *username = None;
    }
    let ini = m17_gateway_ini(&config, &rt()).unwrap().unwrap();
    assert!(ini.contains("Port=1884\nAuth=false\nKeepalive=60\n"));
}

#[test]
fn sx1255_runs_m17_only_in_its_range() {
    let mut config = example();
    config.dmr.enabled = true;
    config.ysf.enabled = true;
    config.rf.rx_frequency_hz = 399_999_999;
    config.rf.tx_frequency_hz = 510_000_001;
    config.rf.region = None;
    let errors = crate::validate(&config);
    let got: Vec<_> = errors.iter().map(|e| e.path.as_str()).collect();
    for path in [
        "dmr.enabled",
        "ysf.enabled",
        "rf.rx_frequency_hz",
        "rf.tx_frequency_hz",
    ] {
        assert!(got.contains(&path), "{path} in {got:?}");
    }
    let dmr = errors.iter().find(|e| e.path == "dmr.enabled").unwrap();
    assert!(dmr.message.contains("M17 only"));
}

#[test]
fn m17_needs_the_sx1255_and_a_mode() {
    let mut mmdvm = crate::load_toml(MMDVM_EXAMPLE).unwrap();
    mmdvm.m17.enabled = true;
    assert!(paths(&mmdvm).contains(&"m17.enabled".to_owned()));
    let mut config = example();
    config.m17 = M17::default();
    assert!(paths(&config).contains(&String::new()), "no mode enabled");
}

#[test]
fn m17_fields_are_checked() {
    let mut config = example();
    config.m17.reflector = Some("m17 m17".into());
    config.m17.module = Some("cc".into());
    config.m17.callsign = Some("N0CALL-H-1".into());
    let got = paths(&config);
    for path in ["m17.reflector", "m17.module", "m17.callsign"] {
        assert!(got.contains(&path.to_owned()), "{path} in {got:?}");
    }
    config.m17.reflector = Some("M17-M17".into());
    config.m17.module = None;
    assert!(paths(&config).contains(&"m17.module".to_owned()));
    config.m17.module = Some("C".into());
    config.m17.callsign = Some("EA/N1ADJ".into());
    assert_eq!(paths(&config), Vec::<String>::new());
    for bad in [
        "N0", "-N0CALL", "N0CALL ", "n0call", "NOCALL", "123456", "N0 CA.LL",
    ] {
        assert!(!is_m17_callsign(bad), "{bad}");
    }
    for good in ["N1ADJ G", "N1ADJ-1", "N1ADJ.P", "N0CALL"] {
        assert!(is_m17_callsign(good), "{good}");
    }
}

#[test]
fn radio_fields_are_checked() {
    let mut config = example();
    {
        let r = radio(&mut config);
        r.spi_device = "/dev/../spidev".into();
        r.gpio_chip = "gpio/chip0".into();
        r.reset_gpio = 64;
        r.alsa_capture_device = Some("hw:1 0".into());
        r.alsa_playback_device = Some(String::new());
        r.lna_gain_db = 30;
        r.pga_gain_db = 31;
        r.dac_gain_db = -4;
        r.mixer_gain_db = -12.0;
        r.frequency_correction_hz = 40_000;
    }
    let got = paths(&config);
    for path in [
        "modem.spi_device",
        "modem.gpio_chip",
        "modem.reset_gpio",
        "modem.alsa_capture_device",
        "modem.alsa_playback_device",
        "modem.lna_gain_db",
        "modem.pga_gain_db",
        "modem.dac_gain_db",
        "modem.mixer_gain_db",
        "modem.frequency_correction_hz",
    ] {
        assert!(got.contains(&path.to_owned()), "{path} in {got:?}");
    }
    radio(&mut config).pga_gain_db = 32;
    radio(&mut config).gpio_chip = String::new();
    let got = paths(&config);
    assert!(got.contains(&"modem.pga_gain_db".to_owned()));
    assert!(got.contains(&"modem.gpio_chip".to_owned()));
    for (mixer, ok) in [
        (-37.5, true),
        (-7.5, true),
        (-11.5, true),
        (-36.5, false),
        (-5.5, false),
        (f64::NAN, false),
    ] {
        assert_eq!(is_mixer_step(mixer), ok, "{mixer}");
    }
}

#[test]
fn nextion_on_the_modem_port_is_refused() {
    let text = format!("{EXAMPLE}\n[display]\ntype = \"nextion\"\n");
    match crate::load_toml(&text) {
        Err(crate::LoadError::Invalid(errors)) => {
            assert!(
                errors.iter().any(|e| e.path == "display.port"),
                "{errors:?}"
            );
        }
        other => panic!("a Nextion on the modem port must be refused: {other:?}"),
    }
    let text = format!("{EXAMPLE}\n[display]\ntype = \"nextion\"\nport = \"/dev/ttyUSB0\"\n");
    assert!(crate::load_toml(&text).is_ok());
}

#[test]
fn region_warning_covers_the_sx1255() {
    let mut config = example();
    config.rf.region = None;
    let warnings: Vec<_> = crate::warnings(&config)
        .into_iter()
        .map(|w| w.path)
        .collect();
    assert!(warnings.contains(&"rf.region".to_owned()));
}

#[test]
fn host_file_parses_as_m17_gateway_reads_it() {
    let text = "# M17Hosts.txt\nM17-M17 107.191.121.105 17000\n\
                M17-XOR\t138.199.236.169 17000 extra words\n\
                M17-M17 10.0.0.1 17000\nBAD-PORT 10.0.0.2 70000\nZERO 10.0.0.2 0\n\
                SHORT 10.0.0.3\nlower 10.0.0.4 17000\nM17-IP6 2001:db8::1 17000 # comment\n\n";
    let hosts = parse_hosts(text);
    let names: Vec<_> = hosts.iter().map(|r| r.name.as_str()).collect();
    assert_eq!(names, ["M17-M17", "M17-XOR", "M17-IP6"]);
    assert_eq!(hosts[0].address, "107.191.121.105");
    assert_eq!(hosts[1].port, 17000);
}

#[test]
fn with_link_sets_or_clears_only_the_link() {
    let linked = with_link(EXAMPLE, Some(("M17-XOR", "A"))).unwrap();
    let config = crate::load_toml(&linked).unwrap();
    assert_eq!(config.m17.reflector.as_deref(), Some("M17-XOR"));
    assert_eq!(config.m17.module.as_deref(), Some("A"));
    let mut expected = example();
    expected.m17.reflector = Some("M17-XOR".into());
    expected.m17.module = Some("A".into());
    assert_eq!(config, expected);
    let unlinked = crate::load_toml(&with_link(&linked, None).unwrap()).unwrap();
    assert_eq!((unlinked.m17.reflector, unlinked.m17.module), (None, None));
    // No [m17] table yet: one is made.
    let made = with_link("[station]\ncallsign = \"N0CALL\"\n", Some(("M17-M17", "C"))).unwrap();
    assert!(made.contains("[m17]"), "{made}");
    assert_eq!(with_link("not = [toml", None), None);
    assert_eq!(with_link("m17 = 1\n", None), None);
}
