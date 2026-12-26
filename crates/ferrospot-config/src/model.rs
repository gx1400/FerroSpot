//! Configuration data model. Field names are the user-facing file format.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// Top-level FerroSpot configuration.
///
/// Text values must not hold control characters. A value with `#`, a quote at
/// either end or a trailing space is put in double quotes in the rendered INI
/// files, because the G4KLX programs would otherwise cut it short.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub station: Station,
    pub modem: Modem,
    pub rf: Rf,
    #[serde(default)]
    pub dmr: Dmr,
    #[serde(default)]
    pub ysf: Ysf,
    /// D-Star through `DStarGateway` (`[dstar]`, decision 79), off by default.
    #[serde(default)]
    pub dstar: Dstar,
    /// M17 through m17-gateway (`[m17]`, decision 51), off by default.
    #[serde(default)]
    pub m17: M17,
    #[serde(default)]
    pub mqtt: Mqtt,
    #[serde(default)]
    pub hostfiles: Hostfiles,
    /// A status display driven by MMDVM-Display (`[display]`), off by default.
    #[serde(default)]
    pub display: Display,
    /// Sign-in and who may look without it (`[auth]`).
    #[serde(default)]
    pub auth: AuthSettings,
    /// The web UI and API server (`[web]`).
    #[serde(default)]
    pub web: Web,
    /// The About page's update check (`[updates]`, #259).
    #[serde(default)]
    pub updates: Updates,
    /// Position and a clock check from a gpsd server (`[gps]`, #284), off
    /// by default.
    #[serde(default)]
    pub gps: Gps,
    /// The Prometheus `/metrics` endpoint (`[metrics]`, #299), off by default.
    #[serde(default)]
    pub metrics: Metrics,
    /// FerroSpot's own APRS-IS client (`[aprs]`, #236), off by default.
    #[serde(default)]
    pub aprs: Aprs,
    /// Link control (`[links]`, #786).
    #[serde(default)]
    pub links: Links,
}

pub use crate::aprs::Aprs;

/// Link control (`[links]`): what the link panels may reach (#786).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Links {
    /// Whether a link test may go to a reflector on your own network, one
    /// you run yourself. `false` (the default): public addresses only.
    /// `true`: a private network address is allowed too (`10.x`,
    /// `172.16`-`31.x`, `192.168.x`, `fc00::/7`, and carrier NAT's
    /// `100.64`-`127.x`). Either way, this machine itself, link-local and
    /// cloud metadata addresses are refused.
    #[serde(default)]
    pub allow_local: bool,
}

/// Prometheus metrics at `GET /metrics` (#299, decision 61): process,
/// services, modem, calls and airtime per mode, network links, the live
/// stream, HTTP requests and host files. Never callsigns, DMR IDs or
/// addresses. **Off by default.** It is never open to anonymous visitors,
/// whatever `[auth] anonymous_view` says: a signed-in session, or a request
/// from an address in `allow`, until API keys with a `metrics:read` scope
/// exist (#183).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Metrics {
    /// Serve `GET /metrics`. Off: it answers 404.
    #[serde(default)]
    pub enabled: bool,
    /// Addresses a scraper may fetch the metrics from without signing in:
    /// IP addresses or ranges such as `127.0.0.1` or `192.168.1.0/24`, at
    /// most 32. Empty (the default): a signed-in session only. Behind a
    /// reverse proxy every client has the proxy's address, unless the proxy
    /// is in `[web] trusted_proxies`.
    #[serde(default)]
    pub allow: Vec<String>,
}

pub use crate::gps::{Gps, LocationPrecision, MinFix};

/// Sign-in settings (`[auth]`, decision 53). Signing in is always needed for
/// settings and for every change; this section only decides who may look.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct AuthSettings {
    /// Show the dashboard, Activity, network and mode status, the live stream
    /// and the health summary to anyone who opens the web UI, read-only,
    /// without signing in. Turn it off to require sign-in for every page and
    /// API call.
    #[serde(default = "default_true")]
    pub anonymous_view: bool,
}

impl Default for AuthSettings {
    fn default() -> Self {
        Self {
            anonymous_view: true,
        }
    }
}

/// Checking for a newer FerroSpot (#259, decision 49). The check asks the
/// upstream directly, never a FerroSpot server: the latest release, and for
/// a build of a branch (such as `main`) that branch's newest commit. It runs
/// when someone presses "Check for updates" on the About page and, only if
/// `check_daily` is on, once a day. Nothing is installed: images arrive
/// through Podman's auto-update or a pull.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Updates {
    /// Also check once a day by itself. Off by default.
    #[serde(default)]
    pub check_daily: bool,
    /// The GitHub API URL of the repository to check: `/releases/latest`
    /// and `/branches/<branch>` are asked below it. An `http://` or
    /// `https://` URL, at most 512 bytes.
    #[serde(default = "default_updates_url")]
    pub url: String,
}

/// FerroSpot's own repository on the GitHub API.
pub const DEFAULT_UPDATES_URL: &str = "https://api.github.com/repos/gx1400/FerroSpot";

fn default_updates_url() -> String {
    DEFAULT_UPDATES_URL.into()
}

impl Default for Updates {
    fn default() -> Self {
        Self {
            check_daily: false,
            url: default_updates_url(),
        }
    }
}

/// Lists the hotspot downloads from their upstreams (FR-10, NFR-3).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Hostfiles {
    #[serde(default)]
    pub dmr_ids: DmrIds,
    #[serde(default)]
    pub talkgroups: Talkgroups,
    #[serde(default)]
    pub reflectors: Reflectors,
    #[serde(default)]
    pub own: OwnEntries,
}

/// Entries of your own for the downloaded reflector lists (#740): they add
/// to a list, or replace its entry of the same name, and no update of the
/// list erases them (`docs/hostfiles.md`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct OwnEntries {
    /// Your own M17 reflectors, one line each as in `M17Hosts.txt`:
    /// `NAME ADDRESS PORT`, such as `M17-ABC 192.0.2.10 17000`. The name is
    /// an upper-case letter and then 5 or 6 upper-case letters, digits or
    /// `-`, which is what m17-gateway can link to; the address an IPv4 or
    /// IPv6 address or a hostname, which m17-gateway resolves when it
    /// links. Blank lines and lines starting with `#` are ignored. At most
    /// 200 lines.
    #[serde(default)]
    pub m17: Vec<String>,
}

/// The DMR ID database used to show a caller's callsign, name and location,
/// and rendered as MMDVM-Host's `DMRIds.dat`. Downloaded from `RadioID.net`
/// once a day, around 06:00 UTC, only when the file changed; the last good
/// copy is kept in `/data/hostfiles`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct DmrIds {
    /// Download the database. When off, a copy already downloaded is still
    /// used.
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// Where to download it from: an `http://` or `https://` URL of a CSV
    /// file in `RadioID.net`'s `user.csv` format (a header row with at
    /// least `RADIO_ID` and `CALLSIGN`). At most 512 bytes.
    #[serde(default = "default_dmr_ids_url")]
    pub url: String,
    /// Whether the download may go to an address on your own network, for a
    /// mirror you run yourself. `false`: public addresses only. `true`: a
    /// private network address is allowed too (`10.x`, `172.16`-`31.x`,
    /// `192.168.x`, `fc00::/7`, and carrier NAT's `100.64`-`127.x`). Either
    /// way, this machine itself, link-local and cloud metadata addresses
    /// are refused. Left out, as in a config from before this setting: any
    /// address, as before. It applies to a `url` other than the default
    /// (`docs/hostfiles.md`, "A source of your own").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_local: Option<bool>,
}

/// `RadioID.net`'s daily user export (`docs/hostfiles.md`).
pub const DEFAULT_DMR_IDS_URL: &str = "https://radioid.net/static/user.csv";

fn default_dmr_ids_url() -> String {
    DEFAULT_DMR_IDS_URL.into()
}

impl Default for DmrIds {
    fn default() -> Self {
        Self {
            enabled: true,
            url: default_dmr_ids_url(),
            allow_local: Some(false),
        }
    }
}

/// Talkgroup names (#219), written as `groups.txt` for MMDVM-Display (Nextion
/// layout 3) and shown by the web's DMR link control. Downloaded from
/// `BrandMeister`'s public API once a week, at a time fixed per hotspot, and
/// only while DMR is on with a layout-3 Nextion or a `BrandMeister` network
/// (decision 109); the last good copy is kept in `/data/hostfiles`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Talkgroups {
    /// Download the names. When off, a copy already downloaded is still
    /// used.
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// Where to download them from: an `http://` or `https://` URL of a JSON
    /// object mapping talkgroup numbers to names (`{"91": "World-wide"}`),
    /// as `BrandMeister`'s API returns it. At most 512 bytes.
    #[serde(default = "default_talkgroups_url")]
    pub url: String,
    /// Whether the download may go to an address on your own network, for a
    /// mirror you run yourself. `false`: public addresses only. `true`: a
    /// private network address is allowed too (`10.x`, `172.16`-`31.x`,
    /// `192.168.x`, `fc00::/7`, and carrier NAT's `100.64`-`127.x`). Either
    /// way, this machine itself, link-local and cloud metadata addresses
    /// are refused. Left out, as in a config from before this setting: any
    /// address, as before. It applies to a `url` other than the default
    /// (`docs/hostfiles.md`, "A source of your own").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_local: Option<bool>,
}

/// `BrandMeister`'s list of registered talkgroups (`docs/hostfiles.md`).
pub const DEFAULT_TALKGROUPS_URL: &str = "https://api.brandmeister.network/v2/talkgroup";

fn default_talkgroups_url() -> String {
    DEFAULT_TALKGROUPS_URL.into()
}

impl Default for Talkgroups {
    fn default() -> Self {
        Self {
            enabled: true,
            url: default_talkgroups_url(),
            allow_local: Some(false),
        }
    }
}

/// Where the reflector lists come from (YSF, P25, NXDN, M17, URF and
/// D-Star, decision 87): one file, `reflectors.json`, from the project's
/// host-file site or a generator you run yourself. This build doesn't
/// download it yet and uses the lists that came with the image; the
/// download is a later part of #741 (`docs/hostfiles.md`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Reflectors {
    /// Download the lists. When off, the copy already on the hotspot is
    /// still used.
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// Where to download them from: an `http://` or `https://` URL of a
    /// `reflectors.json` as dvHostFileGeneration writes it. At most 512
    /// bytes.
    #[serde(default = "default_reflectors_url")]
    pub url: String,
    /// Whether the download may go to an address on your own network, for a
    /// generator or mirror you run yourself. `false` (also when left out):
    /// public addresses only. `true`: a private network address is allowed
    /// too (`10.x`, `172.16`-`31.x`, `192.168.x`, `fc00::/7`, and carrier
    /// NAT's `100.64`-`127.x`). Either way, this machine itself, link-local
    /// and cloud metadata addresses are refused. It applies to a `url`
    /// other than the default (`docs/hostfiles.md`, "A source of your
    /// own").
    #[serde(default)]
    pub allow_local: bool,
}

/// The project's host-file site (`docs/hostfiles.md`).
pub const DEFAULT_REFLECTORS_URL: &str = "https://hostfiles.nz0p.com/reflectors.json";

fn default_reflectors_url() -> String {
    DEFAULT_REFLECTORS_URL.into()
}

impl Default for Reflectors {
    fn default() -> Self {
        Self {
            enabled: true,
            url: default_reflectors_url(),
            allow_local: false,
        }
    }
}

/// OLED controller types MMDVM-Display supports over I2C, as its `[OLED]
/// Type` numbers them.
pub const OLED_TYPE_SSD1306: u8 = 3;
/// 1.3" SH1106 128x64 OLED.
pub const OLED_TYPE_SH1106: u8 = 6;

/// A status display (decision 28): MMDVM-Display shows the idle screen and
/// every call, reading MMDVM-Host's events from MQTT.
///
/// `none` (the default) leaves the `mmdvm-display` service idle. `oled` drives
/// a 128x64 I2C OLED on `/dev/i2c-1` in the container, at address 0x3C. The
/// container needs that device and the host's `i2c` group (see
/// docs/host-prep.md).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Display {
    #[default]
    None,
    Oled {
        /// Controller: 3 for the 0.96" SSD1306 (the default), 6 for the 1.3"
        /// SH1106.
        #[serde(default = "default_oled_type")]
        oled_type: u8,
        /// Contrast from 1 to 255; 0 (the default) keeps the controller's own.
        #[serde(default)]
        brightness: u8,
        /// White background, dark text.
        #[serde(default)]
        invert: bool,
        /// Turn the picture by 180 degrees, for a display mounted upside down.
        #[serde(default)]
        rotate: bool,
        /// Scroll the mode banner (on by default).
        #[serde(default = "default_true")]
        scroll: bool,
        /// Show the MMDVM logo while idle (on by default); with `scroll`, the
        /// idle screen scrolls, which spares the OLED from burn-in.
        #[serde(default = "default_true")]
        logo_screensaver: bool,
    },
    /// A Nextion touch screen (decision 43), for example one flashed with the
    /// WPSD screens in `assets/nextion/wpsd/`.
    Nextion {
        /// `modem` (the default): the screen is on the modem's Nextion
        /// header (`MMDVM_HS` hats), and the data goes through MMDVM-Host to
        /// the modem. Otherwise the screen's serial device, e.g.
        /// `/dev/ttyUSB0`, which must be passed to the container.
        #[serde(default = "default_nextion_port")]
        port: String,
        /// Baud rate of a screen on its own serial device (ignored with
        /// `modem`): 9600 (the default) up to 921600, as set in the screen.
        #[serde(default = "default_nextion_speed")]
        speed: u32,
        /// Which fields are sent: 0 = G4KLX, 2 = ON7LDS, 3 = ON7LDS DIY (the
        /// default; the WPSD screens' IP address, CPU temperature and
        /// frequencies need it).
        #[serde(default = "default_nextion_layout")]
        screen_layout: u8,
        /// Backlight during a call, 0 to 100 (%); 50 by default.
        #[serde(default = "default_nextion_brightness")]
        brightness: u8,
        /// Backlight while idle, 0 to 100 (%); 20 by default.
        #[serde(default = "default_nextion_idle_brightness")]
        idle_brightness: u8,
        /// Show the date and time while idle (on by default).
        #[serde(default = "default_true")]
        clock: bool,
        /// Show the clock in UTC instead of the container's local time.
        #[serde(default)]
        utc: bool,
        /// Show the CPU temperature in °F instead of °C.
        #[serde(default)]
        fahrenheit: bool,
        /// Seconds idle before the screen sleeps; 0 (the default) never. A
        /// call or a touch wakes it. Screen layout 3 only.
        #[serde(default)]
        sleep_when_idle: u32,
    },
}

/// Screen layouts MMDVM-Display's Nextion driver has, as its `[Nextion]
/// ScreenLayout` numbers them.
pub const NEXTION_LAYOUTS: [u8; 3] = [0, 2, 3];

/// Baud rates a Nextion screen can be set to.
pub const NEXTION_SPEEDS: [u32; 12] = [
    2400, 4800, 9600, 19200, 38400, 57600, 115_200, 230_400, 250_000, 256_000, 512_000, 921_600,
];

/// `[display] port` value for a screen on the modem's Nextion header.
pub const NEXTION_PORT_MODEM: &str = "modem";

fn default_nextion_port() -> String {
    NEXTION_PORT_MODEM.into()
}

const fn default_nextion_speed() -> u32 {
    9600
}

const fn default_nextion_layout() -> u8 {
    3
}

const fn default_nextion_brightness() -> u8 {
    50
}

const fn default_nextion_idle_brightness() -> u8 {
    20
}

const fn default_oled_type() -> u8 {
    OLED_TYPE_SSD1306
}

/// TLS port of an external MQTT broker when `tls_port` is not set.
pub const DEFAULT_MQTT_TLS_PORT: u16 = 8883;

/// Which MQTT broker the services publish to.
///
/// `embedded` (the default) is the broker inside the container. Its bind
/// address, port, ACL and extra users are set with `FSP_MQTT_*` environment
/// variables (see the README), not here.
///
/// `external` connects every service directly to your own broker. The G4KLX
/// programs don't support TLS, so they always connect to `port` unencrypted:
/// keep the broker on a trusted LAN or VPN. `tls` covers only FerroSpot's own
/// client. The G4KLX programs subscribe to `<prefix>/<service>/command`:
/// authentication and ACLs on that broker are your responsibility.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "mode", rename_all = "snake_case", deny_unknown_fields)]
pub enum Mqtt {
    #[default]
    Embedded,
    External {
        /// Hostname (RFC 1123 plus `_`: letters, digits, `-`, `_` and dots, optionally with
        /// a trailing dot) or IP address, without a port.
        host: String,
        /// Port without TLS. The G4KLX programs always use this one.
        #[serde(default = "default_mqtt_port")]
        port: u16,
        /// 1 to 256 bytes; set it together with `password`.
        #[serde(default)]
        username: Option<String>,
        /// 1 to 256 bytes. Stored in plain text in this file and in the
        /// rendered INI files.
        #[serde(default)]
        #[schemars(extend("writeOnly" = true))]
        password: Option<String>,
        /// Topic prefix, e.g. `ferrospot/N0CALL`; topics become
        /// `<prefix>/<service>/<topic>`. At most 64 ASCII bytes, without
        /// wildcards, spaces or empty levels: the G4KLX programs build topics
        /// in a 100-byte buffer.
        #[serde(default)]
        topic_prefix: Option<String>,
        /// Connect FerroSpot's own client (the dashboard's live feed) over TLS.
        #[serde(default)]
        tls: bool,
        /// Port of the broker's TLS listener, 8883 by default. Needs `tls`.
        #[serde(default)]
        tls_port: Option<u16>,
        /// PEM file with the CA that signed the broker's certificate, by
        /// default the system's CA bundle. Needs `tls`.
        #[serde(default)]
        ca_file: Option<String>,
    },
}

impl std::fmt::Debug for Mqtt {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Embedded => f.write_str("Embedded"),
            Self::External {
                host,
                port,
                username,
                password,
                topic_prefix,
                tls,
                tls_port,
                ca_file,
            } => f
                .debug_struct("External")
                .field("host", host)
                .field("port", port)
                .field("username", username)
                .field("password", &password.as_ref().map(|_| "<redacted>"))
                .field("topic_prefix", topic_prefix)
                .field("tls", tls)
                .field("tls_port", tls_port)
                .field("ca_file", ca_file)
                .finish(),
        }
    }
}

const fn default_mqtt_port() -> u16 {
    1883
}

/// Operator identity, and the station details networks show in their
/// listings (`DMRGateway` and `YSFGateway` `[Info]`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Station {
    /// Amateur radio callsign, e.g. `N0CALL`.
    pub callsign: String,
    /// Your DMR ID: 7 digits from RadioID.net, or a 6-digit repeater ID. Sent on
    /// air, so never a 9-digit hotspot login ID: that goes in a network's `id`.
    pub dmr_id: u32,
    /// Duplex hotspot (separate RX and TX frequencies).
    #[serde(default)]
    pub duplex: bool,
    /// Town or grid shown by networks, e.g. `Springfield, IL` (at most 64
    /// characters).
    #[serde(default)]
    pub location: String,
    /// Free-text description shown by networks (at most 64 characters).
    #[serde(default)]
    pub description: String,
    /// Web page for the station (optional, at most 64 characters). The scheme
    /// may be left out; `javascript:` and `data:` are refused.
    #[serde(default)]
    pub url: String,
    /// Latitude in decimal degrees (-90..=90).
    #[serde(default)]
    pub latitude: f64,
    /// Longitude in decimal degrees (-180..=180).
    #[serde(default)]
    pub longitude: f64,
    /// Antenna height above ground in metres.
    #[serde(default)]
    pub height_m: u32,
    /// Station identification in CW (`[station.cw_id]`).
    #[serde(default)]
    pub cw_id: CwId,
}

/// Default minutes between CW IDs.
pub const DEFAULT_CW_ID_INTERVAL_MIN: u32 = 10;

/// Station identification in Morse code (CW), sent by the modem while the
/// hotspot is idle (MMDVM-Host `[CW Id]`).
///
/// Most licences require a station that transmits to identify, typically at
/// least every 10 minutes; a hotspot relaying network traffic is such a
/// station. Left out, CW ID is off, as it was before this setting existed:
/// FerroSpot then reports "station identification is off" for a hotspot with
/// a modem. New configs (the example file) turn it on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct CwId {
    /// Send the CW ID.
    #[serde(default)]
    pub enabled: bool,
    /// Minutes between IDs, 1 to 60 (10 by default). MMDVM-Host sends the
    /// first one after a quarter of this, and none while it is transmitting.
    #[serde(default = "default_cw_id_interval")]
    pub interval_min: u32,
    /// Callsign to send, by default `station.callsign`: 1 to 16 upper-case
    /// letters, digits and `/`, e.g. `N0CALL/P`.
    #[serde(default)]
    pub callsign: Option<String>,
}

impl Default for CwId {
    fn default() -> Self {
        Self {
            enabled: false,
            interval_min: DEFAULT_CW_ID_INTERVAL_MIN,
            callsign: None,
        }
    }
}

const fn default_cw_id_interval() -> u32 {
    DEFAULT_CW_ID_INTERVAL_MIN
}

/// The radio: an MMDVM modem MMDVM-Host reaches, or the SX1255 shield.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Modem {
    /// UART modem: GPIO hat (`/dev/ttyAMA0`) or USB (`/dev/serial/by-id/...`).
    Serial {
        /// Device path under `/dev/`, at most 256 bytes. Each part may hold
        /// letters, digits and `-`, `_`, `.`, `:`, `+`; no `..`.
        port: String,
        #[serde(default = "default_uart_speed")]
        speed: u32,
        /// Receive frequency calibration in Hz, -10000 to 10000 (0 by
        /// default): added to `rf.rx_frequency_hz` before it goes to the
        /// modem (MMDVM-Host `[Modem] RXOffset`). If the hotspot receives
        /// high, use a negative value.
        #[serde(default)]
        #[schemars(range(min = -MAX_MODEM_OFFSET_HZ, max = MAX_MODEM_OFFSET_HZ))]
        rx_offset_hz: i32,
        /// Transmit frequency calibration in Hz, -10000 to 10000 (0 by
        /// default): added to `rf.tx_frequency_hz` before it goes to the
        /// modem (MMDVM-Host `[Modem] TXOffset`). If the hotspot transmits
        /// high, use a negative value.
        #[serde(default)]
        #[schemars(range(min = -MAX_MODEM_OFFSET_HZ, max = MAX_MODEM_OFFSET_HZ))]
        tx_offset_hz: i32,
    },
    /// No modem; for testing the stack without hardware.
    Null,
    /// The M17 Project SX1255 shield (#268, decision 51): I/Q over I2S,
    /// control over SPI, 400 to 510 MHz. m17-gateway drives it, so this
    /// radio runs **M17 only** (`[m17]`); MMDVM-Host doesn't run. Every key
    /// is optional, with m17-gateway's defaults for the shield.
    Sx1255(Sx1255),
}

/// Largest RX or TX calibration offset of a serial modem, in Hz, either way
/// (#438).
///
/// MMDVM-Host reads `RXOffset` and `TXOffset` as signed whole hertz with no
/// bound and adds each to its frequency before sending it to the modem (the
/// transmit one also moves the POCSAG frequency). m17-gateway's equivalent,
/// `FrequencyCorr`, allows -32768 to 32767. A hat's crystal is typically
/// 0.5 to 2.5 ppm off, about 1 kHz at most on 70 cm; even a 10 ppm crystal
/// on 33 cm stays under 10 kHz. Beyond that the offset would move the
/// hotspot most of a 12.5 kHz channel away, which is a wrong frequency to
/// fix in `[rf]`, not a calibration.
pub const MAX_MODEM_OFFSET_HZ: i32 = 10_000;

const fn default_uart_speed() -> u32 {
    115_200
}

/// Settings of the SX1255 shield (m17-gateway `[Modem] Type=sx1255`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Sx1255 {
    /// The chip's SPI device, `/dev/spidev0.0` by default.
    #[serde(default = "default_sx1255_spi")]
    pub spi_device: String,
    /// The GPIO chip the reset line is on, `gpiochip0` by default.
    #[serde(default = "default_sx1255_gpio_chip")]
    pub gpio_chip: String,
    /// The reset line's number on `gpio_chip` (on a Raspberry Pi the BCM
    /// number, not the header pin), 0 to 63; 25 on the shield.
    #[serde(default = "default_sx1255_reset_gpio")]
    pub reset_gpio: u8,
    /// Where received I/Q comes from: `hw:CARD,DEVICE` such as
    /// `hw:SX1255,0`, or empty for m17-gateway's choice (the first I2S
    /// capture device).
    #[serde(default)]
    pub alsa_capture_device: Option<String>,
    /// Where transmitted I/Q goes, as `alsa_capture_device`; empty uses the
    /// capture device's card, so HDMI audio is never picked.
    #[serde(default)]
    pub alsa_playback_device: Option<String>,
    /// Receive LNA gain in dB: 0, 12, 24 (the default), 36, 42 or 48. There
    /// is no AGC; a nearby 1 W handheld overloads the receiver at 36 and up.
    #[serde(default = "default_sx1255_lna_gain")]
    pub lna_gain_db: u8,
    /// Receive PGA gain in dB, 0 (the default) to 30 in 2 dB steps.
    #[serde(default)]
    pub pga_gain_db: u8,
    /// Transmit DAC gain in dB: 0, -3 (the default), -6 or -9. With
    /// `mixer_gain_db` it sets the transmit level, relative to the chip's
    /// full scale (not dBm at the antenna; the shield gives at most +5 dBm).
    #[serde(default = "default_sx1255_dac_gain")]
    pub dac_gain_db: i8,
    /// Transmit mixer gain in dB, -37.5 to -7.5 in 2 dB steps (-37.5,
    /// -35.5, ... -7.5); -11.5 by default.
    #[serde(default = "default_sx1255_mixer_gain")]
    pub mixer_gain_db: f64,
    /// Reference oscillator correction in Hz, added to both frequencies,
    /// -32768 to 32767 (0 by default). If the radio transmits high, use a
    /// negative value.
    #[serde(default)]
    #[schemars(range(min = -32_768, max = 32_767))]
    pub frequency_correction_hz: i32,
}

impl Default for Sx1255 {
    fn default() -> Self {
        Self {
            spi_device: default_sx1255_spi(),
            gpio_chip: default_sx1255_gpio_chip(),
            reset_gpio: default_sx1255_reset_gpio(),
            alsa_capture_device: None,
            alsa_playback_device: None,
            lna_gain_db: default_sx1255_lna_gain(),
            pga_gain_db: 0,
            dac_gain_db: default_sx1255_dac_gain(),
            mixer_gain_db: default_sx1255_mixer_gain(),
            frequency_correction_hz: 0,
        }
    }
}

fn default_sx1255_spi() -> String {
    "/dev/spidev0.0".into()
}

fn default_sx1255_gpio_chip() -> String {
    "gpiochip0".into()
}

const fn default_sx1255_reset_gpio() -> u8 {
    25
}

const fn default_sx1255_lna_gain() -> u8 {
    24
}

const fn default_sx1255_dac_gain() -> i8 {
    -3
}

const fn default_sx1255_mixer_gain() -> f64 {
    -11.5
}

/// M17 settings (`[m17]`), run by m17-gateway (decision 51). Off by default.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct M17 {
    #[serde(default)]
    pub enabled: bool,
    /// Callsign m17-gateway links and transmits with, by default
    /// `station.callsign`. A suffix after a space, `-`, `/` or `.` is
    /// allowed (`N0CALL H`, `N0CALL-1`), at most 9 characters in all.
    #[serde(default)]
    pub callsign: Option<String>,
    /// The reflector to link to, by its name in `M17Hosts.txt` such as
    /// `M17-M17`. Left out, the hotspot runs RF only: nothing goes to or
    /// comes from the network.
    #[serde(default)]
    pub reflector: Option<String>,
    /// The reflector's module, one letter `A` to `Z`. Needed with
    /// `reflector`: reflectors don't accept a link without one.
    #[serde(default)]
    pub module: Option<String>,
    /// Speak on the air when the link is made, lost or refused (on by
    /// default, as upstream). `/INFO` answers either way.
    #[serde(default = "default_true")]
    pub announce_links: bool,
}

impl Default for M17 {
    fn default() -> Self {
        Self {
            enabled: false,
            callsign: None,
            reflector: None,
            module: None,
            announce_links: true,
        }
    }
}

/// Radio frequencies in hertz, and the band plan they are checked against.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Rf {
    /// Receive frequency, from 1 Hz to 2 GHz (2000000000). On a duplex
    /// hotspot this is the frequency radios transmit on (the input).
    pub rx_frequency_hz: u64,
    /// Transmit frequency, from 1 Hz to 2 GHz (2000000000): the one radios
    /// listen on (the output). Must equal the receive frequency on a simplex
    /// hotspot.
    pub tx_frequency_hz: u64,
    /// ITU region the hotspot is in: `itu1` (Europe, Africa, the Middle East
    /// and northern Asia), `itu2` (the Americas) or `itu3` (the rest of Asia
    /// and the Pacific). With a region set, both frequencies must lie in one
    /// amateur band of that region. Left out, the band check is skipped and
    /// the dashboard asks for a region.
    #[serde(default)]
    pub region: Option<Region>,
    /// `custom` (the default): `rx_frequency_hz` is used as written.
    /// `standard`: on a duplex hotspot `rx_frequency_hz` must be the band
    /// plan's standard pair for `tx_frequency_hz` in `region`.
    #[serde(default)]
    pub offset: OffsetMode,
    /// `enforce` (the default) or `override`, which turns the band check off.
    /// Only for a licence that allows frequencies outside the band plan: the
    /// licensee alone is responsible for transmitting only where it allows.
    #[serde(default)]
    pub band_check: BandCheck,
}

/// ITU region (Radio Regulations, Article 5, Section I).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Region {
    Itu1,
    Itu2,
    Itu3,
}

/// How the receive frequency of a duplex hotspot is chosen.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum OffsetMode {
    /// The band plan's standard offset and direction for the transmit
    /// frequency.
    Standard,
    /// Any receive frequency the user sets.
    #[default]
    Custom,
}

/// Whether the frequencies must lie in an amateur band.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum BandCheck {
    #[default]
    Enforce,
    /// Accept frequencies outside the band plan (shown as a warning).
    Override,
}

/// DMR mode settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Dmr {
    #[serde(default)]
    pub enabled: bool,
    /// DMR colour code (0..=15).
    #[serde(default = "default_color_code")]
    #[schemars(range(max = 15))]
    pub color_code: u8,
    /// Networks `DMRGateway` connects to (`[[dmr.networks]]`), in routing
    /// order: the first network whose rules match a call gets it. At most
    /// 16 networks.
    #[serde(default)]
    pub networks: Vec<DmrNetwork>,
    /// DMR roaming beacons (`[dmr.beacons]`): short idle transmissions that
    /// let radios find the hotspot. Off by default.
    #[serde(default)]
    pub beacons: DmrBeacons,
    /// `BrandMeister`'s public API, where the hotspot reads its device
    /// profile for the link control: what `BrandMeister` has linked on each
    /// slot (`<url>/device/<id>/profile`, no key needed). An `http://` or
    /// `https://` URL, at most 512 bytes.
    #[serde(default = "default_brandmeister_api")]
    pub brandmeister_api: String,
}

/// `BrandMeister`'s public API, version 2 (docs/architecture.md → *Link
/// control*).
pub const DEFAULT_BRANDMEISTER_API: &str = "https://api.brandmeister.network/v2";

fn default_brandmeister_api() -> String {
    DEFAULT_BRANDMEISTER_API.into()
}

impl Default for Dmr {
    fn default() -> Self {
        Self {
            enabled: false,
            color_code: default_color_code(),
            networks: Vec::new(),
            beacons: DmrBeacons::default(),
            brandmeister_api: default_brandmeister_api(),
        }
    }
}

/// When MMDVM-Host sends DMR roaming beacons.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum BeaconMode {
    /// No beacons.
    #[default]
    Off,
    /// When the DMR network asks for one.
    Network,
    /// Every `interval_s` seconds.
    Timed,
}

/// DMR roaming beacons (MMDVM-Host `[DMR] Beacons`, `BeaconInterval`,
/// `BeaconDuration`). Sent only with DMR on, while the hotspot is idle.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct DmrBeacons {
    /// `off` (the default), `network` or `timed`.
    #[serde(default)]
    pub mode: BeaconMode,
    /// Seconds between timed beacons, 10 to 3600 (60 by default). Only for
    /// `timed`.
    #[serde(default = "default_beacon_interval")]
    pub interval_s: u32,
    /// Seconds each beacon lasts, 1 to 60 (3 by default); with `timed`,
    /// shorter than `interval_s`.
    #[serde(default = "default_beacon_duration")]
    pub duration_s: u32,
}

impl Default for DmrBeacons {
    fn default() -> Self {
        Self {
            mode: BeaconMode::Off,
            interval_s: default_beacon_interval(),
            duration_s: default_beacon_duration(),
        }
    }
}

const fn default_beacon_interval() -> u32 {
    60
}

const fn default_beacon_duration() -> u32 {
    3
}

/// One `DMRGateway` network (`[DMR Network N]`). Routing fields map 1:1 to
/// `DMRGateway`'s rewrite keys; see its sample `DMRGateway.ini`. Each routing
/// field may hold at most 128 entries.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct DmrNetwork {
    /// Short name shown in logs and the dashboard, e.g. `BM`.
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// Master server hostname (RFC 1123 plus `_`, optionally with a trailing dot) or IP
    /// address, without a port.
    pub address: String,
    #[serde(default = "default_dmr_network_port")]
    pub port: u16,
    /// Hotspot password for this network, 1 to 256 bytes; required while the network is
    /// enabled (`DMRGateway` stops at start without one). Stored in plain text here and in
    /// the rendered `DMRGateway.ini` (`DMRGateway` needs it); never logged.
    #[serde(default)]
    #[schemars(extend("writeOnly" = true))]
    pub password: Option<String>,
    /// Login ID for this network, at most 9 digits; defaults to `station.dmr_id`.
    /// For `BrandMeister`: the station's ID, or a 7-digit DMR ID plus a suffix
    /// from 01 to 99 (`123456701`).
    #[serde(default)]
    pub id: Option<u32>,
    /// Hotspot suffix (ESSID), 1 to 99: the network logs in with
    /// `station.dmr_id` followed by these two digits (`essid = 3` on DMR ID
    /// `1234567` logs in as `123456703`), worked out when the INI is
    /// rendered, so it follows the station ID (#622). Needs a 7-digit
    /// `station.dmr_id`, and not together with `id`; unset, the network logs
    /// in with `id` or the station ID.
    #[serde(default)]
    #[schemars(range(min = 1, max = 99))]
    pub essid: Option<u8>,
    /// `BrandMeister` API key (a `SelfCare` v2 token), 1 to 2048 visible
    /// ASCII characters; `BrandMeister` networks only. It reaches the whole
    /// `SelfCare` account, so the hotspot sends it only to
    /// `dmr.brandmeister_api` over HTTPS, and only for the calls this
    /// device's login ID allows (decision 116). Never sent back or logged.
    #[serde(default)]
    #[schemars(extend("writeOnly" = true))]
    pub api_key: Option<String>,
    /// Network options string (e.g. TGIF/BrandMeister static talkgroups), 1 to
    /// 291 bytes (`DMRGateway` sends it from a 300-byte buffer). The limit is
    /// in bytes, not characters: letters with accents and emoji take 2 to 4
    /// bytes each.
    #[serde(default)]
    pub options: Option<String>,
    /// Send the station position to this network.
    #[serde(default)]
    pub location: bool,
    /// Slots whose talkgroup traffic all goes to this network (`PassAllTG`).
    #[serde(default)]
    pub pass_all_tg: Vec<u8>,
    /// Slots whose private-call traffic all goes to this network (`PassAllPC`).
    #[serde(default)]
    pub pass_all_pc: Vec<u8>,
    /// `TGRewrite`: from slot, from TG, to slot, to TG, range.
    #[serde(default)]
    pub tg_rewrite: Vec<[u32; 5]>,
    /// `PCRewrite`: from slot, from ID, to slot, to ID, range.
    #[serde(default)]
    pub pc_rewrite: Vec<[u32; 5]>,
    /// `TypeRewrite`: from slot, from TG, to slot, to ID, range.
    #[serde(default)]
    pub type_rewrite: Vec<[u32; 5]>,
    /// `SrcRewrite`: from slot, from ID, to slot, to TG, range.
    #[serde(default)]
    pub src_rewrite: Vec<[u32; 5]>,
    /// `TGDynRewrite`: slot, from TG, disconnect PC, status PC, to TG, range,
    /// then any talkgroups to exclude (at most 42 numbers per entry).
    #[serde(default)]
    pub tg_dyn_rewrite: Vec<Vec<u32>>,
    /// `IdRewrite`: RF ID, network ID.
    #[serde(default)]
    pub id_rewrite: Vec<[u32; 2]>,
}

/// The `TGDynRewrite` rule Settings writes for a slot set to *Radio and web*
/// (#510, decision 107), after the slot number: from TG 1, disconnect PC 4000,
/// status PC 5000, to TG 9, range 9999999, then the excluded 9990 and 4000.
/// The web form (`web/src/settings/dmr/talkgroups.ts`) writes the same rule.
///
/// In the pinned `CRewriteDynTGRF::process` every call in the range, private
/// calls too, becomes a group call and the slot's selection, so the parrot
/// (a private call to 9990) is excluded to reach `PassAllPC`. The disconnect
/// PC is matched before the exclusions, so the excluded 4000 changes nothing
/// there; it is kept as the issue's preset.
pub const WEB_SWITCH_RULE: [u32; 7] = [1, 4000, 5000, 9, 9_999_999, 9990, 4000];

/// The *Radio and web* rule for `slot`: [`WEB_SWITCH_RULE`] after the slot.
#[must_use]
pub fn web_switch_rule(slot: u8) -> Vec<u32> {
    std::iter::once(u32::from(slot))
        .chain(WEB_SWITCH_RULE)
        .collect()
}

impl DmrNetwork {
    /// Whether this is a `BrandMeister` master, by its address.
    #[must_use]
    pub fn is_brandmeister(&self) -> bool {
        self.address.to_ascii_lowercase().contains("brandmeister")
    }

    /// The ID this network logs in with (`[DMR Network N] Id`) for a station
    /// whose DMR ID is `station`: `id` as stored, else the station ID plus
    /// the `essid` suffix, else the station ID. Everything that reads a
    /// network's login uses this, so a suffix follows the station ID (#622).
    #[must_use]
    pub fn login_id(&self, station: u32) -> u32 {
        match (self.id, self.essid) {
            (Some(id), _) => id,
            (None, Some(essid)) => station.saturating_mul(100).saturating_add(u32::from(essid)),
            (None, None) => station,
        }
    }
}

impl std::fmt::Debug for DmrNetwork {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DmrNetwork")
            .field("name", &self.name)
            .field("enabled", &self.enabled)
            .field("address", &self.address)
            .field("port", &self.port)
            .field("password", &self.password.as_ref().map(|_| "<redacted>"))
            .field("id", &self.id)
            .field("essid", &self.essid)
            .field("api_key", &self.api_key.as_ref().map(|_| "<redacted>"))
            .field(
                "options",
                &self.options.as_deref().map(crate::options::mask),
            )
            .field("location", &self.location)
            .field("pass_all_tg", &self.pass_all_tg)
            .field("pass_all_pc", &self.pass_all_pc)
            .field("tg_rewrite", &self.tg_rewrite)
            .field("pc_rewrite", &self.pc_rewrite)
            .field("type_rewrite", &self.type_rewrite)
            .field("src_rewrite", &self.src_rewrite)
            .field("tg_dyn_rewrite", &self.tg_dyn_rewrite)
            .field("id_rewrite", &self.id_rewrite)
            .finish()
    }
}

const fn default_true() -> bool {
    true
}

const fn default_dmr_network_port() -> u16 {
    62031
}

const fn default_color_code() -> u8 {
    1
}

/// System Fusion (YSF) mode settings, including `YSFGateway`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Ysf {
    #[serde(default)]
    pub enabled: bool,
    /// Reflector to link at start: a YSF reflector as `YSFGateway` names it
    /// from `YSFHosts.json`, `<country>-<name>` such as `US-KCWide`
    /// (any case; `XX-<name>` for the few listed that way; not the 5-digit
    /// ID, which `YSFGateway` doesn't look up at start), or an FCS room:
    /// `FCS` (upper case) followed by 5 digits, the server and the room,
    /// such as `FCS00290` (room 90 on FCS002). A YSF name is checked against
    /// the host file when the config is applied.
    #[serde(default)]
    pub startup: Option<String>,
    /// Callsign suffix `YSFGateway` reports (`RPT` or `ND`).
    #[serde(default = "default_ysf_suffix")]
    pub suffix: String,
    /// DG-ID bookings sent to the reflector, e.g. `20;21;` (at most 36 bytes:
    /// `YSFGateway` sends no more to a YSF reflector and overruns its buffer
    /// past 38 for an FCS room).
    #[serde(default)]
    pub options: Option<String>,
    /// Minutes without traffic before unlinking (0 = never).
    #[serde(default = "default_ysf_inactivity")]
    pub inactivity_timeout_min: u32,
    /// Relink to `startup` after the inactivity timeout.
    #[serde(default)]
    pub revert: bool,
    /// Pass WiRES-X commands from the radio to the reflector.
    #[serde(default)]
    pub wires_x_passthrough: bool,
}

impl Default for Ysf {
    fn default() -> Self {
        Self {
            enabled: false,
            startup: None,
            suffix: default_ysf_suffix(),
            options: None,
            inactivity_timeout_min: default_ysf_inactivity(),
            revert: false,
            wires_x_passthrough: false,
        }
    }
}

fn default_ysf_suffix() -> String {
    "RPT".into()
}

const fn default_ysf_inactivity() -> u32 {
    10
}

/// The web UI and API server.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Web {
    #[serde(default)]
    pub tls: Https,
    /// Reverse proxies whose forwarded headers are believed (#205,
    /// decision 68): IP addresses or ranges such as `127.0.0.1`,
    /// `172.16.0.0/12` or `fd00::/8`, at most 32, never every address
    /// (`/0`). Only a request whose own connection comes from one of them
    /// may say who the client is, whether it used HTTPS and which name it
    /// asked for. Empty (the default): forwarded headers are ignored from
    /// everyone. `FSP_TRUSTED_PROXIES` (comma-separated) overrides it.
    #[serde(default)]
    pub trusted_proxies: Vec<String>,
    /// Which forwarded headers a trusted proxy's request is read from:
    /// `x-forwarded` (the default: `X-Forwarded-For`, `-Proto` and `-Host`,
    /// as Caddy, nginx and Traefik send them), `forwarded` (RFC 7239) or
    /// `both` (the two must agree). Pick one your proxy always sets or
    /// overwrites.
    #[serde(default)]
    pub forwarded_headers: ForwardedHeaders,
    /// The address people use to reach this hotspot through the proxy,
    /// such as `https://hotspot.example.net` (http or https, a host, an
    /// optional port and path, no query). Optional; when set, it is the
    /// browser's host and scheme for requests through a trusted proxy (the
    /// forwarded host and scheme are not read), and its name passes the
    /// `Host` check. `FSP_PUBLIC_URL` overrides it.
    #[serde(default)]
    pub public_url: Option<String>,
    /// Serve the whole app under this sub-path, such as `/ferrospot`, for a
    /// reverse proxy that passes the path through unchanged (#205 part B).
    /// Letters, digits, `- . _ ~` between single slashes, at most 64
    /// characters; `/` means the root. Unset: `public_url`'s path, else the
    /// root. A proxy that strips the path instead sends `X-Forwarded-Prefix`
    /// (set `base_path = "/"` then if `public_url` has a path).
    /// `FSP_BASE_PATH` overrides it.
    #[serde(default)]
    pub base_path: Option<String>,
    /// Where callsign lookup links go (#304, decision 56): `qrz` (QRZ.com,
    /// the default), `hamqth` (`HamQTH`), `radioid` (RadioID.net) or `off`
    /// (no links). The station-wide default, for visitors who aren't signed
    /// in and for every browser that hasn't picked its own in Display
    /// settings; a browser's own choice wins.
    #[serde(default)]
    pub lookup: LookupSite,
}

/// Where callsign lookup links go (`[web] lookup`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum LookupSite {
    /// QRZ.com.
    #[default]
    Qrz,
    /// `HamQTH`.
    Hamqth,
    /// RadioID.net.
    Radioid,
    /// No lookup links.
    Off,
}

impl LookupSite {
    /// The setting's value as written in the config.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Qrz => "qrz",
            Self::Hamqth => "hamqth",
            Self::Radioid => "radioid",
            Self::Off => "off",
        }
    }
}

/// Which forwarded headers are read from a trusted proxy (`[web]
/// forwarded_headers`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub enum ForwardedHeaders {
    /// `Forwarded` only (RFC 7239).
    #[serde(rename = "forwarded")]
    Forwarded,
    /// `X-Forwarded-For`, `X-Forwarded-Proto` and `X-Forwarded-Host` only.
    #[default]
    #[serde(rename = "x-forwarded")]
    XForwarded,
    /// Both families, which must name the same hops, scheme and host; a
    /// request where they differ has an unknown client.
    #[serde(rename = "both")]
    Both,
}

impl ForwardedHeaders {
    /// The setting's value as written in the config.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Forwarded => "forwarded",
            Self::XForwarded => "x-forwarded",
            Self::Both => "both",
        }
    }
}

/// Optional HTTPS for the web UI and API (`[web.tls]`, decision 24), with
/// your own certificate and key files, for example renewed by acme.sh,
/// certbot, lego or a reverse proxy, or with a self-signed certificate
/// FerroSpot makes for itself. Off until both files are set or
/// `self_signed` is on; own files win when both are configured. Plain
/// HTTP keeps working when it is on. HTTPS listens on the same address as
/// `FSP_LISTEN`, so it is reachable from the network only when HTTP is.
/// `FSP_TLS_CERT_FILE`, `FSP_TLS_KEY_FILE`, `FSP_TLS_SELF_SIGNED`,
/// `FSP_TLS_PORT` and `FSP_TLS_REDIRECT_HTTP` override these settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Https {
    /// The PEM certificate (with its chain), as a path inside the
    /// container, e.g. `/certs/fullchain.pem`. Re-read when it changes.
    #[serde(default)]
    pub cert_file: Option<String>,
    /// The PEM private key, as a path inside the container. Only the path
    /// is stored here, never the key, so it is shown like `cert_file`
    /// (decision 82: a path is not a secret).
    #[serde(default)]
    pub key_file: Option<String>,
    /// Serve a certificate FerroSpot makes for itself (browsers warn until
    /// you accept it once) when no certificate files are set. Its key is
    /// kept in `/data/tls/self-signed/` and stays the same when the
    /// certificate is made again (new names or addresses, renewal), so
    /// key pins keep working; browsers warn again after each new
    /// certificate. Off by default.
    #[serde(default)]
    pub self_signed: bool,
    /// HTTPS port (1 to 65535, default 8443). A non-root process can't use
    /// 443 without a change on the host.
    #[serde(default = "default_https_port")]
    pub port: u16,
    /// Redirect plain HTTP requests to HTTPS once HTTPS is serving. Off by
    /// default: HTTP keeps serving as before. `/api/v1/health` is never
    /// redirected (decision 24).
    #[serde(default)]
    pub redirect_http: bool,
    /// Extra names (hostnames or IP addresses) the `Host` check accepts
    /// over HTTPS, at most 16, e.g. a name your router forwards to this
    /// hotspot. The certificate's own names are accepted automatically.
    #[serde(default)]
    pub extra_names: Vec<String>,
}

impl Https {
    /// HTTPS is on: both files are set, or the self-signed certificate is.
    #[must_use]
    pub const fn enabled(&self) -> bool {
        self.own_files() || self.self_signed
    }

    /// Both certificate files are set; they win over `self_signed`.
    #[must_use]
    pub const fn own_files(&self) -> bool {
        self.cert_file.is_some() && self.key_file.is_some()
    }
}

impl Default for Https {
    fn default() -> Self {
        Self {
            cert_file: None,
            key_file: None,
            self_signed: false,
            port: default_https_port(),
            redirect_http: false,
            extra_names: Vec::new(),
        }
    }
}

const fn default_https_port() -> u16 {
    8443
}

/// D-Star mode settings, including `DStarGateway` (decision 79).
///
/// The gateway's callsign is `station.callsign` (at most 7 characters for
/// D-Star, which adds the module letter as the 8th). Reflectors are named as
/// D-Star radios name them: three letters for the protocol, three for the
/// reflector, a space and the module, such as `XRF757 C` (`DExtra`),
/// `DCS001 C` (DCS), `XLX020 A` (XLX, over DCS) or `REF001 C` (`DPlus`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Dstar {
    #[serde(default)]
    pub enabled: bool,
    /// The hotspot's module letter, `A` to `E` (`B` by default, the usual one
    /// on 70 cm; `C` on 2 m, `A` on 23 cm). Radios put it in RPT1 after the
    /// callsign.
    #[serde(default = "default_dstar_module")]
    pub module: String,
    /// Reflector module to link at start, such as `XRF757 C`; left out, the
    /// hotspot starts unlinked. A `REF` reflector needs `dplus`.
    #[serde(default)]
    pub startup: Option<String>,
    /// When the gateway goes back to `startup` after a radio or the web UI
    /// links elsewhere or unlinks: `never` (the default), `fixed` (always
    /// linked to `startup`; nothing can unlink it) or after `5`, `10`, `15`,
    /// `20`, `25`, `30`, `60`, `90`, `120` or `180` minutes without traffic.
    #[serde(default)]
    pub reconnect: DstarReconnect,
    /// Language of the gateway's voice announcements ("Linked to ...").
    #[serde(default)]
    pub language: DstarLanguage,
    /// Link to `REF` reflectors (`DPlus`). Off by default. When on, the
    /// gateway logs in to the D-Star trust's server at `dstargateway.org`
    /// with the station callsign, and REF reflectors accept only callsigns
    /// registered there (`docs/dstar.md`).
    #[serde(default)]
    pub dplus: bool,
    /// Callsign routing through ircDDB (`[dstar.ircddb]`). Off by default.
    #[serde(default)]
    pub ircddb: DstarIrcddb,
    /// Answer each transmission from a radio with a short acknowledgement
    /// (on by default), which also shows the radio the hotspot heard it.
    #[serde(default = "default_true")]
    pub ack_reply: bool,
}

impl Default for Dstar {
    fn default() -> Self {
        Self {
            enabled: false,
            module: default_dstar_module(),
            startup: None,
            reconnect: DstarReconnect::Never,
            language: DstarLanguage::EnglishUk,
            dplus: false,
            ircddb: DstarIrcddb::default(),
            ack_reply: true,
        }
    }
}

fn default_dstar_module() -> String {
    "B".into()
}

/// ircDDB, the network D-Star callsign routing uses (`[dstar.ircddb]`). The
/// gateway logs in with `station.callsign`; no password is sent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct DstarIrcddb {
    /// Log in to the ircDDB server. Off by default.
    #[serde(default)]
    pub enabled: bool,
    /// The server, a hostname (RFC 1123 plus `_`) without a port:
    /// `ircv4.openquad.net` (`QuadNet`) by default.
    #[serde(default = "default_ircddb_server")]
    pub server: String,
}

/// `QuadNet`'s ircDDB server, `DStarGateway`'s default.
pub const DEFAULT_IRCDDB_SERVER: &str = "ircv4.openquad.net";

fn default_ircddb_server() -> String {
    DEFAULT_IRCDDB_SERVER.into()
}

impl Default for DstarIrcddb {
    fn default() -> Self {
        Self {
            enabled: false,
            server: default_ircddb_server(),
        }
    }
}

/// When `DStarGateway` relinks the startup reflector (`reflectorReconnect`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub enum DstarReconnect {
    #[default]
    #[serde(rename = "never")]
    Never,
    #[serde(rename = "fixed")]
    Fixed,
    #[serde(rename = "5")]
    Min5,
    #[serde(rename = "10")]
    Min10,
    #[serde(rename = "15")]
    Min15,
    #[serde(rename = "20")]
    Min20,
    #[serde(rename = "25")]
    Min25,
    #[serde(rename = "30")]
    Min30,
    #[serde(rename = "60")]
    Min60,
    #[serde(rename = "90")]
    Min90,
    #[serde(rename = "120")]
    Min120,
    #[serde(rename = "180")]
    Min180,
}

impl DstarReconnect {
    /// The value as `DStarGateway` and this config write it.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Never => "never",
            Self::Fixed => "fixed",
            Self::Min5 => "5",
            Self::Min10 => "10",
            Self::Min15 => "15",
            Self::Min20 => "20",
            Self::Min25 => "25",
            Self::Min30 => "30",
            Self::Min60 => "60",
            Self::Min90 => "90",
            Self::Min120 => "120",
            Self::Min180 => "180",
        }
    }
}

/// Languages `DStarGateway` has voice announcements for.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum DstarLanguage {
    #[default]
    EnglishUk,
    EnglishUs,
    Deutsch,
    Dansk,
    Francais,
    #[serde(rename = "francais_2")]
    Francais2,
    Italiano,
    Polski,
    Espanol,
    Svenska,
    NederlandsNl,
    NederlandsBe,
    Norsk,
    Portugues,
}

impl DstarLanguage {
    /// The value as `DStarGateway` and this config write it.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::EnglishUk => "english_uk",
            Self::EnglishUs => "english_us",
            Self::Deutsch => "deutsch",
            Self::Dansk => "dansk",
            Self::Francais => "francais",
            Self::Francais2 => "francais_2",
            Self::Italiano => "italiano",
            Self::Polski => "polski",
            Self::Espanol => "espanol",
            Self::Svenska => "svenska",
            Self::NederlandsNl => "nederlands_nl",
            Self::NederlandsBe => "nederlands_be",
            Self::Norsk => "norsk",
            Self::Portugues => "portugues",
        }
    }
}
