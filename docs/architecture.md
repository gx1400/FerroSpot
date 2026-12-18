# Architecture

How FerroSpot is put together. Parts marked *(planned)* don't exist on `main`
yet; see [requirements](requirements.md) for status and the
[decisions](decisions.md) for why things are this way.

## Overview

```
+----------------------------- one container (non-root user `ferrospot`) -----------------------------+
|  s6-overlay v3                                                                                       |
|   +-- ferrospot (Rust: REST API + embedded web UI)                                                   |
|   |     config.toml --validate--> render INI --> /data/rendered/*.ini --> s6-svc restart (planned)   |
|   |     MQTT --> websocket --> dashboard (planned)                                                   |
|   +-- mosquitto (embedded, loopback by default; off in external-broker mode)                         |
|   +-- MMDVM-Host --MQTT--> broker                                                                    |
|   |     +-- [Modem] serial: /dev/ttyAMA0 | /dev/serial/by-id/...                                     |
|   |     +-- [Modem] udp:    127.0.0.1:3334 <--> MMDVM-IQ --SoapySDR--> SX1255 (Phase 3)              |
|   +-- DMRGateway, YSFGateway (Phase 1); P25/NXDN/D-Star/APRS/DAPNET gateways (Phase 2)               |
|   +-- host-file updater (planned, Phase 2)                                                           |
+------------------------------------------------------------------------------------------------------+
  host: overlays (UART / I2S / SPI), udev rules, --network host, device passthrough, rootless engine
```

## Components

| Component | Where | Role |
|---|---|---|
| `ferrospot-config` | `crates/ferrospot-config` | Config model (`model.rs`), TOML loading, validation (`validate.rs`), config mistakes by line and column with a masked excerpt and how to fix them (`diagnostic.rs`, NFR-11), JSON Schema (schemars), INI writer that rejects control characters (`ini.rs`), INI renderers (`render.rs`: MMDVM-Host, DMRGateway with per-network routing rules, YSFGateway; `render_all` produces only the files for enabled modes). Pure library, golden-file tested. |
| `ferrospot` | `crates/ferrospot` | Binary: axum HTTP server; `apply.rs` (config apply), `feed.rs` (MQTT status feed). JSON API under `/api/v1`, the built web UI (`web/dist`, embedded with rust-embed) everywhere else. Listens on `FSP_LISTEN` (default `127.0.0.1:8080`, warns if non-loopback while authentication is absent). `host.rs` enforces the `Host` / HTTP/2 `:authority` allowlist (DNS-rebinding defence; rejects duplicate `Host` and mismatched authority; a request without `Host` passes, because browsers always send one): loopback names on the listen port (omitted port matches `:80`, or `:443` for HTTPS), the listen IP if specific, plus `FSP_ALLOWED_HOSTS` (comma-separated; no port = any port; `*` disables), plus the HTTPS port and the current certificate's names while HTTPS serves. `tls/` is the optional HTTPS listener (#100; see "Certificates" below). |
| `ferrospot-sim` | `crates/ferrospot-sim` | Simulator (decision 8). Layer 1, MQTT traffic: `run` publishes endless seeded DMR/YSF traffic, `replay` publishes a JSONL capture in real time (timestamps rewritten, optional topic prefix; only `*/json` topics unless `--allow-control-topics` adds the control topics; retained only for link events on the gateway topics; at most 64 KiB per line and 100,000 records), `generate` writes a scenario, `check` validates a capture against upstream `schema.json` files. Simulates DMRGateway's network login and YSFGateway's link too; network YSF calls come from the linked reflector. In the image as the s6 service `ferrospot-sim` (`FSP_SIM_SEED`, `FSP_SIM_SPEED`), idle unless `FSP_SIMULATOR=1` (pair with `/usr/share/ferrospot/examples/simulator.toml`, a null-modem config). Layer 2, fake modem: `modem` speaks the MMDVM serial protocol (versions 1 and 2) on a pseudo-terminal (`--link` gives it a fixed path) or over UDP (`--udp`), so MMDVM-Host runs its real modem path without hardware. `--fault` and `--silent-after` reproduce the modem problems MMDVM-Host reports. It is a command-line tool, not an s6 service, and doesn't simulate RF calls yet. FerroSpot's own config reaches it only through the terminal's `/dev/...` path; UDP needs a hand-written MMDVM-Host INI. |
| Web UI | `web/` | React + Vite + TypeScript, built to static files at image build time. No router library: `routes.ts` (route table, pure matching) and `location.ts` (History API, `useSyncExternalStore`) serve `/` (dashboard), `/activity`, `/links`, `/config`, `/profiles`, `/system` and `/simple` (kiosk view, no header); other paths get a not-found page. Deep links rely on the server answering every non-API path with `index.html`. The site header holds the station callsign slot, the main nav (`aria-current` on the current page), a global "applying / restarting services" status region (`serviceActivity.ts`) and a theme toggle; in-app navigation moves focus to the page's `h1`. Design tokens (tones, spacing, type) are CSS custom properties in `tokens.css`. Dark mode follows `prefers-color-scheme` unless the user picks light or dark: the choice is saved in `localStorage` and set as `data-theme` on `<html>`, and `public/theme-init.js`, a blocking external script (the CSP forbids inline scripts), applies it before the first paint. The dashboard (`pages/Dashboard.tsx`): Radio (modem, mode, YSF link), Services, Last heard, and System (backend, config, live feed, HTTPS; one "All OK" line while healthy, expanded and moved to the top when degraded). System also holds the HTTPS panel (`HttpsPanel.tsx`, `https.ts`, `useHttps.ts`: status, certificate details, last problem, settings form, write-only TSIG secret, "Try again now"); it moves to the config or system page once those are filled in (#40, #28). Cards are built from the tile kit in `web/src/tiles/` (#34), which has no runtime dependencies: `Tile` (titled region with header actions, body, footer, and a skeleton plus `aria-busy` while loading), `TileBoundary` (one error boundary per tile, so a crash replaces that tile with a "Try again" card and leaves the rest up; it retries on its own when the data the tile reads changes, its `resetKey`, and logs one `console.error` line naming the tile and the error), `StatusChip` (tone colour, per-tone icon and the state in text), `Stat`/`StatGroup` (labelled figures in a description list), `Sparkline` (inline SVG that stretches with CSS instead of measuring the layout, with a text summary for screen readers; geometry in the pure `sparkline.ts`) and `Callsign` (monospace, `translate="no"`, with the DMR ID). Kit components are memoised, and the 1 s clock (`ticker.ts`) reaches only the leaf components that show a time; styles are in `tiles/tiles.css`. `api.ts` (REST, re-fetched every 30 s and on window focus, 10 s timeout), `feed.ts` and `stream.ts` (EventSource on `/api/v1/status/stream`; when the browser gives up after an error reply, reconnects with backoff from 1 s to 15 s), `connection.ts` (one shared feed for the whole app, opened by the shell on every page, and whether the hotspot can be reached: API requests report contact through `contact.ts`, a network error, timeout or 502/504 counts as lost, and a health probe retries with the same backoff until the hotspot answers; after 2 s without contact, a sticky `role="alert"` banner at the top of every page, kiosk view included, says so with a next step and a *Try now* button, the Radio, Services and Last heard tiles are marked *Not live* with a `StatusChip`, and both go away by themselves once the feed opens or sends a frame again, announced in a polite live region), `status.ts`/`format.ts` (pure display mapping, unit-tested). Every REST reply and SSE frame passes a hand-written decoder (`decode.ts`, no schema library) before the UI sees it: wrong types reject the payload (a bad frame keeps the last good snapshot and the Live feed row says so), text from the air or the network loses control and BiDi characters and is cut to 128 characters, the config error is one line, the config mistakes (`errors`, at most 20, as `diagnostic.rs` sends them) and their `more` count are checked field by field, and the services map keeps at most 64 entries (the known services always). The HTTPS status and the save replies (`https.ts`) go through the same decoders; a bad entry in a save's `errors` is skipped on its own. Remote-station text renders in `<bdi>` with CSS width bounds. An error boundary around the routed page (cleared by navigating) and one around the whole app show what happened with *Try again* and *Reload page* instead of a blank page. Times that tick ("12 s ago", a call on air) come from one shared 1 Hz clock (`ticker.ts`) used only by the leaf components that show them; services beyond the known three are capped at eight plus a count. |
| Public demo | `web/src/demo/`, `web/demo/_headers`, `.github/workflows/demo.yml` | `npm run build:demo` (`vite build --mode demo`) builds the same UI with a browser-side fake of the transport: `fetch` for `/api/v1/*` and the status `EventSource` (decision 21). `scenario.ts` makes the hotspot state a pure function of wall-clock time (a 3-minute loop of DMR/YSF calls, a YSF unlink and a simulated modem dropout), so every visitor sees the same thing. Writes are refused (403) and nothing leaves the browser. `main.tsx` loads it only when `MODE` is `demo`, so normal builds drop it (CI checks `web/dist`). The Demo workflow deploys it on every push to `main` touching `web/` to the Cloudflare Pages project `ferrospot-demo`. |
| G4KLX programs | `upstream/` submodules | MMDVM-Host, DMRGateway, YSFGateway built at pinned commits. Each runs via `run-when-configured`: it waits until its rendered INI exists in `/data/rendered/`. |
| Mosquitto | image package | Embedded broker; only the internal account `fsp-internal` may publish, others read. See README "MQTT". |
| Bundled host files | `.github/workflows/image.yml`, `hostfiles/`, `rootfs/usr/local/lib/ferrospot/seed-hostfiles` | The image workflow bundles the `hostfiles-data` branch of [dvHostFileGeneration](https://github.com/gx1400/dvHostFileGeneration) (the DVRef generator and public site, split out of this repo; decision 14) into `/usr/share/ferrospot/hostfiles/`: `YSFHosts.json`, `P25Hosts.json`, `NXDNHosts.json`, `M17Hosts.txt`, `reflectors.json`. Hotspots never fetch from that branch or the site. |
| s6 services | `rootfs/etc/s6-overlay/s6-rc.d/` | `mosquitto` first; `ferrospot`, `mmdvm-host`, `dmrgateway`, `ysfgateway`, `ferrospot-sim` depend on it. Oneshot `mqtt-secret-init` (before `mosquitto` and `ferrospot`) creates `/data/secrets/mqtt-internal.pass`, the password of the broker's internal account, if there is none. Oneshot `hostfiles-seed` (before `ysfgateway`) copies the bundled snapshot to `/data/hostfiles` when that has none or an older one. |

## API (current)

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/health` | Liveness and version |
| GET | `/api/v1/config` | The config file (TOML, includes passwords: loopback only until #10) |
| PUT | `/api/v1/config` | Apply a TOML config (`Content-Type: application/toml`, max 128 KiB): validate, write, render, restart changed services; returns what changed |
| GET | `/api/v1/status` | Live status snapshot: broker connection, mode, modem, YSF link, per-service last seen, last heard (50) |
| GET | `/api/v1/status/stream` | Server-Sent Events: `status` event with the full snapshot now and after every change (bounded burst coalescing, max 32 concurrent subscribers, closes on graceful shutdown) |
| GET | `/api/v1/config/schema` | JSON Schema of the config file |
| POST | `/api/v1/config/validate` | Validate a TOML document (`Content-Type: application/toml`, max 128 KiB) without applying it (422 with `errors` and `more`, see below) |
| GET | `/api/v1/config/status` | Whether the config file exists and is valid; if not, `error` (one line), `errors` (see below, without `excerpt`) and `more`. Never echoes config contents |
| GET | `/api/v1/https` | HTTPS status: mode, state, port, certificate (names, validity, issuer, SHA-256 fingerprint), next renewal, last problem with its next step, the saved `[web.https]` settings, whether a TSIG secret is stored. Never a key or secret. |
| PUT | `/api/v1/https/settings` | Replace `[web.https]` in the config file (JSON body), keeping the rest of the file and its comments; then apply as `PUT /api/v1/config` does. A refusal is 422 with `errors` as below, with `path`, `message`, `kind` and `hint` but no line or excerpt (the body is JSON) |
| POST | `/api/v1/https/retry` | Try again now (ACME: at most once a minute) |
| PUT / DELETE | `/api/v1/https/dns-secret` | Store (`{"secret": "<base64>"}`) or remove the DNS-01 TSIG secret; write-only |

Each entry of `errors` describes one config mistake (NFR-11). At most 20 are
sent; `more` counts the rest. `path` and `message` are always there; the other
fields only when known:

| Field | Meaning |
|---|---|
| `path` | Dotted setting, e.g. `station.callsign` or `dmr.networks[1].name`; empty for a syntax error or the whole file |
| `message` | What is wrong, never quoting the value. DMR rewrite-rule messages name the rule's IDs and range, which are not secret |
| `kind` | `syntax`, `unquoted_string`, `missing_equals`, `unterminated_string`, `unclosed_table`, `duplicate_key`, `duplicate_table`, `unknown_key`, `unknown_table`, `wrong_type`, `out_of_range`, `invalid_choice`, `missing_key`, `invalid_value`, `duplicate_value` |
| `line`, `column` | 1-based; the column counts characters |
| `excerpt` | The line, at most 120 characters, with the value of any key that looks secret (`password` and misspellings such as `pasword` or `pw`, `secret`, `token`, `key`, ...) and of any unknown key replaced by `[hidden]`, also on the later lines of a multi-line value. For a syntax error, nothing after the key (the text up to the first `=`, or the first bare token) is shown, and the key only if every part of it is a setting or table name from the schema; otherwise the whole line is `[hidden]` (`pasword "x"`, `<secret>=`). Only from `POST /config/validate`, which echoes text the caller sent |
| `hint` | One sentence on how to fix it |

HTTP hardening: every response carries `X-Frame-Options: DENY`,
`X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and a strict
`Content-Security-Policy` (`default-src 'self'`, `frame-ancestors 'none'`).
API responses under `/api/v1/*` set `Cache-Control: no-store` and
`Pragma: no-cache` (`Cache-Control: no-cache, no-transform` for SSE). Requests
to `/api/*` enforce browser-origin CSRF checks when `Sec-Fetch-Site` (requiring
`same-origin` or `none`) or `Origin` (rejecting `null` and host/port mismatches
against the validated `Host`) headers are present, and config write/validate
endpoints require `Content-Type: application/toml` (`415` otherwise) with a
128 KiB body cap (`413`). Internal I/O, render, and service-restart error
details are logged server-side and redacted from API responses. The HTTPS
listener (#100) serves the same router, so all of this applies there too,
including the `/api/v1/https*` routes; an `Origin` of `https://<name>:8443`
matches a request to `<name>:8443` over TLS. No `Strict-Transport-Security`
header is sent: HTTPS is optional, plain HTTP keeps serving and a self-signed
certificate is a supported mode.

What this means for deployments and clients:

- **Reverse proxies** must pass the browser's `Host` header through unchanged
  (nginx: `proxy_set_header Host $http_host;`). Otherwise `Origin` doesn't match
  `Host` and the browser's writes are refused with `403`. Add the public name to
  `FSP_ALLOWED_HOSTS`.
- **IPv6 addresses** in `FSP_ALLOWED_HOSTS` need brackets: `[2001:db8::1]` or
  `[2001:db8::1]:8080`. An entry without them is ignored with a warning.
- **Clients that write config** must send `Content-Type: application/toml`, e.g.
  `curl -T ferrospot.toml -H 'Content-Type: application/toml' <url>`.

Planned: host-file and backup
endpoints, authentication (required before the API may listen beyond loopback).

## Data flows

1. **Config.** The user edits config through the UI/API (or the TOML file).
   `PUT /api/v1/config` validates and renders everything in memory first, so
   an invalid config changes nothing. It then writes the config and every
   changed file in `/data/rendered/` atomically (mode 0600: they hold
   passwords), removes INI files of disabled modes, and restarts only the
   services whose file changed (`s6-svc -r`, broker first), so no container
   restart and no Docker socket are needed. `/data/rendered/mqtt-mode`
   switches the embedded broker on or off. At startup the server reconciles
   the same way from the file on disk, so a hand edit takes effect on restart. That
   reconcile finishes before the API starts listening. If a write fails, the
   files already changed are rolled back and nothing is restarted. With the
   embedded broker, an empty internal broker password fails the apply.
   Restarts call `/command/s6-svc` with a 10 s timeout per service (3 s at
   startup); one that fails or times out is reported, not fatal.
2. **Status.** MMDVM-Host and the gateways publish to MQTT
   (`<service>/json`, `<service>/log`; prefixed in external mode). The backend
   subscribes to `<prefix>+/json` (embedded broker with the internal account,
   or the external broker from the config; it reconnects after an apply that
   changes the broker), folds DMR/YSF call start/end, mode, modem and link
   events into a snapshot, and pushes it to browsers over Server-Sent Events.
   No log scraping.
3. **Control.** Commands go to `<service>/command` and `display-in` topics,
   which only the internal account may publish on the embedded broker. With
   the embedded broker MMDVM-Host's remote commands are on (decision 11): on
   every (re)connect the feed publishes `modem` to `mmdvm-host/command` and
   reads the reply on `mmdvm-host/response`, so the modem state survives a
   restart of the server. The simulator answers it the same way.
4. **Host files.** Each image bundles the host-file set built by
   dvHostFileGeneration, seeded into `/data/hostfiles` on start. The hotspot's
   own updater, fetching DVRef's anonymous tier and the other upstreams (DMR
   IDs, talkgroups) on a schedule, is still to come (#11); it can use that
   repo's `dvhostfiles` crate as a library for the same checks.

5. **Certificates (HTTPS, #100).** A task in `tls/` follows `[web.https]`
   (and the `FSP_HTTPS_*` overrides) and, when HTTPS is on, serves the same
   router as plain HTTP over rustls (ring, TLS 1.2 and 1.3, HTTP/1.1) on
   `<FSP_LISTEN IP>:<port>`, 8443 by default. Plain HTTP keeps serving; the
   308 redirect to HTTPS is opt-in (`redirect_http`) and skips
   `/api/v1/health`. The certificate is
   swapped in place (a rustls `ResolvesServerCert`), so a renewal or a new
   file never drops a connection; a port change rebinds. The certificate's
   names join the Host allowlist for requests over TLS only (the HTTPS
   listener marks its requests with `host::ViaTls`), so a public ACME name
   never opens the plain listener's API. Sources: `self_signed.rs` (rcgen, ECDSA
   P-256, names from the host name and `/proc/net`), `files.rs` (polled every
   30 s by path, mtime and size; a broken pair keeps the old one serving),
   `acme.rs` (instant-acme over a small hyper client on the same rustls;
   DNS-01 through `rfc2136.rs` (recommended: no open port), HTTP-01 through
   `challenge.rs`, a separate listener on `acme.http01_port` (default 8081,
   every address) that is open only while an `http-01` order is in progress:
   `challenge::during` opens it just before the challenges are marked ready
   and closes it once the authorisations are valid or failed (also when the
   order is abandoned), and `GET /api/v1/https` reports its port only then.
   Its one handler answers `GET /.well-known/acme-challenge/<token>` for
   pending tokens and 404s everything else; the operator forwards router
   port 80 to it, never to the dashboard. `rfc2136.rs` is a
   hand-written RFC 2136 update with RFC 8945 TSIG, HMAC-SHA256/512, over TCP,
   reply MAC verified). ACME renews `renew_days_before` days before expiry
   and backs off from 15 minutes up to 24 hours after a failure, keeping the
   old certificate. Every failure becomes a plain message plus a next step
   in `GET /api/v1/https`. The design choices (LAN exposure, RFC 2136 first,
   port 8443 and the opt-in redirect, the challenge listener's lifecycle)
   are [decision 24](decisions.md).

## Storage and runtime

| Path | Contents |
|---|---|
| `/config` | `ferrospot.toml` (source of truth) |
| `/config/tls` | The operator's own certificate, key and ACME CA files (`cert_file`, `key_file`, `acme.ca_file`); FerroSpot reads HTTPS files from nowhere else (decision 24, point 5) |
| `/data` | Rendered INI files, broker secrets, host files, logs, last-heard data |
| `/data/tls` | HTTPS (`FSP_TLS_DIR`, dir 0700, keys 0600): `self-signed/`, `acme/` (certificate, key, one account key per directory URL), `rfc2136-tsig.key` |
| `/backup` | Backup exports *(planned)* |

Run rootless with `--network host`, the minimal `devices:` for the hardware
profile, `--group-add keep-groups` (dialout/gpio/audio), `cap_drop: ALL` and
`no-new-privileges` (see `compose.example.yaml`).

## Hardware interfaces

- **Serial MMDVM modems** (GPIO hats, USB): UART, usually 115200 baud. Binary
  frames (`0xE0`, length, command, payload): GET_VERSION, SET_CONFIG, SET_FREQ,
  SET_MODE, GET_STATUS polling, per-mode data, ACK/NAK. The modem does RF and
  the physical layer; MMDVM-Host does protocol logic; gateways do networks.
  Pi hats need the full PL011 UART (`disable-bt`) and no serial console.
- **SX1255 / IQ (Phase 3)**: MMDVM-IQ runs the MMDVM firmware as a host process
  and talks to MMDVM-Host over UDP; hardware access through SoapySDR; IQ over
  I2S (Pi as I2S slave), chip set up over SPI. Timing-sensitive.
- **Other devices**: I2C OLED, serial Nextion displays (Phase 4).

## Build and delivery

- `Dockerfile`: cross-compiling stages on the build host (`tonistiigi/xx`)
  for the web UI, the Rust binary, the G4KLX programs and checksum-pinned
  s6-overlay; a small Debian runtime stage. Multi-arch amd64/arm64/armv7.
  The Rust binaries are built with `cargo-auditable` (pinned version), which
  embeds their crate list, so the image scan sees the Rust dependencies.
- CI (`.github/workflows/ci.yml`): rust, cargo-deny, web, lint-misc, gitleaks,
  image smoke test; `CI OK` is the single required check.
- Images (`image.yml`): every run builds an amd64 image and scans it with
  Grype (fixed High or Critical findings fail the run); the job summary lists
  the Rust crates Grype found, and the run fails if they are missing. From
  `main` and `v*` tags the publish job pushes the multi-arch image to GHCR by
  digest only, scans each platform image of that exact digest with the same
  policy, attests its provenance, and only then tags it. A digest that fails
  the scan stays untagged in GHCR. The logic of those steps lives in
  `scripts/image-platforms.sh`, `image-scan.sh`, `image-tag.sh` and
  `check-cargo-crates.sh`; `scripts/test-image-scripts.sh` tests them with
  stub `docker` and `grype` in every image workflow run, since the publish
  job itself only runs on `main` and tags.
