# Security policy

FerroSpot is pre-release. The web UI and every API route except
`GET /api/v1/health` need a login (#10, [`docs/auth.md`](docs/auth.md)): there
is no default password. On first start, FerroSpot prints a one-time **setup
code** to the container log; the first visitor needs it to create the admin
account. The API never returns stored secrets.

- `FSP_LISTEN` binds to `127.0.0.1` by default. Once an admin account exists,
  any address works (decision 41). Before that, an address other than loopback
  needs `FSP_ALLOW_UNAUTHENTICATED_NETWORK=1`, because the first-run setup page
  is then open to the network (it still needs the setup code). Without it the
  server refuses to start and stays down until the container restarts with a
  fixed value (the radio services keep running).
- Loopback is not private on a shared host. The container uses host networking,
  so every local user and every other container with host networking can reach
  the API. They still need to sign in.
- Over plain HTTP on a network, the password and the session cookie travel
  unencrypted. Beyond a trusted LAN, turn on HTTPS with your own certificate
  or a self-signed one (README, *HTTPS*; #100) or use a TLS-terminating reverse proxy that sends
  `X-Forwarded-Proto: https`, so the cookie gets `Secure`.
- HTTPS is not authentication. It listens only on `FSP_LISTEN`'s address, so
  the rules above apply to it unchanged (decision 24).

## Reporting a vulnerability

Please report vulnerabilities privately via GitHub's "Report a vulnerability"
(Security → Advisories) on this repository rather than in a public issue.

Hardening, crash and denial-of-service findings may go in a public issue
without step-by-step exploit detail. Anything that gives access without
signing in, discloses a stored secret or changes what the station transmits
is handled in a private advisory until it is fixed (decision 100). The threat
model and the security requirements are in
[`docs/security.md`](docs/security.md).

## Listening beyond loopback

Before the admin account exists, the server refuses an `FSP_LISTEN` address
other than loopback unless `FSP_ALLOW_UNAUTHENTICATED_NETWORK=1` is set (see
above); with the override it starts and logs a warning. Besides the login,
two checks guard the API from web pages in a browser:

- a `Host` allowlist against DNS rebinding: loopback names, the listen address
  and the names in `FSP_ALLOWED_HOSTS`;
- `Origin` and `Sec-Fetch-Site` checks that refuse cross-site requests to
  `/api/*`.

Every request that changes something also needs the session's CSRF token, and
the session cookie is `SameSite=Strict`. Failed logins are rate-limited per
address and per account.

## Design rules

- The container runs as a non-root user under a rootless engine; no
  `--privileged` in normal operation.
- Secrets (network passwords, API keys) stay out of git, logs and backups
  unless the backup is encrypted.
- TLS keys: with own certificate files (`[web.tls]`) the private key stays
  the user's file, mounted into the container (read-only is enough).
  FerroSpot keeps it in memory only, and never copies it, logs it, returns it
  from the API or puts it in an export. The
  key's path is write-only in the API like other secret-looking settings.
- The self-signed key (`[web.tls] self_signed`) is FerroSpot's own: it lives
  in `/data/tls/self-signed/key.pem` (folder 0700, file 0600), is never
  logged, returned by the API or exported, and stays the same across
  renewals so pins keep working. Treat a copy of `/data` as holding a
  private key. Whether FerroSpot's backups (#12) include it, so a restore
  keeps the pin, or leave it out, so a restore makes a new key and hubs pair
  again, is open until backups exist. ACME keys (#100) aren't covered yet.
- The G4KLX programs read passwords from their INI files. FerroSpot renders
  those files into `/run/ferrospot/rendered`, readable only by the service
  user, and never into `/data`. `/run/ferrospot` is in memory if a tmpfs is
  mounted on it or on `/run` (as in `compose.example.yaml`), and otherwise a
  private directory in the container's `/dev/shm`. If neither is in memory, FerroSpot refuses to render
  and the radio services stay idle. A host with swap can still write tmpfs pages
  to disk: turn swap off or encrypt it if that matters to you.
- `/config/ferrospot.toml` holds the same passwords in plain text (mode 0600).
  Protect it, and any copy you make of `/config`.
- External data is fetched directly from its upstream over HTTPS where the
  upstream supports it, with size and checksum sanity checks.
