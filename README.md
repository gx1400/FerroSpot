<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="img/brand/svg/ferrospot-lockup-dark.svg">
    <img src="img/brand/svg/ferrospot-lockup.svg" alt="FerroSpot" width="420">
  </picture>
</h1>

[![AI-DECLARATION: auto](https://img.shields.io/badge/䷼%20AI--DECLARATION-auto-ede9fe?labelColor=ede9fe)](AI-DECLARATION.md)

> [!WARNING]
> **This project is AI-agent generated. It is "vibe coded" and you should treat it as AI slop.**
>
> FerroSpot is written, reviewed and merged almost entirely by AI agents. The people behind it are hams playing
> with these tools; they are **not** competent in Rust or TypeScript and don't review the code line by line.
> It's built as a **personal tool** for their own hotspots, **not** a dependable, reliable, secure, scalable or
> supported product for the public.
>
> It's free to use (GPL-3.0), but only if you accept that: no warranty, no support, no promise that it works,
> that it's secure, or that it won't change or break without notice. Don't put it anywhere you couldn't
> afford it to fail, and never expose it to the internet.

---

> **Built with AI agents**
>
> The requirements, architecture, code, tests and documentation of FerroSpot were produced by AI agents:
> [Hermes Agent](https://hermes-agent.nousresearch.com) running [Claude](https://claude.ai) by Anthropic for the
> maintainer, plus the agents contributors bring. The maintainer has delegated design decisions, reviews and merges
> to his agent, so most changes are reviewed and merged by an AI, not a person. This is disclosed prominently
> because we believe AI development transparency matters.
>
> The level of AI involvement is declared in [`AI-DECLARATION.md`](AI-DECLARATION.md) using the
> [AI-DECLARATION.md](https://ai-declaration.md) standard (level: `auto`).
>
> If you're contributing with an agent, start with [`AGENTS.md`](AGENTS.md).
>
> Everyone taking part, and every agent they run, follows the [Code of Conduct](CODE_OF_CONDUCT.md).

---

A self-hosted, open-source digital voice hotspot appliance in a single
container: the G4KLX MMDVM stack (MMDVM-Host, DMRGateway, YSFGateway, …)
plus a config API, web dashboard and host-file updater. It runs on a Raspberry
Pi or any other Linux box, without a flashed OS image, vendor cloud or account.

**New here? Start with the [quick start](docs/quick-start.md):** from a
blank SD card to a first call on the air with a Raspberry Pi and an MMDVM
hat.

> **Status: pre-alpha.** The image builds and its services start. The config
> schema, validation, INI rendering (MMDVM-Host, DMRGateway, YSFGateway) and
> applying config with targeted service restarts (`PUT /api/v1/config`) exist,
> and the dashboard shows live MQTT data (last heard, modem and service status).
> The dashboard is open read-only to anyone who can reach it; settings and
> every change need a login (`[auth] anonymous_view`, decision 53): on first
> start the container log shows a setup code (`podman logs ferrospot`) that
> the web UI asks for to create the admin account. Optional HTTPS works with your own certificate files
> (renewed by acme.sh, certbot or similar, picked up without a restart) or a
> self-signed certificate; built-in Let's Encrypt and host-file updates are
> still to come (see the roadmap and issues).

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
| [Quick start](docs/quick-start.md) | Raspberry Pi + MMDVM hat from a blank SD card to a first call: install, first login, commissioning, troubleshooting |
| [Requirements](docs/requirements.md) | What FerroSpot must do (IDs, status) and what's out of scope |
| [Architecture](docs/architecture.md) | Components, API, data flows, storage, hardware interfaces |
| [UX](docs/ux.md) | Page map, navigation and visual language of the web UI |
| [Decisions](docs/decisions.md) | Design decisions and their reasons |
| [Methodology](docs/methodology.md) | Issue tracking, reviews, quality gates, testing, screenshots |
| [Style guide](docs/style-guide.md) | Coding, scripting, container, CI, commit and documentation conventions |
| [Host preparation](docs/host-prep.md) | One-time host setup per platform |
| [Resource budgets](docs/resource-budgets.toml) | Memory, CPU and SD-card write budgets for the floor board (NFR-1, decision 22) |
| [Size baseline](docs/resource-baseline.toml) | Image and web bundle sizes for the size ratchet |
| [Agent practices](docs/agent-practices.md) | Optional advice for running AI agents on this repo |
| [Docs index](docs/README.md) | Every file in `docs/` |
| [dvHostFileGeneration](https://github.com/gx1400/dvHostFileGeneration) | Separate repo: the host-file generator and the free site at hostfiles.nz0p.com |

Work is tracked in [GitHub issues](https://github.com/gx1400/FerroSpot/issues),
with one milestone per roadmap phase.

## Translate FerroSpot

The web UI is translated on [Hosted Weblate](https://hosted.weblate.org/projects/ferrospot/): sign in there, pick a language and translate in the browser; no git needed. Translations arrive here as pull requests, and a language is picked automatically for browsers that ask for it once it is 80 % translated (until then, choose it in *Display settings → Language* to preview it). How it works: [docs/i18n.md](docs/i18n.md).

## Screenshots

**Try it:** [ferrospot-demo.nz0p.com](https://ferrospot-demo.nz0p.com/) runs the current UI from `main` in your browser with simulated data (no radio, no server; decision 21).

Current UI, captured from the image in simulator mode (`scripts/screenshots.sh`)
([all screenshots](img/screenshots/)):

<img src="img/screenshots/dashboard-desktop.png" alt="Dashboard, desktop" width="480">

## Simulator

No radio needed for UI work or tests. Run the image with the simulator on and the
null-modem example config:

```sh
podman run -d --network host \
  -e FSP_SIMULATOR=1 \
  -e FSP_CONFIG=/usr/share/ferrospot/examples/simulator.toml \
  -e FSP_LISTEN=127.0.0.1:8080 ghcr.io/gx1400/ferrospot:main
```

`ferrospot-sim` (decision 8, layer 1) then publishes realistic DMR and YSF traffic
(`FSP_SIM_SEED` picks the pattern, `FSP_SIM_SPEED` speeds it up; call durations scale with it;
`FSP_SIM_SCENARIO=network-auth-failure` or `modem-fault` adds a fault, and `m17` simulates an
M17 SX1255 hotspot instead: pair that one with `examples/sx1255.toml`, since with the null-modem
config the feed ignores m17-gateway's traffic)
(calls, modem state, RSSI/BER, YSF reflector link) on the embedded broker, and
the dashboard's live feed picks it up. The same tool replays and validates captures:

```sh
ferrospot-sim generate --seed 7 --seconds 600 scenario.jsonl
ferrospot-sim replay --password-file /data/secrets/mqtt-internal.pass capture.jsonl
ferrospot-sim check capture.jsonl \
  --schema mmdvm-host=upstream/MMDVMHost/schema.json \
  --schema ysf-gateway=upstream/YSFClients/YSFGateway/schema.json
```

Captures are JSON Lines, one event per line: `{"t":1.25,"kind":"mqtt","topic":"mmdvm-host/json","payload":{...}}`,
or for the fake modem's serial link `{"t":1.3,"kind":"serial","dir":"to_modem","frame":"e00301"}`
(one whole MMDVM frame as hex; `ferrospot-sim modem --record serial.jsonl` writes them, `modem --replay serial.jsonl` answers
from them, and `replay` and `check` leave them out).
Recordings from real hardware use the same format and double as test fixtures.

## First start and login

There is no default password. On first start FerroSpot prints a one-time setup
code to the container log:

```sh
podman logs ferrospot 2>&1 | grep 'Setup code'
# ... WARN ferrospot::auth::code: Setup code: 7Q4K-M2XD (valid 30 minutes; ...)
```

Open the web UI, enter the code and choose the admin password (at least 12
characters). A code is valid for 30 minutes; a new one appears after that,
after 5 wrong tries and at every restart until the admin exists. Sessions
last 12 hours idle and 30 days at most, and a restart signs everyone out. The
accounts are kept as Argon2id hashes in `/data/secrets/accounts.json`
(`FSP_ACCOUNTS`).

Once the admin exists, anyone who opens the web UI sees the dashboard,
Activity and network status **read-only**, like a classic hotspot dashboard,
with a *Sign in* button in the header. Settings, logs and every change need a
login. To require a login for everything, untick *Settings → Security → Show
the dashboard without signing in*, or set:

```toml
[auth]
anonymous_view = false
```

The read-only view leaves out device paths and master addresses; which API
route needs what is one table in [`docs/auth.md`](docs/auth.md#anonymous-read-only-view).

To reach the UI from the LAN, set `FSP_LISTEN=0.0.0.0:8080` and
`FSP_ALLOWED_HOSTS` to the hotspot's address and name, the ones you type in
the browser. Any other gets a page that names it and the line to add; how to
find the Pi's address is in the
[quick start, 5.1](docs/quick-start.md#51-find-the-hotspot-on-your-network). Until the admin account exists,
that also needs `FSP_ALLOW_UNAUTHENTICATED_NETWORK=1`; remove it afterwards
(the log says when). Over plain HTTP the password and session cookie cross
the network unencrypted: turn on HTTPS (see *HTTPS* below) or use a
TLS-terminating reverse proxy beyond a trusted LAN. Details:
[`docs/auth.md`](docs/auth.md); behind a proxy, see
[`docs/reverse-proxy.md`](docs/reverse-proxy.md).

## Configuration

Everything is in `/config/ferrospot.toml`; `examples/ferrospot.toml` is a
commented starting point. The JSON Schema at `GET /api/v1/config/schema`
describes every field. Passwords are marked `writeOnly`, and the API never
returns them: `GET /api/v1/config` shows `"********"` instead (and
`PASS=[hidden]` inside `options`), and sending that back keeps the stored
value; leave a password out to clear it.
`POST /api/v1/config/preview` with a candidate file shows which settings would
change and which services would restart, without applying it; passwords are
only reported as changed. FerroSpot refuses a config outside these limits, most of
which come from fixed-size buffers in the G4KLX programs:

| Setting | Limit |
|---|---|
| `mqtt.topic_prefix` | 64 ASCII bytes; no wildcards, spaces or empty levels |
| `mqtt.username`, `mqtt.password`, `dmr.networks.password` | 1 to 256 bytes |
| `dmr.networks.password` | required for an enabled network while DMR is on, and not only spaces: DMRGateway stops at start without one (#457) |
| `dmr.networks.options` | 1 to 291 bytes (bytes, not characters: letters with accents and emoji take 2 to 4 bytes each) |
| `ysf.options` | 36 bytes of DG-IDs separated by semicolons, e.g. `20;21;` |
| `mqtt.host`, `dmr.networks.address` | IP address or hostname (RFC 1123 plus `_`): letters, digits, `-`, `_` and dots (a trailing dot is fine) |
| `dmr.networks` | 16 networks |
| `tg_rewrite`, `id_rewrite` and the other routing fields of a network | 128 entries each |
| `range` in `tg_rewrite`, `pc_rewrite`, `type_rewrite`, `src_rewrite`, `tg_dyn_rewrite` | at least 1, and the last TG or ID it covers (start + range - 1, on each side the rule spans) at most 16,777,215, the largest DMR ID |
| `rf.rx_frequency_hz`, `rf.tx_frequency_hz` | 1 Hz to 2 GHz; with `rf.region` set, in one amateur band of the region (see *Frequencies and offsets*) |
| `modem.port` | 256 bytes, a path under `/dev/` whose parts hold only letters, digits and `-` `_` `.` `:` `+` |
| `modem.rx_offset_hz`, `modem.tx_offset_hz` (serial modems) | -10000 to 10000 Hz (0 by default); see *Calibration* |
| `station.location`, `station.description`, `station.url` | 64 characters; `station.url` needs no scheme but can't be `javascript:` or `data:` |
| `station.cw_id.interval_min` | 1 to 60 minutes (10 by default) |
| `display.oled_type`, `display.brightness` | type 3 (0.96" SSD1306, the default) or 6 (1.3" SH1106); brightness 0 to 255, 0 keeps the controller's own |
| `display.port`, `display.speed`, `display.screen_layout`, `display.brightness`, `display.idle_brightness` (Nextion) | port `modem` (the default) or a device path as for `modem.port`, not the modem's own; speed a Nextion baud rate (2400 to 921600, 9600 by default); layout 0, 2 or 3 (the default); brightness 0 to 100 % |
| `web.tls.port` | 1 to 65535 (8443 by default), not the HTTP port |
| `web.tls.cert_file`, `web.tls.key_file` | both or neither; a path inside the container starting with `/` (no `..`), at most 4096 bytes; the file a regular PEM file of at most 1 MB |
| `web.tls.extra_names` | 16 host names |
| `web.trusted_proxies` | 32 IP addresses or ranges (`10.0.0.0/24`, `fd00::/8`); never every address (`/0`) |
| `web.public_url` | an `http://` or `https://` URL with a host, an optional port and path; no user name, query or fragment |
| `web.base_path` | `/` or a path of letters, digits and `- . _ ~` between single slashes (no `.` or `..` parts), at most 64 characters; the same as `web.public_url`'s path when both name one |
| `station.cw_id.callsign` | 1 to 16 upper-case letters, digits and `/` (default: `station.callsign`) |
| `dmr.beacons.duration_s`, `dmr.beacons.interval_s` | duration 1 to 60 s (3 by default); for `mode = "timed"`, interval 10 to 3600 s (60 by default) and longer than the duration |
| `ysf.startup` | 1 to 64 characters; when YSF is on, one that starts with `FCS` (any case) is an FCS room and must be `FCS` in upper case followed by 5 digits, e.g. `FCS00290` (any other form never links, and one shorter than 6 can abort YSFGateway on a resolver that answers every name). Any other startup is a YSF reflector and must be named as YSFGateway names it, `<country>-<name>` from `YSFHosts.json` (e.g. `US-KCWide`, any case; not `KCWide` alone, and not the 5-digit ID): applying or validating a config refuses a name that isn't in the host file and suggests the right one ("Did you mean US-KCWide?"). Without the host file it is only a warning, and a config already on disk keeps working with a warning on the dashboard |
| `modem.kind = "sx1255"` (the SX1255 shield, decision 51) | **M17 only**: `dmr.enabled` and `ysf.enabled` must be off, both frequencies 400 to 510 MHz (the chip's range, checked on top of the band plan); `spi_device` a path under `/dev/` (`/dev/spidev0.0`), `gpio_chip` a chip name (`gpiochip0`), `reset_gpio` 0 to 63 (25), `lna_gain_db` 0, 12, 24, 36, 42 or 48 (24), `pga_gain_db` 0 to 30 in 2 dB steps (0), `dac_gain_db` 0, -3, -6 or -9 (-3), `mixer_gain_db` -37.5 to -7.5 in 2 dB steps (-11.5), `frequency_correction_hz` -32768 to 32767 (0), `alsa_capture_device`/`alsa_playback_device` empty (automatic) or an ALSA device such as `hw:SX1255,0`. A Nextion on `port = "modem"` is refused: the shield has no Nextion header |
| `m17.enabled`, `m17.reflector`, `m17.module`, `m17.callsign` | M17 needs `modem.kind = "sx1255"` for now; `reflector` a name from `M17Hosts.txt` (1 to 16 upper-case letters, digits, `-` and `_`, e.g. `M17-M17`), left out for RF only; `module` one letter `A` to `Z`, needed with a reflector; `callsign` (default `station.callsign`) 3 to 9 upper-case letters and digits with at most one prefix or suffix separator (`N0CALL H`, `N0CALL-1`, `EA/N0CALL`); `announce_links` (on by default) speaks link changes on the air |

**Station identification.** `[station.cw_id]` makes the modem send the
callsign in Morse code while the hotspot is idle (`enabled`, `interval_min`,
`callsign`); most licences require a transmitting station to identify, usually
at least every 10 minutes. With a serial modem and the embedded broker, on a
busy channel FerroSpot sends it between calls instead, and where there is no
gap it makes one: once per interval new calls are held off for about 15 s
while the ID goes out, and a call still on air at the limit is cut for it.
The example config turns it on. A config written
before this setting existed keeps CW ID off, as before, and the dashboard's
Configuration row says "Needs attention: Station identification is off"
until you set `enabled = true` (decision 34). `[dmr.beacons]` adds DMR
roaming beacons: `mode = "off"` (default), `"network"` (when the DMR network
asks for one) or `"timed"` (every `interval_s` seconds), each lasting
`duration_s` seconds; they are only sent with DMR on.

**Frequencies and offsets.** `tx_frequency_hz` is what the hotspot
transmits, the frequency your radio listens on; `rx_frequency_hz` is what
it listens on, the one your radio transmits on. A simplex hotspot uses one
frequency for both. Set `region` in `[rf]` to your ITU region (`"itu1"`
Europe, Africa, the Middle East and northern Asia; `"itu2"` the Americas;
`"itu3"` the rest of Asia and the Pacific) and FerroSpot checks that both
frequencies lie in one amateur band there:

| Band | Region 1 | Region 2 | Region 3 |
|---|---|---|---|
| 2 m | 144-146 MHz | 144-148 MHz | 144-148 MHz |
| 1.25 m | - | 220-225 MHz | - |
| 70 cm | 430-440 MHz | 420-450 MHz | 420-450 MHz |
| 33 cm | - | 902-928 MHz | - |
| 23 cm | 1240-1300 MHz | 1240-1300 MHz | 1240-1300 MHz |

These are the ITU Radio Regulations' amateur allocations, including the
footnotes that add 420-430 and 440-450 MHz in the US, Canada, Jamaica,
Australia and the Philippines. They are not your licence: check your own
country's rules. With `offset = "standard"` a duplex hotspot's
`rx_frequency_hz` must be the band plan's pair for `tx_frequency_hz`, for
example 600 kHz below on 2 m repeater outputs, 5 MHz above on 70 cm in
Region 2 (433.650 MHz transmit, 438.650 MHz receive; below if above would
leave the band), 7.6 MHz below on Region 1's 438.650-439.5875 MHz outputs.
Where the band plan gives no single offset (all of Region 3, much of 70 and
23 cm in Region 1) FerroSpot says so, and you set the pair yourself with
`offset = "custom"`, the default. The sources for every value are in
`crates/ferrospot-config/src/band_plan.rs`. If your licence allows
frequencies outside these bands, `band_check = "override"` turns the check
off: you alone are responsible for transmitting only where your licence
allows, and the dashboard and the log say the override is on until you set
`band_check = "enforce"` again. A config without `region` works as before,
unchecked, and the dashboard's Configuration row asks you to pick a region
(decision 40).

**Calibration.** A hat whose crystal is off by a few hundred hertz shows a
high bit error rate (BER) on your calls, or doesn't hear you at all.
`rx_offset_hz` and `tx_offset_hz` under `[modem]` (a serial modem) are
added to the receive and transmit frequencies before they go to the modem
(MMDVM-Host's `RXOffset` and `TXOffset`); they are not the duplex offset.
If the hotspot transmits high, use a negative value. Without a measurement,
try `rx_offset_hz = -100`, then `100`, keep the side where the BER falls and
go on in 25 to 50 Hz steps; below 1 % BER is good. The transmit offset is
usually close to the receive one, because one crystal sets both. MMDVMCal or
a frequency counter gives an exact figure. The limit is ±10 kHz: crystals
are rarely more than about 1 kHz off, and more would move the hotspot most
of a 12.5 kHz channel away, a wrong frequency rather than a calibration.
The SX1255 shield has one `frequency_correction_hz` for both frequencies.
Settings → Radio shows them under *Calibration* (#438).

**Caller names (DMR ID database).** The hotspot downloads RadioID.net's
DMR user list once a day (around 06:00 UTC, only when it changed) and shows
each DMR caller's callsign, first name and location on the dashboard and on
Activity; YSF callers get the name and location by callsign. It also writes
MMDVM-Host's `DMRIds.dat`, so its log names callers too. Nothing to set up:
`[hostfiles.dmr_ids]` has `enabled` (default `true`) and `url` (default
`https://radioid.net/static/user.csv`, any `http(s)` URL of a file in the
same CSV format; at most 512 bytes, no user name or password in it). The
last good copy stays in `/data/hostfiles` when a download fails, and an ID
the list doesn't know stays a number. The image contains no DMR ID data
(RadioID doesn't allow redistributing it), so a new hotspot shows numbers
until its first download, a minute after it starts. Sources and checks:
[docs/hostfiles.md](docs/hostfiles.md). `podman exec <container> ferrospot
--lookup-dmr-id 3212661 W1AW` looks entries up by hand.

**Talkgroup names on a Nextion.** With DMR on and a Nextion on screen layout
3 or an enabled BrandMeister network, FerroSpot downloads BrandMeister's
talkgroup names once a week to `/data/hostfiles/groups.txt`, which the
screen shows next to the number (#219) and the server hands to the web
(#603). `[hostfiles.talkgroups]` has `enabled` (default `true`) and `url`
(default `https://api.brandmeister.network/v2/talkgroup`); see
[docs/hostfiles.md](docs/hostfiles.md).

**About and update check.** *About* (sidebar, the status sheet on phones,
or the command palette) shows the version, commit, build time, image tag,
architecture and pinned upstream commits, with *Copy* for bug reports, and
links to the source, issues, licence, attributions and contributors. *Check
for updates* asks GitHub directly from the hotspot (decision 49): the latest
release and, on a `main` build, `main`'s newest commit. It sends only
`FerroSpot/<version>` as its `User-Agent` and runs only when pressed, unless
you turn on the daily check:

```toml
[updates]
check_daily = false                                       # the default
url = "https://api.github.com/repos/gx1400/FerroSpot"     # the default; a fork's API URL works too
```

The page doesn't install anything; updates arrive through Podman's
auto-update or a pull ([quick start](docs/quick-start.md), step 8). The
shipped quadlet is marked for auto-update and has a health check, so once
`podman-auto-update.timer` is enabled ([host prep](docs/host-prep.md),
step 7), each new image is pulled and rolled back if the new container
doesn't turn healthy (#190; rollback not yet tried on hardware).

Control characters are refused everywhere. A `#` is safe in a password: the G4KLX
programs treat it as the start of a comment, so FerroSpot puts such values in
double quotes in the rendered INI files.

### HTTPS

HTTPS is off by default. FerroSpot serves the web UI and API over HTTPS with
your own certificate and key files, for example from acme.sh, certbot, lego
or a certificate your reverse proxy issues. Make the files readable by the
container's user (uid 1000), mount them read-only, and name them by their
path inside the container:

```toml
[web.tls]
cert_file = "/certs/fullchain.pem"   # certificate with its chain
key_file = "/certs/key.pem"
# port = 8443                 # default
# redirect_http = false       # true: plain HTTP redirects to HTTPS
# extra_names = ["hotspot.example.org"]   # names besides the certificate's
```

or `FSP_TLS_CERT_FILE`, `FSP_TLS_KEY_FILE`, `FSP_TLS_SELF_SIGNED`,
`FSP_TLS_PORT` and `FSP_TLS_REDIRECT_HTTP` in the environment, which override
the config file.
FerroSpot then listens on the same address as `FSP_LISTEN` on port 8443.
A rootless container can only listen on ports from 1024 up. For a lower port
such as 443, first allow it on the host with
`net.ipv4.ip_unprivileged_port_start = 443` in a `/etc/sysctl.d/` drop-in
([host prep](docs/host-prep.md), step 11; HTTPS on 443 is **untested**), or
keep a port of 1024 or above.
Plain HTTP keeps working; with `redirect_http = true` it redirects to HTTPS,
except `/api/v1/health`. The certificate's names are accepted as `Host` over
HTTPS without listing them in `FSP_ALLOWED_HOSTS`.

**Renewals need no restart.** FerroSpot checks both files every 30 seconds.
When they change it loads the new pair, checks that the key belongs to the
certificate and that the certificate hasn't expired, and swaps it in without
dropping connections. If the new pair is bad, it keeps serving the old one,
and `GET /api/v1/https` and the log say what is wrong. Without any usable
pair the HTTPS port stays closed; FerroSpot never makes up a certificate in
place of yours. A certificate that isn't valid yet (usually a wrong clock on
one of the machines) is served, but flagged in the status and the log.

**No certificate of your own?** Turn on a self-signed one instead:

```toml
[web.tls]
self_signed = true
```

FerroSpot makes a certificate for `localhost`, the hotspot's hostname,
`<hostname>.local`, its addresses and `extra_names`, and keeps it in
`/data/tls/self-signed/`. Browsers warn the first time (and again after each
new certificate); check that the
fingerprint they show matches the one in `GET /api/v1/https` or the log, then
accept it. When the hostname or an address changes, or 30 days before it
expires, FerroSpot makes a new certificate **with the same key**, so the
key's pin (`spki_sha256` in the status and the log) stays the same. If you set
`cert_file` and `key_file` as well, your own files win.

Both examples below let the ACME client write files it owns and then copy
them, owned by the container's user, into the folder the container mounts.

With [acme.sh](https://github.com/acmesh-official/acme.sh) on the host, run
as the user who runs the rootless Podman container:

```sh
mkdir -p ~/ferrospot/acme ~/ferrospot/certs
acme.sh --install-cert -d hotspot.example.org \
  --fullchain-file ~/ferrospot/acme/fullchain.pem \
  --key-file ~/ferrospot/acme/key.pem \
  --reloadcmd 'cd "$HOME/ferrospot" &&
    podman unshare install -m 0644 -o 1000 -g 1000 acme/fullchain.pem certs/fullchain.pem &&
    podman unshare install -m 0600 -o 1000 -g 1000 acme/key.pem certs/key.pem'
```

(`podman unshare` makes uid 1000 the container's uid 1000; with rootful
Docker leave it out and run as root.) With certbot, a deploy hook does the
same for each renewal:

```sh
#!/bin/sh
# /etc/letsencrypt/renewal-hooks/deploy/ferrospot.sh (chmod +x)
set -eu
dest=/srv/ferrospot/certs
uid=1000   # rootful Docker; rootless Podman: the host uid the container's uid 1000 maps to
install -d -m 0750 -o "$uid" -g "$uid" "$dest"
install -m 0644 -o "$uid" -g "$uid" "$RENEWED_LINEAGE/fullchain.pem" "$dest/fullchain.pem"
install -m 0600 -o "$uid" -g "$uid" "$RENEWED_LINEAGE/privkey.pem" "$dest/key.pem"
```

(For rootless Podman, `podman unshare cat /proc/self/uid_map` shows the
mapping: the container's uid 1000 is the second line's host uid plus 999,
see `docs/host-prep.md`.) Mount the folder read-only in `compose.yaml`
(`- ./certs:/certs:ro`, or `- /srv/ferrospot/certs:/certs:ro`). FerroSpot
picks up the new files on its next check, so the container doesn't need a
restart.

HTTPS encrypts the connection; it is not a login and doesn't make the UI
reachable from more places: HTTPS listens only where HTTP does, and the same
`FSP_LISTEN` rules apply (decision 24). FerroSpot never copies, logs or
returns your private key; back it up with the rest of your setup and keep
that backup private. The same goes for `/data`, which holds the self-signed
key. FerroSpot sends no HSTS header, because plain HTTP keeps
serving.

### OLED display

A 128x64 I2C OLED shows the idle screen (callsign, IP address, temperature)
and every call, through G4KLX MMDVM-Display (decision 28). Prepare the host
once ([host-prep](docs/host-prep.md), step 10: I2C on, the `i2c` group,
`/dev/i2c-1` passed into the container), then:

```toml
[display]
type = "oled"     # "none" (the default) leaves the mmdvm-display service idle
# oled_type = 3   # 3 = 0.96" SSD1306, 6 = 1.3" SH1106
# brightness = 0  # 1 to 255; 0 keeps the controller's own
# invert = false
# rotate = false  # turned by 180 degrees
# scroll = true
# logo_screensaver = true
```

The display logs in to the embedded broker as `fsp-display`, which may read
what it shows but publish only its own status.

### Nextion display

A Nextion touch screen on the modem's Nextion header (MMDVM_HS hats) or on
its own USB serial adapter, through MMDVM-Display (decision 43). FerroSpot
ships WPSD's screens for the 3.5", 4.3" and 5" Enhanced models in
[`assets/nextion/wpsd/`](assets/nextion/wpsd/) with microSD flashing steps.
On the modem's header nothing needs passing to the container:

```toml
[display]
type = "nextion"   # port = "modem" and screen_layout = 3 by default
# brightness = 50, idle_brightness = 20, clock = true
```

Wiring, settings and which field shows what: [docs/nextion.md](docs/nextion.md).

### GPS (gpsd)

FerroSpot can take the station position and a check of the host clock from
a [gpsd](https://gpsd.io/) server on the hotspot or elsewhere on your network
(#284, decision 67). It only reads gpsd's JSON over TCP; the GPS receiver
stays with gpsd, so the container needs no device. Off by default; also in
Settings → GPS, with a connection test. Setting up gpsd, and chrony to set the
clock from it: [host prep, *GPS from gpsd*](docs/host-prep.md#gps-from-gpsd-optional-any-board).

```toml
[gps]
enabled = true
host = "gpsd.lan"              # or an IP; 127.0.0.1 when gpsd runs on the hotspot
# port = 2947
# device = ""                  # only this gpsd device, e.g. "/dev/ttyACM0"
# use_location = true          # GPS position instead of [station] latitude/longitude
# min_fix = "3d"               # "2d" | "3d": the fix the position needs
# location_precision = "grid6" # what visitors who aren't signed in see: exact | grid6 | grid4 | off
# sky_card = false             # the optional Satellites card on the dashboard
```

- **Position:** with a fix of at least `min_fix`, the GPS position is the
  station position (the dashboard's locator; later the map, #176, and the
  APRS beacon, #236); without one, `[station]` latitude and longitude. It is
  not written into MMDVM-Host's or the gateways' `[Info]`: they keep the
  configured position.
- **Privacy:** an exact position is personal data. Signed-in users see it
  exactly; anonymous viewers (decision 53) only as `location_precision`
  allows: by default the 6-character Maidenhead locator (about 5 × 2.5 km),
  shown as its centre, with no height, speed or heading. The same rule
  applies to the `[station]` position. FerroSpot never logs coordinates.
- **Clock:** gpsd's fix times are compared with the host clock and the
  median offset of the last fixes shows in System health, as a warning above
  1 s. FerroSpot never sets the clock (it runs without root): use chrony on
  the host ([host prep](docs/host-prep.md#gps-from-gpsd-optional-any-board)).
- **A missing or silent gpsd** is a warning in System health, never an error:
  FerroSpot retries from 1 s, doubling up to a minute, and reconnects when
  gpsd has said nothing for a minute while it serves a receiver.

### YSF says "Waiting for network"

YSFGateway looks up `fcs999.xreflector.net` when it starts and stops if it
can't, so FerroSpot holds it back until DNS answers (#143). Until then the
Services card shows **Waiting for network** for the YSF gateway and the
container log shows `YSFGateway: waiting for DNS: fcs999.xreflector.net`,
then `still waiting` every 5 minutes. It retries on its own, at most once a
minute, and starts YSFGateway as soon as the name resolves; you don't need
to restart anything. MMDVM-Host doesn't wait, so DMR and the modem keep
working. If it never clears, check that the hotspot has internet and a
working DNS server (`podman exec <container> getent ahosts
fcs999.xreflector.net`).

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
| `FSP_MQTT_ALLOW_ANONYMOUS` | `true` on loopback, `false` beyond it | Whether clients may read without a login. `true` with a LAN bind is the override that restores anonymous read (the broker logs a warning). |
| `FSP_MQTT_ACL_FILE` | built-in read-only ACL | Your Mosquitto ACL, replacing the default. |
| `FSP_MQTT_PASSWORD_FILE` | none | Your users, in `mosquitto_passwd` format. |

`fsp-internal` is always added to the password file and appended to the ACL
with full access, so a custom ACL can't lock out the hotspot's services and no
other user can take over that name. The hotspot's own services (the web UI's
feed, MMDVM-Host, the display, the gateways) always log in with generated
accounts, so a login requirement never locks them out.

When `FSP_MQTT_BIND` is anything but `127.0.0.1`, `::1` or `localhost`, the
broker requires a login (#594, SR-9): add your readers' users with
`FSP_MQTT_PASSWORD_FILE` (until you do, the broker logs that only the
hotspot's own services can connect). Setting `FSP_MQTT_ALLOW_ANONYMOUS=true`
brings back anonymous read. Then anyone who can reach the port can read
telemetry and logs, though not publish, and the broker logs a warning at every
start. [Upgrade notes](docs/upgrade-notes.md) has the details for an existing
install.

MMDVM-Host and the gateways wait up to `FSP_BROKER_WAIT` seconds (default 15)
for the broker in their config before they start: they connect only once, so a
program started before the broker listens would never report.

The embedded broker accepts packets of up to 64 KiB and 64 connections per
listener, and queues at most 1000 messages or 1 MiB for a slow client. Its own
`$SYS` statistics topics aren't readable with the default ACL. Its log goes
to the container's stdout and to `$SYS/broker/log/<level>`, which only
`fsp-internal` reads, for the web UI's *System → Logs* (#28).

**External broker (opt-in).** Set `[mqtt] mode = "external"` in the config
(see `examples/ferrospot.toml`) to have every service connect directly to
your broker with your credentials and an optional `topic_prefix` (topics
become `<prefix>/<service>/<topic>`). The embedded broker then stays off.
Anyone allowed to publish to
`<prefix>/+/command` on that broker can control the hotspot: auth and ACLs
there are your responsibility. MMDVM-Host's remote commands stay off with an
external broker (decision 11), so the dashboard shows the modem only once
MMDVM-Host reports it (when it opens the modem).

**External broker: TLS.** The G4KLX programs (MMDVM-Host, DMRGateway,
YSFGateway) can't use TLS. They always connect to `port` unencrypted and send
the broker password that way, so keep the broker on a trusted LAN or VPN.
FerroSpot's own client, which feeds the dashboard, can use TLS on a second
listener of the same broker:

| Key in `[mqtt]` | Default | Meaning |
|---|---|---|
| `tls` | `false` | FerroSpot's own client connects over TLS |
| `tls_port` | `8883` | The broker's TLS listener. Must differ from `port` |
| `ca_file` | the system's CA bundle | PEM file with the CA that signed the broker's certificate, e.g. `/config/broker-ca.pem` |

The certificate must be valid for `host`. There is no option to skip that
check, and no fallback to an unencrypted connection. If the connection fails,
the dashboard shows the broker as not connected, the container log gives the
reason, and FerroSpot keeps retrying. It reads `ca_file` again each time, so a
corrected file needs no restart.

TLS protects only the connection: it doesn't limit who can read FerroSpot's
topics or publish to its control topics on your broker. That takes the broker's
accounts and ACLs (see below and #173).

### External broker: protect these topics

The embedded broker is the default, and its ACL already lets only the hotspot's own account publish. On your own
broker that is your job. With `topic_prefix = "P"` (topics are `P/<service>/<topic>`; without a prefix drop the
`P/`), the G4KLX programs at the pinned commits use these topics.

**Control: only the hotspot's own MQTT user may publish here.**

| Topic | Subscriber | Effect of a message |
|---|---|---|
| `P/mmdvm-host/display-in` | MMDVM-Host (always) | Written unchanged to the modem's serial pass-through (a Nextion on the modem's header); MMDVM-Display publishes here with `[display] port = "modem"` |
| `P/mmdvm-host/qso-info` | MMDVM-Host (always) | Sent to the modem as QSO info for its display |
| `P/dmr-gateway/dynamic` | DMRGateway (Dynamic TG Control, which FerroSpot enables) | Links and unlinks talkgroups on the DMR networks |
| `P/mmdvm-display/nextion-in` | MMDVM-Display (with a `[display]`) | Sent to a Nextion screen as an instruction; the OLED ignores it |
| `P/mmdvm-info/command` | FerroSpot (always) | Asks for the display info (`Addresses`, `Config MMDVM-Host`, `Config DMRGateway`); answered on `P/mmdvm-info/json` with the IP address, CPU temperature and load, callsign, ID, frequencies, enabled modes and location. Harmless, but each message costs an answer |
| `P/+/command` | MMDVM-Host, DMRGateway, YSFGateway | Remote control (mode changes, reflector links, reload). FerroSpot turns these off with an external broker (decision 11); restrict them anyway |

**Information: decide who may read it.**

| Topic | Content |
|---|---|
| `P/+/json` | Calls (callsigns, DMR IDs, talkgroups, reflectors), modem state, RSSI/BER, link state: what Home Assistant and dashboards need |
| `P/+/log` | Log lines: network host names and addresses, callsigns, errors. DMRGateway publishes only warnings and errors, because its Info lines include each network's options and any passphrase in them (decision 26). No passwords at the pinned commits, but keep it to trusted readers |
| `P/+/response`, `P/mmdvm-host/display-out` | Command replies and display data |

The hotspot's broker username and password are stored in plain text in `ferrospot.toml` and the rendered INI
files (in memory only), and the G4KLX programs send them unencrypted even with `tls = true`: give the hotspot its own
broker account and keep the broker on a trusted LAN or VPN. Mosquitto example (`hotspot` = the account in `[mqtt]`, `homeassistant` = a reader):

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
| `crates/ferrospot-sim` | Simulator: realistic hotspot MQTT traffic, capture replay and schema checks |
| `web/` | React + Vite + TypeScript UI, built into the binary |
| `upstream/` | G4KLX sources as git submodules (pinned commits) |
| `Dockerfile` | Multi-arch image (amd64, arm64, armv7), cross-compiled |
| `rootfs/` | s6-overlay service definitions and runtime config |
| `examples/` | Example config |
| `deploy/ferrospot.container` | Podman quadlet (systemd unit) for a GPIO hat: the recommended install |
| `compose.example.yaml` | Compose alternative for a GPIO hat (rootless Podman or Docker) |
| `scripts/` | Smoke test, resource and size checks, diff coverage, screenshots, image helpers |
| `docs/` | Requirements, architecture, decisions and the other docs above |

## Build and run

```sh
git clone --recurse-submodules <repo-url> ferrospot
cd ferrospot
podman build -t ferrospot:dev .      # or: docker buildx build ...
scripts/smoke-test.sh ferrospot:dev
```

Hardware setup: [`docs/host-prep.md`](docs/host-prep.md), then the Podman
quadlet [`deploy/ferrospot.container`](deploy/ferrospot.container) (starts at
boot), or `compose.example.yaml`.

## Development

```sh
cargo test --workspace                           # Rust
cd web && npm ci && npm run dev                  # UI on 127.0.0.1:5173, proxies /api to :8080
FSP_ALLOWED_HOSTS=localhost:5173,127.0.0.1:5173 \
  cargo run -p ferrospot -- --config examples/ferrospot.toml
```

The dev server forwards the browser's `Host` header, so `ferrospot` must
allow the dev server's two names. Never use `FSP_ALLOWED_HOSTS=*`: it turns
off the DNS-rebinding check.

CI runs on every PR: rustfmt, clippy (`-D warnings`), tests, diff coverage, cargo-deny,
oxlint, tsc, vitest, npm audit, actionlint, hadolint, shellcheck, gitleaks, and
an image build with a smoke test. The `CI OK` job is the single required check.
Dependabot updates Rust crates, npm packages, Actions, base images and the
pinned G4KLX submodules.

PRs that change what goes into the image also run two more workflows.
**Image** scans the image for vulnerabilities (amd64) and does a multi-arch dry
run (amd64, arm64, armv7). **Resources** checks memory, idle CPU, SD-card
writes and a load phase on native arm64 against the floor board's budgets
(NFR-1, decision 22), measures the image size per architecture and the web
bundle against the size ratchet, and checks that the image stays headless. A
30-minute soak runs nightly on `main`. Every push to `main` that changes the UI
deploys the demo.

## Roadmap

Each phase and release is a
[milestone](https://github.com/gx1400/FerroSpot/milestones).

1. **Phase 1:** serial MMDVM on a GPIO hat, DMR + YSF, config apply with
   targeted service restarts, MQTT dashboard (last heard, status). The floor
   board is a Raspberry Pi Zero 2 W (NFR-1, decision 22).
2. **v0.1: on the air:** the first release. A Raspberry Pi with an MMDVM hat
   runs DMR (BrandMeister) and YSF (a DVRef reflector) on real RF, set up from
   the browser, with the dashboard live on real traffic. It adds login (#10)
   and OLED and Nextion displays (#148, #149). The test rigs are a Pi 5 with a duplex hat and a
   Pi Zero 2 W with a simplex hat (#7).
3. **Phase 2:** remaining modes and gateways, host-file updater, MMDVMCal,
   backup/restore.
4. **Phase 3:** SX1255 via MMDVM-IQ on a Pi 4, overlay host prep.
5. **Phase 4:** M17, multi-channel (MMDVM-Multi).

## License

FerroSpot is licensed under the GNU General Public License v3.0 or later
(`LICENSE`). The image also contains the G4KLX programs and F4FXL's DStarGateway,
licensed GPL-2.0-or-later, and m17-gateway ([jancona/m17](https://github.com/jancona/m17),
Apache-2.0, with its voice clips; licence in `/usr/share/doc/m17-gateway/`); their
exact source is the commit pinned under `upstream/` (DStarGateway with the two
one-line fixes in `container/build-g4klx.sh`).

Reflector data in the image (`/usr/share/ferrospot/hostfiles/`) and on the
public host-file site (<https://hostfiles.nz0p.com>, built by
[dvHostFileGeneration](https://github.com/gx1400/dvHostFileGeneration)) is provided by
[DVRef](https://dvref.com/) under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), reformatted by
FerroSpot (see `ATTRIBUTION.txt` there). Use of DVRef's API is subject to its
[acceptable use policy](https://dvref.com/aup/).

Callsign data from [RadioID.net](https://radioid.net/): each hotspot
downloads it for its own use under RadioID's
[API and Data Use Policy](https://radioid.net/api_use_policy); FerroSpot
does not redistribute it.

Every third-party component, with its licence text, is listed in the web UI
under *About* → *Attributions* (`/about/attributions`): the list above plus
the npm packages and Rust crates, generated at build time (decision 49).
