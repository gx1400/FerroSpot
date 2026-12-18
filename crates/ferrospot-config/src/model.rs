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
    #[serde(default)]
    pub mqtt: Mqtt,
    #[serde(default)]
    pub web: Web,
}

/// Which MQTT broker the services publish to.
///
/// `embedded` (the default) is the broker inside the container. Its bind
/// address, port, ACL and extra users are set with `FSP_MQTT_*` environment
/// variables (see the README), not here.
///
/// `external` connects every service directly to your own broker. The G4KLX
/// programs don't support TLS, and they subscribe to `<prefix>/<service>/command`:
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
        #[serde(default = "default_mqtt_port")]
        port: u16,
        /// 1 to 256 bytes; set it together with `password`.
        #[serde(default)]
        username: Option<String>,
        /// 1 to 256 bytes. Stored in plain text in this file and in the
        /// rendered INI files.
        #[serde(default)]
        password: Option<String>,
        /// Topic prefix, e.g. `ferrospot/N0CALL`; topics become
        /// `<prefix>/<service>/<topic>`. At most 64 ASCII bytes, without
        /// wildcards, spaces or empty levels: the G4KLX programs build topics
        /// in a 100-byte buffer.
        #[serde(default)]
        topic_prefix: Option<String>,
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
            } => f
                .debug_struct("External")
                .field("host", host)
                .field("port", port)
                .field("username", username)
                .field("password", &password.as_ref().map(|_| "<redacted>"))
                .field("topic_prefix", topic_prefix)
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
    /// DMR radio ID (1..=16777215).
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
}

/// How MMDVM-Host reaches the modem.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Modem {
    /// UART modem: GPIO hat (`/dev/ttyAMA0`) or USB (`/dev/serial/by-id/...`).
    Serial {
        /// Device path under `/dev/`, at most 256 bytes. Each part may hold
        /// letters, digits and `-`, `_`, `.`, `:`, `+`; no `..`.
        port: String,
        #[serde(default = "default_uart_speed")]
        speed: u32,
    },
    /// No modem; for testing the stack without hardware.
    Null,
}

const fn default_uart_speed() -> u32 {
    115_200
}

/// Radio frequencies in hertz.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Rf {
    /// Receive frequency, from 1 Hz to 2 GHz (2000000000).
    pub rx_frequency_hz: u64,
    /// Transmit frequency, from 1 Hz to 2 GHz (2000000000). Must equal the
    /// receive frequency on a simplex hotspot.
    pub tx_frequency_hz: u64,
}

/// DMR mode settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Dmr {
    #[serde(default)]
    pub enabled: bool,
    /// DMR colour code (0..=15).
    #[serde(default = "default_color_code")]
    pub color_code: u8,
    /// Networks `DMRGateway` connects to (`[[dmr.networks]]`), in routing
    /// order: the first network whose rules match a call gets it. At most
    /// 16 networks.
    #[serde(default)]
    pub networks: Vec<DmrNetwork>,
}

impl Default for Dmr {
    fn default() -> Self {
        Self {
            enabled: false,
            color_code: default_color_code(),
            networks: Vec::new(),
        }
    }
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
    /// Hotspot password for this network, 1 to 256 bytes. Stored in plain text here and in
    /// the rendered `DMRGateway.ini` (`DMRGateway` needs it); never logged.
    #[serde(default)]
    pub password: Option<String>,
    /// Network-specific ID (e.g. a 9-digit ESSID); defaults to `station.dmr_id`.
    #[serde(default)]
    pub id: Option<u32>,
    /// Network options string (e.g. TGIF/BrandMeister static talkgroups), 1 to
    /// 300 bytes.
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

impl std::fmt::Debug for DmrNetwork {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DmrNetwork")
            .field("name", &self.name)
            .field("enabled", &self.enabled)
            .field("address", &self.address)
            .field("port", &self.port)
            .field("password", &self.password.as_ref().map(|_| "<redacted>"))
            .field("id", &self.id)
            .field("options", &self.options)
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
    /// Reflector to link at start: a YSF reflector name or ID from
    /// `YSFHosts.json`, or an FCS room such as `FCS00120`.
    #[serde(default)]
    pub startup: Option<String>,
    /// Callsign suffix `YSFGateway` reports (`RPT` or `ND`).
    #[serde(default = "default_ysf_suffix")]
    pub suffix: String,
    /// DG-ID bookings sent to the reflector, e.g. `20;21;` (at most 256 bytes).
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
    pub https: Https,
}

/// Optional HTTPS for the web UI and API (`[web.https]`). Off by default;
/// plain HTTP keeps working when it is on. HTTPS listens on the same address
/// as `FSP_LISTEN`, so it is reachable from the network only when HTTP is.
/// `FSP_HTTPS_MODE`, `FSP_HTTPS_PORT`, `FSP_HTTPS_REDIRECT_HTTP`,
/// `FSP_HTTPS_CERT_FILE` and `FSP_HTTPS_KEY_FILE` override these settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Https {
    /// Where the certificate comes from: `off` (the default), `self_signed`,
    /// `files` (your own certificate) or `acme` (Let's Encrypt or another
    /// ACME server).
    #[serde(default)]
    pub mode: HttpsMode,
    /// HTTPS port (1 to 65535, default 8443). A non-root process can't use
    /// 443 without a change on the host.
    #[serde(default = "default_https_port")]
    pub port: u16,
    /// Redirect plain HTTP requests to HTTPS once HTTPS is serving. Off by
    /// default: HTTP keeps serving as before. `/api/v1/health` is never
    /// redirected (decision 24).
    #[serde(default)]
    pub redirect_http: bool,
    /// Extra names (hostnames or IP addresses) for the self-signed
    /// certificate and the `Host` check, at most 16. The hostname,
    /// `<hostname>.local`, `localhost` and the host's addresses are included
    /// automatically.
    #[serde(default)]
    pub extra_names: Vec<String>,
    /// `files` mode: absolute path of the PEM certificate (chain), at most
    /// 4096 bytes. Re-read when it changes on disk.
    #[serde(default)]
    pub cert_file: Option<String>,
    /// `files` mode: absolute path of the PEM private key, at most 4096 bytes.
    #[serde(default)]
    pub key_file: Option<String>,
    /// `acme` mode settings.
    #[serde(default)]
    pub acme: Option<Acme>,
}

impl Default for Https {
    fn default() -> Self {
        Self {
            mode: HttpsMode::Off,
            port: default_https_port(),
            redirect_http: false,
            extra_names: Vec::new(),
            cert_file: None,
            key_file: None,
            acme: None,
        }
    }
}

const fn default_https_port() -> u16 {
    8443
}

/// Certificate source for HTTPS.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum HttpsMode {
    #[default]
    Off,
    SelfSigned,
    Files,
    Acme,
}

/// A certificate from an ACME server such as Let's Encrypt
/// (`[web.https.acme]`). The ACME server is contacted only in this mode.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Acme {
    /// Domain names for the certificate (1 to 10), e.g. `hotspot.example.org`.
    /// A wildcard (`*.example.org`) needs the `dns-01` challenge.
    pub domains: Vec<String>,
    /// Optional contact email for expiry notices from the ACME server.
    #[serde(default)]
    pub contact_email: Option<String>,
    /// ACME directory URL (`https://`, at most 2048 bytes). The default is
    /// Let's Encrypt production; its staging directory is
    /// `https://acme-staging-v02.api.letsencrypt.org/directory`.
    #[serde(default = "default_acme_directory")]
    pub directory_url: String,
    /// PEM file of the CA that signs the ACME server's own HTTPS certificate,
    /// for a private ACME server. Absolute path; empty uses the system's CAs.
    #[serde(default)]
    pub ca_file: Option<String>,
    /// You accept the ACME server's terms of service (Let's Encrypt:
    /// the Subscriber Agreement). Required.
    #[serde(default)]
    pub accept_terms: bool,
    /// How the ACME server checks that you control the domains.
    #[serde(default)]
    pub challenge: AcmeChallenge,
    /// Port of the separate HTTP-01 challenge listener (default 8081). It
    /// opens only while an ACME order with the `http-01` challenge is in
    /// progress, on every address, and serves nothing but that order's
    /// `/.well-known/acme-challenge/` answers: forward port 80 on your
    /// router to this port, never to the dashboard's port (decision 24).
    #[serde(default = "default_http01_port")]
    pub http01_port: u16,
    /// Renew this many days before the certificate expires (1 to 60,
    /// default 30).
    #[serde(default = "default_renew_days")]
    pub renew_days_before: u16,
    /// DNS update settings for the `dns-01` challenge.
    #[serde(default)]
    pub dns: Option<DnsProvider>,
}

fn default_acme_directory() -> String {
    "https://acme-v02.api.letsencrypt.org/directory".into()
}

const fn default_http01_port() -> u16 {
    8081
}

const fn default_renew_days() -> u16 {
    30
}

/// ACME challenge type.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
pub enum AcmeChallenge {
    /// The ACME server fetches a file over plain HTTP on port 80 of each
    /// domain: port 80 must reach this hotspot's HTTP port from the internet.
    #[default]
    #[serde(rename = "http-01")]
    Http01,
    /// A TXT record is added to your DNS; works for a hotspot that stays on
    /// the LAN.
    #[serde(rename = "dns-01")]
    Dns01,
}

/// How `dns-01` TXT records are published.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "provider", rename_all = "snake_case", deny_unknown_fields)]
pub enum DnsProvider {
    /// RFC 2136 dynamic update signed with a TSIG key (BIND, Knot,
    /// `PowerDNS` and most self-hosted DNS). The TSIG secret is not stored
    /// here: it is set from the UI and kept in `/data/tls`.
    Rfc2136 {
        /// Primary DNS server for the zone: hostname or IP address, without
        /// a port.
        server: String,
        #[serde(default = "default_dns_port")]
        port: u16,
        /// The zone to update, e.g. `example.org`.
        zone: String,
        /// TSIG key name, e.g. `ferrospot-acme`.
        tsig_key_name: String,
        #[serde(default)]
        tsig_algorithm: TsigAlgorithm,
        /// Seconds to wait after the update before asking for validation
        /// (0 to 600, default 30), so secondary servers catch up.
        #[serde(default = "default_propagation_secs")]
        propagation_secs: u32,
    },
}

const fn default_dns_port() -> u16 {
    53
}

const fn default_propagation_secs() -> u32 {
    30
}

/// TSIG algorithm (RFC 8945).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
pub enum TsigAlgorithm {
    #[default]
    #[serde(rename = "hmac-sha256")]
    HmacSha256,
    #[serde(rename = "hmac-sha512")]
    HmacSha512,
}
