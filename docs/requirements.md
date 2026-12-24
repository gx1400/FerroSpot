# Requirements

What FerroSpot must do, and what it deliberately won't. Each requirement has an
ID so issues and PRs can reference it (e.g. "implements FR-3"). Status reflects
`main`. Work on a requirement is tracked as GitHub issues under the matching
phase milestone (see [methodology](methodology.md)).

Status: ✅ done · 🟡 partial · ⬜ not started

## Goal

A self-hosted, open-source replacement for the Pi-Star / WPSD appliance layer:
a **single container image** that runs the G4KLX MMDVM stack with a config API,
web dashboard and host-file updater on any Linux box (Raspberry Pi, other ARM
SBCs, x86 mini PCs), without a flashed OS image, vendor cloud or account.

## Functional requirements

| ID | Requirement | Phase | Status |
|---|---|---|---|
| FR-1 | **Single multi-arch image** (amd64, arm64, armv7; armv6 best effort or dropped) running the G4KLX programs under s6-overlay. | 1 | ✅ builds and starts; armv6 not supported |
| FR-2 | **Hardware profiles.** Serial MMDVM modems over GPIO UART or USB. | 1 | 🟡 config model; untested on hardware |
| FR-3 | SX1255 / SoapySDR boards via MMDVM-IQ over UDP. | 3 | ⬜ |
| FR-4 | CC1200 / M17 via m17-gateway. | 4 | ⬜ |
| FR-5 | **One schema-validated config file** (`/config/ferrospot.toml`) as the only source of truth; JSON Schema served by the API. | 1 | ✅ |
| FR-6 | **Render every INI file** from that config (MMDVM-Host, DMRGateway, YSFGateway, then P25/NXDN/D-Star/APRS/DAPNET gateways, MMDVM-IQ). | 1–3 | 🟡 MMDVM-Host, DMRGateway, YSFGateway, MMDVM-Display |
| FR-7 | **Apply config**: validate first, render, then restart only the affected services. | 1 | ✅ API (`PUT /api/v1/config`, preview with `POST /api/v1/config/preview`); UI editor still to come |
| FR-8 | **Modes**: DMR + YSF first; then D-Star, P25, NXDN, POCSAG, FM; M17 later. | 1–4 | 🟡 DMR/YSF services present |
| FR-9 | **Dashboard**: last heard, talkgroup/reflector activity, modem state, RSSI/BER, service health, fed from MQTT and pushed to the browser (Server-Sent Events). | 1 | ✅ against the simulator: status (feed, modem, mode, YSF link), per-service last message, last heard with live duration, BER and RSSI/loss; the snapshot also carries firmware, modem connection/port, overflows, per-mode state, DMR network login state and RX/TX frequency (#37, shown by #38); the typed stream `/api/v1/stream` (#146, decision 44) adds call/modem/link/service/health/config/apply events, replay after a reconnect and an hour of in-memory history, and the web UI reads it (#146 part 2: changes decoded one by one and rendered once per batch, no polling of health or config status, the Activity page starts from the server's history); untested on hardware |
| FR-10 | **Host-file updater**: scheduled fetch of DMR IDs and talkgroup lists directly from each upstream, and of reflector lists (YSF/P25/NXDN/M17/URF, DMR networks) from the project's host-file site `hostfiles.nz0p.com`, built from DVRef by dvHostFileGeneration; hotspots never call DVRef (maintainer, #431, 2026-12-20). Decision 87: the hotspot takes the canonical `reflectors.json` every 6 h with a per-hotspot offset and conditional GET, and renders the per-gateway files itself with the pinned `dvhostfiles` crate; snapshot bundled in the image for an offline first start. URLs in config and overridable (a self-hosted generator); checksum/size sanity checks; atomic swap; last good copy kept. Sources: [host files](hostfiles.md). | 2 | 🟡 DMR IDs from RadioID.net (#184, decision 42): daily conditional download, sanity checks, atomic swap, last good copy, `DMRIds.dat` rendered; talkgroups and the reflector fetch to do (#11; method in decision 87, #431) |
| FR-11 | **Calibration and firmware**: MMDVMCal; `stm32flash` for hats behind an opt-in maintenance mode. | 2 | 🟡 RX and TX frequency offsets in `[modem]` and Settings → Radio (#438); MMDVMCal (#14) and `stm32flash` not yet |
| FR-12 | **Backup and restore** of config and state as one file (replaces cloud sync). | 2 | ⬜ |
| FR-12a | **Import a Pi-Star or WPSD Classic backup** (the tool's own config zip). One shared reader for the G4KLX INI files in the legacy layout these tools write, plus one adapter per tool, turns the backup into a draft `ferrospot.toml` and a report of each source key: mapped, ignored (with the reason) or unknown. Nothing is applied until the user confirms a preview. The draft passes the normal validation, including the DMR ID check and its suggested fix (#490), and every change to what the hotspot transmits is listed for the user to confirm. Secrets from the backup go into the config and are never shown, logged or returned (NFR-4). The upload stays in memory. Host-system files in the backup (Wi-Fi, host name, network) are listed but not imported. WPSD Palisade backups, and anything else unrecognised, are refused until a real sample exists. Formats were learned from the tools' sources only (clean room, AGENTS.md). | 2 | ⬜ |
| FR-13 | **Authentication** for the dashboard and API; no default open admin. Sessions for people, scoped API keys for machines and hubs (decision 33, `docs/auth.md`). | 2 | ⬜ (admin login in v0.1, #10) |
| FR-14 | **Host prep docs/scripts** per platform: Pi UART + Bluetooth, I2S slave overlay and SPI for SX1255, udev rules for stable device names. | 1, 3 | 🟡 Pi UART tested on Pi 5 and Zero 2 W (GPIO hats), Pi 4 USB modem tested, Pi 4 GPIO UART probe only; SX1255 overlay and SPI, tested for receive ([host-prep](host-prep.md)) |
| FR-15 | **Multi-channel** via MMDVM-Multi; **displays** (Nextion serial, OLED I2C). Displays moved up (decision 28): OLED in v0.1 (#148), Nextion in v0.1 (#149, decision 43). | 4 | 🟡 OLED, Nextion |
| FR-16 | **External MQTT broker** option (opt-in) with credentials and topic prefix, and optional TLS for FerroSpot's own client (the G4KLX programs can't use TLS). | 1 | ✅ config + service wiring |
| FR-17 | **Simulator and captures**: simulate MQTT, the MMDVM serial modem and audio; real-hardware captures double as test fixtures. | 1 | 🟡 MQTT synthesis, replay, schema checks, the fake modem and serial captures (record and replay) done, scrubbed MQTT captures from the test beds as fixtures (DMR, YSF, D-Star; #7); serial recordings from real hardware, RF calls and audio to do |
| FR-18 | **Runs anywhere, one pane for many radios** (decision 32, `docs/fleet.md`): complete on an SBC with a radio HAT and needing nothing else; the same image on a VM, Docker host or Kubernetes; any instance can enroll other instances as nodes and show and configure them in one UI (fleet overview when there are several radios, each radio's own pages when you click in, today's UI when there is one). Nodes stay on the air without the hub. | 4 | ⬜ (today's UI and API keep a radio context, see fleet.md) |
| FR-19 | **Station identification**: a hotspot that can transmit identifies itself as licences require: CW ID (`[station.cw_id]`: on/off, interval in minutes, default 10, callsign defaulting to the station's) and DMR roaming beacons (`[dmr.beacons]`: off, network or timed). New configs have CW ID on; an existing config without the setting keeps CW ID off (NFR-12) and the dashboard warns "station identification is off" (decision 34). | 1 | 🟡 config, rendering and warning; untested on hardware with FerroSpot's own keys (the INI keys were checked on the test beds, #7); the CW ID timer (decision 92) keeps the interval on a busy channel, so #7's CW ID row can be re-checked ([rig test](rig-tests/cw-id-timer.md)) |
| FR-20 | **Band check and standard offsets**: `[rf] region` (`itu1`/`itu2`/`itu3`) checks that the transmit and receive frequencies lie in one amateur band of the region (2 m, 1.25 m, 70 cm, 33 cm, 23 cm, from ITU RR Article 5); `offset = "standard"` requires a duplex hotspot's receive frequency to be the band plan's pair for its transmit frequency (IARU region plans, national plans where cited; no offset where none is sourced); `band_check = "override"` turns the check off with a standing warning. Checked on `PUT /api/v1/config` and on load. A config without a region loads unchanged and the dashboard asks for one (NFR-12, decision 40). | 1 | 🟡 config, validation and warnings (#172); Radio settings page (duplex switch, live offset, override dialog) waits for #40/#125 |

## Non-functional requirements

| ID | Requirement |
|---|---|
| NFR-1 | **Light on SBCs**: runs smoothly on the floor board, the less capable of the Raspberry Pi 3B+ and the Pi Zero 2 W, which is the Zero 2 W (512 MB RAM shared with the OS, four Cortex-A53 cores at 1 GHz, SD card). Memory, CPU, image size, web bundle size and SD-card writes stay low and predictable, within budgets the `Resources` workflow checks (decision 22, [`resource-budgets.toml`](resource-budgets.toml)): whole container ≤ 128 MiB steady and ≤ 192 MiB peak under load (32 SSE clients, a config apply with restarts, a 128 KiB PUT); `ferrospot` RSS ≤ 40 MiB; ≤ 1 MiB written to `/data` and `/config` per 10 minutes; compressed image per architecture and gzipped web bundle at most 10% over [the baseline](resource-baseline.toml); idle CPU ≤ 1% of one GitHub `ubuntu-24.04-arm` core, a proxy for 5% of a Zero 2 W core. The limits are enforced in CI. The first real-board measurements (Pi Zero 2 W and Pi 5, 2026-12-19, #195) are within all of them, with the load phase and the soak still unmeasured on a board: the stack takes about 33 MiB RSS and 2.6% of one Zero 2 W core while relaying traffic (numbers in [`resource-budgets.toml`](resource-budgets.toml)). The Pi runs headless: no display, keyboard or browser on it, so its budgets cover the server side only, and the image carries no display, GUI, font or sound stack and no service that needs a terminal (exceptions only in [`container/headless-allowlist.txt`](../container/headless-allowlist.txt)). No Node.js at runtime (UI is static files embedded in the Rust binary). |
| NFR-2 | **Rootless**: runs under rootless Podman/Docker and as a non-root user in the image. No `--privileged`; anything needing more (stm32flash, real-time scheduling for the IQ path) is an explicit opt-in mode. |
| NFR-3 | **No vendor proxy, no phone-home**: every external source is fetched from its upstream, with the URL in config. No account required. Reflector data: hotspots never call DVRef; they fetch from the project's host-file site (`hostfiles.nz0p.com`, a mirror of DVRef's CC BY data built by dvHostFileGeneration), with the URL in config so a self-hosted generator can replace it (maintainer, #431, 2026-12-20; the method is decision 87). |
| NFR-4 | **Secrets** never appear in git, logs, exports or API responses (decision 36). Rendered INI files, which must hold passwords for the G4KLX programs, exist only in memory (mode 0600), never in `/data`, backups or exports (decision 16). INI values reject control characters (no key injection). |
| NFR-5 | **Reproducible upstreams**: G4KLX programs built from pinned submodule commits; bumps are deliberate PRs with an upstream diff summary. |
| NFR-6 | **Supply chain**: base images pinned by tag + digest, Actions by commit SHA; cargo-deny, npm audit, gitleaks and an image scan in CI. |
| NFR-7 | **Licensing**: GPL-3.0-or-later for FerroSpot; corresponding-source offer for the bundled GPLv2 G4KLX programs. |
| NFR-8 | **Timing**: the IQ path must not be CPU-throttled; benchmark on the target board before claiming support. |
| NFR-9 | **Networking**: `--network host` by default (many gateway UDP ports); API and embedded broker listen on loopback by default. |
| NFR-10 | **Hardware honesty**: anything not tested on real hardware is labelled "untested". |
| NFR-11 | **Excellent user experience** for hams who are not software specialists: the Pi is headless and used from another device on the network, so every route loads quickly and updates smoothly on a low-end phone, the API and live feed answer promptly from the floor board (NFR-1), everything from first start to logs and recovery can be done from that device without a screen or keyboard on the Pi, messages are in plain language and say what to do next, applying a config shows progress and the result, there are no dead ends, and the UI works with a keyboard, a screen reader and on a phone. Checked in every PR review; a CI gate is planned in #95. |
| NFR-12 | **Upgrades without manual steps**: updating the image never requires changing container options, compose files or the host. New options are optional and have safe fallbacks. |
| NFR-13 | **No test coverage gaps**: every changed code path, including error paths, is exercised by a test. Enforced in CI (#72): coverage floors for Rust and the web UI, and a diff-coverage check that every changed coverable line is covered (see [methodology](methodology.md#coverage)), and the PR's path → test table is checked in review; paths testable only in a container or on hardware are listed in the PR with the reason. |
| NFR-14 | **Every user-facing text can be translated** ([i18n](i18n.md), decision 57): UI text, accessible names, and the API's errors and diagnostics (as codes with parameters) go through the message catalogue; dates, times and numbers follow the user's locale; layouts survive longer text and right-to-left languages. English is the source and fallback; translations are built into the image, never fetched at runtime. |
| NFR-15 | **Security**: FerroSpot meets the security requirements SR-1 to SR-19 in the [security model](security.md) (decisions 100 to 102). Issues and PRs cite the SR they touch, and every PR review checks the model's review list. |

## Out of scope (for now)

- Cloud sync, hosted accounts, community/social features, telemetry to any vendor.
- A new modem protocol or a rewrite of MMDVMHost.
- Flashing whole OS images.

## Source

Derived from the project brief (`OpenHotspot-Handoff.md`, OpenHotspot being the
working title) and the baseline [decisions](decisions.md).
