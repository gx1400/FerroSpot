# Security policy

FerroSpot is pre-release. Until the first tagged release, the API has **no
authentication**: it binds to `127.0.0.1` by default, and must not be exposed
to a network.

## Reporting a vulnerability

Please report vulnerabilities privately via GitHub's "Report a vulnerability"
(Security → Advisories) on this repository rather than in a public issue.

## Design rules

- The container runs as a non-root user under a rootless engine; no
  `--privileged` in normal operation.
- Secrets (network passwords, API keys) stay out of git, logs and backups
  unless the backup is encrypted.
- External data is fetched directly from its upstream over HTTPS where the
  upstream supports it, with size and checksum sanity checks.
- HTTPS (optional, off by default) encrypts the connection; it is not
  authentication. Private keys, ACME account keys and the DNS-01 TSIG secret
  live only in `/data/tls` (mode 0600, directory 0700). They never appear in
  the config file, logs, the API or exports; the TSIG secret can be replaced
  or removed but not read back. Let's Encrypt (or the configured ACME
  directory) is contacted only in ACME mode.
- ACME HTTP-01 answers come from a separate challenge listener
  (`acme.http01_port`, default 8081) that serves nothing else, so port 80 can
  be forwarded to it without exposing the dashboard or API. It is the only
  listener that ignores `FSP_LISTEN`, so it is open only while an ACME order
  is in progress and closed between renewals (decision 24). Never forward a
  router port to the dashboard's own port. DNS-01 needs no open port and is
  the recommended challenge.
- Until the API has a login (#10), HTTPS settings are treated as untrusted
  input (decision 24, point 5). Certificate, key and CA files are read only
  from `/config/tls` (symlinks resolved, regular files of at most 1 MB). The
  ACME client connects only to global unicast addresses, checked after one
  name lookup and pinned for the connection, and reads at most 1 MiB of a
  response within 30 s. The RFC 2136 DNS server may be a private LAN address
  but not loopback, link-local (cloud metadata), multicast or broadcast, and
  only port 53 is used. Errors from files, ACME and DNS servers reach the API
  as generic messages; the details go to the log. Operator-only environment
  variables lift these limits for labs and tests:
  `FSP_ACME_ALLOW_PRIVATE_DIRECTORY=1` and `FSP_DNS01_ALLOW_ANY_PORT=1`.
