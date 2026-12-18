//! Semantic validation that the type system and serde can't express.

use std::fmt;

use serde::Serialize;

use crate::model::{
    Acme, AcmeChallenge, Config, DmrNetwork, DnsProvider, Https, HttpsMode, Modem, Mqtt, Ysf,
};

const DMR_ID_MAX: u32 = 16_777_215;
const MAX_FREQUENCY_HZ: u64 = 2_000_000_000;
const MAX_MODEM_PORT_BYTES: usize = 256;
const MAX_MQTT_TOPIC_PREFIX_BYTES: usize = 64;
const MAX_CREDENTIAL_BYTES: usize = 256;
const MAX_YSF_OPTIONS_BYTES: usize = 256;
const MAX_DMR_NETWORKS: usize = 16;
const MAX_REWRITE_RULES: usize = 128;
/// Maximum elements in a `tg_dyn_rewrite` entry (6 required + up to 36
/// excluded TGs). Even with `u32::MAX` (10 digits) for every element,
/// `TGDynRewrite=<42 numbers>\n` is at most 475 bytes, below the 480-byte INI
/// line limit.
const MAX_TG_DYN_REWRITE_ELEMENTS: usize = 42;

/// One validation failure, addressed by a dotted path into the config.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ValidationError {
    pub path: String,
    pub message: String,
}

impl ValidationError {
    fn new(path: &str, message: impl Into<String>) -> Self {
        Self {
            path: path.to_owned(),
            message: message.into(),
        }
    }
}

impl fmt::Display for ValidationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.path, self.message)
    }
}

/// Validate a parsed config. An empty result means it is valid.
#[must_use]
pub fn validate(config: &Config) -> Vec<ValidationError> {
    let mut errors = Vec::new();

    if !is_valid_callsign(&config.station.callsign) {
        errors.push(ValidationError::new(
            "station.callsign",
            "must be 3-8 uppercase letters and digits, containing at least one digit and one letter",
        ));
    }
    if !(1..=DMR_ID_MAX).contains(&config.station.dmr_id) {
        errors.push(ValidationError::new(
            "station.dmr_id",
            format!("must be between 1 and {DMR_ID_MAX}"),
        ));
    }

    if let Modem::Serial { port, speed } = &config.modem {
        if !is_valid_device_port(port) {
            errors.push(ValidationError::new(
                "modem.port",
                "must be a clean device path under /dev/ (at most 256 bytes)",
            ));
        }
        if *speed == 0 {
            errors.push(ValidationError::new(
                "modem.speed",
                "must be greater than zero",
            ));
        }
    }

    for (path, hz) in [
        ("rf.rx_frequency_hz", config.rf.rx_frequency_hz),
        ("rf.tx_frequency_hz", config.rf.tx_frequency_hz),
    ] {
        if !(1..=MAX_FREQUENCY_HZ).contains(&hz) {
            errors.push(ValidationError::new(
                path,
                format!("must be between 1 and {MAX_FREQUENCY_HZ}"),
            ));
        }
    }
    if !config.station.duplex && config.rf.rx_frequency_hz != config.rf.tx_frequency_hz {
        errors.push(ValidationError::new(
            "rf.tx_frequency_hz",
            "must equal rx_frequency_hz on a simplex (non-duplex) hotspot",
        ));
    }

    if config.dmr.color_code > 15 {
        errors.push(ValidationError::new(
            "dmr.color_code",
            "must be between 0 and 15",
        ));
    }
    if !config.dmr.enabled && !config.ysf.enabled {
        errors.push(ValidationError::new("", "enable at least one mode"));
    }

    validate_station_info(config, &mut errors);
    if config.dmr.networks.len() > MAX_DMR_NETWORKS {
        errors.push(ValidationError::new(
            "dmr.networks",
            format!("must have at most {MAX_DMR_NETWORKS} networks"),
        ));
    }
    let mut names = std::collections::HashSet::new();
    // Past the cap only the count error above is reported, so a huge list
    // can't make thousands of errors.
    for (i, net) in config
        .dmr
        .networks
        .iter()
        .take(MAX_DMR_NETWORKS)
        .enumerate()
    {
        validate_dmr_network(i, net, &mut errors);
        if !names.insert(net.name.as_str()) {
            errors.push(ValidationError::new(
                &format!("dmr.networks[{i}].name"),
                "must be unique",
            ));
        }
    }
    validate_ysf(&config.ysf, &mut errors);
    validate_mqtt(&config.mqtt, &mut errors);
    errors.extend(validate_https(&config.web.https));

    errors
}

const MAX_EXTRA_NAMES: usize = 16;
const MAX_ACME_DOMAINS: usize = 10;
const MAX_PATH_BYTES: usize = 4096;
const MAX_URL_BYTES: usize = 2048;
const MAX_EMAIL_BYTES: usize = 254;
const MAX_PROPAGATION_SECS: u32 = 600;

/// Where certificate, key and CA files for HTTPS must be (inside the
/// container). Fixed, not configurable: the settings API has no login yet
/// (#10), so it must not be able to make FerroSpot read other files.
pub const USER_TLS_DIR: &str = "/config/tls";

/// Environment variable that lets `web.https.acme.directory_url` name a
/// loopback, private or link-local address (a private ACME server on the
/// LAN, or Pebble in tests). Only the operator can set it, not the API.
pub const ALLOW_PRIVATE_DIRECTORY_ENV: &str = "FSP_ACME_ALLOW_PRIVATE_DIRECTORY";

/// The file name inside [`USER_TLS_DIR`] that a configured path refers to:
/// a relative name (`cert.pem`, `site/cert.pem`) or an absolute path under
/// the directory (`/config/tls/cert.pem`). `None` for anything else,
/// including `..`, `.` and empty components.
#[must_use]
pub fn user_tls_name(path: &str) -> Option<&str> {
    let name = match path.strip_prefix(USER_TLS_DIR) {
        Some(rest) => rest.strip_prefix('/')?,
        None if path.starts_with('/') => return None,
        None => path,
    };
    let ok = !name.is_empty()
        && path.len() <= MAX_PATH_BYTES
        && !has_control_chars(name)
        && !name.contains('\\')
        && name
            .split('/')
            .all(|c| !c.is_empty() && c != "." && c != "..");
    ok.then_some(name)
}

/// Validate `[web.https]` on its own (also used for the settings after
/// environment overrides). Paths start with `web.https`.
#[must_use]
pub fn validate_https(https: &Https) -> Vec<ValidationError> {
    validate_https_with(https, private_directory_allowed())
}

/// Whether the operator set [`ALLOW_PRIVATE_DIRECTORY_ENV`].
#[must_use]
pub fn private_directory_allowed() -> bool {
    env_flag(ALLOW_PRIVATE_DIRECTORY_ENV)
}

/// Environment variable that lets the RFC 2136 DNS server use a port other
/// than 53. Only the operator can set it, not the API.
pub const DNS01_ALLOW_ANY_PORT_ENV: &str = "FSP_DNS01_ALLOW_ANY_PORT";

/// Whether the operator set [`DNS01_ALLOW_ANY_PORT_ENV`].
#[must_use]
pub fn dns01_any_port_allowed() -> bool {
    env_flag(DNS01_ALLOW_ANY_PORT_ENV)
}

fn env_flag(name: &str) -> bool {
    std::env::var(name).is_ok_and(|v| is_flag_on(&v))
}

/// Whether an opt-in variable's value switches it on (`1`, `true`, `yes`, `on`).
#[must_use]
pub fn is_flag_on(value: &str) -> bool {
    matches!(value.trim(), "1" | "true" | "yes" | "on")
}

/// Whether `ip` can never be a LAN or internet DNS server FerroSpot should
/// send updates to: loopback, unspecified, link-local (which includes the
/// 169.254.169.254 cloud metadata address), multicast or broadcast, also as
/// an IPv4 address carried in IPv6. Private addresses are fine: the zone's
/// primary server is usually on the LAN.
#[must_use]
pub fn is_never_a_dns_server(ip: std::net::IpAddr) -> bool {
    let v4 = match ip {
        std::net::IpAddr::V4(v4) => v4,
        std::net::IpAddr::V6(v6) => match embedded_v4(v6) {
            Some(v4) if !v6.is_loopback() && !v6.is_unspecified() => v4,
            _ => {
                let first = v6.segments()[0];
                return v6.is_loopback()
                    || v6.is_unspecified()
                    || v6.is_multicast()
                    || (first & 0xffc0) == 0xfe80; // link-local fe80::/10
            }
        },
    };
    v4.is_loopback()
        || v4.is_unspecified()
        || v4.octets()[0] == 0
        || v4.is_link_local()
        || v4.is_multicast()
        || v4.is_broadcast()
}

/// The IPv4 address an IPv6 address carries: `::ffff:0:0/96` (mapped),
/// `::/96` (compatible, also `::` and `::1`), `::ffff:0:0:0/96`
/// (translated), NAT64 `64:ff9b::/96` and `64:ff9b:1::/48`.
fn embedded_v4(v6: std::net::Ipv6Addr) -> Option<std::net::Ipv4Addr> {
    let seg = v6.segments();
    let carries_v4 = matches!(
        seg[..6],
        [0, 0, 0, 0, 0, 0 | 0xffff] | [0, 0, 0, 0, 0xffff, 0] | [0x64, 0xff9b, 0, 0, 0, 0]
    ) || seg[..3] == [0x64, 0xff9b, 1];
    carries_v4.then(|| std::net::Ipv4Addr::from((u32::from(seg[6]) << 16) | u32::from(seg[7])))
}

/// Whether `ip` is a global unicast address the ACME client may connect to
/// without the operator's opt-in. An allowlist: IPv4 outside every IANA
/// special-purpose block, IPv6 inside `2000::/3` minus its special blocks.
/// IPv6 forms that carry an IPv4 address (IPv4-mapped, IPv4-compatible,
/// IPv4-translated, NAT64 `64:ff9b::/96` and `64:ff9b:1::/48`) count as
/// that IPv4 address.
#[must_use]
pub fn is_public(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => is_public_v4(v4),
        std::net::IpAddr::V6(v6) => {
            if let Some(v4) = embedded_v4(v6) {
                return is_public_v4(v4);
            }
            let in_range = |prefix: u128, len: u32| (u128::from(v6) ^ prefix) >> (128 - len) == 0;
            in_range(0x2000 << 112, 3)
                && !in_range(0x2001_0db8 << 96, 32) // documentation
                && !in_range(0x2001 << 112, 23) // IETF protocol assignments, incl. Teredo
                && !in_range(0x2002 << 112, 16) // 6to4
                && !in_range(0x3fff << 112, 20) // documentation
        }
    }
}

fn is_public_v4(ip: std::net::Ipv4Addr) -> bool {
    const SPECIAL: [(u32, u32); 16] = [
        (0x0000_0000, 8),  // 0.0.0.0/8 "this network"
        (0x0a00_0000, 8),  // 10.0.0.0/8 private
        (0x6440_0000, 10), // 100.64.0.0/10 CGNAT
        (0x7f00_0000, 8),  // 127.0.0.0/8 loopback
        (0xa9fe_0000, 16), // 169.254.0.0/16 link-local
        (0xac10_0000, 12), // 172.16.0.0/12 private
        (0xc000_0000, 24), // 192.0.0.0/24 IETF protocol assignments
        (0xc000_0200, 24), // 192.0.2.0/24 TEST-NET-1
        (0xc058_6300, 24), // 192.88.99.0/24 6to4 relay anycast
        (0xc0a8_0000, 16), // 192.168.0.0/16 private
        (0xc612_0000, 15), // 198.18.0.0/15 benchmarking
        (0xc633_6400, 24), // 198.51.100.0/24 TEST-NET-2
        (0xcb00_7100, 24), // 203.0.113.0/24 TEST-NET-3
        (0xe000_0000, 4),  // 224.0.0.0/4 multicast
        (0xf000_0000, 4),  // 240.0.0.0/4 reserved (includes 255.255.255.255)
        (0xffff_ffff, 32), // 255.255.255.255 broadcast
    ];
    let ip = u32::from(ip);
    !SPECIAL
        .iter()
        .any(|&(net, len)| (ip ^ net) >> (32 - len) == 0)
}

/// [`validate_https`], with the private-directory opt-in given explicitly.
#[must_use]
pub fn validate_https_with(https: &Https, allow_private_directory: bool) -> Vec<ValidationError> {
    let mut errors = Vec::new();
    if https.port == 0 {
        errors.push(ValidationError::new(
            "web.https.port",
            "must be between 1 and 65535",
        ));
    }
    if https.extra_names.len() > MAX_EXTRA_NAMES {
        errors.push(ValidationError::new(
            "web.https.extra_names",
            format!("must have at most {MAX_EXTRA_NAMES} names"),
        ));
    }
    for (i, name) in https.extra_names.iter().enumerate() {
        if !is_host(name) {
            errors.push(ValidationError::new(
                &format!("web.https.extra_names[{i}]"),
                "must be a hostname (RFC 1123) or an IP address",
            ));
        }
    }
    for (path, value) in [
        ("web.https.cert_file", &https.cert_file),
        ("web.https.key_file", &https.key_file),
    ] {
        match value {
            Some(p) if user_tls_name(p).is_none() => {
                errors.push(ValidationError::new(path, USER_FILE_MESSAGE));
            }
            None if https.mode == HttpsMode::Files => errors.push(ValidationError::new(
                path,
                "is required when mode is \"files\"",
            )),
            _ => {}
        }
    }
    match (&https.acme, https.mode) {
        (Some(acme), _) => {
            validate_acme(acme, allow_private_directory, &mut errors);
            if acme.http01_port == 0 {
                errors.push(ValidationError::new(
                    "web.https.acme.http01_port",
                    "must be a port number (1 to 65535)",
                ));
            } else if acme.challenge == AcmeChallenge::Http01 && acme.http01_port == https.port {
                errors.push(ValidationError::new(
                    "web.https.acme.http01_port",
                    "must differ from the HTTPS port",
                ));
            }
        }
        (None, HttpsMode::Acme) => errors.push(ValidationError::new(
            "web.https.acme",
            "is required when mode is \"acme\"",
        )),
        (None, _) => {}
    }
    errors
}

const USER_FILE_MESSAGE: &str = "must be a file in /config/tls, e.g. cert.pem or \
     /config/tls/cert.pem (no .., at most 4096 bytes)";

/// What is wrong with an ACME directory URL, if anything.
fn directory_url_problem(url: &str, allow_private: bool) -> Option<&'static str> {
    let rest = url
        .strip_prefix("https://")
        .filter(|rest| !rest.is_empty() && !rest.starts_with('/'));
    let Some(rest) = rest.filter(|_| {
        url.len() <= MAX_URL_BYTES && !has_control_chars(url) && !url.contains(char::is_whitespace)
    }) else {
        return Some("must be an https:// URL (at most 2048 bytes)");
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.contains('@') {
        return Some("must not contain a user name or password");
    }
    if !allow_private && is_private_host(authority) {
        return Some(
            "must not point at localhost or a private, loopback or link-local address \
             (the operator can allow that with FSP_ACME_ALLOW_PRIVATE_DIRECTORY=1)",
        );
    }
    None
}

/// A fast early check: whether a URL authority's host is `localhost` or a
/// non-public IP literal ([`is_public`]). Host names are not resolved
/// here; the ACME client checks every resolved address when it connects,
/// which is the check that counts (it also covers DNS rebinding).
fn is_private_host(authority: &str) -> bool {
    let host = match authority.strip_prefix('[') {
        Some(v6) => v6.split(']').next().unwrap_or(""),
        None => authority.rsplit_once(':').map_or(authority, |(h, _)| h),
    };
    let host = host.to_ascii_lowercase();
    let host = host.strip_suffix('.').unwrap_or(&host);
    if host == "localhost" || host.ends_with(".localhost") {
        return true;
    }
    host.parse::<std::net::IpAddr>()
        .is_ok_and(|ip| !is_public(ip))
}

fn validate_acme(acme: &Acme, allow_private_directory: bool, errors: &mut Vec<ValidationError>) {
    if acme.domains.is_empty() || acme.domains.len() > MAX_ACME_DOMAINS {
        errors.push(ValidationError::new(
            "web.https.acme.domains",
            format!("must have 1 to {MAX_ACME_DOMAINS} domain names"),
        ));
    }
    for (i, domain) in acme.domains.iter().enumerate() {
        let path = format!("web.https.acme.domains[{i}]");
        let (wildcard, name) = match domain.strip_prefix("*.") {
            Some(rest) => (true, rest),
            None => (false, domain.as_str()),
        };
        if name.parse::<std::net::IpAddr>().is_ok()
            || !name.contains('.')
            || name.ends_with('.')
            || !is_host(name)
        {
            errors.push(ValidationError::new(
                &path,
                "must be a fully qualified domain name such as hotspot.example.org",
            ));
        } else if wildcard && acme.challenge != AcmeChallenge::Dns01 {
            errors.push(ValidationError::new(
                &path,
                "a wildcard name needs the dns-01 challenge",
            ));
        }
    }
    if let Some(email) = &acme.contact_email {
        let ok = email.len() <= MAX_EMAIL_BYTES
            && !has_control_chars(email)
            && !email.contains([' ', ',', '<', '>'])
            && email.split_once('@').is_some_and(|(user, host)| {
                !user.is_empty() && is_host(host) && host.contains('.')
            });
        if !ok {
            errors.push(ValidationError::new(
                "web.https.acme.contact_email",
                "must be an email address such as you@example.org",
            ));
        }
    }
    if let Some(problem) = directory_url_problem(&acme.directory_url, allow_private_directory) {
        errors.push(ValidationError::new(
            "web.https.acme.directory_url",
            problem,
        ));
    }
    if let Some(ca) = &acme.ca_file
        && user_tls_name(ca).is_none()
    {
        errors.push(ValidationError::new(
            "web.https.acme.ca_file",
            USER_FILE_MESSAGE,
        ));
    }
    if !acme.accept_terms {
        errors.push(ValidationError::new(
            "web.https.acme.accept_terms",
            "must be true: the ACME server requires you to accept its terms of service",
        ));
    }
    if !(1..=60).contains(&acme.renew_days_before) {
        errors.push(ValidationError::new(
            "web.https.acme.renew_days_before",
            "must be between 1 and 60",
        ));
    }
    match (&acme.dns, acme.challenge) {
        (None, AcmeChallenge::Dns01) => errors.push(ValidationError::new(
            "web.https.acme.dns",
            "is required for the dns-01 challenge",
        )),
        (Some(dns), _) => validate_dns(dns, errors),
        (None, AcmeChallenge::Http01) => {}
    }
    if let (Some(DnsProvider::Rfc2136 { zone, .. }), AcmeChallenge::Dns01) =
        (&acme.dns, acme.challenge)
    {
        let zone = zone.strip_suffix('.').unwrap_or(zone).to_ascii_lowercase();
        for (i, domain) in acme.domains.iter().enumerate() {
            let name = domain
                .strip_prefix("*.")
                .unwrap_or(domain)
                .to_ascii_lowercase();
            if name != zone && !name.ends_with(&format!(".{zone}")) {
                errors.push(ValidationError::new(
                    &format!("web.https.acme.domains[{i}]"),
                    "must be inside the DNS zone set in web.https.acme.dns.zone",
                ));
            }
        }
    }
}

fn validate_dns(dns: &DnsProvider, errors: &mut Vec<ValidationError>) {
    let DnsProvider::Rfc2136 {
        server,
        port,
        zone,
        tsig_key_name,
        tsig_algorithm: _,
        propagation_secs,
    } = dns;
    if !is_host(server) {
        errors.push(ValidationError::new(
            "web.https.acme.dns.server",
            "must be a hostname (RFC 1123) or an IP address, without a port",
        ));
    }
    if *port == 0 {
        errors.push(ValidationError::new(
            "web.https.acme.dns.port",
            "must be between 1 and 65535",
        ));
    }
    let zone_name = zone.strip_suffix('.').unwrap_or(zone);
    if zone_name.parse::<std::net::IpAddr>().is_ok() || !is_host(zone) {
        errors.push(ValidationError::new(
            "web.https.acme.dns.zone",
            "must be a DNS zone name such as example.org",
        ));
    }
    if !is_host(tsig_key_name) || tsig_key_name.parse::<std::net::IpAddr>().is_ok() {
        errors.push(ValidationError::new(
            "web.https.acme.dns.tsig_key_name",
            "must be a TSIG key name: letters, digits, `-`, `_` and dots",
        ));
    }
    if *propagation_secs > MAX_PROPAGATION_SECS {
        errors.push(ValidationError::new(
            "web.https.acme.dns.propagation_secs",
            format!("must be between 0 and {MAX_PROPAGATION_SECS}"),
        ));
    }
}

/// Free text the networks display; it ends up in INI values.
fn is_valid_text(s: &str) -> bool {
    s.chars().count() <= 64 && !has_control_chars(s)
}

fn validate_station_info(config: &Config, errors: &mut Vec<ValidationError>) {
    let st = &config.station;
    for (path, value) in [
        ("station.location", &st.location),
        ("station.description", &st.description),
    ] {
        if !is_valid_text(value) {
            errors.push(ValidationError::new(
                path,
                "must be at most 64 characters without control characters",
            ));
        }
    }
    if !is_valid_text(&st.url) {
        errors.push(ValidationError::new(
            "station.url",
            "must be at most 64 characters without control characters",
        ));
    } else if has_script_scheme(&st.url) {
        errors.push(ValidationError::new(
            "station.url",
            "must not use the javascript: or data: scheme",
        ));
    }
    if !(st.latitude.is_finite() && (-90.0..=90.0).contains(&st.latitude)) {
        errors.push(ValidationError::new(
            "station.latitude",
            "must be between -90 and 90",
        ));
    }
    if !(st.longitude.is_finite() && (-180.0..=180.0).contains(&st.longitude)) {
        errors.push(ValidationError::new(
            "station.longitude",
            "must be between -180 and 180",
        ));
    }
}

/// Schemes that run or embed content when a page shows the URL as a link.
/// Anything else is accepted, including a bare `www.example.com`: the G4KLX
/// programs pass the text on unchanged.
fn has_script_scheme(url: &str) -> bool {
    let url = url.trim_start();
    ["javascript:", "data:"].iter().any(|scheme| {
        url.get(..scheme.len())
            .is_some_and(|start| start.eq_ignore_ascii_case(scheme))
    })
}

fn is_valid_device_port(port: &str) -> bool {
    let Some(rest) = port.strip_prefix("/dev/") else {
        return false;
    };
    !rest.is_empty()
        && port.len() <= MAX_MODEM_PORT_BYTES
        && rest.split('/').all(|component| {
            !component.is_empty()
                && component != "."
                && component != ".."
                && component
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':' | '+'))
        })
}

fn is_host(s: &str) -> bool {
    if s.parse::<std::net::IpAddr>().is_ok() {
        return true;
    }
    // One trailing dot marks a fully qualified name; it isn't a label.
    let name = s.strip_suffix('.').unwrap_or(s);
    name.len() <= 253 && is_hostname(name)
}

/// RFC 1123, plus `_`: names such as `my_broker` are common on home networks
/// and resolve fine, so refusing them would stop working hotspots on upgrade.
fn is_hostname(s: &str) -> bool {
    let word = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
    s.split('.').all(|label| {
        let bytes = label.as_bytes();
        (1..=63).contains(&bytes.len())
            && word(bytes[0])
            && word(bytes[bytes.len() - 1])
            && bytes.iter().all(|b| word(*b) || *b == b'-')
    })
}

fn validate_dmr_network(i: usize, net: &DmrNetwork, errors: &mut Vec<ValidationError>) {
    let p = |field: &str| format!("dmr.networks[{i}].{field}");
    if net.name.is_empty()
        || net.name.len() > 32
        || !net
            .name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '+' | '.' | ' '))
    {
        errors.push(ValidationError::new(
            &p("name"),
            "must be 1-32 characters: letters, digits, space, - _ + .",
        ));
    }
    if !is_host(&net.address) {
        errors.push(ValidationError::new(
            &p("address"),
            "must be a hostname or IP address",
        ));
    }
    if net.port == 0 {
        errors.push(ValidationError::new(
            &p("port"),
            "must be greater than zero",
        ));
    }
    if net
        .password
        .as_deref()
        .is_some_and(|v| v.is_empty() || v.len() > MAX_CREDENTIAL_BYTES || has_control_chars(v))
    {
        errors.push(ValidationError::new(
            &p("password"),
            "must be 1-256 bytes without control characters",
        ));
    }
    if let Some(id) = net.id
        && !(1..=999_999_999).contains(&id)
    {
        errors.push(ValidationError::new(
            &p("id"),
            "must be between 1 and 999999999",
        ));
    }
    if net
        .options
        .as_deref()
        .is_some_and(|v| v.is_empty() || v.len() > 300 || has_control_chars(v))
    {
        errors.push(ValidationError::new(
            &p("options"),
            "must be 1-300 characters without control characters",
        ));
    }
    validate_dmr_rewrites(i, net, errors);
}

fn validate_dmr_rewrites(i: usize, net: &DmrNetwork, errors: &mut Vec<ValidationError>) {
    let p = |field: &str| format!("dmr.networks[{i}].{field}");
    let slot_ok = |s: u32| s == 1 || s == 2;

    for (field, len) in [
        ("pass_all_tg", net.pass_all_tg.len()),
        ("pass_all_pc", net.pass_all_pc.len()),
        ("tg_rewrite", net.tg_rewrite.len()),
        ("pc_rewrite", net.pc_rewrite.len()),
        ("type_rewrite", net.type_rewrite.len()),
        ("src_rewrite", net.src_rewrite.len()),
        ("tg_dyn_rewrite", net.tg_dyn_rewrite.len()),
        ("id_rewrite", net.id_rewrite.len()),
    ] {
        if len > MAX_REWRITE_RULES {
            errors.push(ValidationError::new(
                &p(field),
                format!("must have at most {MAX_REWRITE_RULES} entries"),
            ));
        }
    }

    for (field, slots) in [
        ("pass_all_tg", &net.pass_all_tg),
        ("pass_all_pc", &net.pass_all_pc),
    ] {
        if slots.iter().any(|s| !slot_ok(u32::from(*s))) {
            errors.push(ValidationError::new(&p(field), "slots must be 1 or 2"));
        }
    }
    // Slot positions per rule kind (0-based), checked so a typo can't route
    // traffic to a slot that doesn't exist.
    // The labels name the sides that `DMRGateway` spans over `range` IDs;
    // `src_rewrite` sends the whole range to a single TG, so only its from
    // side spans.
    for (field, rules, from, to) in [
        ("tg_rewrite", &net.tg_rewrite, "from TG", Some("to TG")),
        ("pc_rewrite", &net.pc_rewrite, "from ID", Some("to ID")),
        ("type_rewrite", &net.type_rewrite, "from TG", Some("to ID")),
        ("src_rewrite", &net.src_rewrite, "from ID", None),
    ] {
        for (j, r) in rules.iter().take(MAX_REWRITE_RULES).enumerate() {
            let rule_path = format!("{}[{j}]", p(field));
            if !slot_ok(r[0]) || !slot_ok(r[2]) {
                errors.push(ValidationError::new(
                    &rule_path,
                    "from and to slots must be 1 or 2",
                ));
            }
            if r[4] == 0 {
                errors.push(ValidationError::new(&rule_path, "range must be at least 1"));
            } else {
                let mut spans = vec![(from, r[1])];
                spans.extend(to.map(|label| (label, r[3])));
                check_rewrite_span(&rule_path, r[4], &spans, errors);
            }
        }
    }
    for (j, r) in net
        .tg_dyn_rewrite
        .iter()
        .take(MAX_REWRITE_RULES)
        .enumerate()
    {
        let rule_path = format!("{}[{j}]", p("tg_dyn_rewrite"));
        if r.len() < 6 || !slot_ok(r[0]) {
            errors.push(ValidationError::new(
                &rule_path,
                "needs slot (1 or 2), from TG, disconnect PC, status PC, to TG, range, then optional excluded TGs",
            ));
        } else {
            if r[5] == 0 {
                errors.push(ValidationError::new(&rule_path, "range must be at least 1"));
            } else {
                // Only the from TGs span the range; the to TG is a single TG.
                check_rewrite_span(&rule_path, r[5], &[("from TG", r[1])], errors);
            }
            if r.len() > MAX_TG_DYN_REWRITE_ELEMENTS {
                errors.push(ValidationError::new(
                    &rule_path,
                    format!("must have at most {MAX_TG_DYN_REWRITE_ELEMENTS} entries"),
                ));
            }
        }
    }
}

/// Check that every side of a rewrite rule, `start..=start + range - 1` as
/// `DMRGateway` computes it in `unsigned int`, stays within the 24-bit DMR ID
/// space. Without this, an end past `u32::MAX` wraps in `DMRGateway` and routes
/// traffic to the wrong ID with no error. `range` must already be at least 1.
fn check_rewrite_span(
    rule_path: &str,
    range: u32,
    spans: &[(&str, u32)],
    errors: &mut Vec<ValidationError>,
) {
    // u64 so `start + range - 1` can't overflow for any pair of u32 values.
    let max = u64::from(DMR_ID_MAX);
    if let Some((label, start)) = spans.iter().find(|(_, s)| u64::from(*s) > max) {
        errors.push(ValidationError::new(
            rule_path,
            format!("{label} {start} is past the largest DMR ID {DMR_ID_MAX}"),
        ));
        return;
    }
    let end = |start: u32| u64::from(start) + u64::from(range) - 1;
    if let Some((label, start)) = spans.iter().find(|(_, s)| end(*s) > max) {
        // Every start is at most `max` here, so the subtraction can't wrap.
        let allowed = spans
            .iter()
            .map(|(_, s)| max - u64::from(*s) + 1)
            .fold(max + 1, u64::min);
        errors.push(ValidationError::new(
            rule_path,
            format!(
                "range {range} takes {label} {start} past the largest DMR ID {DMR_ID_MAX}; use at most {allowed}"
            ),
        ));
    }
}

fn validate_ysf(ysf: &Ysf, errors: &mut Vec<ValidationError>) {
    if let Some(startup) = &ysf.startup
        && (startup.is_empty() || !is_valid_text(startup))
    {
        errors.push(ValidationError::new(
            "ysf.startup",
            "must be a reflector name or ID without control characters",
        ));
    }
    if !matches!(ysf.suffix.as_str(), "RPT" | "ND") {
        errors.push(ValidationError::new("ysf.suffix", "must be RPT or ND"));
    }
    if ysf.options.as_deref().is_some_and(|o| {
        o.is_empty()
            || o.len() > MAX_YSF_OPTIONS_BYTES
            || !o.chars().all(|c| c.is_ascii_digit() || c == ';')
    }) {
        errors.push(ValidationError::new(
            "ysf.options",
            "must be at most 256 bytes of DG-IDs separated by semicolons, e.g. 20;21;",
        ));
    }
}

fn validate_mqtt(mqtt: &Mqtt, errors: &mut Vec<ValidationError>) {
    let Mqtt::External {
        host,
        port,
        username,
        password,
        topic_prefix,
    } = mqtt
    else {
        return;
    };
    if !is_host(host) {
        errors.push(ValidationError::new(
            "mqtt.host",
            "must be a hostname or IP address",
        ));
    }
    if *port == 0 {
        errors.push(ValidationError::new(
            "mqtt.port",
            "must be greater than zero",
        ));
    }
    if username.is_some() != password.is_some() {
        errors.push(ValidationError::new(
            "mqtt.password",
            "username and password must be set together",
        ));
    }
    for (path, value) in [("mqtt.username", username), ("mqtt.password", password)] {
        if value
            .as_deref()
            .is_some_and(|v| v.is_empty() || v.len() > MAX_CREDENTIAL_BYTES || has_control_chars(v))
        {
            errors.push(ValidationError::new(
                path,
                "must be 1-256 bytes without control characters",
            ));
        }
    }
    if let Some(prefix) = topic_prefix
        && !is_valid_topic_prefix(prefix)
    {
        errors.push(ValidationError::new(
            "mqtt.topic_prefix",
            "must be at most 64 ASCII bytes of topic levels separated by '/', without wildcards, spaces or empty levels",
        ));
    }
}

/// An MQTT topic prefix: one or more non-empty ASCII levels, no wildcards,
/// capped at 64 bytes so G4KLX's `char topicEx[100U]` `sprintf` buffer cannot
/// overflow.
fn is_valid_topic_prefix(prefix: &str) -> bool {
    !prefix.is_empty()
        && prefix.len() <= MAX_MQTT_TOPIC_PREFIX_BYTES
        && prefix.is_ascii()
        && prefix.split('/').all(|level| {
            !level.is_empty()
                && level
                    .chars()
                    .all(|c| !(c == '#' || c == '+' || c.is_whitespace() || c.is_control()))
        })
}

fn is_valid_callsign(callsign: &str) -> bool {
    (3..=8).contains(&callsign.len())
        && callsign
            .chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
        && callsign.chars().any(|c| c.is_ascii_digit())
        && callsign.chars().any(|c| c.is_ascii_uppercase())
}

fn has_control_chars(value: &str) -> bool {
    value.chars().any(char::is_control)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Dmr, DmrNetwork, Mqtt, Rf, Station, Ysf};

    fn valid() -> Config {
        Config {
            station: Station {
                callsign: "N0CALL".into(),
                dmr_id: 1_234_567,
                duplex: false,
                location: String::new(),
                description: String::new(),
                url: String::new(),
                latitude: 0.0,
                longitude: 0.0,
                height_m: 0,
            },
            modem: Modem::Serial {
                port: "/dev/ttyAMA0".into(),
                speed: 115_200,
            },
            rf: Rf {
                rx_frequency_hz: 438_800_000,
                tx_frequency_hz: 438_800_000,
            },
            dmr: Dmr {
                enabled: true,
                color_code: 1,
                networks: vec![network("BM")],
            },
            ysf: Ysf::default(),
            mqtt: Mqtt::Embedded,
            web: crate::model::Web::default(),
        }
    }

    fn network(name: &str) -> DmrNetwork {
        DmrNetwork {
            name: name.into(),
            enabled: true,
            address: "bm.example.net".into(),
            port: 62031,
            password: Some("pw".into()),
            id: None,
            options: None,
            location: false,
            pass_all_tg: vec![2],
            pass_all_pc: vec![2],
            tg_rewrite: vec![],
            pc_rewrite: vec![],
            type_rewrite: vec![],
            src_rewrite: vec![],
            tg_dyn_rewrite: vec![],
            id_rewrite: vec![],
        }
    }

    fn paths(c: &Config) -> Vec<String> {
        validate(c).into_iter().map(|e| e.path).collect()
    }

    #[test]
    fn dmr_network_names_must_be_unique() {
        let mut c = valid();
        c.dmr.networks.push(network("BM"));
        assert_eq!(paths(&c), ["dmr.networks[1].name"]);
    }

    #[test]
    fn dmr_network_fields_are_checked() {
        let mut c = valid();
        let n = &mut c.dmr.networks[0];
        n.address = "has space".into();
        n.port = 0;
        n.password = Some("x\n[General]".into());
        n.id = Some(0);
        n.pass_all_tg = vec![3];
        n.tg_rewrite = vec![[3, 9, 2, 9, 0]];
        n.tg_dyn_rewrite = vec![vec![2, 90, 4000]];
        assert_eq!(
            paths(&c),
            [
                "dmr.networks[0].address",
                "dmr.networks[0].port",
                "dmr.networks[0].password",
                "dmr.networks[0].id",
                "dmr.networks[0].pass_all_tg",
                "dmr.networks[0].tg_rewrite[0]",
                "dmr.networks[0].tg_rewrite[0]",
                "dmr.networks[0].tg_dyn_rewrite[0]",
            ]
        );
    }

    #[test]
    fn station_info_is_checked() {
        let mut c = valid();
        c.station.location = "a\nb".into();
        c.station.latitude = 91.0;
        c.station.longitude = f64::NAN;
        assert_eq!(
            paths(&c),
            ["station.location", "station.latitude", "station.longitude"]
        );
    }

    #[test]
    fn ysf_fields_are_checked() {
        let mut c = valid();
        c.ysf.enabled = true;
        c.ysf.suffix = "XX".into();
        c.ysf.options = Some("20,21".into());
        c.ysf.startup = Some(String::new());
        assert_eq!(paths(&c), ["ysf.startup", "ysf.suffix", "ysf.options"]);
    }

    fn external(prefix: Option<&str>) -> Mqtt {
        Mqtt::External {
            host: "broker.lan".into(),
            port: 1883,
            username: Some("hotspot".into()),
            password: Some("secret".into()),
            topic_prefix: prefix.map(Into::into),
        }
    }

    #[test]
    fn external_mqtt_is_valid() {
        let mut c = valid();
        c.mqtt = external(Some("ferrospot/N0CALL"));
        assert_eq!(validate(&c), Vec::new());
    }

    #[test]
    fn rejects_bad_topic_prefixes() {
        for bad in ["", "/lead", "trail/", "a//b", "a/#", "a/+/b", "has space"] {
            let mut c = valid();
            c.mqtt = external(Some(bad));
            assert_eq!(validate(&c)[0].path, "mqtt.topic_prefix", "prefix {bad:?}");
        }
    }

    #[test]
    fn mqtt_credentials_must_be_paired() {
        let mut c = valid();
        c.mqtt = Mqtt::External {
            host: "broker.lan".into(),
            port: 1883,
            username: Some("hotspot".into()),
            password: None,
            topic_prefix: None,
        };
        assert_eq!(validate(&c)[0].path, "mqtt.password");
    }

    #[test]
    fn rejects_password_injection() {
        let mut c = valid();
        c.mqtt = Mqtt::External {
            host: "broker.lan".into(),
            port: 1883,
            username: Some("hotspot".into()),
            password: Some("x\n[Modem]".into()),
            topic_prefix: None,
        };
        assert_eq!(validate(&c)[0].path, "mqtt.password");
    }

    #[test]
    fn valid_config_has_no_errors() {
        assert_eq!(validate(&valid()), Vec::new());
    }

    #[test]
    fn rejects_bad_callsigns() {
        for bad in ["", "AB", "n0call", "NOCALL", "1234", "N0CALL123", "N0-CALL"] {
            let mut c = valid();
            c.station.callsign = bad.into();
            let errors = validate(&c);
            assert_eq!(errors.len(), 1, "callsign {bad:?}");
            assert_eq!(errors[0].path, "station.callsign");
        }
    }

    #[test]
    fn rejects_out_of_range_dmr_id() {
        for bad in [0, DMR_ID_MAX + 1] {
            let mut c = valid();
            c.station.dmr_id = bad;
            assert_eq!(validate(&c)[0].path, "station.dmr_id");
        }
    }

    #[test]
    fn rejects_non_device_port_and_injection() {
        for bad in ["ttyAMA0", "/dev/ttyAMA0\n[Modem]"] {
            let mut c = valid();
            c.modem = Modem::Serial {
                port: bad.into(),
                speed: 115_200,
            };
            assert_eq!(validate(&c)[0].path, "modem.port", "port {bad:?}");
        }
    }

    #[test]
    fn simplex_requires_equal_frequencies() {
        let mut c = valid();
        c.rf.tx_frequency_hz = 433_000_000;
        assert_eq!(validate(&c)[0].path, "rf.tx_frequency_hz");
        c.station.duplex = true;
        assert_eq!(validate(&c), Vec::new());
    }

    #[test]
    fn rejects_color_code_above_15() {
        let mut c = valid();
        c.dmr.color_code = 16;
        assert_eq!(validate(&c)[0].path, "dmr.color_code");
    }

    #[test]
    fn requires_a_mode() {
        let mut c = valid();
        c.dmr.enabled = false;
        assert_eq!(validate(&c)[0].message, "enable at least one mode");
    }

    #[test]
    fn topic_prefix_enforces_64_ascii_byte_cap() {
        let mut c = valid();
        c.mqtt = external(Some(&"a".repeat(64)));
        assert_eq!(validate(&c), Vec::new());

        c.mqtt = external(Some(&"a".repeat(65)));
        assert_eq!(paths(&c), ["mqtt.topic_prefix"]);

        c.mqtt = external(Some("ferrospot/café"));
        assert_eq!(paths(&c), ["mqtt.topic_prefix"]);
    }

    #[test]
    fn modem_port_rejects_traversal_and_accepts_valid_dev_paths() {
        for good in [
            "/dev/ttyAMA0",
            "/dev/serial/by-id/usb-Foo_Bar:01-if00",
            "/dev/serial/by-path/platform-3f980000.usb-usb-0:1+2",
        ] {
            let mut c = valid();
            c.modem = Modem::Serial {
                port: good.into(),
                speed: 115_200,
            };
            assert_eq!(validate(&c), Vec::new(), "port {good:?}");
        }

        let too_long = format!("/dev/{}", "a".repeat(252)); // 257 bytes
        for bad in [
            "/dev/",
            "/dev/../config/ferrospot.toml",
            "/dev/./ttyAMA0",
            "/dev/ttyAMA0/",
            "/dev//ttyAMA0",
            "/dev/tty with space",
            "/dev/tty#comment",
            too_long.as_str(),
        ] {
            let mut c = valid();
            c.modem = Modem::Serial {
                port: bad.into(),
                speed: 115_200,
            };
            assert_eq!(paths(&c), ["modem.port"], "port {bad:?}");
        }
    }

    #[test]
    fn host_validation_for_mqtt_and_dmr_networks() {
        for good in [
            "127.0.0.1",
            "10.0.0.5",
            "::1",
            "2001:db8::1",
            "broker.lan",
            "3102.master.brandmeister.network",
            "a-b.c1.example",
            "broker.example.net.",
            "my_broker",
            "_mqtt.home_server.lan",
        ] {
            let mut c = valid();
            c.dmr.networks[0].address = good.into();
            c.mqtt = Mqtt::External {
                host: good.into(),
                port: 1883,
                username: None,
                password: None,
                topic_prefix: None,
            };
            assert_eq!(validate(&c), Vec::new(), "host {good:?}");
        }

        let long_label = format!("{}.example", "a".repeat(64));
        for bad in [
            "",
            "127.0.0.1#evil",
            "has space",
            "foo/bar",
            "user@host",
            "host:1883",
            "host\"quote",
            "-leading.example",
            "trailing-.example",
            "empty..label",
            ".leadingdot",
            ".",
            "two-trailing-dots..",
            long_label.as_str(),
        ] {
            let mut c = valid();
            c.dmr.networks[0].address = bad.into();
            c.mqtt = Mqtt::External {
                host: bad.into(),
                port: 1883,
                username: None,
                password: None,
                topic_prefix: None,
            };
            assert_eq!(
                paths(&c),
                ["dmr.networks[0].address", "mqtt.host"],
                "host {bad:?}"
            );
        }
    }

    #[test]
    fn station_url_needs_no_scheme_but_refuses_script_schemes() {
        for good in [
            "",
            "www.google.co.uk",
            "example.com/station",
            "http://example.com",
            "https://example.com/station",
            "data.example.com",
            "é",
        ] {
            let mut c = valid();
            c.station.url = good.into();
            assert_eq!(validate(&c), Vec::new(), "url {good:?}");
        }
        for bad in [
            "javascript:alert(1)",
            "JavaScript:alert(1)",
            "  javascript:alert(1)",
            "data:text/html,x",
            "https://example.com/\nx",
        ] {
            let mut c = valid();
            c.station.url = bad.into();
            assert_eq!(paths(&c), ["station.url"], "url {bad:?}");
        }
    }

    #[test]
    fn rf_frequencies_bounded_to_2_ghz() {
        let mut c = valid();
        c.rf.rx_frequency_hz = 2_000_000_000;
        c.rf.tx_frequency_hz = 2_000_000_000;
        assert_eq!(validate(&c), Vec::new());

        c.rf.rx_frequency_hz = 2_000_000_001;
        c.rf.tx_frequency_hz = 2_000_000_001;
        assert_eq!(paths(&c), ["rf.rx_frequency_hz", "rf.tx_frequency_hz"]);

        c.rf.rx_frequency_hz = 0;
        c.rf.tx_frequency_hz = 0;
        assert_eq!(paths(&c), ["rf.rx_frequency_hz", "rf.tx_frequency_hz"]);
    }

    #[test]
    fn credential_and_ysf_options_length_caps() {
        let ok = "a".repeat(256);
        let too_long = "a".repeat(257);
        let ysf_ok = "1;".repeat(128); // 256 bytes
        let ysf_too_long = format!("{ysf_ok}1"); // 257 bytes

        let mut c = valid();
        c.dmr.networks[0].password = Some(ok.clone());
        c.ysf.options = Some(ysf_ok);
        c.mqtt = Mqtt::External {
            host: "broker.lan".into(),
            port: 1883,
            username: Some(ok.clone()),
            password: Some(ok),
            topic_prefix: None,
        };
        assert_eq!(validate(&c), Vec::new());

        c.dmr.networks[0].password = Some(too_long.clone());
        c.ysf.options = Some(ysf_too_long);
        c.mqtt = Mqtt::External {
            host: "broker.lan".into(),
            port: 1883,
            username: Some(too_long.clone()),
            password: Some(too_long),
            topic_prefix: None,
        };
        assert_eq!(
            paths(&c),
            [
                "dmr.networks[0].password",
                "ysf.options",
                "mqtt.username",
                "mqtt.password",
            ]
        );
    }

    #[test]
    fn tg_dyn_rewrite_checks_range_and_length() {
        let mut c = valid();
        let mut ok_rule = vec![2, 90, 4000, 5000, 9, 1];
        ok_rule.resize(MAX_TG_DYN_REWRITE_ELEMENTS, 9990);
        c.dmr.networks[0].tg_dyn_rewrite = vec![ok_rule.clone()];
        assert_eq!(validate(&c), Vec::new());

        // Range 0 rejected
        c.dmr.networks[0].tg_dyn_rewrite = vec![vec![2, 90, 4000, 5000, 9, 0]];
        assert_eq!(paths(&c), ["dmr.networks[0].tg_dyn_rewrite[0]"]);

        // Overlong rule rejected
        ok_rule.push(9991);
        c.dmr.networks[0].tg_dyn_rewrite = vec![ok_rule];
        assert_eq!(paths(&c), ["dmr.networks[0].tg_dyn_rewrite[0]"]);
    }

    fn messages(c: &Config) -> Vec<String> {
        validate(c).into_iter().map(|e| e.message).collect()
    }

    // The pinned DMRGateway (upstream/DMRGateway, Conf.h and the Rewrite*.h
    // classes) keeps every rewrite start and range as `unsigned int` and works
    // out the end as start + range - 1 in that type, so an end past u32::MAX
    // wraps. TGRewrite, PCRewrite and TypeRewrite span both the from and the to
    // side; SrcRewrite and TGDynRewrite span only the from side (their to TG is
    // a single TG). These tests pin each spanned side at the 24-bit boundary.
    const TOP: u32 = DMR_ID_MAX - 15; // 16777200: 16 IDs left including itself

    #[test]
    fn fixed_rewrite_ranges_stay_in_dmr_id_space() {
        for (kind, from, to) in [
            ("tg_rewrite", "from TG", Some("to TG")),
            ("pc_rewrite", "from ID", Some("to ID")),
            ("type_rewrite", "from TG", Some("to ID")),
            ("src_rewrite", "from ID", None),
        ] {
            let set = |c: &mut Config, rule: [u32; 5]| {
                let n = &mut c.dmr.networks[0];
                match kind {
                    "tg_rewrite" => n.tg_rewrite = vec![rule],
                    "pc_rewrite" => n.pc_rewrite = vec![rule],
                    "type_rewrite" => n.type_rewrite = vec![rule],
                    _ => n.src_rewrite = vec![rule],
                }
            };
            let path = format!("dmr.networks[0].{kind}[0]");
            let mut c = valid();

            // From side: exactly fits, one over, then a huge range.
            set(&mut c, [2, TOP, 2, 9, 16]);
            assert_eq!(validate(&c), Vec::new(), "{kind} fits");
            set(&mut c, [2, TOP, 2, 9, 17]);
            assert_eq!(paths(&c), [path], "{kind} one over");
            assert_eq!(
                messages(&c),
                [format!(
                    "range 17 takes {from} 16777200 past the largest DMR ID 16777215; use at most 16"
                )]
            );
            set(&mut c, [2, TOP, 2, 9, u32::MAX]);
            assert_eq!(
                messages(&c),
                [format!(
                    "range 4294967295 takes {from} 16777200 past the largest DMR ID 16777215; use at most 16"
                )]
            );
            // A start past the ID space is named on its own.
            set(&mut c, [2, u32::MAX, 2, 9, 1]);
            assert_eq!(
                messages(&c),
                [format!(
                    "{from} 4294967295 is past the largest DMR ID 16777215"
                )]
            );

            // To side: spanned for TG/PC/Type, ignored for Src.
            set(&mut c, [2, 9, 2, TOP, 16]);
            assert_eq!(validate(&c), Vec::new(), "{kind} to fits");
            set(&mut c, [2, 9, 2, TOP, 17]);
            match to {
                Some(to) => assert_eq!(
                    messages(&c),
                    [format!(
                        "range 17 takes {to} 16777200 past the largest DMR ID 16777215; use at most 16"
                    )]
                ),
                None => assert_eq!(validate(&c), Vec::new(), "{kind} to is one TG"),
            }
            // A huge range runs every side past the end without wrapping; the
            // advice still uses the tightest side.
            set(&mut c, [2, 9, 2, TOP, u32::MAX]);
            let allowed = if to.is_some() { 16 } else { DMR_ID_MAX - 8 };
            assert_eq!(
                messages(&c),
                [format!(
                    "range 4294967295 takes {from} 9 past the largest DMR ID 16777215; use at most {allowed}"
                )]
            );
        }
    }

    #[test]
    fn rewrite_limit_names_the_tightest_side() {
        let mut c = valid();
        // From side overflows first; the to side leaves less room, so the
        // advice uses the to side's limit.
        c.dmr.networks[0].tg_rewrite = vec![[2, DMR_ID_MAX - 9, 2, DMR_ID_MAX - 1, 20]];
        assert_eq!(
            messages(&c),
            ["range 20 takes from TG 16777206 past the largest DMR ID 16777215; use at most 2"]
        );
    }

    #[test]
    fn tg_dyn_rewrite_range_stays_in_dmr_id_space() {
        let mut c = valid();
        let set = |c: &mut Config, from: u32, to: u32, range: u32| {
            c.dmr.networks[0].tg_dyn_rewrite = vec![vec![2, from, 4000, 5000, to, range]];
        };
        set(&mut c, TOP, 9, 16);
        assert_eq!(validate(&c), Vec::new());
        set(&mut c, TOP, 9, 17);
        assert_eq!(paths(&c), ["dmr.networks[0].tg_dyn_rewrite[0]"]);
        assert_eq!(
            messages(&c),
            ["range 17 takes from TG 16777200 past the largest DMR ID 16777215; use at most 16"]
        );
        set(&mut c, TOP, 9, u32::MAX);
        assert_eq!(paths(&c), ["dmr.networks[0].tg_dyn_rewrite[0]"]);
        set(&mut c, DMR_ID_MAX + 1, 9, 1);
        assert_eq!(
            messages(&c),
            ["from TG 16777216 is past the largest DMR ID 16777215"]
        );
        // The to TG is a single TG, so a large range doesn't span it.
        set(&mut c, 9, TOP, 17);
        assert_eq!(validate(&c), Vec::new());
    }

    #[test]
    fn collection_length_caps_are_enforced() {
        let mut c = valid();
        c.dmr.networks = (0..16).map(|i| network(&format!("Net{i}"))).collect();
        c.dmr.networks[0].tg_rewrite = vec![[2, 9, 2, 9, 1]; 128];
        c.dmr.networks[0].id_rewrite = vec![[1, 2]; 128];
        assert_eq!(validate(&c), Vec::new());

        c.dmr.networks.push(network("Net16"));
        c.dmr.networks[0].tg_rewrite.push([2, 9, 2, 9, 1]);
        c.dmr.networks[0].id_rewrite.push([1, 2]);
        assert_eq!(
            paths(&c),
            [
                "dmr.networks",
                "dmr.networks[0].tg_rewrite",
                "dmr.networks[0].id_rewrite",
            ]
        );
    }

    fn acme(challenge: AcmeChallenge) -> Acme {
        Acme {
            domains: vec!["hotspot.example.org".into()],
            contact_email: Some("op@example.org".into()),
            directory_url: "https://acme.example/dir".into(),
            ca_file: None,
            accept_terms: true,
            challenge,
            http01_port: 8081,
            renew_days_before: 30,
            dns: None,
        }
    }

    fn rfc2136(zone: &str) -> DnsProvider {
        DnsProvider::Rfc2136 {
            server: "ns1.example.org".into(),
            port: 53,
            zone: zone.into(),
            tsig_key_name: "ferrospot-acme".into(),
            tsig_algorithm: crate::model::TsigAlgorithm::HmacSha256,
            propagation_secs: 30,
        }
    }

    fn https_paths(h: &Https) -> Vec<String> {
        validate_https(h).into_iter().map(|e| e.path).collect()
    }

    #[test]
    fn https_defaults_are_off_and_valid() {
        let h = Https::default();
        assert_eq!(h.mode, HttpsMode::Off);
        assert_eq!(h.port, 8443);
        assert!(!h.redirect_http);
        assert_eq!(validate_https(&h), []);
        let mut c = valid();
        c.web.https.port = 0;
        assert_eq!(paths(&c), ["web.https.port"]);
    }

    #[test]
    fn https_extra_names_are_checked() {
        let mut h = Https {
            extra_names: vec![
                "hotspot.lan".into(),
                "192.168.1.5".into(),
                "bad name".into(),
            ],
            ..Https::default()
        };
        assert_eq!(https_paths(&h), ["web.https.extra_names[2]"]);
        h.extra_names = (0..17).map(|i| format!("h{i}.lan")).collect();
        assert_eq!(https_paths(&h), ["web.https.extra_names"]);
    }

    #[test]
    fn https_files_mode_needs_absolute_paths() {
        let mut h = Https {
            mode: HttpsMode::Files,
            ..Https::default()
        };
        assert_eq!(
            https_paths(&h),
            ["web.https.cert_file", "web.https.key_file"]
        );
        h.cert_file = Some("/etc/ssl/cert.pem".into());
        h.key_file = Some("/config/tls/key\n.pem".into());
        assert_eq!(
            https_paths(&h),
            ["web.https.cert_file", "web.https.key_file"]
        );
        h.cert_file = Some(format!("/config/tls/{}", "a".repeat(4096)));
        h.key_file = Some("/config/tls/key.pem".into());
        assert_eq!(https_paths(&h), ["web.https.cert_file"]);
        h.cert_file = Some("cert.pem".into());
        assert_eq!(https_paths(&h), [] as [String; 0]);
        // Paths without files mode are still checked when present.
        h.mode = HttpsMode::Off;
        h.cert_file = Some("../secrets/x.pem".into());
        assert_eq!(https_paths(&h), ["web.https.cert_file"]);
    }

    #[test]
    fn user_tls_files_stay_in_their_directory() {
        for ok in [
            "cert.pem",
            "site/cert.pem",
            "/config/tls/cert.pem",
            "/config/tls/a/b.pem",
        ] {
            assert!(user_tls_name(ok).is_some(), "{ok}");
        }
        assert_eq!(user_tls_name("/config/tls/cert.pem"), Some("cert.pem"));
        for bad in [
            "",
            "/config/tls",
            "/config/tls/",
            "/config/tlsx/cert.pem",
            "/config/tls/../ferrospot.toml",
            "../ferrospot.toml",
            "a/../../b",
            "./cert.pem",
            "a//b",
            "/etc/passwd",
            "/data/tls/key.pem",
            "a\\b",
            "a\nb",
        ] {
            assert_eq!(user_tls_name(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn https_acme_mode_needs_settings() {
        let mut h = Https {
            mode: HttpsMode::Acme,
            ..Https::default()
        };
        assert_eq!(https_paths(&h), ["web.https.acme"]);
        h.acme = Some(acme(AcmeChallenge::Http01));
        assert_eq!(https_paths(&h), [] as [String; 0]);
        // ACME settings kept while another mode is chosen are still checked.
        h.mode = HttpsMode::SelfSigned;
        h.acme.as_mut().unwrap().accept_terms = false;
        assert_eq!(https_paths(&h), ["web.https.acme.accept_terms"]);
    }

    #[test]
    fn acme_fields_are_checked() {
        let check = |f: &dyn Fn(&mut Acme)| {
            let mut a = acme(AcmeChallenge::Http01);
            f(&mut a);
            let h = Https {
                mode: HttpsMode::Acme,
                acme: Some(a),
                ..Https::default()
            };
            https_paths(&h)
        };
        assert_eq!(check(&|a| a.domains.clear()), ["web.https.acme.domains"]);
        assert_eq!(
            check(&|a| a.http01_port = 0),
            ["web.https.acme.http01_port"]
        );
        assert_eq!(
            check(&|a| a.http01_port = 8443),
            ["web.https.acme.http01_port"],
            "the challenge listener can't share the HTTPS port"
        );
        assert_eq!(
            check(&|a| {
                a.http01_port = 8443;
                a.challenge = AcmeChallenge::Dns01;
                a.dns = Some(rfc2136("example.org"));
            }),
            [] as [String; 0],
            "unused with dns-01"
        );
        assert_eq!(
            check(&|a| a.domains = (0..11).map(|i| format!("h{i}.example.org")).collect()),
            ["web.https.acme.domains"]
        );
        for bad in [
            "localhost",
            "192.168.1.5",
            "bad name.org",
            "hotspot.example.org.",
            "*.lan",
        ] {
            assert_eq!(
                check(&|a| a.domains = vec![bad.into()]),
                ["web.https.acme.domains[0]"],
                "{bad}"
            );
        }
        assert_eq!(
            check(&|a| a.domains = vec!["*.example.org".into()]),
            ["web.https.acme.domains[0]"]
        );
        for bad in [
            "op",
            "@example.org",
            "op@lan",
            "op@example.org, x@y.org",
            "a@b\n.org",
        ] {
            assert_eq!(
                check(&|a| a.contact_email = Some(bad.into())),
                ["web.https.acme.contact_email"],
                "{bad}"
            );
        }
        assert_eq!(check(&|a| a.contact_email = None), [] as [String; 0]);
        for bad in [
            "http://acme.example/dir",
            "https://",
            "https:///dir",
            "https://acme.example/a b",
            "ftp://x",
        ] {
            assert_eq!(
                check(&|a| a.directory_url = bad.into()),
                ["web.https.acme.directory_url"],
                "{bad}"
            );
        }
        assert_eq!(
            check(&|a| a.directory_url = format!("https://a.example/{}", "x".repeat(2048))),
            ["web.https.acme.directory_url"]
        );
        assert_eq!(
            check(&|a| a.ca_file = Some("/config/ca.pem".into())),
            ["web.https.acme.ca_file"]
        );
        assert_eq!(
            check(&|a| a.ca_file = Some("ca.pem".into())),
            [] as [String; 0]
        );
        for days in [0, 61] {
            assert_eq!(
                check(&|a| a.renew_days_before = days),
                ["web.https.acme.renew_days_before"]
            );
        }
        assert_eq!(
            check(&|a| a.challenge = AcmeChallenge::Dns01),
            ["web.https.acme.dns"]
        );
    }

    #[test]
    fn acme_dns01_settings_are_checked() {
        let check = |dns: DnsProvider, domains: &[&str]| {
            let mut a = acme(AcmeChallenge::Dns01);
            a.domains = domains.iter().map(|d| (*d).to_owned()).collect();
            a.dns = Some(dns);
            https_paths(&Https {
                mode: HttpsMode::Acme,
                acme: Some(a),
                ..Https::default()
            })
        };
        let ok = &["hotspot.example.org", "*.example.org", "example.org"];
        assert_eq!(check(rfc2136("example.org"), ok), [] as [String; 0]);
        assert_eq!(check(rfc2136("Example.org."), ok), [] as [String; 0]);
        assert_eq!(
            check(
                rfc2136("other.org"),
                &["hotspot.example.org", "x.other.org"]
            ),
            ["web.https.acme.domains[0]"]
        );
        let DnsProvider::Rfc2136 { tsig_algorithm, .. } = rfc2136("x");
        let bad = DnsProvider::Rfc2136 {
            server: "ns1:53".into(),
            port: 0,
            zone: "10.0.0.1".into(),
            tsig_key_name: "bad key".into(),
            tsig_algorithm,
            propagation_secs: 601,
        };
        assert_eq!(
            check(bad, &[]),
            [
                "web.https.acme.domains",
                "web.https.acme.dns.server",
                "web.https.acme.dns.port",
                "web.https.acme.dns.zone",
                "web.https.acme.dns.tsig_key_name",
                "web.https.acme.dns.propagation_secs",
            ]
        );
        // The zone check only applies to dns-01.
        let mut a = acme(AcmeChallenge::Http01);
        a.dns = Some(rfc2136("other.org"));
        assert_eq!(
            https_paths(&Https {
                mode: HttpsMode::Acme,
                acme: Some(a),
                ..Https::default()
            }),
            [] as [String; 0]
        );
    }
}

#[cfg(test)]
mod directory_url_tests {
    use super::*;
    use crate::model::{Acme, AcmeChallenge};

    fn https(url: &str) -> Https {
        Https {
            acme: Some(Acme {
                domains: vec!["hotspot.example.org".into()],
                contact_email: None,
                directory_url: url.into(),
                ca_file: None,
                accept_terms: true,
                challenge: AcmeChallenge::Http01,
                http01_port: 8081,
                renew_days_before: 30,
                dns: None,
            }),
            ..Https::default()
        }
    }

    fn paths(url: &str, allow: bool) -> Vec<String> {
        validate_https_with(&https(url), allow)
            .into_iter()
            .map(|e| e.path)
            .collect()
    }

    #[test]
    fn private_directory_hosts_need_the_operator_opt_in() {
        for bad in [
            "https://127.0.0.1:14000/dir",
            "https://localhost/dir",
            "https://LOCALHOST./dir",
            "https://ca.localhost/dir",
            "https://10.1.2.3/dir",
            "https://172.16.0.1/dir",
            "https://192.168.1.1:8443/dir",
            "https://169.254.169.254/latest",
            "https://100.64.0.1/dir",
            "https://0.0.0.0/dir",
            "https://[::1]/dir",
            "https://[::]:443/dir",
            "https://[fd00::1]/dir",
            "https://[fe80::1]/dir",
            "https://[::ffff:127.0.0.1]/dir",
        ] {
            assert_eq!(paths(bad, false), ["web.https.acme.directory_url"], "{bad}");
            assert_eq!(paths(bad, true), [] as [String; 0], "{bad} with the opt-in");
        }
        for ok in [
            "https://acme-v02.api.letsencrypt.org/directory",
            "https://8.8.8.8/dir",
            "https://[2001:4860::8888]/dir",
            "https://ca.internal.example:9000/dir",
        ] {
            assert_eq!(paths(ok, false), [] as [String; 0], "{ok}");
        }
    }

    #[test]
    fn directory_urls_with_credentials_are_refused() {
        for bad in ["https://user:pw@acme.example/dir", "https://u@10.0.0.1?x"] {
            assert_eq!(paths(bad, true), ["web.https.acme.directory_url"], "{bad}");
        }
        // An @ after the host is part of the path, not credentials.
        assert_eq!(paths("https://acme.example/a@b", false), [] as [String; 0]);
    }

    #[test]
    fn the_opt_in_is_read_from_the_environment() {
        // Not set in the test environment (unless the Pebble suite runs).
        let allowed = std::env::var(ALLOW_PRIVATE_DIRECTORY_ENV).is_ok_and(|v| v.trim() == "1");
        assert_eq!(
            validate_https(&https("https://127.0.0.1/dir")).is_empty(),
            allowed
        );
    }
}

#[cfg(test)]
mod public_ip_tests {
    use super::is_public;

    /// One address just inside and one just outside each blocked range.
    const TABLE: &[(&str, &str)] = &[
        ("0.255.255.255", "1.0.0.0"),
        ("10.255.255.255", "11.0.0.0"),
        ("100.64.0.0", "100.63.255.255"),
        ("100.127.255.255", "100.128.0.0"),
        ("127.0.0.1", "128.0.0.0"),
        ("169.254.255.255", "169.255.0.0"),
        ("172.16.0.0", "172.15.255.255"),
        ("172.31.255.255", "172.32.0.0"),
        ("192.0.0.255", "192.0.1.0"),
        ("192.0.2.0", "192.0.3.0"),
        ("192.88.99.1", "192.88.98.255"),
        ("192.168.255.255", "192.169.0.0"),
        ("198.18.0.0", "198.17.255.255"),
        ("198.19.255.255", "198.20.0.0"),
        ("198.51.100.255", "198.51.101.0"),
        ("203.0.113.0", "203.0.112.255"),
        ("224.0.0.0", "223.255.255.255"),
        ("239.255.255.255", "8.8.8.8"),
        ("240.0.0.0", "223.255.255.254"),
        ("255.255.255.255", "1.1.1.1"),
        // IPv6: only 2000::/3, minus its special blocks.
        ("1fff:ffff::1", "2000::1"),
        ("4000::", "3ffe:ffff::1"),
        ("::", "2606:4700::1111"),
        ("::1", "2a00:1450::1"),
        ("fc00::1", "2001:4860:4860::8888"),
        ("fe80::1", "2001:200::1"),
        ("fec0::1", "2003::1"),
        ("ff02::1", "2400:cb00::1"),
        ("2001:db8::1", "2001:db9::1"),
        ("2001:db8:ffff::1", "2001:db7:ffff::1"),
        ("2001::1", "2001:200::"),
        ("2001:0:4136:e378:8000:63bf:3fff:fdd2", "2001:200::1"), // Teredo
        ("2001:1ff:ffff::1", "2001:200::1"),
        ("2002:808:808::1", "2003::"),
        ("3fff::1", "3ffe:ffff:ffff::1"),
        ("3fff:0fff::1", "3fff:1000::1"),
        // IPv4 carried in IPv6: the IPv4 rule applies.
        ("::ffff:127.0.0.1", "::ffff:8.8.8.8"),
        ("::ffff:10.0.0.1", "::ffff:1.1.1.1"),
        ("::127.0.0.1", "::8.8.8.8"),
        ("::ffff:0:192.168.1.1", "::ffff:0:8.8.8.8"),
        ("64:ff9b::7f00:1", "64:ff9b::808:808"),
        ("64:ff9b::a9fe:a9fe", "64:ff9b::101:101"),
        ("64:ff9b:1::c0a8:101", "64:ff9b:1::808:808"),
        ("64:ff9b:1:ffff::a00:1", "64:ff9b:1:ffff::808:808"),
    ];

    #[test]
    fn only_global_unicast_is_public() {
        for (inside, outside) in TABLE {
            assert!(
                !is_public(inside.parse().unwrap()),
                "{inside} must be refused"
            );
            assert!(
                is_public(outside.parse().unwrap()),
                "{outside} must be allowed"
            );
        }
        // NAT64 outside both prefixes is not 2000::/3, so not public.
        assert!(!is_public("64:ff9b:2::808:808".parse().unwrap()));
    }
}

#[cfg(test)]
mod dns_server_ip_tests {
    use super::is_never_a_dns_server;

    #[test]
    fn special_classes_are_refused_and_lan_servers_allowed() {
        for bad in [
            "127.0.0.1",
            "0.0.0.0",
            "0.1.2.3",
            "169.254.169.254",
            "224.0.0.251",
            "255.255.255.255",
            "::1",
            "::",
            "fe80::1",
            "ff02::fb",
            "::ffff:127.0.0.1",
            "::ffff:169.254.169.254",
            "64:ff9b::a9fe:a9fe",
            "::ffff:0:224.0.0.1",
        ] {
            assert!(is_never_a_dns_server(bad.parse().unwrap()), "{bad}");
        }
        for ok in [
            "192.168.1.1",
            "10.0.0.53",
            "172.16.0.53",
            "100.64.0.1",
            "8.8.8.8",
            "fd00::53",
            "2001:4860:4860::8888",
            "::ffff:192.168.1.1",
        ] {
            assert!(!is_never_a_dns_server(ok.parse().unwrap()), "{ok}");
        }
    }
}
