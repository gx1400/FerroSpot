//! Renderers from [`Config`] to the INI files the G4KLX programs read.
//!
//! Key names follow the sample INI files at the pinned upstream commits
//! (`upstream/MMDVMHost`, `upstream/DMRGateway`, `upstream/YSFClients`,
//! `upstream/MMDVM-Display`).
//! Logging goes to MQTT only: the current programs have no file logging.

use crate::ini::{Ini, IniError};
use crate::model::{BeaconMode, Config, Display, DmrNetwork, Modem, Mqtt};

/// `DStarGateway`'s voice files in the image (`container/build-g4klx.sh`).
pub const DSTAR_DATA_DIR: &str = "/usr/local/share/dstargateway.d/";

/// Where `DStarGateway` keeps its state in memory: its `Links.log` and the
/// D-Star host files FerroSpot writes for it (`hosts/`).
pub const DEFAULT_DSTAR_STATE_DIR: &str = "/run/ferrospot/dstargateway";

/// Host files of your own for `DStarGateway` (`DExtra_Hosts.txt`,
/// `DCS_Hosts.txt`, `XLX_Hosts.txt`, `DPlus_Hosts.txt`, one `NAME address`
/// per line), read after FerroSpot's and winning over them.
pub const DSTAR_CUSTOM_HOSTS_DIR: &str = "/config/dstar-hosts/";

/// `DStarGateway`'s remote-control port, on loopback only (decision 79).
pub const DSTAR_REMOTE_PORT: u16 = 4242;

/// Username of the internal service account on the embedded broker. The
/// default ACL lets only this account publish (which includes the
/// `command` and `display-in` control topics); see the mosquitto service.
pub const INTERNAL_MQTT_USER: &str = "fsp-internal";

/// Username MMDVM-Display logs in with on the embedded broker. Its ACL lets
/// it read the topics it shows and publish only its own status and its
/// requests to `mmdvm-info/command`; it can't control the hotspot.
pub const DISPLAY_MQTT_USER: &str = "fsp-display";

/// Username m17-gateway logs in with on the embedded broker (decision 51).
/// Its ACL lets it publish only under `m17-gateway/`; it can't control the
/// hotspot.
pub const M17_MQTT_USER: &str = "fsp-m17";

/// MQTT name `ferrospot` answers MMDVM-Display's info requests under
/// (`<name>/command`, replies on `<name>/json`), as MMDVM-Info would.
pub const INFO_MQTT_NAME: &str = "mmdvm-info";

/// Seconds MMDVM-Host stays in a mode after an RF call ends
/// (`[General] RFModeHang`); the CW ID timer waits at least this long after
/// a call (decision 92).
pub const RF_MODE_HANG_S: u32 = 10;

/// Seconds MMDVM-Host stays in a mode after a network call ends
/// (`[General] NetModeHang`).
pub const NET_MODE_HANG_S: u32 = 3;

/// Where the container keeps the downloaded host files.
pub const DEFAULT_HOSTFILES_DIR: &str = "/data/hostfiles";

/// Where the container keeps the rendered files, in memory (decision 16).
pub const DEFAULT_RENDERED_DIR: &str = "/run/ferrospot/rendered";

/// `YSFGateway`'s FCS room list in the image, from the pinned `YSFClients`
/// submodule (`container/build-g4klx.sh`, #142). It isn't a downloaded host
/// file: it changes with `YSFClients`, so it comes with the gateway that reads it.
pub const FCS_ROOMS_FILE: &str = "/usr/local/share/ysfgateway/FCSRooms.txt";

/// Container-side facts the renderers need that aren't user config.
#[derive(Clone, PartialEq, Eq)]
pub struct Runtime {
    /// Directory holding downloaded host files (`DMRIds.dat` and so on).
    pub hostfiles_dir: String,
    /// Directory the rendered files are written to, for a rendered file
    /// that names another one (your own M17 reflectors, #740).
    pub rendered_dir: String,
    /// Port of the embedded broker (`FSP_MQTT_PORT`). Services always reach
    /// it over loopback, whatever `FSP_MQTT_BIND` is.
    pub embedded_mqtt_port: u16,
    /// Password of [`INTERNAL_MQTT_USER`], generated on first start.
    pub internal_mqtt_password: String,
    /// Password of [`DISPLAY_MQTT_USER`], generated on first start. Only
    /// read when a display is configured on the embedded broker.
    pub display_mqtt_password: String,
    /// Password of `DStarGateway`'s remote control (decision 79), generated
    /// on first start. Only read while D-Star is on.
    pub dstar_remote_password: String,
    /// [`DEFAULT_DSTAR_STATE_DIR`] unless a test moves it.
    pub dstar_state_dir: String,
    /// Password of [`M17_MQTT_USER`], generated on first start. Only read
    /// when M17 runs on the embedded broker.
    pub m17_mqtt_password: String,
}

impl std::fmt::Debug for Runtime {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Runtime")
            .field("hostfiles_dir", &self.hostfiles_dir)
            .field("rendered_dir", &self.rendered_dir)
            .field("embedded_mqtt_port", &self.embedded_mqtt_port)
            .field("internal_mqtt_password", &"<redacted>")
            .field("display_mqtt_password", &"<redacted>")
            .field("dstar_remote_password", &"<redacted>")
            .field("dstar_state_dir", &self.dstar_state_dir)
            .field("m17_mqtt_password", &"<redacted>")
            .finish()
    }
}

impl Runtime {
    /// Runtime with the standard container paths and embedded broker port.
    #[must_use]
    pub fn new(internal_mqtt_password: impl Into<String>) -> Self {
        Self {
            hostfiles_dir: DEFAULT_HOSTFILES_DIR.into(),
            rendered_dir: DEFAULT_RENDERED_DIR.into(),
            embedded_mqtt_port: 1883,
            internal_mqtt_password: internal_mqtt_password.into(),
            display_mqtt_password: String::new(),
            dstar_remote_password: String::new(),
            dstar_state_dir: DEFAULT_DSTAR_STATE_DIR.into(),
            m17_mqtt_password: String::new(),
        }
    }
}

// Local UDP ports between MMDVM-Host and the gateways (upstream defaults).
const DMR_HOST_PORT: u16 = 62032;
const DMR_GATEWAY_PORT: u16 = 62031;
const YSF_HOST_PORT: u16 = 3200;
const YSF_GATEWAY_PORT: u16 = 4200;
const DSTAR_HOST_PORT: u16 = 20011;
const DSTAR_GATEWAY_PORT: u16 = 20010;

// `[Log]` levels (upstream numbering: 1 Debug, 2 Message, 3 Info, 4 Warning,
// 5 Error, 6 Fatal; 0 turns the output off). A line goes to `<name>/log`
// when its level is at least `MQTTLevel`, and to stdout (the s6 log) when it
// is at least `DisplayLevel`.
/// Stdout stays off for every program: status and logs go over MQTT.
const DISPLAY_LEVEL: u8 = 0;
/// MMDVM-Host and YSFGateway log no secret at any level (with `Debug=0`),
/// so their `log` topic keeps everything.
const MQTT_LEVEL: u8 = 1;
/// DMRGateway logs each network's whole `Options` string, which can carry a
/// `PASS=`/`KEY=` passphrase, at Info (3). Publish Warning and up only, so
/// the passphrase never reaches the broker (NFR-4, decision 26, #137).
const DMR_GATEWAY_MQTT_LEVEL: u8 = 4;

fn flag(b: bool) -> u8 {
    u8::from(b)
}

/// Write the `[MQTT]` section for one service. MMDVM-Host calls the host
/// key `Host`; the gateways call it `Address`.
fn mqtt_section(ini: &mut Ini, host_key: &str, service: &str, config: &Config, rt: &Runtime) {
    let account = (INTERNAL_MQTT_USER, rt.internal_mqtt_password.as_str());
    mqtt_section_as(ini, host_key, service, config, rt, account);
}

/// [`mqtt_section`] with the embedded broker account `(user, password)`.
fn mqtt_section_as(
    ini: &mut Ini,
    host_key: &str,
    service: &str,
    config: &Config,
    rt: &Runtime,
    (user, password): (&str, &str),
) {
    ini.section("MQTT");
    match &config.mqtt {
        Mqtt::Embedded => {
            ini.set(host_key, "127.0.0.1")
                .set("Port", rt.embedded_mqtt_port)
                .set("Auth", 1)
                .set("Username", user)
                .set("Password", password)
                .set("Keepalive", 60)
                .set("Name", service);
        }
        Mqtt::External {
            host,
            port,
            username,
            password,
            topic_prefix,
            ..
        } => {
            ini.set(host_key, host).set("Port", port);
            match (username, password) {
                (Some(user), Some(pass)) => {
                    ini.set("Auth", 1)
                        .set("Username", user)
                        .set("Password", pass);
                }
                _ => {
                    ini.set("Auth", 0);
                }
            }
            ini.set("Keepalive", 60)
                .set("Name", mqtt_name(topic_prefix.as_deref(), service));
        }
    }
}

/// m17-gateway's `[MQTT]` section: its own keys (`Enable`, `Host`, booleans
/// as `true`/`false`, `LogLevel`) and, on the embedded broker, its own
/// account ([`M17_MQTT_USER`]).
pub(crate) fn m17_mqtt_section(ini: &mut Ini, config: &Config, rt: &Runtime) {
    ini.section("MQTT").set("Enable", true);
    match &config.mqtt {
        Mqtt::Embedded => {
            ini.set("Host", "127.0.0.1")
                .set("Port", rt.embedded_mqtt_port)
                .set("Auth", true)
                .set("Username", M17_MQTT_USER)
                .set("Password", &rt.m17_mqtt_password);
        }
        Mqtt::External {
            host,
            port,
            username,
            password,
            ..
        } => {
            ini.set("Host", host).set("Port", port);
            match (username, password) {
                (Some(user), Some(pass)) => {
                    ini.set("Auth", true)
                        .set("Username", user)
                        .set("Password", pass);
                }
                _ => {
                    ini.set("Auth", false);
                }
            }
        }
    }
    ini.set("Keepalive", 60)
        .set("Name", mqtt_name_of(config, "m17-gateway"))
        .set("LogLevel", "INFO");
}

/// A service's MQTT name: its topics are `<name>/<topic>`.
fn mqtt_name(topic_prefix: Option<&str>, service: &str) -> String {
    match topic_prefix {
        Some(prefix) => format!("{prefix}/{service}"),
        None => service.to_owned(),
    }
}

/// The MQTT name of `service` for this config's broker.
fn mqtt_name_of(config: &Config, service: &str) -> String {
    match &config.mqtt {
        Mqtt::Embedded => service.to_owned(),
        Mqtt::External { topic_prefix, .. } => mqtt_name(topic_prefix.as_deref(), service),
    }
}

/// Whether this config runs MMDVM-Display.
#[must_use]
pub fn display_enabled(config: &Config) -> bool {
    !matches!(config.display, Display::None)
}

/// Whether the embedded broker should run for this config.
#[must_use]
pub fn embedded_broker_enabled(config: &Config) -> bool {
    matches!(config.mqtt, Mqtt::Embedded)
}

/// One rendered INI file: its file name in the rendered directory, and its
/// contents.
#[derive(Clone, PartialEq, Eq)]
pub struct RenderedFile {
    pub name: &'static str,
    pub contents: String,
}

impl std::fmt::Debug for RenderedFile {
    // Contents hold passwords; never print them.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RenderedFile")
            .field("name", &self.name)
            .field("bytes", &self.contents.len())
            .finish()
    }
}

/// Render every INI file this config needs. A gateway's file is only
/// produced when its mode is enabled; without the file, its service idles
/// (`run-when-configured`). The config must already be validated.
pub fn render_all(config: &Config, rt: &Runtime) -> Result<Vec<RenderedFile>, IniError> {
    let mut files = Vec::new();
    // m17-gateway drives the SX1255 itself; MMDVM-Host has no modem there,
    // so it gets no file and idles.
    if !matches!(config.modem, Modem::Sx1255(_)) {
        files.push(RenderedFile {
            name: "MMDVM-Host.ini",
            contents: mmdvm_host_ini(config, rt)?,
        });
    }
    if let Some(contents) = crate::m17::m17_gateway_ini(config, rt)? {
        files.push(RenderedFile {
            name: crate::m17::M17_GATEWAY_INI,
            contents,
        });
    }
    if let Some(contents) = crate::own_hosts::m17_own_hosts_file(config) {
        files.push(RenderedFile {
            name: crate::own_hosts::M17_OWN_HOSTS_FILE,
            contents,
        });
    }
    if config.dmr.enabled {
        files.push(RenderedFile {
            name: "DMRGateway.ini",
            contents: dmr_gateway_ini(config, rt)?,
        });
    }
    if config.ysf.enabled {
        files.push(RenderedFile {
            name: "YSFGateway.ini",
            contents: ysf_gateway_ini(config, rt)?,
        });
    }
    if config.dstar.enabled {
        files.push(RenderedFile {
            name: "DStarGateway.cfg",
            contents: dstar_gateway_cfg(config, rt)?,
        });
    }
    if let Some(contents) = mmdvm_display_ini(config, rt)? {
        files.push(RenderedFile {
            name: "MMDVM-Display.ini",
            contents,
        });
    }
    Ok(files)
}

/// Render `MMDVM-Display.ini`, or `None` with `[display] type = "none"`.
/// The config must already be validated.
pub fn mmdvm_display_ini(config: &Config, rt: &Runtime) -> Result<Option<String>, IniError> {
    let mut ini = Ini::new();
    match &config.display {
        Display::None => return Ok(None),
        Display::Oled {
            oled_type,
            brightness,
            invert,
            rotate,
            scroll,
            logo_screensaver,
        } => {
            display_common(&mut ini, "OLED", false, config, rt);
            ini.section("OLED")
                .set("Type", oled_type)
                .set("Brightness", brightness)
                .set("Invert", flag(*invert))
                .set("Scroll", flag(*scroll))
                .set("Rotate", flag(*rotate))
                .set("Cast", 0)
                .set("LogoScreensaver", flag(*logo_screensaver));
        }
        Display::Nextion {
            port,
            speed,
            screen_layout,
            brightness,
            idle_brightness,
            clock,
            utc,
            fahrenheit,
            sleep_when_idle,
        } => {
            display_common(&mut ini, "Nextion", *fahrenheit, config, rt);
            // `Port=modem`: MMDVM-Display publishes the screen's bytes on
            // `<host>/display-in`, which MMDVM-Host writes to the modem
            // unchanged (MMDVM_SERIAL_DATA) for its Nextion header; the
            // screen's replies come back on `<host>/display-out`.
            let section = ini.section("Nextion");
            section
                .set("Port", port)
                .set("Speed", speed)
                .set("Brightness", brightness)
                .set("DisplayClock", flag(*clock))
                .set("UTC", flag(*utc))
                .set("ScreenLayout", screen_layout)
                .set("IdleBrightness", idle_brightness);
            // Layout 3 names callers and talkgroups from these files, read
            // again when they change; a missing file only leaves the
            // fields empty. `DMRIds.dat` is MMDVM-Host's own lookup file.
            if *screen_layout == 3 {
                section
                    .set(
                        "GroupsFile",
                        format!("{}/{NEXTION_GROUPS_FILE}", rt.hostfiles_dir),
                    )
                    .set("DMRIdFile", format!("{}/DMRIds.dat", rt.hostfiles_dir))
                    .set("SleepWhenIdle", sleep_when_idle);
            }
        }
    }
    ini.render().map(Some)
}

/// Talkgroup names for Nextion screen layout 3, in the host-files dir:
/// `BrandMeister`'s JSON (`{"91": "Worldwide", ...}`) or a `91 Worldwide` line
/// each, as MMDVM-Display reads them.
pub const NEXTION_GROUPS_FILE: &str = "groups.txt";

/// `[General]`, `[Log]` and `[MQTT]` of `MMDVM-Display.ini`, the same for
/// every display type.
fn display_common(ini: &mut Ini, kind: &str, fahrenheit: bool, config: &Config, rt: &Runtime) {
    ini.section("General")
        .set("Display", kind)
        .set("TemperatureInF", flag(fahrenheit))
        .set("Daemon", 0);
    // Message (2) and up: Debug would echo every message it receives back
    // to `mmdvm-display/log`.
    ini.section("Log")
        .set("MQTTLevel", 2)
        .set("DisplayLevel", DISPLAY_LEVEL);
    let account = (DISPLAY_MQTT_USER, rt.display_mqtt_password.as_str());
    mqtt_section_as(ini, "Host", "mmdvm-display", config, rt, account);
    ini.set("HostMQTTName", mqtt_name_of(config, "mmdvm-host"))
        .set("InfoMQTTName", mqtt_name_of(config, INFO_MQTT_NAME))
        .set("HostConfName", "MMDVM-Host");
}

/// The `[Info]` position values, with a fixed number of decimals so the
/// output is stable.
fn coord(v: f64) -> String {
    format!("{v:.6}")
}

/// Join a rewrite rule's numbers the way `DMRGateway`'s parser expects.
fn rule(values: &[u32]) -> String {
    values
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join(",")
}

fn dmr_network_section(ini: &mut Ini, n: usize, net: &DmrNetwork, config: &Config) {
    ini.section(&format!("DMR Network {n}"))
        .set("Enabled", flag(net.enabled))
        .set("Name", &net.name)
        .set("Id", net.login_id(config.station.dmr_id))
        .set("Address", &net.address)
        .set("Port", net.port);
    if let Some(password) = &net.password {
        ini.set("Password", password);
    }
    if let Some(options) = &net.options {
        ini.set("Options", options);
    }
    for r in &net.tg_rewrite {
        ini.set("TGRewrite", rule(r));
    }
    for r in &net.pc_rewrite {
        ini.set("PCRewrite", rule(r));
    }
    for r in &net.type_rewrite {
        ini.set("TypeRewrite", rule(r));
    }
    for r in &net.src_rewrite {
        ini.set("SrcRewrite", rule(r));
    }
    for r in &net.tg_dyn_rewrite {
        ini.set("TGDynRewrite", rule(r));
    }
    for r in &net.id_rewrite {
        ini.set("IdRewrite", rule(r));
    }
    for slot in &net.pass_all_tg {
        ini.set("PassAllTG", slot);
    }
    for slot in &net.pass_all_pc {
        ini.set("PassAllPC", slot);
    }
    ini.set("Location", flag(net.location)).set("Debug", 0);
}

/// Render `DMRGateway.ini`. The config must already be validated.
///
/// Network passwords live here (not in `MMDVM-Host.ini`). Voice
/// announcements are off: the image doesn't ship `DMRGateway`'s audio files.
pub fn dmr_gateway_ini(config: &Config, rt: &Runtime) -> Result<String, IniError> {
    let st = &config.station;
    let mut ini = Ini::new();

    ini.section("General")
        .set("Id", st.dmr_id)
        .set("Timeout", 10)
        .set("RptAddress", "127.0.0.1")
        .set("RptPort", DMR_HOST_PORT)
        .set("LocalAddress", "127.0.0.1")
        .set("LocalPort", DMR_GATEWAY_PORT)
        .set("RuleTrace", 0)
        .set("Daemon", 0)
        .set("TrunkingEnabled", 0)
        .set("Debug", 0);

    ini.section("Log")
        .set("DisplayLevel", DISPLAY_LEVEL)
        .set("MQTTLevel", DMR_GATEWAY_MQTT_LEVEL);

    ini.section("Voice").set("Enabled", 0);

    ini.section("Info")
        .set("Callsign", &st.callsign)
        .set("TXFrequency", config.rf.tx_frequency_hz)
        .set("RXFrequency", config.rf.rx_frequency_hz)
        .set("Power", 1)
        .set("ColorCode", config.dmr.color_code)
        .set("Duplex", flag(st.duplex))
        .set("Latitude", coord(st.latitude))
        .set("Longitude", coord(st.longitude))
        .set("Height", st.height_m)
        .set("Location", &st.location)
        .set("Description", &st.description)
        .set("URL", &st.url);

    ini.section("XLX Network").set("Enabled", 0);

    // Prefixed networks first (#636, decision 111): their dial-prefix rules
    // are then tried before a pass-all network's, such as a *Radio and web*
    // rule over 1 to 9999999. Otherwise the config's order.
    let (prefixed, rest): (Vec<_>, Vec<_>) = config
        .dmr
        .networks
        .iter()
        .partition(|n| crate::dmr_presets::is_prefixed(n));
    for (i, net) in prefixed.into_iter().chain(rest).enumerate() {
        dmr_network_section(&mut ini, i + 1, net, config);
    }

    ini.section("GPSD").set("Enable", 0);
    ini.section("APRS").set("Enable", 0);
    mqtt_section(&mut ini, "Address", "dmr-gateway", config, rt);
    ini.section("Dynamic TG Control").set("Enable", 1);
    ini.section("Remote Commands").set("Enable", 0);

    ini.render()
}

/// Render `YSFGateway.ini`. The config must already be validated.
/// Reflector lists come from the host-file directory.
pub fn ysf_gateway_ini(config: &Config, rt: &Runtime) -> Result<String, IniError> {
    let st = &config.station;
    let ysf = &config.ysf;
    let mut ini = Ini::new();

    ini.section("General")
        .set("Callsign", &st.callsign)
        .set("Suffix", &ysf.suffix)
        .set("Id", st.dmr_id)
        .set("RptAddress", "127.0.0.1")
        .set("RptPort", YSF_HOST_PORT)
        .set("LocalAddress", "127.0.0.1")
        .set("LocalPort", YSF_GATEWAY_PORT)
        .set("WiresXCommandPassthrough", flag(ysf.wires_x_passthrough))
        .set("Debug", 0)
        .set("Daemon", 0);

    ini.section("Info")
        .set("RXFrequency", config.rf.rx_frequency_hz)
        .set("TXFrequency", config.rf.tx_frequency_hz)
        .set("Power", 1)
        .set("Latitude", coord(st.latitude))
        .set("Longitude", coord(st.longitude))
        .set("Height", st.height_m)
        .set("Name", &st.location)
        .set("Description", &st.description);

    ini.section("Log")
        .set("DisplayLevel", DISPLAY_LEVEL)
        .set("MQTTLevel", MQTT_LEVEL);

    ini.section("APRS").set("Enable", 0);
    mqtt_section(&mut ini, "Address", "ysf-gateway", config, rt);

    ini.section("Network");
    if let Some(startup) = &ysf.startup {
        ini.set("Startup", startup);
    }
    if let Some(options) = &ysf.options {
        ini.set("Options", options);
    }
    ini.set("InactivityTimeout", ysf.inactivity_timeout_min)
        .set("Reconnect", 0)
        .set("Revert", flag(ysf.revert))
        .set("Debug", 0);

    ini.section("YSF Network")
        .set("Enable", 1)
        .set("Port", 42000)
        .set("Hosts", format!("{}/YSFHosts.json", rt.hostfiles_dir))
        .set("ReloadTime", 60);

    ini.section("FCS Network")
        .set("Enable", 1)
        .set("Rooms", FCS_ROOMS_FILE)
        .set("Port", 42001);

    ini.section("GPSD").set("Enable", 0);
    // Remote commands (`ysf-gateway/command`: `LinkYSF`, `LinkFCS`, `UnLink`)
    // are how link control changes the reflector (#241). Only on the embedded
    // broker, like MMDVM-Host's (decision 11).
    ini.section("Remote Commands")
        .set("Enable", flag(matches!(config.mqtt, Mqtt::Embedded)));

    ini.render()
}

/// Text `DStarGateway` shows to other stations: its config reader cuts a
/// value at `#` and keeps only these characters (`CUtils::clean`), so the
/// renderer does the same and the file says what the gateway sends.
fn dstar_text(s: &str, max: usize) -> String {
    const ALLOWED: &str = " .,&*()-+=@/?:;";
    let kept: String = s
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || ALLOWED.contains(*c))
        .take(max)
        .collect();
    kept.trim().to_owned()
}

/// Render `DStarGateway.cfg` (decision 79). The config must already be
/// validated.
///
/// The gateway talks to MMDVM-Host as one homebrew repeater on loopback.
/// Every built-in host-file download is off (`hostfileUrl` empty): FerroSpot
/// writes the lists into `<state>/hosts/`, and the user's own files in
/// [`DSTAR_CUSTOM_HOSTS_DIR`] win over them. The remote control, which the
/// link provider uses, listens on loopback only (the image's build binds it
/// there) with a password generated on first start. ircDDB, `DPlus` and the
/// gateway's APRS are off unless the config turns the first two on.
pub fn dstar_gateway_cfg(config: &Config, rt: &Runtime) -> Result<String, IniError> {
    let st = &config.station;
    let dstar = &config.dstar;
    let mut ini = Ini::new();
    // MHz with 6 decimals, in integers (exact for every frequency).
    let mhz = |hz: u64| format!("{}.{:06}", hz / 1_000_000, hz % 1_000_000);
    // Offset of the radios' transmit frequency from the hotspot's.
    let (rx, tx) = (config.rf.rx_frequency_hz, config.rf.tx_frequency_hz);
    let offset = if rx >= tx {
        mhz(rx - tx)
    } else {
        format!("-{}", mhz(tx - rx))
    };
    let description1 = dstar_text(&st.location, 20);
    let description2 = dstar_text(&st.description, 20);
    let url = dstar_text(&st.url, 64);

    ini.section("Gateway")
        .set("type", "hotspot")
        .set("callsign", &st.callsign)
        .set("address", "")
        .set("hbAddress", "127.0.0.1")
        .set("hbPort", DSTAR_GATEWAY_PORT)
        .set("latitude", coord(st.latitude))
        .set("longitude", coord(st.longitude))
        .set("description1", &description1)
        .set("description2", &description2)
        .set("url", &url)
        .set("language", dstar.language.as_str());

    ini.section("ircddb_1")
        .set("enabled", dstar.ircddb.enabled)
        .set("hostname", &dstar.ircddb.server)
        .set("username", &st.callsign)
        .set("password", "");

    ini.section("Repeater_1")
        .set("enabled", true)
        .set("band", &dstar.module)
        .set("callsign", &st.callsign)
        .set("address", "127.0.0.1")
        .set("port", DSTAR_HOST_PORT)
        .set("type", "hb")
        .set("reflector", dstar.startup.as_deref().unwrap_or(""))
        .set("reflectorAtStartup", dstar.startup.is_some())
        .set("reflectorReconnect", dstar.reconnect.as_str())
        .set("frequency", mhz(config.rf.tx_frequency_hz))
        .set("offset", &offset)
        .set("rangeKm", 1)
        .set("latitude", coord(st.latitude))
        .set("longitude", coord(st.longitude))
        .set("agl", st.height_m)
        .set("description1", &description1)
        .set("description2", &description2)
        .set("url", &url);

    ini.section("APRS").set("enabled", false);

    // Lines go to stdout (the container log); no log file.
    ini.section("Log")
        .set("path", &rt.dstar_state_dir)
        .set("fileRoot", "dstargateway")
        .set("fileRotate", false)
        .set("fileLevel", "none")
        .set("displayLevel", "info")
        .set("repeatThreshold", 2)
        .set("logIRCDDBTraffic", false);

    ini.section("Paths").set("data", DSTAR_DATA_DIR);

    ini.section("HostsFiles")
        .set(
            "downloadedHostsFiles",
            format!("{}/hosts/", rt.dstar_state_dir),
        )
        .set("downloadTimer", 24)
        .set("customHostsfiles", DSTAR_CUSTOM_HOSTS_DIR);

    for (section, enabled) in [("DExtra", true), ("DPlus", dstar.dplus)] {
        ini.section(section)
            .set("enabled", enabled)
            .set("maxDongles", 1)
            .set("hostfileUrl", "");
    }
    ini.set("login", &st.callsign);
    ini.section("DCS")
        .set("enabled", true)
        .set("hostfileUrl", "");
    ini.section("XLX")
        .set("enabled", true)
        .set("hostfileUrl", "");
    ini.section("DRats").set("enabled", false);

    ini.section("Remote")
        .set("enabled", true)
        .set("port", DSTAR_REMOTE_PORT)
        .set("password", &rt.dstar_remote_password);

    ini.section("AccessControl")
        .set("whiteList", "")
        .set("blackList", "")
        .set("restrictList", "");

    ini.section("Daemon").set("daemon", false);

    ini.render()
}

/// The beacon keys of MMDVM-Host's `[DMR]` section. MMDVM-Host reads them
/// in file order: `Beacons=1` selects network mode, and a `BeaconInterval`
/// after it switches to timed mode, so network mode must leave the interval
/// out. Without DMR, beacons stay off whatever the setting says.
fn dmr_beacons(ini: &mut Ini, config: &Config) {
    let beacons = &config.dmr.beacons;
    let mode = if config.dmr.enabled {
        beacons.mode
    } else {
        BeaconMode::Off
    };
    match mode {
        BeaconMode::Off => {
            ini.set("Beacons", 0);
        }
        BeaconMode::Network => {
            ini.set("Beacons", 1)
                .set("BeaconDuration", beacons.duration_s);
        }
        BeaconMode::Timed => {
            ini.set("Beacons", 1)
                .set("BeaconInterval", beacons.interval_s)
                .set("BeaconDuration", beacons.duration_s);
        }
    }
}

/// MMDVM-Host's `[D-Star]` section (decision 79), written with D-Star off too.
fn dstar_host_section(ini: &mut Ini, config: &Config) {
    let dstar = &config.dstar;
    ini.section("D-Star")
        .set("Enable", flag(dstar.enabled))
        .set("Module", &dstar.module)
        .set("SelfOnly", 0)
        .set("AckReply", flag(dstar.ack_reply))
        .set("AckTime", 750)
        .set("AckMessage", 0)
        .set("ErrorReply", 1)
        .set("RemoteGateway", 0);
}

/// MMDVM-Host's `[D-Star Network]`: `DStarGateway` on loopback.
fn dstar_network_section(ini: &mut Ini, config: &Config) {
    ini.section("D-Star Network")
        .set("Enable", flag(config.dstar.enabled))
        .set("LocalAddress", "127.0.0.1")
        .set("LocalPort", DSTAR_HOST_PORT)
        .set("GatewayAddress", "127.0.0.1")
        .set("GatewayPort", DSTAR_GATEWAY_PORT)
        .set("Debug", 0);
}

/// Render `MMDVM-Host.ini`. The config must already be validated.
pub fn mmdvm_host_ini(config: &Config, rt: &Runtime) -> Result<String, IniError> {
    let mut ini = Ini::new();

    ini.section("General")
        .set("Callsign", &config.station.callsign)
        .set("Id", config.station.dmr_id)
        .set("Timeout", 180)
        .set("Duplex", flag(config.station.duplex))
        .set("RFModeHang", RF_MODE_HANG_S)
        .set("NetModeHang", NET_MODE_HANG_S)
        .set("Daemon", 0);

    ini.section("Log")
        .set("MQTTLevel", MQTT_LEVEL)
        .set("DisplayLevel", DISPLAY_LEVEL);

    // Always written, so the file says whether the station identifies.
    let cw_id = &config.station.cw_id;
    ini.section("CW Id")
        .set("Enable", flag(cw_id.enabled))
        .set("Time", cw_id.interval_min)
        .set(
            "Callsign",
            cw_id
                .callsign
                .as_deref()
                .unwrap_or(&config.station.callsign),
        );

    mqtt_section(&mut ini, "Host", "mmdvm-host", config, rt);
    // Remote commands (`<name>/command`, replies on `<name>/response`) let the
    // dashboard re-request the modem info after it reconnects (decision 11).
    // Only on the embedded broker, whose ACL lets just the internal account
    // publish; on an external broker anyone with publish rights could control
    // the hotspot.
    ini.section("Remote Control")
        .set("Enable", flag(matches!(config.mqtt, Mqtt::Embedded)));

    ini.section("DMR Id Lookup")
        .set("File", format!("{}/DMRIds.dat", rt.hostfiles_dir))
        .set("Time", 24);

    ini.section("Modem");
    // The calibration offsets MMDVM-Host adds to each frequency (#438); a
    // null modem has none.
    let (rx_offset, tx_offset) = match &config.modem {
        Modem::Serial {
            port,
            speed,
            rx_offset_hz,
            tx_offset_hz,
        } => {
            ini.set("Protocol", "uart")
                .set("UARTPort", port)
                .set("UARTSpeed", speed);
            (*rx_offset_hz, *tx_offset_hz)
        }
        // No MMDVM modem on an SX1255 radio: `render_all` leaves this file
        // out there, so MMDVM-Host doesn't run.
        Modem::Null | Modem::Sx1255(_) => {
            ini.set("Protocol", "null");
            (0, 0)
        }
    };
    ini.set("RXFrequency", config.rf.rx_frequency_hz)
        .set("TXFrequency", config.rf.tx_frequency_hz)
        .set("TXInvert", 1)
        .set("RXInvert", 0)
        .set("PTTInvert", 0)
        .set("TXDelay", 100)
        .set("RXOffset", rx_offset)
        .set("TXOffset", tx_offset)
        .set("DMRDelay", 0)
        .set("RXLevel", 50)
        .set("TXLevel", 50)
        .set("RFLevel", 100)
        .set("Trace", 0)
        .set("Debug", 0);

    ini.section("DMR").set("Enable", flag(config.dmr.enabled));
    dmr_beacons(&mut ini, config);
    ini.set("ColorCode", config.dmr.color_code)
        .set("SelfOnly", 0)
        .set("CallHang", 3)
        .set("TXHang", 4);

    dstar_host_section(&mut ini, config);

    ini.section("System Fusion")
        .set("Enable", flag(config.ysf.enabled))
        .set("LowDeviation", 0)
        .set("SelfOnly", 0)
        .set("TXHang", 4)
        .set("RemoteGateway", 0);

    dstar_network_section(&mut ini, config);

    ini.section("DMR Network")
        .set("Enable", flag(config.dmr.enabled))
        .set("LocalAddress", "127.0.0.1")
        .set("LocalPort", DMR_HOST_PORT)
        .set("GatewayAddress", "127.0.0.1")
        .set("GatewayPort", DMR_GATEWAY_PORT)
        .set("Jitter", 360)
        .set("Slot1", 1)
        .set("Slot2", 1)
        .set("Debug", 0);

    ini.section("System Fusion Network")
        .set("Enable", flag(config.ysf.enabled))
        .set("LocalAddress", "127.0.0.1")
        .set("LocalPort", YSF_HOST_PORT)
        .set("GatewayAddress", "127.0.0.1")
        .set("GatewayPort", YSF_GATEWAY_PORT)
        .set("Debug", 0);

    ini.render()
}

#[cfg(test)]
mod tests {
    use super::*;

    const EXAMPLE: &str = include_str!("../../../examples/ferrospot.toml");

    fn rt() -> Runtime {
        Runtime::new("test-internal-password")
    }

    #[test]
    fn example_config_renders_expected_ini() {
        let config = crate::load_toml(EXAMPLE).expect("example config is valid");
        let ini = mmdvm_host_ini(&config, &rt()).unwrap();
        let golden = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/golden/MMDVM-Host.ini");
        // Regenerate with `UPDATE_GOLDEN=1 cargo test`, then review the diff.
        if std::env::var_os("UPDATE_GOLDEN").is_some() {
            std::fs::write(golden, &ini).unwrap();
        }
        let expected = std::fs::read_to_string(golden).unwrap();
        assert_eq!(ini, expected);
    }

    /// The calibration offsets (#438) go into `[Modem]` as signed hertz, and
    /// change nothing else in the file.
    #[test]
    fn serial_modem_offsets_render_into_the_modem_section() {
        let text = EXAMPLE.replace(
            "speed = 115200\n",
            "speed = 115200\nrx_offset_hz = -150\ntx_offset_hz = 275\n",
        );
        let config = crate::load_toml(&text).expect("example config with offsets is valid");
        let ini = mmdvm_host_ini(&config, &rt()).expect("renders");
        let path = format!(
            "{}/tests/golden/MMDVM-Host-offsets.ini",
            env!("CARGO_MANIFEST_DIR")
        );
        // Regenerate with `UPDATE_GOLDEN=1 cargo test`, then review the diff.
        if std::env::var_os("UPDATE_GOLDEN").is_some() {
            std::fs::write(&path, &ini).expect("writes the golden file"); // coverage: ignore runs only with UPDATE_GOLDEN=1
        }
        assert_eq!(
            ini,
            std::fs::read_to_string(&path).expect("golden file exists")
        );
        let plain = mmdvm_host_ini(
            &crate::load_toml(EXAMPLE).expect("example config is valid"),
            &rt(),
        )
        .expect("renders");
        assert_eq!(
            ini,
            plain.replace("RXOffset=0\nTXOffset=0\n", "RXOffset=-150\nTXOffset=275\n"),
            "only the two offset lines differ"
        );
    }

    #[test]
    fn null_modem_renders_null_protocol() {
        let mut config = crate::load_toml(EXAMPLE).unwrap();
        config.modem = Modem::Null;
        let ini = mmdvm_host_ini(&config, &rt()).unwrap();
        assert!(ini.contains("[Modem]\nProtocol=null\nRXFrequency="));
        assert!(!ini.contains("UARTPort"));
        // No modem, nothing to calibrate.
        assert!(ini.contains("RXOffset=0\nTXOffset=0\n"));
    }

    #[test]
    fn embedded_broker_uses_internal_account() {
        let config = crate::load_toml(EXAMPLE).unwrap();
        assert!(embedded_broker_enabled(&config));
        let ini = mmdvm_host_ini(&config, &rt()).unwrap();
        assert!(ini.contains(
            "[MQTT]\nHost=127.0.0.1\nPort=1883\nAuth=1\nUsername=fsp-internal\n\
             Password=test-internal-password\nKeepalive=60\nName=mmdvm-host\n"
        ));
    }

    #[test]
    fn external_broker_with_prefix_and_credentials() {
        let mut config = crate::load_toml(EXAMPLE).unwrap();
        config.mqtt = Mqtt::External {
            host: "broker.lan".into(),
            port: 1884,
            username: Some("hotspot".into()),
            password: Some("s3cret".into()),
            topic_prefix: Some("ferrospot/N0CALL".into()),
            // Only FerroSpot's own client uses these: the INI keeps `port`.
            tls: true,
            tls_port: Some(8884),
            ca_file: Some("/config/broker-ca.pem".into()),
        };
        assert!(!embedded_broker_enabled(&config));
        let ini = mmdvm_host_ini(&config, &rt()).unwrap();
        assert!(ini.contains(
            "[MQTT]\nHost=broker.lan\nPort=1884\nAuth=1\nUsername=hotspot\n\
             Password=s3cret\nKeepalive=60\nName=ferrospot/N0CALL/mmdvm-host\n"
        ));
        assert!(!ini.contains("test-internal-password"));
        // Remote commands stay off: on an external broker anyone allowed to
        // publish could control the hotspot (decision 11).
        assert!(ini.contains("[Remote Control]\nEnable=0\n"));
        // So do YSFGateway's, which link control uses (#241).
        let ysf = ysf_gateway_ini(&config, &rt()).unwrap();
        assert!(ysf.contains("[Remote Commands]\nEnable=0\n"));
        config.mqtt = Mqtt::Embedded;
        let ysf = ysf_gateway_ini(&config, &rt()).unwrap();
        assert!(ysf.contains("[Remote Commands]\nEnable=1\n"));
    }

    #[test]
    fn external_broker_without_credentials() {
        let mut config = crate::load_toml(EXAMPLE).unwrap();
        config.mqtt = Mqtt::External {
            host: "10.0.0.5".into(),
            port: 1883,
            username: None,
            password: None,
            topic_prefix: None,
            tls: false,
            tls_port: None,
            ca_file: None,
        };
        let ini = mmdvm_host_ini(&config, &rt()).unwrap();
        assert!(
            ini.contains(
                "[MQTT]\nHost=10.0.0.5\nPort=1883\nAuth=0\nKeepalive=60\nName=mmdvm-host\n"
            )
        );
    }

    const FULL: &str = include_str!("../tests/fixtures/full.toml");

    fn golden(name: &str, actual: &str) {
        let path = format!("{}/tests/golden/{name}", env!("CARGO_MANIFEST_DIR"));
        // Regenerate with `UPDATE_GOLDEN=1 cargo test`, then review the diff.
        if std::env::var_os("UPDATE_GOLDEN").is_some() {
            std::fs::write(&path, actual).unwrap();
        }
        assert_eq!(actual, std::fs::read_to_string(&path).unwrap(), "{name}");
    }

    #[test]
    fn full_config_renders_expected_gateway_inis() {
        let config = crate::load_toml(FULL).expect("full fixture is valid");
        golden("DMRGateway.ini", &dmr_gateway_ini(&config, &rt()).unwrap());
        golden("YSFGateway.ini", &ysf_gateway_ini(&config, &rt()).unwrap());
        let mut rt = rt();
        rt.display_mqtt_password = "test-display-password".into();
        golden(
            "MMDVM-Display.ini",
            &mmdvm_display_ini(&config, &rt).unwrap().unwrap(),
        );
    }

    /// A single-network config renders byte for byte as before #636: the
    /// golden file was written by `main` at `bc3684b4`, before prefixed
    /// networks were rendered first.
    #[test]
    fn a_single_network_renders_as_before() {
        let fixture = include_str!("../tests/fixtures/single-network.toml");
        let config = crate::load_toml(fixture).expect("single-network fixture is valid");
        golden(
            "DMRGateway-single.ini",
            &dmr_gateway_ini(&config, &rt()).unwrap(),
        );
    }

    /// Each preset renders the same `DMRGateway.ini` as the same network
    /// entered by hand (#636): `BrandMeister` first, then every other preset
    /// on its recommended or first server, each taking the next free prefix.
    /// The golden file shows the prefixed networks written first.
    #[test]
    fn presets_render_as_the_networks_entered_by_hand() {
        use crate::dmr_presets::{CountryTable, preset_network, presets, recommended_server};
        let by_hand = include_str!("../tests/fixtures/presets-by-hand.toml");
        let want = crate::load_toml(by_hand).expect("hand-entered fixture is valid");
        // The invented `user.csv` (decision 113), not RadioID's data.
        let countries =
            CountryTable::from_user_csv(include_str!("../tests/fixtures/user-synthetic.csv"));
        let mut config = want.clone();
        config.dmr.networks.clear();
        for p in presets() {
            let server = recommended_server(p, 3_100_000, &countries).unwrap_or(&p.server[0]);
            let mut net = preset_network(p, server, &config.dmr.networks, &[2]).unwrap();
            net.password
                .get_or_insert_with(|| format!("fixture-{}", p.id));
            config.dmr.networks.push(net);
        }
        assert_eq!(crate::validate(&config), Vec::new());
        let ini = dmr_gateway_ini(&config, &rt()).unwrap();
        assert_eq!(ini, dmr_gateway_ini(&want, &rt()).unwrap());
        golden("DMRGateway-presets.ini", &ini);
    }

    /// A prefixed network goes ahead of a *Radio and web* network; the
    /// others keep the config's order.
    #[test]
    fn prefixed_networks_are_written_first() {
        let mut config = crate::load_toml(FULL).unwrap();
        let tgif = config.dmr.networks.remove(1);
        config.dmr.networks[0].tg_dyn_rewrite = vec![crate::model::web_switch_rule(2)];
        let mut other = config.dmr.networks[0].clone();
        other.name = "Other".into();
        config.dmr.networks.extend([other, tgif]);
        let ini = dmr_gateway_ini(&config, &rt()).unwrap();
        let names: Vec<_> = (1..=3)
            .map(|i| ini_value(&ini, &format!("DMR Network {i}"), "Name").unwrap())
            .collect();
        assert_eq!(names, ["TGIF", "BM", "Other"]);
    }

    /// `text` with its first `from` replaced by `to`, asserting it was there.
    fn swap(text: &str, from: &str, to: &str) -> String {
        assert!(text.contains(from), "{from}");
        text.replacen(from, to, 1)
    }

    /// Every INI `text` renders, joined, to compare whole renders.
    fn all_inis(text: &str) -> String {
        let config = crate::load_toml(text).expect("valid");
        render_all(&config, &rt())
            .unwrap()
            .into_iter()
            .map(|f| format!("## {}\n{}", f.name, f.contents))
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[test]
    fn a_suffix_renders_the_login_a_stored_id_renders_today() {
        // The golden file was rendered from `id = 123456701`: the same
        // network written as a suffix renders it byte for byte (#622).
        let essid = swap(FULL, "id = 123456701", "essid = 1");
        let config = crate::load_toml(&essid).expect("valid");
        golden("DMRGateway.ini", &dmr_gateway_ini(&config, &rt()).unwrap());
        assert_eq!(all_inis(&essid), all_inis(FULL));
    }

    #[test]
    fn the_pi5_login_is_unchanged_whichever_way_it_is_written() {
        // The pi5's shape: station 3192577, BrandMeister login 319257703.
        // A config on disk keeps its `id`; one written with the suffix
        // renders the same files, so nothing on air changes.
        let station = swap(FULL, "dmr_id = 1234567", "dmr_id = 3192577");
        let stored = swap(
            &station,
            "address = \"bm-master.example.net\"\n",
            "address = \"bm-master.example.net\"\nid = 319257703\n",
        );
        let suffix = swap(&stored, "id = 319257703\n", "essid = 3\n");
        let ini = all_inis(&stored);
        // BM is the second network: the fixture's prefixed TGIF is written
        // first (decision 111).
        assert!(
            ini.contains("[DMR Network 2]\nEnabled=1\nName=BM\nId=319257703\n"),
            "{ini}"
        );
        assert!(
            ini.contains("[General]\nCallsign=N0CALL\nId=3192577\n"),
            "{ini}"
        );
        assert_eq!(ini, all_inis(&suffix));
    }

    #[test]
    fn a_new_station_id_moves_every_derived_login_and_no_stored_one() {
        let text = swap(
            &swap(FULL, "id = 123456701", "essid = 1"),
            "address = \"bm-master.example.net\"\n",
            "address = \"bm-master.example.net\"\nessid = 3\n",
        );
        let mut config = crate::load_toml(&text).expect("valid");
        config.dmr.networks.push(DmrNetwork {
            name: "Other".into(),
            id: Some(765_432_101),
            essid: None,
            ..config.dmr.networks[1].clone()
        });
        config.station.dmr_id = 7_654_321;
        assert_eq!(crate::validate(&config), []);
        let ini = dmr_gateway_ini(&config, &rt()).unwrap();
        let ids: Vec<&str> = ini.lines().filter(|l| l.starts_with("Id=")).collect();
        // The station, then the prefixed TGIF and Other (a TGIF copy, so
        // prefixed too) written first (decision 111), then BM.
        assert_eq!(
            ids,
            ["Id=7654321", "Id=765432101", "Id=765432101", "Id=765432103"]
        );
    }

    /// Option B of #236 (decision 110): FerroSpot's own client is the only
    /// path to APRS-IS, so the G4KLX gateways' `[APRS]` stays off, with
    /// `[aprs]` on too, and no gateway gets an APRS host or passcode.
    #[test]
    fn gateways_keep_their_aprs_output_off() {
        let mut config = crate::load_toml(FULL).expect("full fixture is valid");
        config.aprs.enabled = true;
        let section = |ini: &str| -> Vec<String> {
            ini.lines()
                .skip_while(|l| *l != "[APRS]")
                .skip(1)
                .take_while(|l| !l.starts_with('['))
                .filter(|l| !l.is_empty())
                .map(str::to_owned)
                .collect()
        };
        let dmr = dmr_gateway_ini(&config, &rt()).unwrap();
        let ysf = ysf_gateway_ini(&config, &rt()).unwrap();
        let dstar = dstar_gateway_cfg(&config, &rt()).unwrap();
        assert_eq!(section(&dmr), ["Enable=0"]);
        assert_eq!(section(&ysf), ["Enable=0"]);
        assert_eq!(section(&dstar), ["enabled=false"]);
        for ini in [&dmr, &ysf, &dstar] {
            assert!(!ini.contains("aprs2.net"), "{ini}");
        }
    }

    #[test]
    fn dstar_renders_expected_cfg_and_host_sections() {
        let mut config = crate::load_toml(FULL).unwrap();
        config.station.duplex = true;
        config.rf.rx_frequency_hz = 433_650_000;
        config.rf.tx_frequency_hz = 438_650_000;
        config.dstar = toml::from_str(
            "enabled = true\nstartup = \"XRF757 C\"\nreconnect = \"30\"\nlanguage = \"english_us\"",
        )
        .unwrap();
        assert_eq!(crate::validate(&config), Vec::new());
        let mut rt = rt();
        rt.dstar_remote_password = "test-dstar-password".into();
        golden(
            "DStarGateway.cfg",
            &dstar_gateway_cfg(&config, &rt).unwrap(),
        );
        let host = mmdvm_host_ini(&config, &rt).unwrap();
        assert!(host.contains("[D-Star]\nEnable=1\nModule=B\nSelfOnly=0\nAckReply=1\n"));
        assert!(host.contains(
            "[D-Star Network]\nEnable=1\nLocalAddress=127.0.0.1\nLocalPort=20011\n\
             GatewayAddress=127.0.0.1\nGatewayPort=20010\nDebug=0\n"
        ));
        let names: Vec<_> = render_all(&config, &rt)
            .unwrap()
            .into_iter()
            .map(|f| f.name)
            .collect();
        assert!(names.contains(&"DStarGateway.cfg"), "{names:?}");
        assert!(!format!("{rt:?}").contains("test-dstar-password"));

        // DPlus and ircDDB only when asked for; no startup reflector.
        config.dstar = toml::from_str(
            "enabled = true\ndplus = true\nack_reply = false\nircddb = { enabled = true }",
        )
        .unwrap();
        config.rf.rx_frequency_hz = 438_650_000;
        let cfg = dstar_gateway_cfg(&config, &rt).unwrap();
        assert!(cfg.contains("frequency=438.650000\noffset=0.000000\n"));
        assert!(cfg.contains("[ircddb_1]\nenabled=true\nhostname=ircv4.openquad.net\n"));
        assert!(cfg.contains("[DPlus]\nenabled=true\nmaxDongles=1\nhostfileUrl=\nlogin=N0CALL\n"));
        assert!(cfg.contains("reflector=\nreflectorAtStartup=false\nreflectorReconnect=never\n"));
        assert!(
            mmdvm_host_ini(&config, &rt)
                .unwrap()
                .contains("AckReply=0\n")
        );
    }

    #[test]
    fn dstar_off_renders_no_gateway_file_and_disabled_sections() {
        let config = crate::load_toml(FULL).unwrap();
        let names: Vec<_> = render_all(&config, &rt())
            .unwrap()
            .into_iter()
            .map(|f| f.name)
            .collect();
        assert!(!names.contains(&"DStarGateway.cfg"), "{names:?}");
        let host = mmdvm_host_ini(&config, &rt()).unwrap();
        assert!(host.contains("[D-Star]\nEnable=0\n"));
        assert!(host.contains("[D-Star Network]\nEnable=0\n"));
    }

    #[test]
    fn dstar_text_keeps_what_the_gateway_keeps() {
        assert_eq!(dstar_text(" Room #1 <b>ok</b> ", 64), "Room 1 bok/b");
        assert_eq!(dstar_text("Springfield, IL", 6), "Spring");
        assert_eq!(dstar_text("caf\u{e9}", 20), "caf");
    }

    #[test]
    fn dstar_enums_write_the_gateway_words() {
        use crate::model::{DstarLanguage as L, DstarReconnect as R};
        let words: Vec<_> = [
            R::Never,
            R::Fixed,
            R::Min5,
            R::Min10,
            R::Min15,
            R::Min20,
            R::Min25,
            R::Min30,
            R::Min60,
            R::Min90,
            R::Min120,
            R::Min180,
        ]
        .map(|r| {
            // The config file's word is the gateway's.
            assert_eq!(toml::Value::try_from(r).unwrap().as_str(), Some(r.as_str()));
            r.as_str()
        })
        .into();
        assert_eq!(words.len(), 12);
        for l in [
            L::EnglishUk,
            L::EnglishUs,
            L::Deutsch,
            L::Dansk,
            L::Francais,
            L::Francais2,
            L::Italiano,
            L::Polski,
            L::Espanol,
            L::Svenska,
            L::NederlandsNl,
            L::NederlandsBe,
            L::Norsk,
            L::Portugues,
        ] {
            assert_eq!(toml::Value::try_from(l).unwrap().as_str(), Some(l.as_str()));
        }
    }

    #[test]
    fn nextion_renders_expected_ini() {
        let mut config = crate::load_toml(FULL).unwrap();
        config.display = toml::from_str(
            "type = \"nextion\"\nport = \"/dev/ttyUSB0\"\nspeed = 115200\n\
             brightness = 80\nidle_brightness = 5\nclock = false\nutc = true\n\
             fahrenheit = true\nsleep_when_idle = 600",
        )
        .unwrap();
        assert_eq!(crate::validate(&config), Vec::new());
        let mut rt = rt();
        rt.display_mqtt_password = "test-display-password".into();
        golden(
            "MMDVM-Display-Nextion.ini",
            &mmdvm_display_ini(&config, &rt).unwrap().unwrap(),
        );
    }

    #[test]
    fn nextion_defaults_match_wpsd_on_the_modem_header() {
        let mut config = crate::load_toml(FULL).unwrap();
        config.display = toml::from_str("type = \"nextion\"").unwrap();
        assert!(display_enabled(&config));
        let ini = mmdvm_display_ini(&config, &rt()).unwrap().unwrap();
        assert!(ini.starts_with("[General]\nDisplay=Nextion\nTemperatureInF=0\n"));
        assert!(
            ini.ends_with(
                "[Nextion]\nPort=modem\nSpeed=9600\nBrightness=50\nDisplayClock=1\nUTC=0\n\
                 ScreenLayout=3\nIdleBrightness=20\n\
                 GroupsFile=/data/hostfiles/groups.txt\nDMRIdFile=/data/hostfiles/DMRIds.dat\n\
                 SleepWhenIdle=0\n"
            ),
            "{ini}"
        );
        // The G4KLX and ON7LDS layouts read no files.
        for layout in [0, 2] {
            config.display =
                toml::from_str(&format!("type = \"nextion\"\nscreen_layout = {layout}")).unwrap();
            let ini = mmdvm_display_ini(&config, &rt()).unwrap().unwrap();
            assert!(
                ini.ends_with(&format!("ScreenLayout={layout}\nIdleBrightness=20\n")),
                "{ini}"
            );
        }
    }

    #[test]
    fn display_none_renders_no_file_and_oled_defaults_match_wpsd() {
        let mut config = crate::load_toml(EXAMPLE).unwrap();
        assert_eq!(config.display, Display::None);
        assert!(!display_enabled(&config));
        assert_eq!(mmdvm_display_ini(&config, &rt()).unwrap(), None);

        // `type = "oled"` alone: the defaults of WPSD's `[OLED]` section.
        config.display = toml::from_str("type = \"oled\"").unwrap();
        assert!(display_enabled(&config));
        let ini = mmdvm_display_ini(&config, &rt()).unwrap().unwrap();
        assert!(ini.ends_with(
            "[OLED]\nType=3\nBrightness=0\nInvert=0\nScroll=1\nRotate=0\nCast=0\nLogoScreensaver=1\n"
        ));
    }

    #[test]
    fn display_uses_its_own_account_and_the_broker_prefix() {
        let mut config = crate::load_toml(FULL).unwrap();
        let mut rt = rt();
        rt.display_mqtt_password = "display-pw".into();
        let ini = mmdvm_display_ini(&config, &rt).unwrap().unwrap();
        assert!(ini.contains(
            "[MQTT]\nHost=127.0.0.1\nPort=1883\nAuth=1\nUsername=fsp-display\n\
             Password=display-pw\nKeepalive=60\nName=mmdvm-display\n\
             HostMQTTName=mmdvm-host\nInfoMQTTName=mmdvm-info\nHostConfName=MMDVM-Host\n"
        ));
        assert!(!ini.contains("test-internal-password"));

        config.mqtt = Mqtt::External {
            host: "broker.lan".into(),
            port: 1883,
            username: Some("hotspot".into()),
            password: Some("s3cret".into()),
            topic_prefix: Some("ferrospot/N0CALL".into()),
            tls: false,
            tls_port: None,
            ca_file: None,
        };
        let ini = mmdvm_display_ini(&config, &rt).unwrap().unwrap();
        assert!(ini.contains(
            "Username=hotspot\nPassword=s3cret\nKeepalive=60\n\
             Name=ferrospot/N0CALL/mmdvm-display\nHostMQTTName=ferrospot/N0CALL/mmdvm-host\n\
             InfoMQTTName=ferrospot/N0CALL/mmdvm-info\n"
        ));
        assert!(!ini.contains("display-pw"));
        config.mqtt = Mqtt::External {
            host: "broker.lan".into(),
            port: 1883,
            username: None,
            password: None,
            topic_prefix: None,
            tls: false,
            tls_port: None,
            ca_file: None,
        };
        let ini = mmdvm_display_ini(&config, &rt).unwrap().unwrap();
        assert!(
            ini.contains("Name=mmdvm-display\nHostMQTTName=mmdvm-host\nInfoMQTTName=mmdvm-info\n")
        );
    }

    #[test]
    fn render_all_skips_disabled_gateways() {
        let mut config = crate::load_toml(FULL).unwrap();
        let names = |c: &Config| {
            render_all(c, &rt())
                .unwrap()
                .iter()
                .map(|f| f.name)
                .collect::<Vec<_>>()
        };
        assert_eq!(
            names(&config),
            [
                "MMDVM-Host.ini",
                "DMRGateway.ini",
                "YSFGateway.ini",
                "MMDVM-Display.ini"
            ]
        );
        config.display = Display::None;
        assert_eq!(
            names(&config),
            ["MMDVM-Host.ini", "DMRGateway.ini", "YSFGateway.ini"]
        );
        config.ysf.enabled = false;
        assert_eq!(names(&config), ["MMDVM-Host.ini", "DMRGateway.ini"]);
        config.ysf.enabled = true;
        config.dmr.enabled = false;
        assert_eq!(names(&config), ["MMDVM-Host.ini", "YSFGateway.ini"]);
    }

    #[test]
    fn network_password_only_in_dmr_gateway() {
        let config = crate::load_toml(FULL).unwrap();
        let files = render_all(&config, &rt()).unwrap();
        for f in &files {
            assert_eq!(
                f.contents.contains("fixture-bm-password"),
                f.name == "DMRGateway.ini",
                "{}",
                f.name
            );
            assert!(!format!("{f:?}").contains("password"));
        }
    }

    /// Only what is shown is masked (#134): DMRGateway needs the real
    /// passphrase inside `Options`, byte for byte.
    #[test]
    fn options_passphrase_reaches_dmr_gateway_unmasked() {
        let mut config = crate::load_toml(FULL).unwrap();
        let options = "TS1=1;PASS=fixture-options-pass;TS2=91;";
        config.dmr.networks[1].options = Some(options.into());
        let ini = dmr_gateway_ini(&config, &rt()).unwrap();
        assert!(ini.contains(&format!("\nOptions={options}\n")), "{ini}");
        assert!(!ini.contains(crate::diagnostic::HIDDEN));
    }

    /// #510: slot 2 on *Radio and web* renders the preset `TGDynRewrite`
    /// and keeps `PassAllTG` for the slot, so other talkgroups still pass.
    #[test]
    fn radio_and_web_slot_renders_its_rule_and_pass_all() {
        let mut config = crate::load_toml(FULL).unwrap();
        let net = &mut config.dmr.networks[0];
        net.pass_all_tg = vec![2];
        net.tg_dyn_rewrite = vec![crate::model::web_switch_rule(2)];
        assert_eq!(crate::validate(&config), []);
        let ini = dmr_gateway_ini(&config, &rt()).unwrap();
        // BM comes after the fixture's prefixed TGIF network (#636).
        let section: Vec<&str> = ini
            .lines()
            .skip_while(|l| *l != "[DMR Network 2]")
            .take_while(|l| !l.is_empty())
            .collect();
        assert!(
            section.contains(&"TGDynRewrite=2,1,4000,5000,9,9999999,9990,4000"),
            "{ini}"
        );
        assert!(section.contains(&"PassAllTG=2"), "{ini}");
    }

    /// Value of `key` in `[section]` of a rendered INI.
    fn ini_value<'a>(ini: &'a str, section: &str, key: &str) -> Option<&'a str> {
        let header = format!("[{section}]");
        ini.lines()
            .skip_while(|l| *l != header)
            .skip(1)
            .take_while(|l| !l.starts_with('['))
            .find_map(|l| l.strip_prefix(key)?.strip_prefix('='))
    }

    /// NFR-4, #137: DMRGateway logs a network's whole `Options` (with any
    /// `PASS=`/`KEY=`) at Info (3), so its MQTT `log` topic must start above
    /// Info, and stdout (the s6 log) stays off. A Warning (4) threshold keeps
    /// login failures, timeouts and other errors on the topic.
    #[test]
    fn dmr_gateway_log_starts_above_info() {
        const INFO: u8 = 3;
        let mut config = crate::load_toml(FULL).unwrap();
        config.dmr.networks[0].options = Some("PASS=fixture-options-pass;".into());
        let ini = dmr_gateway_ini(&config, &rt()).unwrap();
        let level: u8 = ini_value(&ini, "Log", "MQTTLevel")
            .unwrap()
            .parse()
            .unwrap();
        assert!(level > INFO, "{ini}");
        assert_eq!(level, 4, "Warning: keeps login failures and errors");
        assert_eq!(ini_value(&ini, "Log", "DisplayLevel"), Some("0"));
    }

    /// No program prints log lines to stdout (which s6 keeps), and the
    /// packet dumps that would carry the passphrase or options (Debug level)
    /// stay off. MMDVM-Host and YSFGateway publish every level: neither logs
    /// a secret.
    #[test]
    fn log_levels_and_debug_dumps_pinned() {
        let config = crate::load_toml(FULL).unwrap();
        let mut config_opts = config.clone();
        config_opts.ysf.options = Some("fixture-ysf-options".into());
        for (name, ini, mqtt) in [
            ("MMDVM-Host", mmdvm_host_ini(&config, &rt()).unwrap(), "1"),
            (
                "YSFGateway",
                ysf_gateway_ini(&config_opts, &rt()).unwrap(),
                "1",
            ),
            ("DMRGateway", dmr_gateway_ini(&config, &rt()).unwrap(), "4"),
        ] {
            assert_eq!(ini_value(&ini, "Log", "MQTTLevel"), Some(mqtt), "{name}");
            assert_eq!(ini_value(&ini, "Log", "DisplayLevel"), Some("0"), "{name}");
            assert!(!ini.contains("\nFileLevel="), "{name}");
            for line in ini.lines().filter(|l| l.starts_with("Debug=")) {
                assert_eq!(line, "Debug=0", "{name}");
            }
        }
        let dmr = dmr_gateway_ini(&config, &rt()).unwrap();
        for i in 1..=config.dmr.networks.len() {
            let section = format!("DMR Network {i}");
            assert_eq!(ini_value(&dmr, &section, "Debug"), Some("0"), "{section}");
        }
        let ysf = ysf_gateway_ini(&config_opts, &rt()).unwrap();
        assert_eq!(ini_value(&ysf, "Network", "Debug"), Some("0"));
    }

    #[test]
    fn network_id_defaults_to_station_id() {
        let config = crate::load_toml(FULL).unwrap();
        let ini = dmr_gateway_ini(&config, &rt()).unwrap();
        // TGIF is reached through prefix 5, so it is written first (#636).
        assert!(ini.contains("[DMR Network 1]\nEnabled=0\nName=TGIF\nId=123456701\n"));
        assert!(ini.contains("[DMR Network 2]\nEnabled=1\nName=BM\nId=1234567\n"));
    }

    #[test]
    fn external_broker_reaches_gateways() {
        let mut config = crate::load_toml(FULL).unwrap();
        config.mqtt = Mqtt::External {
            host: "broker.lan".into(),
            port: 1883,
            username: None,
            password: None,
            topic_prefix: Some("fsp".into()),
            tls: false,
            tls_port: None,
            ca_file: None,
        };
        let dmr = dmr_gateway_ini(&config, &rt()).unwrap();
        assert!(dmr.contains(
            "[MQTT]\nAddress=broker.lan\nPort=1883\nAuth=0\nKeepalive=60\nName=fsp/dmr-gateway\n"
        ));
        let ysf = ysf_gateway_ini(&config, &rt()).unwrap();
        assert!(ysf.contains("Name=fsp/ysf-gateway\n"));
    }

    #[test]
    fn cw_id_defaults_to_off_with_the_station_callsign() {
        let mut config = crate::load_toml(FULL).unwrap();
        config.station.cw_id = crate::model::CwId::default();
        let ini = mmdvm_host_ini(&config, &rt()).unwrap();
        assert!(
            ini.contains("[CW Id]\nEnable=0\nTime=10\nCallsign=N0CALL\n"),
            "{ini}"
        );
    }

    #[test]
    fn cw_id_renders_interval_and_own_callsign() {
        let mut config = crate::load_toml(FULL).unwrap();
        config.station.cw_id = crate::model::CwId {
            enabled: true,
            interval_min: 5,
            callsign: Some("N0CALL/P".into()),
        };
        let ini = mmdvm_host_ini(&config, &rt()).unwrap();
        assert!(
            ini.contains("[CW Id]\nEnable=1\nTime=5\nCallsign=N0CALL/P\n"),
            "{ini}"
        );
    }

    fn beacons(mode: BeaconMode, dmr: bool) -> String {
        let mut config = crate::load_toml(FULL).unwrap();
        config.dmr.enabled = dmr;
        config.dmr.beacons = crate::model::DmrBeacons {
            mode,
            interval_s: 120,
            duration_s: 4,
        };
        let ini = mmdvm_host_ini(&config, &rt()).unwrap();
        let start = ini.find("[DMR]\n").unwrap();
        let end = ini.find("ColorCode=").unwrap();
        ini[start..end].to_owned()
    }

    /// MMDVM-Host turns `Beacons=1` into timed mode when a `BeaconInterval`
    /// follows it, so network mode must not write one.
    #[test]
    fn dmr_beacon_modes_render_in_the_order_mmdvm_host_reads_them() {
        assert_eq!(
            beacons(BeaconMode::Off, true),
            "[DMR]\nEnable=1\nBeacons=0\n"
        );
        assert_eq!(
            beacons(BeaconMode::Network, true),
            "[DMR]\nEnable=1\nBeacons=1\nBeaconDuration=4\n"
        );
        assert_eq!(
            beacons(BeaconMode::Timed, true),
            "[DMR]\nEnable=1\nBeacons=1\nBeaconInterval=120\nBeaconDuration=4\n"
        );
        assert_eq!(
            beacons(BeaconMode::Timed, false),
            "[DMR]\nEnable=0\nBeacons=0\n"
        );
    }

    #[test]
    fn runtime_debug_redacts_password() {
        let mut rt = rt();
        rt.display_mqtt_password = "test-display-password".into();
        let debug = format!("{rt:?}");
        assert!(!debug.contains("test-internal-password"));
        assert!(!debug.contains("test-display-password"));
    }
}
