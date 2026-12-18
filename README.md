# FerroSpot

A self-hosted, open-source digital voice hotspot appliance in a single
container: the G4KLX MMDVM stack (MMDVM-Host, DMRGateway, YSFGateway, …)
plus a config API, web dashboard and host-file updater. It runs on a Raspberry
Pi or any other Linux box, without a flashed OS image, vendor cloud or account.

> **Status: pre-alpha.** The image builds and its services start. The config
> schema, validation, INI rendering (MMDVM-Host, DMRGateway, YSFGateway) and
> applying config with targeted service restarts (`PUT /api/v1/config`) exist.
> The dashboard feed, host-file updates and authentication are still to come
> (see the roadmap and issues). Don't expose the API to a network yet.

## Design

- **One image, one container.** s6-overlay v3 supervises every service as the
  non-root user `ferrospot`; run it under rootless Podman or Docker.
- **One config file** (`/config/ferrospot.toml`, JSON Schema at
  `GET /api/v1/config/schema`) is the source of truth. All INI files are
  rendered from it.
- **MQTT, not log scraping.** Current MMDVM-Host and the gateways log only to
  MQTT; an embedded, loopback-only Mosquitto feeds the dashboard.
- **No vendor proxy.** Host files and network APIs are fetched directly from
  their upstreams, with user-overridable URLs.

## Documentation

| | |
|---|---|
| [Requirements](docs/requirements.md) | What FerroSpot must do (IDs, status) and what's out of scope |
| [Architecture](docs/architecture.md) | Components, API, data flows, storage, hardware interfaces |
| [Decisions](docs/decisions.md) | Design decisions and their reasons |
| [Methodology](docs/methodology.md) | Issue tracking, reviews, quality gates, testing, screenshots |
| [Host preparation](docs/host-prep.md) | One-time host setup per platform |
| [dvHostFileGeneration](https://github.com/gx1400/dvHostFileGeneration) | Separate repo: the host-file generator and the free site at hostfiles.nz0p.com |

Work is tracked in [GitHub issues](https://github.com/gx1400/FerroSpot/issues),
with one milestone per roadmap phase.

## Screenshots

**Try it:** [ferrospot-demo.nz0p.com](https://ferrospot-demo.nz0p.com/) runs the current UI from `main` in your browser with simulated data (no radio, no server; decision 21).

Current UI, captured from the image in simulator mode (`scripts/screenshots.sh`)
([all screenshots](img/screenshots/)):

<img src="img/screenshots/dashboard-desktop.png" alt="Dashboard, desktop" width="480">

## Simulator

No radio needed for UI work or tests. Run the image with the simulator on and the
null-modem example config:

```sh
podman run -d --network host -e FSP_SIMULATOR=1 \
  -e FSP_CONFIG=/usr/share/ferrospot/examples/simulator.toml \
  -e FSP_LISTEN=127.0.0.1:8080 ghcr.io/gx1400/ferrospot:main
```

`ferrospot-sim` (decision 8, layer 1) then publishes realistic DMR and YSF traffic
(`FSP_SIM_SEED` picks the pattern, `FSP_SIM_SPEED` speeds it up; call durations scale with it)
(calls, modem state, RSSI/BER, YSF reflector link) on the embedded broker, and
the dashboard's live feed picks it up. The same tool replays and validates captures:

```sh
ferrospot-sim generate --seed 7 --seconds 600 scenario.jsonl
ferrospot-sim replay --password-file /data/secrets/mqtt-internal.pass capture.jsonl
ferrospot-sim check capture.jsonl \
  --schema mmdvm-host=upstream/MMDVMHost/schema.json \
  --schema ysf-gateway=upstream/YSFClients/YSFGateway/schema.json
```

Captures are JSON Lines, one event per line: `{"t":1.25,"kind":"mqtt","topic":"mmdvm-host/json","payload":{...}}`.
Recordings from real hardware use the same format and double as test fixtures.

## Configuration

Everything is in `/config/ferrospot.toml`; `examples/ferrospot.toml` is a
commented starting point. The JSON Schema at `GET /api/v1/config/schema`
describes every field. FerroSpot refuses a config outside these limits, most of
which come from fixed-size buffers in the G4KLX programs:

| Setting | Limit |
|---|---|
| `mqtt.topic_prefix` | 64 ASCII bytes; no wildcards, spaces or empty levels |
| `mqtt.username`, `mqtt.password`, `dmr.networks.password` | 1 to 256 bytes |
| `mqtt.host`, `dmr.networks.address` | IP address or hostname (RFC 1123 plus `_`): letters, digits, `-`, `_` and dots (a trailing dot is fine) |
| `dmr.networks` | 16 networks |
| `tg_rewrite`, `id_rewrite` and the other routing fields of a network | 128 entries each |
| `range` in `tg_rewrite`, `pc_rewrite`, `type_rewrite`, `src_rewrite`, `tg_dyn_rewrite` | at least 1, and the last TG or ID it covers (start + range - 1, on each side the rule spans) at most 16,777,215, the largest DMR ID |
| `rf.rx_frequency_hz`, `rf.tx_frequency_hz` | 1 Hz to 2 GHz |
| `modem.port` | 256 bytes, a path under `/dev/` whose parts hold only letters, digits and `-` `_` `.` `:` `+` |
| `station.location`, `station.description`, `station.url` | 64 characters; `station.url` needs no scheme but can't be `javascript:` or `data:` |
| `web.https.extra_names` | 16 names or addresses |
| `web.https.acme.domains` | 1 to 10 domain names (a `*.` wildcard needs `dns-01`); with `dns-01`, each inside `acme.dns.zone` |
| `web.https.acme.directory_url` | `https://` only, 2048 bytes |
| `web.https.cert_file`, `key_file`, `acme.ca_file` | A file in `/config/tls`: a name such as `cert.pem` (or `site/cert.pem`), or the full path `/config/tls/cert.pem`; no `..`, 4096 bytes |
| `web.https.acme.directory_url` host | Not `localhost` or a loopback, private, CGNAT, link-local or unspecified IP address, unless `FSP_ACME_ALLOW_PRIVATE_DIRECTORY=1` is set in the container's environment |

Control characters are refused everywhere. A `#` is safe in a password: the G4KLX
programs treat it as the start of a comment, so FerroSpot puts such values in
double quotes in the rendered INI files.

## HTTPS

HTTPS is optional and **off by default**: the dashboard and API work over
plain HTTP as before. Turn it on under **System → HTTPS** in the dashboard
(the `[web.https]` table in the config file; it will move to the settings page
with #33). When HTTPS is on, plain HTTP keeps serving too; sending plain HTTP
visitors to HTTPS is a separate opt-in setting (`redirect_http`, default off).
The health check (`/api/v1/health`) is never redirected. The design choices
are recorded in [decision 24](docs/decisions.md) (Optional HTTPS).

| Mode | What you get | What you need |
|---|---|---|
| Self-signed certificate | Works offline, made and renewed by FerroSpot (397 days, renewed 30 days before expiry) for `localhost`, the host name, `<host>.local`, the station's addresses and any extra names. Browsers warn once: compare the fingerprint shown in the dashboard. | Nothing |
| My own certificate files | Any certificate and key you have, e.g. from your own CA. Checked every 30 s, so replacing the files is enough. | PEM files in `./config/tls` on the host (`/config/tls` in the container) that uid 1000 can read |
| Let's Encrypt (ACME) | A certificate every browser trusts, renewed automatically (default 30 days before expiry), with backoff after a failure | A domain name, and either a DNS server that accepts RFC 2136 updates signed with a TSIG key (`dns-01`, recommended), or port 80 on your public address forwarded to the challenge port (`http-01`, see below) |

- **Port:** 8443 by default (`port`), on the same address as `FSP_LISTEN`.
  While `FSP_LISTEN` is loopback (the default), HTTPS is reachable from this
  machine only, like plain HTTP, and HTTPS never reaches further than plain
  HTTP does. **HTTPS is not authentication:** it encrypts the connection but
  lets anyone who reaches the port use the API. The rules for exposing the
  API beyond loopback (#10) are the same for both.
- **Names:** the certificate's names are accepted as `Host` headers on the
  HTTPS listener, so no `FSP_ALLOWED_HOSTS` entry is needed for them. The
  plain HTTP listener never accepts them: a public ACME name can't reach the
  API over plain HTTP.
- **HTTP-01 needs an open port, so prefer DNS-01.** The ACME server checks
  `http://<domain>/.well-known/acme-challenge/...` on port 80. FerroSpot
  answers on a separate challenge listener (`acme.http01_port`, default
  8081, every address). It is open only while a certificate is being
  requested with `http-01`: it opens just before FerroSpot tells the ACME
  server the answers are ready and closes as soon as the check has passed or
  failed, so it is closed in the weeks between renewals. While it is open
  the HTTPS panel shows "Challenge listener open on :8081". It serves
  nothing but the answers for that order: no dashboard, no API, 404 for
  everything else. Forward port 80 on your router to that port only. **Never forward the dashboard's port** (`FSP_LISTEN`): its API has no
  authentication yet (#10). `dns-01` needs no open port at all.
- **Let's Encrypt** is contacted only in ACME mode. The directory URL is a
  setting (`acme.directory_url`), so Let's Encrypt staging or another ACME CA
  works too; `acme.ca_file` trusts a private CA's server certificate.
- **Restrictions while the API has no login (#10):** anyone who can reach the
  API can change these settings, so FerroSpot limits what they can make it do.
  Certificate, key and CA files are read only from `/config/tls` (`./config/tls`
  on the host): the path must stay inside it after symlinks are followed, and
  must be a regular file of at most 1 MB. Any problem with such a file shows
  as one message, "FerroSpot can't use this … file"; the log says what is
  wrong. The ACME client connects only to public (global unicast)
  addresses: no loopback, private, CGNAT, link-local, documentation,
  benchmarking, multicast or other special-purpose address, and no IPv6
  outside `2000::/3`, nor Teredo, 6to4 or documentation blocks inside it. An
  IPv6 address that carries an IPv4 one (IPv4-mapped, NAT64) is judged by
  that IPv4 address. It resolves the server's name once,
  refuses it if any address is one of those, and connects only to the
  addresses it checked, so a DNS answer that changes in between (DNS
  rebinding) can't get around it. This applies to every URL the ACME server
  sends too. The settings form already refuses `localhost` and such IP
  addresses in the directory URL. For a private ACME server on your LAN, set
  `FSP_ACME_ALLOW_PRIVATE_DIRECTORY=1` in the container's environment (the
  API can't set it). The RFC 2136 DNS server is usually on your LAN, so **private
  addresses are allowed by design**, with no setting to change. FerroSpot
  resolves the server's name once and refuses loopback, unspecified,
  link-local (this includes the 169.254.169.254 cloud metadata address),
  multicast and broadcast addresses (also inside IPv6), then sends the update
  only to the address it checked. It uses port 53 only, so the setting can't
  be used to probe other ports; if your server really listens elsewhere, set
  `FSP_DNS01_ALLOW_ANY_PORT=1` in the container's environment. The ACME
  client reads at most 1 MB of any response, and the whole response must
  arrive within 30 seconds. Errors from the ACME and DNS servers and connection
  errors show without the servers' own words: those go to the log only.
- **DNS-01** (RFC 2136): set the server, zone, TSIG key name and algorithm
  (`hmac-sha256` or `hmac-sha512`) in the form, and paste the TSIG secret
  into its own field. The secret is stored in `/data/tls/rfc2136-tsig.key`
  (mode 0600), never in the config file, and is never shown again.
- **Files:** everything lives in `/data/tls` (`FSP_TLS_DIR`), private keys at
  mode 0600. Nothing there appears in logs, the API or exports.
- **Problems** show in the dashboard with what to do next. A failed renewal
  keeps the current certificate in use; **Try again now** retries at once.
- **Environment overrides** (for headless setups; the dashboard shows which
  settings they fix): `FSP_HTTPS_MODE` (`off`, `self_signed`, `files`,
  `acme`), `FSP_HTTPS_PORT`, `FSP_HTTPS_REDIRECT_HTTP` (`true`/`false`),
  `FSP_HTTPS_CERT_FILE`, `FSP_HTTPS_KEY_FILE`.
- **Lab opt-ins** (container environment only; the API can't set them; each
  logs a warning at startup while set):
  - `FSP_ACME_ALLOW_PRIVATE_DIRECTORY=1`: lets the ACME client reach a
    private or loopback ACME server, and the DNS-01 server be loopback or
    link-local. Lab use only (e.g. a private CA or Pebble).
  - `FSP_DNS01_ALLOW_ANY_PORT=1`: lets DNS-01 updates go to a port other than
    53. Lab use only (e.g. a test DNS server on a high port).

## MQTT

Status and logs flow over MQTT. Topics are `<service>/<topic>`, e.g.
`mmdvm-host/json`, `mmdvm-host/log`; each service also subscribes to its
`command` and `display-in` topics, which control the hotspot.

**Embedded broker (default).** Mosquitto inside the container. Only the
internal service account `fsp-internal` (password generated on first start,
`/data/secrets/mqtt-internal.pass`) may publish; every other client is
read-only. Environment overrides:

| Variable | Default | Meaning |
|---|---|---|
| `FSP_MQTT_BIND` | `127.0.0.1` | Listen address. A specific LAN IP adds a listener beside loopback; `0.0.0.0` listens everywhere. |
| `FSP_MQTT_PORT` | `1883` | Listen port (change it if the host already runs a broker). |
| `FSP_MQTT_ALLOW_ANONYMOUS` | `true` | Set `false` to require a login. |
| `FSP_MQTT_ACL_FILE` | built-in read-only ACL | Your Mosquitto ACL, replacing the default. |
| `FSP_MQTT_PASSWORD_FILE` | none | Your users, in `mosquitto_passwd` format. |

`fsp-internal` is always added to the password file and appended to the ACL
with full access, so a custom ACL can't lock out the hotspot's services and no
other user can take over that name. If you bind beyond loopback, securing the
broker (users, ACL) is up to you: without a login, anyone who can reach the port
can read telemetry and logs (the broker logs a warning), though not publish.

The embedded broker accepts packets of up to 64 KiB and 64 connections per
listener, and queues at most 1000 messages or 1 MiB for a slow client. Its own
`$SYS` statistics topics aren't readable with the default ACL.

**External broker (opt-in).** Set `[mqtt] mode = "external"` in the config
(see `examples/ferrospot.toml`) to have every service connect directly to
your broker with your credentials and an optional `topic_prefix` (topics
become `<prefix>/<service>/<topic>`). The embedded broker then stays off. The
G4KLX programs don't support TLS, and anyone allowed to publish to
`<prefix>/+/command` on that broker can control the hotspot: auth and ACLs
there are your responsibility. MMDVM-Host's remote commands stay off with an
external broker (decision 11), so the dashboard shows the modem only once
MMDVM-Host reports it (when it opens the modem).

### External broker: protect these topics

The embedded broker is the default, and its ACL already lets only the hotspot's own account publish. On your own
broker that is your job. With `topic_prefix = "P"` (topics are `P/<service>/<topic>`; without a prefix drop the
`P/`), the G4KLX programs at the pinned commits use these topics.

**Control: only the hotspot's own MQTT user may publish here.**

| Topic | Subscriber | Effect of a message |
|---|---|---|
| `P/mmdvm-host/display-in` | MMDVM-Host (always) | Written unchanged to the modem's serial port (display pass-through) |
| `P/mmdvm-host/qso-info` | MMDVM-Host (always) | Sent to the modem as QSO info for its display |
| `P/dmr-gateway/dynamic` | DMRGateway (Dynamic TG Control, which FerroSpot enables) | Links and unlinks talkgroups on the DMR networks |
| `P/+/command` | MMDVM-Host, DMRGateway, YSFGateway | Remote control (mode changes, reflector links, reload). FerroSpot turns these off with an external broker (decision 11); restrict them anyway |

**Information: decide who may read it.**

| Topic | Content |
|---|---|
| `P/+/json` | Calls (callsigns, DMR IDs, talkgroups, reflectors), modem state, RSSI/BER, link state: what Home Assistant and dashboards need |
| `P/+/log` | Log lines: network host names and addresses, callsigns, errors. No passwords at the pinned commits, but keep it to trusted readers |
| `P/+/response`, `P/mmdvm-host/display-out` | Command replies and display data |

The hotspot's broker username and password are stored in plain text in `ferrospot.toml` and the rendered INI
files, and the G4KLX programs can't use TLS: give the hotspot its own broker account and keep the broker on a
trusted network. Mosquitto example (`hotspot` = the account in `[mqtt]`, `homeassistant` = a reader):

```text
user hotspot
topic readwrite P/#

user homeassistant
topic read P/+/json
```

## Layout

| Path | What |
|---|---|
| `crates/ferrospot-config` | Config model, validation, JSON Schema, INI renderers |
| `crates/ferrospot` | `ferrospot` binary: REST API, embedded web UI |
| `web/` | React + Vite + TypeScript UI, built into the binary |
| `upstream/` | G4KLX sources as git submodules (pinned commits) |
| `Dockerfile` | Multi-arch image (amd64, arm64, armv7), cross-compiled |
| `rootfs/` | s6-overlay service definitions and runtime config |
| `examples/` | Example config |
| `compose.example.yaml` | Rootless run example for a GPIO hat |

## Build and run

```sh
git clone --recurse-submodules <repo-url> ferrospot
cd ferrospot
podman build -t ferrospot:dev .      # or: docker buildx build ...
scripts/smoke-test.sh ferrospot:dev
```

Hardware setup: [`docs/host-prep.md`](docs/host-prep.md), then
`compose.example.yaml`.

## Development

```sh
cargo test --workspace                           # Rust
cd web && npm ci && npm run dev                  # UI on 127.0.0.1:5173, proxies /api to :8080
FSP_ALLOWED_HOSTS=localhost:5173,127.0.0.1:5173 \
  cargo run -p ferrospot -- --config examples/ferrospot.toml
scripts/pebble-test.sh                           # ACME tests against Pebble + Knot (Docker)
```

The dev server forwards the browser's `Host` header, so `ferrospot` must
allow the dev server's two names. Never use `FSP_ALLOWED_HOSTS=*`: it turns
off the DNS-rebinding check.

CI runs on every PR: rustfmt, clippy (`-D warnings`), tests, cargo-deny,
oxlint, tsc, vitest, npm audit, actionlint, hadolint, shellcheck, gitleaks, and
an image build with a smoke test. The `CI OK` job is the single required check.
The Rust job also runs the ACME tests against Pebble (Let's Encrypt's test
server) and a Knot DNS server, both pinned by digest, with coverage; nothing
talks to the real Let's Encrypt.
Dependabot updates Rust crates, npm packages, Actions, base images and the
pinned G4KLX submodules.

## Roadmap

1. **Phase 1:** serial MMDVM (GPIO hat on a Pi 3/4), DMR + YSF, config apply
   with targeted service restarts, MQTT dashboard (last heard, status).
2. **Phase 2:** remaining modes and gateways, host-file updater, MMDVMCal,
   backup/restore, authentication.
3. **Phase 3:** SX1255 via MMDVM-IQ on a Pi 4, overlay host prep.
4. **Phase 4:** M17, multi-channel (MMDVM-Multi), displays.

## License

FerroSpot is licensed under the GNU General Public License v3.0 or later
(`LICENSE`). The image also contains the G4KLX programs, licensed GPL-2.0-or-later;
their exact source is the commit pinned under `upstream/`.

Reflector data in the image (`/usr/share/ferrospot/hostfiles/`) and on the
public host-file site (<https://hostfiles.nz0p.com>, built by
[dvHostFileGeneration](https://github.com/gx1400/dvHostFileGeneration)) is provided by
[DVRef](https://dvref.com/) under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), reformatted by
FerroSpot (see `ATTRIBUTION.txt` there). Use of DVRef's API is subject to its
[acceptable use policy](https://dvref.com/aup/).
