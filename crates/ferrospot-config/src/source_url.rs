//! The `http://` and `https://` URLs of host-file sources (FR-10): parsed by
//! validation and by the downloader with the same rules, so a URL the config
//! accepts is one the downloader can fetch.
//!
//! Deliberately small: ASCII only (percent-encode anything else), no user
//! name or password in the URL, no fragment. The path and query are kept as
//! written.

/// Longest URL accepted, in bytes.
pub const MAX_URL_BYTES: usize = 512;

/// A parsed source URL.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpUrl {
    /// `https`.
    pub tls: bool,
    /// Host name or IP address, without brackets.
    pub host: String,
    pub port: u16,
    /// Path and query, starting with `/`.
    pub path: String,
}

impl HttpUrl {
    /// Parse `text`. The error is a sentence for the operator that never
    /// quotes the URL.
    pub fn parse(text: &str) -> Result<Self, &'static str> {
        if text.len() > MAX_URL_BYTES {
            return Err("must be at most 512 bytes");
        }
        if !text.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(
                "must not contain spaces, control characters or non-ASCII characters (percent-encode them)",
            );
        }
        // The HTTP library refuses these in a request target.
        if text.contains(['<', '>', '`']) {
            return Err("must not contain <, > or ` (percent-encode them)");
        }
        let (tls, rest) = if let Some(rest) = strip_prefix_ignore_case(text, "https://") {
            (true, rest)
        } else if let Some(rest) = strip_prefix_ignore_case(text, "http://") {
            (false, rest)
        } else {
            return Err("must start with https:// or http://");
        };
        let rest = rest.split('#').next().unwrap_or_default();
        let (authority, path) = match rest.find(['/', '?']) {
            Some(i) => (&rest[..i], &rest[i..]),
            None => (rest, "/"),
        };
        if authority.contains('@') {
            return Err("must not contain a user name or password");
        }
        let (host, port) = split_host_port(authority)?;
        let port = match port {
            None => {
                if tls {
                    443
                } else {
                    80
                }
            }
            Some(p) => p
                .parse::<u16>()
                .ok()
                .filter(|p| *p != 0)
                .ok_or("has an invalid port")?,
        };
        let path = if path.starts_with('?') {
            format!("/{path}")
        } else {
            path.to_owned()
        };
        Ok(Self {
            tls,
            host: host.to_owned(),
            port,
            path,
        })
    }

    /// Whether a secret (an API key) may be sent here: over HTTPS, or to
    /// this machine (a test server, a local proxy): `localhost` in any case,
    /// or a loopback address (`127.0.0.0/8`, `::1`).
    #[must_use]
    pub fn may_carry_secrets(&self) -> bool {
        self.tls
            || self.host.parse::<std::net::IpAddr>().map_or_else(
                |_| self.host.eq_ignore_ascii_case("localhost"),
                |ip| ip.is_loopback(),
            )
    }

    /// The `Host` header: brackets around an IPv6 address, the port when it
    /// isn't the scheme's default.
    #[must_use]
    pub fn host_header(&self) -> String {
        let host = if self.host.contains(':') {
            format!("[{}]", self.host)
        } else {
            self.host.clone()
        };
        let default = if self.tls { 443 } else { 80 };
        if self.port == default {
            host
        } else {
            format!("{host}:{}", self.port)
        }
    }

    /// Where a redirect's `Location` points: an absolute `http(s)` URL, or a
    /// path on the same server.
    pub fn join(&self, location: &str) -> Result<Self, &'static str> {
        if location.starts_with('/') && !location.starts_with("//") {
            let scheme = if self.tls { "https" } else { "http" };
            return Self::parse(&format!("{scheme}://{}{location}", self.host_header()));
        }
        Self::parse(location)
    }
}

fn strip_prefix_ignore_case<'a>(text: &'a str, prefix: &str) -> Option<&'a str> {
    let head = text.get(..prefix.len())?;
    head.eq_ignore_ascii_case(prefix)
        .then(|| &text[prefix.len()..])
}

fn split_host_port(authority: &str) -> Result<(&str, Option<&str>), &'static str> {
    let (host, port) = if let Some(v6) = authority.strip_prefix('[') {
        let (host, after) = v6.split_once(']').ok_or("has an invalid IPv6 address")?;
        if host.parse::<std::net::Ipv6Addr>().is_err() {
            return Err("has an invalid IPv6 address");
        }
        let port = match after {
            "" => None,
            p => Some(p.strip_prefix(':').ok_or("has an invalid port")?),
        };
        (host, port)
    } else {
        match authority.split_once(':') {
            Some((h, p)) => (h, Some(p)),
            None => (authority, None),
        }
    };
    if host.is_empty() {
        return Err("needs a host name");
    }
    let name_ok = host
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_' | b':'));
    if !name_ok {
        return Err("has an invalid host name");
    }
    Ok((host, port))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(tls: bool, host: &str, port: u16, path: &str) -> HttpUrl {
        HttpUrl {
            tls,
            host: host.into(),
            port,
            path: path.into(),
        }
    }

    #[test]
    fn parses_what_sources_use() {
        assert_eq!(
            HttpUrl::parse("https://radioid.net/static/user.csv"),
            Ok(url(true, "radioid.net", 443, "/static/user.csv"))
        );
        assert_eq!(
            HttpUrl::parse("HTTP://mirror.lan:8080"),
            Ok(url(false, "mirror.lan", 8080, "/"))
        );
        assert_eq!(
            HttpUrl::parse("http://10.0.0.5?f=ids#top"),
            Ok(url(false, "10.0.0.5", 80, "/?f=ids"))
        );
        assert_eq!(
            HttpUrl::parse("https://[2001:db8::1]:8443/ids.csv"),
            Ok(url(true, "2001:db8::1", 8443, "/ids.csv"))
        );
        assert_eq!(
            HttpUrl::parse("https://[::1]/a"),
            Ok(url(true, "::1", 443, "/a"))
        );
    }

    #[test]
    fn refuses_what_it_cannot_fetch() {
        let long = format!("https://example.com/{}", "a".repeat(MAX_URL_BYTES));
        for (text, why) in [
            (long.as_str(), "must be at most 512 bytes"),
            ("https://example.com/a b", "must not contain spaces"),
            ("https://exämple.com/", "must not contain spaces"),
            ("https://example.com/<a>", "must not contain <"),
            ("https://example.com/a`b", "must not contain <"),
            ("ftp://example.com/", "must start with"),
            ("radioid.net/static/user.csv", "must start with"),
            ("https://user:pw@example.com/", "user name or password"),
            ("https:///path", "needs a host name"),
            ("https://:443/", "needs a host name"),
            ("https://example.com:0/", "invalid port"),
            ("https://example.com:99999/", "invalid port"),
            ("https://example.com:x/", "invalid port"),
            ("https://[2001:db8::1/", "invalid IPv6"),
            ("https://[not-v6]/", "invalid IPv6"),
            ("https://[::1]x/", "invalid port"),
            ("https://exa*mple.com/", "invalid host name"),
            ("https://[]/", "invalid IPv6"),
        ] {
            let err = HttpUrl::parse(text).unwrap_err();
            assert!(err.contains(why), "{text}: {err}");
        }
    }

    #[test]
    fn host_header_and_redirects() {
        let u = HttpUrl::parse("https://radioid.net/static/user.csv").unwrap();
        assert_eq!(u.host_header(), "radioid.net");
        assert_eq!(
            HttpUrl::parse("http://[::1]:8080/").unwrap().host_header(),
            "[::1]:8080"
        );
        assert_eq!(HttpUrl::parse("http://h:80/").unwrap().host_header(), "h");
        assert_eq!(
            u.join("/data/download/user.csv"),
            Ok(url(true, "radioid.net", 443, "/data/download/user.csv"))
        );
        assert_eq!(
            u.join("http://mirror.example/u.csv"),
            Ok(url(false, "mirror.example", 80, "/u.csv"))
        );
        assert!(u.join("//elsewhere/x").is_err());
        assert!(u.join("relative.csv").is_err());
    }

    /// A secret goes over HTTPS, or in plain HTTP only to this machine:
    /// `localhost` in any case, and IPv4 and IPv6 loopback.
    #[test]
    fn secrets_go_over_https_or_to_this_machine() {
        for (text, ok) in [
            ("https://api.brandmeister.network/v2", true),
            ("https://192.0.2.1/v2", true),
            ("http://127.0.0.1:9/v2", true),
            ("http://127.1.2.3/v2", true),
            ("http://[::1]:9/v2", true),
            ("http://localhost/v2", true),
            ("http://LOCALHOST/v2", true),
            ("http://LocalHost:8080/v2", true),
            ("http://api.brandmeister.network/v2", false),
            ("http://192.0.2.1/v2", false),
            ("http://[2001:db8::1]/v2", false),
            ("http://[::ffff:127.0.0.1]/v2", false),
            ("http://localhost.example/v2", false),
            ("http://127.0.0.1.example/v2", false),
        ] {
            let url = HttpUrl::parse(text).unwrap();
            assert_eq!(url.may_carry_secrets(), ok, "{text}");
        }
    }
}
