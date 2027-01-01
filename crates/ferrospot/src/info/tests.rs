use std::time::Duration;

use ferrospot_config::model::Mqtt;

use super::*;
use crate::feed::coverage_tests::{FakeBroker, Seen};
use crate::test_ports::free_port;

/// A fresh directory with `rendered/` and a fake `/` below it.
fn sources(tag: &str) -> Sources {
    let root = std::env::temp_dir().join(format!("fsp-info-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(root.join("rendered")).unwrap();
    Sources {
        rendered_dir: root.join("rendered"),
        root: root.join("host"),
    }
}

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

const HOST_INI: &str = "[General]\nCallsign=N0CALL\nId=1234567\nTimeout=180\nDuplex=0\n\n\
[MQTT]\nHost=127.0.0.1\nUsername=fsp-internal\nPassword=internal-pw\n\n\
[Modem]\nProtocol=uart\nRXFrequency=438800000\nTXFrequency=438800000\n\n\
[DMR]\nEnable=1\nColorCode=1\n\n[System Fusion]\nEnable=0\n\n\
[DMR Network]\nEnable=1\nLocalPort=62032\n";

#[test]
fn host_config_carries_only_what_the_display_reads() {
    let src = sources("host");
    write(&src.rendered_dir.join("MMDVM-Host.ini"), HOST_INI);
    let got = config_answer("MMDVM-Host", &src).unwrap();
    assert_eq!(
        got,
        json!({ "MMDVM-Host": {
            "General": { "Callsign": "N0CALL", "Id": "1234567", "Duplex": "0" },
            "Modem": { "RXFrequency": "438800000", "TXFrequency": "438800000" },
            "DMR": { "Enable": "1" },
            "System Fusion": { "Enable": "0" },
            "DMR Network": { "Enable": "1" },
        }})
    );
    assert!(!got.to_string().contains("internal-pw"));
}

#[test]
fn gateway_config_is_the_location_only_and_quotes_are_removed() {
    let src = sources("gw");
    write(
        &src.rendered_dir.join("DMRGateway.ini"),
        "[Info]\nLocation=\"Springfield, IL #2\"\nDescription=x\n\n\
         [DMR Network 1]\nPassword=bm-pw\nOptions=PASS=secret;TS2=91\n",
    );
    let got = config_answer("DMRGateway", &src).unwrap();
    assert_eq!(
        got,
        json!({ "DMRGateway": { "Info": { "Location": "Springfield, IL #2" } } })
    );
    // Not rendered (DMR off), unknown, or nothing of interest: no answer.
    assert_eq!(config_answer("MMDVM-Host", &src), None);
    assert_eq!(config_answer("YSFGateway", &src), None);
    write(
        &src.rendered_dir.join("MMDVM-Host.ini"),
        "[Log]\nMQTTLevel=1\n",
    );
    assert_eq!(config_answer("MMDVM-Host", &src), None);
}

#[test]
fn cpu_reads_what_exists() {
    let src = sources("cpu");
    assert_eq!(cpu(&src), json!({ "CPU": {} }));
    write(
        &src.root.join("sys/class/thermal/thermal_zone0/temp"),
        "48312\n",
    );
    write(
        &src.root
            .join("sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq"),
        "1000000\n",
    );
    write(
        &src.root.join("proc/loadavg"),
        "0.25 0.30 0.35 1/150 4242\n",
    );
    assert_eq!(
        cpu(&src),
        json!({ "CPU": { "temperature": 48.312, "frequency": 1000.0, "load": 0.25 } })
    );
    // cpuinfo_cur_freq wins where it is readable; a 0 or junk is left out.
    write(
        &src.root
            .join("sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_cur_freq"),
        "600000\n",
    );
    write(
        &src.root.join("sys/class/thermal/thermal_zone0/temp"),
        "0\n",
    );
    write(&src.root.join("proc/loadavg"), "junk\n");
    assert_eq!(cpu(&src), json!({ "CPU": { "frequency": 600.0 } }));
    write(&src.root.join("proc/loadavg"), "");
    assert_eq!(read_number(&src.root.join("proc/loadavg")), None);
}

#[test]
fn addresses_name_the_default_route() {
    let route = "Iface\tDestination\tGateway\tFlags\n\
                 podman0\t0058A8C0\t00000000\t0001\n\
                 wlan0\t00000000\t010A0A0A\t0003\n";
    assert_eq!(default_interface(route), Some("wlan0"));
    assert_eq!(default_interface("Iface\tDestination\n"), None);
    assert_eq!(default_interface(""), None);

    let list = [
        Iface {
            name: "eth0".into(),
            ipv4: Some("192.168.1.20".parse().unwrap()),
            ipv6: None,
        },
        Iface {
            name: "wlan0".into(),
            ipv4: Some("10.10.100.132".parse().unwrap()),
            ipv6: Some("2001:db8::5".parse().unwrap()),
        },
    ];
    assert_eq!(
        addresses(Some("wlan0"), &list),
        json!({ "Addresses": [{ "name": "wlan0", "ipv4": "10.10.100.132", "ipv6": "2001:db8::5" }] })
    );
    // No default route, or one through an interface that isn't shown.
    let first = json!({ "Addresses": [{ "name": "eth0", "ipv4": "192.168.1.20" }] });
    assert_eq!(addresses(None, &list), first);
    assert_eq!(addresses(Some("podman0"), &list), first);
    assert_eq!(addresses(Some("wlan0"), &[]), json!({ "Addresses": [] }));
}

#[test]
fn answers_each_command_like_mmdvm_info() {
    let src = sources("answer");
    write(&src.rendered_dir.join("MMDVM-Host.ini"), HOST_INI);
    let addr = answer(b"Addresses", &src);
    assert_eq!(addr.len(), 2);
    assert!(addr[0]["Addresses"].is_array());
    assert!(addr[1]["CPU"].is_object());
    assert!(answer(b"Config MMDVM-Host\n", &src)[0]["MMDVM-Host"].is_object());
    assert_eq!(answer(b"Config DMRGateway", &src), Vec::<Value>::new());
    assert_eq!(answer(b"Programs", &src), Vec::<Value>::new());
    assert_eq!(answer(b"\xff\xfe", &src), Vec::<Value>::new());
    // The real host: whatever it has, the shape holds.
    let real = host_addresses(&Sources::new(src.rendered_dir.clone()));
    assert!(real["Addresses"].as_array().unwrap().len() <= 1);
}

#[tokio::test]
async fn run_answers_requests_on_the_broker() {
    let src = sources("run");
    write(&src.rendered_dir.join("MMDVM-Host.ini"), HOST_INI);
    let mut broker = FakeBroker::start().await;
    let target = BrokerTarget::from_config(&Mqtt::Embedded, broker.port, Some("pw".into()));
    let (tx, rx) = watch::channel(Some(target));
    let task = tokio::spawn(run(rx, src));

    broker
        .expect(|s| *s == Seen::Subscribe("mmdvm-info/command".into()))
        .await;
    broker.publish("mmdvm-info/command", b"Config MMDVM-Host");
    let Seen::Publish(topic, payload) = broker.expect(|s| matches!(s, Seen::Publish(..))).await
    else {
        unreachable!()
    };
    assert_eq!(topic, "mmdvm-info/json");
    let body: Value = serde_json::from_slice(&payload).unwrap();
    assert_eq!(body["MMDVM-Host"]["General"]["Callsign"], "N0CALL");

    // Other topics are not answered; `Addresses` brings the CPU along.
    broker.publish("mmdvm-host/json", b"Addresses");
    broker.publish("mmdvm-info/command", b"Addresses");
    let Seen::Publish(_, first) = broker.expect(|s| matches!(s, Seen::Publish(..))).await else {
        unreachable!()
    };
    assert!(String::from_utf8_lossy(&first).starts_with("{\"Addresses\":"));
    let Seen::Publish(_, second) = broker.expect(|s| matches!(s, Seen::Publish(..))).await else {
        unreachable!()
    };
    assert!(String::from_utf8_lossy(&second).starts_with("{\"CPU\":"));

    // Dropping the sender while connected ends it.
    drop(tx);
    tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn run_without_a_broker_waits_and_ends_with_the_sender() {
    let (tx, rx) = watch::channel(None);
    let task = tokio::spawn(run(rx, sources("none")));
    tokio::time::sleep(Duration::from_millis(50)).await;
    drop(tx);
    tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn run_retries_an_unreachable_broker_until_the_target_changes() {
    let target = |port| BrokerTarget::from_config(&Mqtt::Embedded, port, None);
    // No broker yet; then one that refuses connections.
    let (tx, rx) = watch::channel(None);
    let task = tokio::spawn(run(rx, sources("retry")));
    tokio::time::sleep(Duration::from_millis(50)).await;
    tx.send(Some(target(free_port()))).unwrap();
    // Past the first 1 s backoff, so a second error is logged quietly.
    tokio::time::sleep(Duration::from_millis(1300)).await;
    tx.send(Some(target(free_port()))).unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    drop(tx);
    tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .unwrap()
        .unwrap();
}
