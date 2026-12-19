# Architecture

How FerroSpot is put together. Parts marked *(planned)* don't exist on `main`
yet; see [requirements](requirements.md) for status and the
[decisions](decisions.md) for why things are this way.

## Overview

```
+----------------------------- one container (non-root user `ferrospot`) -----------------------------+
|  s6-overlay v3                                                                                       |
|   +-- ferrospot (Rust: REST API + embedded web UI)                                                   |
|   |     ferrospot.toml --validate--> render --> /run/ferrospot/rendered/*.ini --> s6-svc -r (changed)|
|   |     MQTT --> status feed --> SSE (/api/v1/stream, typed events) --> dashboard                    |
|   +-- mosquitto (embedded, loopback by default; off in external-broker mode)                         |
|   +-- MMDVM-Host --MQTT--> broker                                                                    |
|   |     +-- [Modem] serial: /dev/ttyAMA0 | /dev/serial/by-id/...                                     |
|   |     +-- [Modem] udp:    127.0.0.1:3334 <--> MMDVM-IQ --SoapySDR--> SX1255 (Phase 3)              |
|   +-- DMRGateway, YSFGateway (Phase 1); P25/NXDN/D-Star/APRS/DAPNET gateways (Phase 2)               |
|   +-- MMDVM-Display --MQTT (display account)--> OLED on /dev/i2c-1, or Nextion via MMDVM-Host's     |
|       display-in to the modem's Nextion header or on its own serial port (idle unless [display])   |
|   +-- host-file updater: DMR IDs from RadioID.net (in ferrospot, #184); the rest planned (#11)       |
|   +-- ferrospot-sim (idle unless FSP_SIMULATOR=1); oneshots mqtt-secret-init, hostfiles-seed         |
+------------------------------------------------------------------------------------------------------+
  host: overlays (UART / I2S / SPI), udev rules, --network host, device passthrough, rootless engine
```

## Components

| Component | Where | Role |
|---|---|---|
| `ferrospot-config` | `crates/ferrospot-config` | Config model (`model.rs`), TOML loading, validation (`validate.rs`), the amateur band plan per ITU region with cited allocations and standard repeater offsets per segment behind the band check (`band_plan.rs`, #172, decision 40), config mistakes by line and column with a masked excerpt and how to fix them (`diagnostic.rs`, NFR-11), the passphrase items inside a network's `options` string masked for display (`options.rs`, #134), the setting-by-setting comparison of two configs behind the preview (`diff.rs`, at most 500 changes, #40), JSON Schema (schemars), INI writer that rejects control characters (`ini.rs`), the `http(s)` URLs of host-file sources, parsed with the same rules by validation and the downloader (`source_url.rs`), INI renderers (`render.rs`: MMDVM-Host, DMRGateway with per-network routing rules, YSFGateway, MMDVM-Display; `render_all` produces only the files for enabled modes and a configured display). Pure library, golden-file tested. |
| `ferrospot` | `crates/ferrospot` | Binary: axum HTTP server; `apply.rs` (config apply), `feed.rs` (MQTT status feed), `stream.rs` (the typed live stream: events with ids, the replay ring, the in-memory history in `stream/history.rs`, the `log` topic in `stream/log.rs`; decision 44), `dmrid.rs` (the DMR ID database: download, on-disk index, `DMRIds.dat`; data flow 4), `supervise.rs` (each managed service's run state, read from s6's 35-byte `supervise/status` file: no process spawned per request, only the fixed list of managed services, "unknown" when not under s6). JSON API under `/api/v1`, the built web UI (`web/dist`, embedded with rust-embed) everywhere else. Listens on `FSP_LISTEN` (default `127.0.0.1:8080`); every API route but health needs a login (#10). Until the admin account exists it refuses to start on a non-loopback address unless `FSP_ALLOW_UNAUTHENTICATED_NETWORK=1` is set, since the first-run setup page is then open to the network (decision 41); with an admin, any address works. A refused address exits with code 78 (`EX_CONFIG`) and the s6 `finish` script keeps the service down until the container restarts with a fixed `FSP_LISTEN`; the radio services keep running. SIGINT and SIGTERM shut it down gracefully: `main` installs both listeners right after binding, before the `ferrospot starting` log line and before `axum::serve` (#153; a signal before then, during the startup reconcile, still kills the process), then the open SSE streams end with their last chunk, the server logs `shutting down` and exits with status 0. No other task listens for signals. `host.rs` enforces the `Host` / HTTP/2 `:authority` allowlist (DNS-rebinding defence; rejects duplicate `Host` and mismatched authority; a request without `Host` passes, because browsers always send one): loopback names on the listen port (omitted port matches `:80`), the listen IP if specific, plus `FSP_ALLOWED_HOSTS` (comma-separated; no port = any port; `*` disables). Optional HTTPS (#100, decision 24) is in `tls/`: off by default; with `[web.tls] cert_file` and `key_file` set (or `FSP_TLS_*`) a second listener serves the same router over TLS on `FSP_LISTEN`'s IP and the HTTPS port (default 8443), so the listen check above covers it. `tls/settings.rs` merges the config with the `FSP_TLS_*` overrides; `tls/files.rs` reads the user's PEM pair by path (a regular file of at most 1 MB) and re-reads it when its modification time or size changes (every 30 s), serving a new pair only if the key belongs to the certificate and the certificate hasn't expired, otherwise keeping the old one; none of it depends on ACME code; `tls/cert.rs` parses and describes it; `tls/listener.rs` is the TLS listener (32 handshakes at once, 10 s handshake timeout, certificate swapped in without dropping connections); `tls/redirect.rs` is the opt-in HTTP-to-HTTPS redirect (never for `/api/v1/health`); `tls/mod.rs` is the manager task that follows the applied config, and `tls/api.rs` serves `GET /api/v1/https`. Without a usable certificate the HTTPS port stays closed and the status says why. Requests served over TLS carry the `host::ViaTls` extension, the one marker for "came over FerroSpot's own TLS": the `Host` check accepts the certificate's names and the HTTPS port only with it, and the session cookie gets `Secure` from it (`docs/auth.md`). `tls::listener::server_config` is the only place the server's TLS configuration is built, so the hub link (decision 32) can add a client-certificate verifier there instead of a second listener. |
| `ferrospot-sim` | `crates/ferrospot-sim` | Simulator (decision 8). Layer 1, MQTT traffic: `run` publishes endless seeded DMR/YSF traffic, `replay` publishes a JSONL capture in real time (timestamps rewritten, optional topic prefix; only `*/json` topics unless `--allow-control-topics` adds the control topics; retained only for link events on the gateway topics; at most 64 KiB per line and 100,000 records), `generate` writes a scenario, `check` validates a capture against upstream `schema.json` files. Simulates DMRGateway's network login and YSFGateway's link too; network YSF calls come from the linked reflector. `--scenario` adds faults: `network-auth-failure` (the DMR network refuses the password: `link` `failed`/`auth` every minute, no DMR network calls) or `modem-fault` (every 3 minutes an overflow report, then the modem closed for 20 s). In the image as the s6 service `ferrospot-sim` (`FSP_SIM_SEED`, `FSP_SIM_SPEED`, `FSP_SIM_SCENARIO`), idle unless `FSP_SIMULATOR=1` (pair with `/usr/share/ferrospot/examples/simulator.toml`, a null-modem config). Layer 2, fake modem: `modem` speaks the MMDVM serial protocol (versions 1 and 2) on a pseudo-terminal (`--link` gives it a fixed path) or over UDP (`--udp`, which warns when bound beyond loopback without `--peer`, the filter that makes it answer only MMDVM-Host's address), so MMDVM-Host runs its real modem path without hardware. It ACKs the WPSD `SET_OFFSETS` and `SET_LIGHTS` commands when their lengths match what the pinned MMDVM-Host sends (24 and 9 bytes). A `--description` other than the default gets ` (sim)` appended, so a simulated modem stays recognisable in logs and on the dashboard. `--fault` and `--silent-after` reproduce the modem problems MMDVM-Host reports. It is a command-line tool, not an s6 service, and doesn't simulate RF calls yet. FerroSpot's own config reaches it only through the terminal's `/dev/...` path; UDP needs a hand-written MMDVM-Host INI. |
| Web UI | `web/` | React + Vite + TypeScript, built to static files at image build time; the design is `docs/ux.md` (decisions 25 and 27). No router library: `routes.ts` (route table, pure matching, redirects) and `location.ts` (History API, `useSyncExternalStore`) serve the five sections `/` (dashboard), `/activity`, `/networks`, `/system` and `/settings` (with `/settings/<page>`: station, radio, modes, networks, mqtt, hostfiles, profiles, advanced), plus `/simple` (kiosk view, no chrome) and `/setup` (first-run); `/links`, `/config` and `/profiles` redirect with `replaceState`, other paths get a not-found page. Deep links rely on the server answering every non-API path with `index.html`. **Shell** (`App.tsx`): skip link; the lost-contact banner (`ConnectionBanner.tsx`) between the status bar and the page (above the page alone on the kiosk view); `Sidebar.tsx` is one `<nav aria-label="Main">` that CSS lays out as a 220 px sidebar (≥ 1024 px, collapsible to a 64 px icon rail, saved in `localStorage` by `sidebarPrefs.ts`, Settings and the theme toggle at the bottom), an icon rail with tooltips (600–1023 px) or a bottom tab bar (< 600 px); `aria-current` on the section; in-app navigation moves focus to the page's `h1`. The app fills the viewport and scrolls inside `<main>`. **Status bar** (`StatusBar.tsx`, a `banner`, every page but the kiosk view): the Live pill first on every screen size (`LivePill.tsx`, pure state mapping in `live.ts`, #187: `connection.ts` keeps a separate `link` slice, updated by every stream event, with heartbeat count, last event and heartbeat, interval, connected-since, reconnects, clock skew and version; a stale timer at two intervals and an offline timer at 30 s, which also reopens a silent stream with backoff; `useNotLive` marks the cards stale; the dot remounts per heartbeat so its CSS pulse plays once, no per-frame JavaScript), station callsign slot, Now (idle, or RX green / TX red with mode, caller, target and a running timer that pulses only while active), modem, DMR/YSF link pills, a *Feed* pill only for a problem behind a live stream (broker unreachable, unreadable update), the service-activity status region (`serviceActivity.ts`) and the palette button; on phones Now plus one health pill that opens a sheet with every slot. Its model is derived by the pure `statusBar.ts` from the one shared feed in `connection.ts` (`useStatusFeed`, `useConnectionLost`). **Data layer** (#35, no runtime dependency): the feed and the connection state live in a small external store (`store.ts`: `createStore`, and `useStore(store, selector, isEqual)` on `useSyncExternalStore`, which returns the previous selection while it is equal). **Live stream** (#146, decision 44): `stream.ts` opens one EventSource on `/api/v1/stream` and keeps the status JSON of the last `snapshot` event; each `call`, `modem`, `link`, `health` and `service` event is applied to it by the pure `events.ts` (`applyEvent`: a call replaces its older copy, matched by mode, slot, start time and caller as on the server, or goes in front, at most 50; `modem`/`link` fields replace theirs, `null` removes one) and the result is decoded once per animation frame, so a burst of RSSI updates costs one decode and one render. A change that fails the decoder is dropped and the last good status kept (the *Unreadable update* row). The `snapshot` event's `history.calls` (at most 500 kept), `health` and `config` and the `health`/`config` events go to the call history and the query cache (`setQueryData`); an `apply` event refetches the services' run state. When the browser reconnects by itself it sends `Last-Event-ID` and gets the missed events; our own reconnect after an error reply starts from a fresh snapshot. Each frame is structurally shared with the last one (`share`), so parts that did not change (the calls list, the services map) keep their identity. `share` pairs array items by position, so for the calls list, where a new call arrives at the front and shifts the rest, `share.ts` matches each call with an equal one of the last frame by start time and caller instead (#154): calls that did not change keep their identity, and their memoised rows don't draw again whenever a call starts or ends. A frame equal to the last one, on an open feed, changes nothing. `format.ts`'s `clock()` reuses one `Intl.DateTimeFormat` rather than building a new formatter on every call, as `toLocaleTimeString` with options does. Together these keep live updates under 50 ms of main-thread work on decision 23's throttled phone, so the dashboard is interactive within its 3.5 s budget while calls arrive. Each dashboard card subscribes to its own slice through `feedSlice(...fields)` / `useFeedSlice` (`connection.ts`): the stream state plus the snapshot fields listed for it in `dashboard/fields.ts`. Its props are typed `FeedOf<fields>`, so a card can't read a field it does not subscribe to. `dashboard/live.tsx` wires each card to its slice and its REST queries, so a frame re-renders only the cards whose fields changed, and `Dashboard` itself never re-renders for data. The palette and the dashboard's heartbeat bar read the call history (below); the status bar, which shows nearly every field and ticks each second, reads the whole feed. REST reads go through `query.ts`, a keyed cache that replaces a query library: TanStack Query would add about 10.6 KB gzipped, past decision 22's 10 % ratchet on its own, while `store.ts`, `query.ts` and the card wiring add about 1 KB. `useQuery(key, fetcher, options)` returns the `Load<T>` the cards already use. Per key: one request in flight at a time, shared by every reader and by `fetchQuery` (the contact probe), so a tick or a focus during a request joins it; the last answer stays on screen during a refresh and is kept for 5 minutes after the last reader leaves (`cacheMs`; 0 for the services run state, which must never show stale); polling every `refetchMs` for a key that sets it (only the services' run state does), paused while the tab is hidden; `setQueryData(key, data)` for data the live stream pushed; a refresh on window focus, when the tab becomes visible, on `online` and when `contact.ts` reports the hotspot reachable again; an optional timeout with its own message; an abort when the last reader unmounts, with late answers ignored; and `invalidate(key)` for mutations to call, which refetches a shown key (dropping any request in flight) and forgets one nobody shows. `queries.ts` holds the health and config-status queries (fetched when a reader mounts, on focus and when contact comes back, otherwise kept current by the stream: no polling), `services.ts` the services query. The decoders in `api.ts`/`decode.ts` stay the trust boundary: the cache stores only decoded replies. **Command palette** (`Palette.tsx`, Ctrl/Cmd+K or the search button): a modal combobox over sections, settings pages and last-heard callsigns, ranked by `palette.ts`; actions show as "coming soon". Modal surfaces (`Sheet.tsx`, the palette) share `dialog.ts` (Escape, Tab trap, focus restore). Icons are inline SVG adapted from Lucide (ISC, notice in `icons.tsx`). **Dashboard** (`pages/Dashboard.tsx`, cards in `dashboard/cards.tsx`): Now, Activity (recent calls with RF/network filters, a 60-minute heartbeat bar from the pure `dashboard/heartbeat.ts` with a text summary, a detail sheet per call), Radio (modem, TRX, mode, the radio and DMR facts from the pure `dashboard/tiles.ts`, RSSI/BER sparklines), Modes (one chip per mode), Networks (one row per DMR network and the YSF reflector, `dashboard/tiles.ts`), Services (run state from `/api/v1/services` with the last MQTT message as detail, and an *n/m running* header chip; see below), System health (one "All OK" line while healthy, expanded and moved first when degraded). `dashboard/layout.ts` declares each card's variant per device class (`deviceClass.ts`, `matchMedia` at 600/1024 px): desktop is a rearrangeable grid ("Edit layout": pointer-event drag handles, Move up/down, Hide, Reset); phones and tablets get curated, CSS scroll-snap pages that fit the viewport (tab-list dots, previous/next buttons, arrow keys; the last page remembered), with cards left out or compact on phones. Layouts are validated on read and saved per device class in `localStorage`. **Activity** (`pages/Activity.tsx`, #39, docs/ux.md "Activity page"): the call history with callsign/DMR ID search, mode, target, time range and RF/network filters kept in the query string (pure `activity/filters.ts`; `location.ts` `useSearch`), a heartbeat bar of the matches, a detail sheet per call (`activity/CallDetail.tsx`, shared with the dashboard) and a windowed list: the pure `activity/virtual.ts` picks the rows in view of `<main>`'s scroll (fixed row height, measured from the drawn rows, a `ResizeObserver` for width changes) plus the focused row, so a few dozen rows are in the DOM whatever the length; no virtualisation library. Rows turn into two-line cards below 40 rem through a CSS container query. Noise reduction (#178, pure `activity/noise.ts`, shared with the dashboard card): kerchunks (finished calls under the display-settings threshold, never a late entry) are left out of the card and, unless `?kerchunks=show`, the page, while the heartbeat bar counts them and fades minutes that only had them; `?view=stations` folds the list to the newest call per station (mode plus the callsign cut at `-` or `/`); active calls sort first. **Per-browser preferences** (`prefs/store.ts`): `createPref` keeps one validated `localStorage` key per preference in a store that every reader subscribes to (`usePref`), follows other tabs through the `storage` event and keeps a choice for the page when storage refuses it; `parseJsonPref`/`serializeJsonPref` handle object prefs, storing only what differs from the defaults. `prefs/display.ts` holds the display settings (`ferrospot.display`: clock, units, history window, card rows, kerchunk threshold), edited in `DisplaySettings.tsx`, a sheet opened from the sidebar or the status sheet (`displaySheet.ts`) and mounted once by the shell, which also sets `data-clock` on `<html>` for the time columns. The theme is a pref too (`theme.ts` `themePref`, its own key so `theme-init.js` can read it before the first paint). **Call history** (`activity/history.ts`): every screen that shows past calls reads a `HistorySource` (`get`/`subscribe` of `{ calls, ready, stream }`) through `useCallHistory`. The source starts from the server's in-memory history (the `snapshot` event's last hour of calls, #146) and keeps the calls that scroll out of the feed's `last_heard`: each snapshot or history is the whole truth for the time it covers, older kept calls are appended (`mergeHistory`), capped at 500, in memory only, cleared when the last reader leaves; the shell keeps it subscribed on every page (`useKeepHistory`, no re-render). While contact with the hotspot is lost, the live cards (Now, Activity, Radio, Modes, Networks, Services) get a dashed border and a *Not live: last known values* chip in place of their own, and a call that was on air shows *Was on air* with its timer stopped. Design tokens (surfaces page < card < raised, one accent, status tones at 4.5:1, mode hues `--mode-*`, RX/TX, type, motion ≤ 200 ms) are CSS custom properties in `tokens.css`. Dark mode follows `prefers-color-scheme` unless the user picks light or dark: the choice is saved in `localStorage` and set as `data-theme` on `<html>`, and `public/theme-init.js`, a blocking external script (the CSP forbids inline scripts), applies it before the first paint. Cards are built from the tile kit in `web/src/tiles/` (#34), which has no runtime dependencies: `Tile`, `TileBoundary` (one error boundary per card, retries when its `resetKey` changes), `StatusChip`, `Stat`/`StatGroup`, `Sparkline` (geometry in the pure `sparkline.ts`), `Callsign` and `ModeTag` (mode label with its hue). Kit components are memoised, and the 1 s clock (`ticker.ts`) reaches only the leaf components that show a time. `api.ts` (REST, 10 s timeout; health and config status come from the live stream, and are re-fetched through `query.ts` only when a reader mounts, on focus and when contact comes back), `feed.ts` and `stream.ts` (EventSource on `/api/v1/stream`; when the browser gives up after an error reply, reconnects with backoff from 1 s to 15 s), `connection.ts` (one shared feed for the whole app, opened by the shell on every page, and whether the hotspot can be reached: API requests report contact through `contact.ts`, a network error, timeout or 502/504 counts as lost, and a health probe retries with the same backoff until the hotspot answers, through the query cache, so it joins the System health card's request and updates it; after 2 s without contact, a sticky `role="alert"` banner at the top of every page, kiosk view included, says so with a next step and a *Try now* button, the live dashboard cards are marked *Not live* with a `StatusChip`, and both go away by themselves once the feed opens or sends a frame again, announced in a polite live region), `status.ts`/`format.ts` (pure display mapping, unit-tested). Every REST reply and SSE frame passes a hand-written decoder (`decode.ts`, no schema library) before the UI sees it: wrong types reject the payload (a bad frame keeps the last good snapshot and the Live feed row says so), text from the air or the network loses control and BiDi characters and is cut to 128 characters, the config error is one line, the config mistakes (`errors`, at most 20, as `diagnostic.rs` sends them) and their `more` count are checked field by field, the services map keeps at most 64 entries (the known services always), the station state (#37) keeps at most 16 DMR networks, 16 modes and 8 modem modes like the server, with whole-number frequencies and counts, and the run-state reply of `/api/v1/services` must list at most five services (`MANAGED`), each with a known `state` and a whole-number `for_secs`, or it is rejected and the Services card falls back to the feed. Remote-station text renders in `<bdi>` with CSS width bounds. Services (`services.ts`) are polled through `query.ts` every 3 s while the Services card is shown and the page is visible, one request at a time with a 5 s timeout, not cached once the card is gone; the feed alone when the state is unknown. An error boundary around the routed page (cleared by navigating) and one around the whole app show what happened with *Try again* and *Reload page* instead of a blank page. Times that tick ("12 s ago", a call on air) come from one shared 1 Hz clock (`ticker.ts`) used only by the leaf components that show them; services beyond the known three are capped at eight plus a count. |
| Public demo | `web/src/demo/`, `web/demo/_headers`, `.github/workflows/demo.yml` | `npm run build:demo` (`vite build --mode demo`) builds the same UI with a browser-side fake of the transport: `fetch` for `/api/v1/*` and the status `EventSource` (decision 21). `scenario.ts` makes the hotspot state a pure function of wall-clock time (a 3-minute loop of DMR/YSF calls, replayed so the last-heard list is full at 50 like the server's, a YSF unlink and a simulated modem dropout), so every visitor sees the same thing. Writes are refused (403) and nothing leaves the browser. **Prototypes** (`demo/prototypes/`, docs/ux.md): clickable mocks of screens not built yet, each with a visible "Prototype" marker and a "demo only, nothing was saved" notice on save: Settings (a list that drills down into mock forms per page, credentials masked), System (segmented tabs on phones: services with restart buttons that drive the status bar's activity slot, a paginated log, versions, host files, resources, modem) and the four-step first-run wizard at `/setup`. `main.tsx` loads the demo layer and `App.tsx` lazy-loads the prototypes only when `MODE` is `demo`, so normal builds drop both and keep the placeholder pages (CI checks `web/dist` for the `ferrospot-demo-build` marker). The Demo workflow deploys it on every push to `main` touching `web/` to the Cloudflare Pages project `ferrospot-demo`. |
| G4KLX programs | `upstream/` submodules | MMDVM-Host, DMRGateway, YSFGateway and MMDVM-Display built at pinned commits (MMDVM-Display with its OLED and Nextion drivers, linked against `upstream/ArduiPi_OLED` and FerroSpot's i2c-dev shim `container/oled/bcm2835-i2cdev.c` instead of the library's `/dev/mem` code, decision 28). Each runs via `run-when-configured`: it waits until its rendered INI exists in `/run/ferrospot/rendered/`, then (up to `FSP_BROKER_WAIT` s, default 15) until the MQTT broker in that INI accepts connections, because libmosquitto never retries a first connection that failed. YSFGateway then goes through `wait-for-dns`, which holds it until the host names it must resolve at start resolve (see YSFGateway and DNS at start below, #143). |
| Mosquitto | image package | Embedded broker; only the internal account `fsp-internal` may publish, others read. The display's account `fsp-display` (decision 28) may also publish, but only `mmdvm-display/log`, `mmdvm-display/json`, `mmdvm-info/command` and `mmdvm-host/display-in` (a Nextion on the modem's header, decision 43), and reads only the four topics MMDVM-Display subscribes to. See README "MQTT". |
| Display info | `crates/ferrospot/src/info.rs` | Answers MMDVM-Display's requests on `mmdvm-info/command` with the JSON G4KLX MMDVM-Info would publish on `mmdvm-info/json` (decision 28): `Addresses` (the default route's interface and its IPv4/IPv6 address, found with an unconnected-UDP `connect`, so a `podman0` bridge is never shown) followed by `CPU` (temperature, clock, load from `/sys` and `/proc`), and `Config MMDVM-Host` / `Config DMRGateway` with only the keys MMDVM-Display reads from the rendered INI files (callsign, ID, duplex, frequencies, mode `Enable` flags, location), never a password or `Options`. Its own MQTT connection on the feed's broker target; publishes nothing unless asked. |
| Bundled host files | `.github/workflows/image.yml`, `hostfiles/`, `rootfs/usr/local/lib/ferrospot/seed-hostfiles` | The image workflow bundles the `hostfiles-data` branch of [dvHostFileGeneration](https://github.com/gx1400/dvHostFileGeneration) (the DVRef generator and public site, split out of this repo; decision 14) into `/usr/share/ferrospot/hostfiles/`: `YSFHosts.json`, `P25Hosts.json`, `NXDNHosts.json`, `M17Hosts.txt`, `reflectors.json`, `reflectors.schema.json`, `manifest.json`, `ATTRIBUTION.txt`, `GENERATED_AT` (the site's `index.html`, `_headers` and `robots.txt` are left out). Hotspots never fetch from that branch or the site. |
| s6 services | `rootfs/etc/s6-overlay/s6-rc.d/` | Oneshot `mqtt-secret-init` creates `/data/secrets/mqtt-internal.pass`, the password of the broker's internal account, and `/data/secrets/mqtt-display.pass`, the display account's, if there are none. Oneshot `render-config` runs after it and renders the files into memory. Then `mosquitto` starts; `ferrospot`, `mmdvm-host`, `dmrgateway`, `ysfgateway`, `ferrospot-sim` depend on it, and so does `mmdvm-display`, which idles until `[display]` renders `MMDVM-Display.ini`. Oneshot `hostfiles-seed` (before `ysfgateway`) copies the bundled snapshot to `/data/hostfiles` when that has none or an older one. |

## API (current)

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/health` | Liveness and version |
| GET | `/api/v1/config` | The config without its secrets (TOML, see [Secrets in the API](#secrets-in-the-api)): parsed and written out again, so comments and layout are not returned; `writeOnly` settings read `"********"` and passphrases inside `options` `[hidden]`. `404` without a file, `409` (no text from it) for a file that doesn't parse |
| PUT | `/api/v1/config` | Apply a TOML config (`Content-Type: application/toml`, max 128 KiB): validate, write, render, restart changed services; returns what changed. `"********"` and `[hidden]` keep the stored secret |
| GET | `/api/v1/status` | Live status snapshot: broker connection, mode, modem (open, problem, firmware, protocol, connection, port, overflows), per-mode state, station facts from the applied config (`station`: DMR ID, modem kind and port, DMR colour code, timeslots and networks with their masters and ESSIDs; no secrets, decision 39), DMR network login (`dmr_networks.<name>.state`: `logged_in`, `unlinked`, `failed` or `unknown`, next to upstream's raw `action`, whose `linking` is the logged-in state; also set from DMRGateway's `Logged into DMR Network` status text, and `unlinked` with reason `stopped`/`starting` while DMRGateway restarts, #193) and YSF link state, RX/TX frequency and duplex, per-service last seen, last heard (50; a DMR caller is named from the DMR ID database when the call starts: `from` becomes the callsign, plus `name`, `location` (city, state, country) and `lookup`, `found` or `not_found`; a YSF caller gets `name` and `location` by callsign; without a database there is no `lookup`) |
| GET | `/api/v1/status/stream` | Server-Sent Events: `status` event with the full snapshot now and after every change (bounded burst coalescing, max 32 concurrent subscribers, closes on graceful shutdown), and a `heartbeat` event every 5 s (`HEARTBEAT_INTERVAL`, #187; data `{"interval_ms":5000,"server_ms":<server clock, ms since the epoch>,"version":"<FerroSpot version>"}`; the first one interval after the first snapshot). The heartbeat replaces axum's keep-alive comment, so it also keeps proxies from closing a quiet stream. The web UI no longer uses it (#146 part 2); kept for the resource check (`scripts/resource-check.sh`) and the server tests until they move to `/api/v1/stream`. |
| GET | `/api/v1/stream` | The typed live stream (decision 44, `stream.rs`). `?topics=` picks events from `calls`, `modem`, `links`, `services`, `health`, `config`, `apply`, `log` (none: all but `log`; unknown: `400`). First a `snapshot` event: `{"status": <as /api/v1/status>, "history": {"calls": [newest first], "minutes": [{"t","calls","rf","network","modes","on_air_s"}], "samples": [{"t","mode","slot","kind":"rssi"|"ber","value"}]}, "health": {"status","version","broker_connected"}, "config": <as /api/v1/config/status>, "services": {"run": [{"name","state","since"}], "last_seen": {...}}}` (plus `"logs"` with the `log` topic). Then: `call` `{"action":"start"|"update"|"end","call":{...}}` (updates carry live `rssi_dbm`/`ber_pct`, at most 4 a second per call), `modem` (mode, modem, per-mode state, radio, station facts), `link` (`ysf_link`, `dmr_networks`, `ysf_gateway`), `service` (same shape as the snapshot's `services`; on a run-state change, or new last-seen times at most every 10 s), `health` (on broker connect and disconnect), `config` (the config status, after an apply or when the file on disk changes), `apply` (`{"applied":true,"config_changed","changed","restarted","restart_errors":<count>}` or `{"applied":false,"reason":"invalid"|"error"}`), `log` (`{"t","level","target","message"}`: FerroSpot's own warnings and errors, secret-named fields redacted, no id) and the `heartbeat` (as above, no id). Every other event has an id `<boot>-<seq>`; a reconnect with `Last-Event-ID` gets the missed events for its topics, or a fresh `snapshot` when they are gone. Shares the 32-subscriber limit, shutdown and session ending with `/api/v1/status/stream`. |
| GET | `/api/v1/config/schema` | JSON Schema of the config file |
| POST | `/api/v1/config/validate` | Validate a TOML document (`Content-Type: application/toml`, max 128 KiB) without applying it (200 with `warnings`, or 422 with `errors` and `more`, see below) |
| POST | `/api/v1/config/preview` | What applying a TOML document (`Content-Type: application/toml`, max 128 KiB) would do, without applying it: the changed settings and the services that would restart (see below; 422 with `errors` and `more` like `validate` when invalid). Writes and restarts nothing |
| GET | `/api/v1/config/status` | Whether the config file exists and is valid; if not, `error` (one line), `errors` (see below, without `excerpt`) and `more`; if valid, `warnings` (see below). Never echoes config contents |
| GET | `/api/v1/services` | Run state of each managed service from the supervisor: `{"services": [{name, state, for_secs}]}`, one entry per managed service (`mosquitto`, `mmdvm-host`, `dmrgateway`, `ysfgateway`, `mmdvm-display`); `state` is `running`, `starting`, `waiting_for_config`, `off`, `waiting_for_network` (up, but waiting for DNS before it starts the program: the service directory has a `dns-wait` file, #143), `restarting`, `stopping`, `stopped` or `unknown`; `for_secs`, seconds since the last up/down change, only when known |

Each entry of `errors` describes one config mistake (NFR-11). At most 20 are
sent; `more` counts the rest. `path` and `message` are always there; the other
fields only when known:

| Field | Meaning |
|---|---|
| `path` | Dotted setting, e.g. `station.callsign` or `dmr.networks[1].name`; empty for a syntax error or the whole file |
| `message` | What is wrong, never quoting the value. DMR rewrite-rule messages name the rule's IDs and range, which are not secret |
| `kind` | `syntax`, `unquoted_string`, `missing_equals`, `unterminated_string`, `unclosed_table`, `duplicate_key`, `duplicate_table`, `unknown_key`, `unknown_table`, `wrong_type`, `out_of_range`, `invalid_choice`, `missing_key`, `invalid_value`, `duplicate_value` |
| `line`, `column` | 1-based; the column counts characters |
| `excerpt` | The line, at most 120 characters, with the value of any key that looks secret (`password` and misspellings such as `pasword` or `pw`, `secret`, `token`, `key`, ...) and of any unknown key replaced by `[hidden]`, also on the later lines of a multi-line value. Inside strings only the passphrase items of an `options` value are hidden (`options = "TS1=1;PASS=[hidden];TS2=91"`, see below). For a syntax error, nothing after the key (the text up to the first `=`, or the first bare token) is shown, and the key only if every part of it is a setting or table name from the schema; otherwise the whole line is `[hidden]` (`pasword "x"`, `<secret>=`). Only from `POST /config/validate`, which echoes text the caller sent |
| `hint` | One sentence on how to fix it |

`warnings` lists settings that are allowed but probably not what the operator
wants, as `{path, message}` (`validate::warnings`); they never stop a config
from loading or applying. Today they are `station.cw_id.enabled` when a
config with a serial modem has CW ID off ("Station identification is off ...",
FR-19, decision 34), and `ysf.startup` when it can't be checked against the
host file or (for the config on disk) matches no reflector in it (#192). The dashboard shows the first one on the Configuration
row with a warn tone.

`POST /api/v1/config/preview` (#40, FR-7) answers `200` with:

| Field | Meaning |
|---|---|
| `valid` | `true` (an invalid document gets `422`, `valid: false`, `errors` and `more` as above) |
| `current` | What it was compared with: `valid` (the config file), `missing` (no file yet) or `invalid` (the file has mistakes); for the last two every setting is `added` |
| `changes` | At most 500 changed settings, sorted by name within each table: `{path, kind, old, new, secret}`. `path` as in `errors` (`dmr.networks[0].port`); `kind` is `added`, `removed` or `changed`; `old` and `new` are the values (`null` when absent). Networks are compared by position (their order is the routing order); other arrays are one value. Defaults count as set, so leaving out a default is no change |
| `more` | Changed settings left out of `changes` |
| `restarts` | Services the apply would restart, in its order (broker first): those whose rendered file would change |

Secret settings (`writeOnly` in the JSON Schema: `mqtt.password` and
`dmr.networks[].password`, the keys `diagnostic.rs` treats as secret) never
carry a value: `secret` is `true` and `old` and `new` are `null`. In an
`options` string (`dmr.networks[].options`, `ysf.options`) only the passphrase
items are hidden, so the talkgroups stay readable: `TS1=1;PASS=abc;TS2=91` is
shown as `TS1=1;PASS=[hidden];TS2=91`. A change to the passphrase alone is
still `changed`, with equal masked `old` and `new`. Other current values may
appear in `old`, as they do in `GET /api/v1/config`. The preview
renders the candidate as an apply would and compares it with the rendered files
on disk, through the same functions the apply uses to decide what to restart
(`apply/impact.rs`), so the two can't disagree; it waits for a running apply to
finish. Nothing from the request body is logged.

Station identification (#191, FR-19). MMDVM-Host.ini always has a
`[CW Id]` section (`Enable`, `Time` in minutes, `Callsign`, which defaults to
`station.callsign`; MMDVM-Host upper-cases it and sends the first ID a
quarter of `Time` after start or after a transmission ends, never while
transmitting). DMR roaming beacons are `[DMR] Beacons`, `BeaconInterval` and
`BeaconDuration`. MMDVM-Host reads these in file order: `Beacons=1` alone is
network mode, and a `BeaconInterval` after it turns that into timed mode, so
FerroSpot writes `Beacons=1` with `BeaconDuration` only for network mode,
and adds `BeaconInterval` (after `Beacons`) only for timed mode. With DMR off
it writes `Beacons=0`.

### Secrets in the API

No API response carries a stored secret (decision 36, NFR-4).
`GET /api/v1/config` parses the file, replaces the value of every setting the
JSON Schema marks `writeOnly` (today `dmr.networks[].password` and
`mqtt.password`) with `"********"` and every passphrase item of an `options`
string with `[hidden]`, and writes the settings out again. The secret
settings are read from the schema's `writeOnly` markers
(`ferrospot_config::secrets`), not from a list, and a test fails if a setting
whose name looks secret (`diagnostic.rs`'s words: `password`, `token`,
`key`, ...) isn't marked. Comments are not returned, because they could hold
anything; neither is a file that doesn't parse (`409`, see
`/api/v1/config/status`). A file that parses but has mistakes is returned, so
it can be fixed.

`PUT /api/v1/config` and `POST /api/v1/config/preview` fill the placeholders
back in from the config file before anything else, so a client can GET,
change the callsign and PUT the document back without touching a password:

| Sent | Result |
|---|---|
| `password = "********"` | Keeps the stored password |
| `options = "TS2=91;PASS=[hidden]"` | Keeps the stored value of that item (matched by key, any case) |
| Any other value | Replaces the stored one |
| The setting (or the `options` item) left out | Clears it |

A table keeps its stored secrets only while its `name`, `address` and `host`
are unchanged: pointing a network or the broker at another server with the
placeholder in place can't send the stored password there. DMR networks are
matched by those fields (the same position first, otherwise the only network
that matches), so reordering them keeps each password with its network. A
placeholder with nothing to keep (a new network, a changed server, no config
file yet) is a `422` validation error at that setting, whose message asks for
the value. A document with a placeholder is stored as the filled-in settings
written out again (without comments); one without is stored as sent. A real
password of exactly `********` can't be set through the API.

The other endpoints never had secrets to return and are covered by the same
test (`app/secret_tests.rs`, every endpoint with a config holding every kind
of secret, including documents that carry the secrets themselves and a broken
file on disk): `validate` and `preview` mask excerpts and changes,
`config/status` has no excerpts, `status`, its stream and `services` hold no
config text, and errors from writes and renders are logged, never returned.

FCS startup room (#139). YSFGateway treats a `Startup` that begins with
`FCS` (upper case; it compares those 3 bytes exactly) as an FCS room and
hands it to `CFCSNetwork::writeLink`, which first looks up the first 6 bytes
as the server's host name (`FCS002` becomes `FCS002.xreflector.net`), then
splits the name after byte 6 for display and copies 8 bytes of it into the
ping and data packets, all without checking its length. A name shorter than
6 bytes never links: xreflector.net has no wildcard record, so the lookup
fails and the gateway logs "Unknown FCS reflector". Only on a resolver that
answers every name (an ISP's NXDOMAIN-hijacking DNS, or a wildcard search
domain) does the lookup succeed, and then the split throws an uncaught
`std::out_of_range` and aborts YSFGateway at every start. One of 6 or 7
bytes links to a garbage room, as its closing NUL, or the byte after it,
becomes part of the room number, and one with letters names a server or
room no FCS list has. A longer name links to the room in its first 8 bytes
but is shown and reported with the extra characters. Lower-case `fcs` is
not FCS to the gateway, but once an FCS rooms file is loaded (#142) it
matches the upper-cased room entry and goes down the YSF path, a link
attempt with no address. The FCS room list (`FCSRooms.txt`) names every
room as `FCS` and 5 digits, so when YSF is on, validation accepts a startup
that begins with `FCS` in any case only as upper-case `FCS` and 5 digits
(`FCS00290`: room 90 on FCS002), and tells a wrong-case one to use upper
case. With YSF off, YSFGateway isn't rendered, so a leftover startup is not
checked for this (NFR-12: a DMR-only config that loads today keeps loading,
and with it reconcile and the feed broker). Any other startup is a YSF
reflector name (at start the gateway only looks a name up; it looks up IDs
only on reconnect, which FerroSpot renders off).

YSF startup reflector (#192). `CYSFReflectors::load` names each
`YSFHosts.json` entry `<country>-<name>` (`XX-<name>` when `use_xx_prefix`
is set), upper-cases it and pads or cuts it to 16 bytes; `findByName`
upper-cases the startup and pads or cuts it the same way before comparing.
So `us-kcwide` links to `US-KCWide`, while `KCWide` alone, or the
reflector's ID `32453`, logs "Trying to find non existent YSF reflector"
and never links. `ferrospot_config::hosts` repeats that comparison. With YSF
on and a startup that isn't an FCS room, `PUT /api/v1/config`,
`POST /api/v1/config/validate` and `POST /api/v1/config/preview` refuse a
name that matches no entry of `/data/hostfiles/YSFHosts.json`, with the name
to use: the entry whose name without the country matches ("Did you mean
US-KCWide?", up to 3 when several countries have one), the entry with that
ID, or else names that contain it. When the host file is missing or can't
be parsed the startup can't be checked, which is a warning, not an error (a
first start may come before the host files). The config on disk is never
refused for this: the startup reconcile renders it as before (NFR-12), and
`GET /api/v1/config/status` lists the mismatch under `warnings`, so the
dashboard shows it. The parsed file is cached by path, size and
modification time (about 0.5 MB, asked for every 30 s by the status page).
YSFGateway also pads the names it reports in its `link` messages to 16
characters; the feed trims them, so `ysf_link` and `ysf_gateway.reflector`
carry `US-KCWIDE`, not `US-KCWIDE       `.

YSFGateway and DNS at start (#143, decision 31). At the pinned YSFClients,
YSFGateway with `[FCS Network] Enable=1` looks up `fcs999.xreflector.net` in
`CFCSNetwork::open` and exits with status 1 if that fails, before it reads
anything from the modem side. Every other lookup only fails one link: the
YSF network resolves each `YSFHosts.json` entry when it loads the list
(again every `ReloadTime` minutes) and skips the ones that fail, and an FCS
room's server is looked up when it is linked ("Unknown FCS reflector"). So
without DNS at boot (Wi-Fi still joining, the router rebooting after a power
cut, a field day without internet) s6 would restart YSFGateway every second.
FerroSpot keeps rendering the FCS network on (turning it off would change
existing configs, and at the pinned commit a DTMF FCS connect, `A` and 2 or
3 digits from the radio, dereferences the absent FCS network and crashes
the gateway) and the `ysfgateway` run script chains
`run-when-configured` → `wait-for-dns` → YSFGateway. `wait-for-dns` reads the
rendered INI, and when the FCS network is on it checks
`getent ahosts fcs999.xreflector.net` (glibc's resolver, as the gateway uses;
10 s per lookup). While the name doesn't resolve it logs
`YSFGateway: waiting for DNS: <host>` once and `still waiting` every
5 minutes, retries after 1, 2, 4, ... seconds up to one minute between
lookups, and writes the host name to `dns-wait` in the service directory,
which `supervise.rs` reports as `waiting_for_network` and the Services card
as "Waiting for network". There is no deadline: giving up would exit and
bring the restart loop back. When the name resolves it logs `DNS ready`,
removes the file and execs YSFGateway. A config apply restarts the service
(`s6-svc -r`): the wait handles the TERM at once, removes the file and
exits, and the run script removes a leftover file before it starts.
MMDVM-Host, and with it local RF and DMR, doesn't depend on `ysfgateway`
and never waits.

Passphrases inside `options` (#134, NFR-4). DMRGateway doesn't parse a
network's `Options`: it sends the string as it is to the network at login, so
the format is the network's: `;`-separated `KEY=VALUE` items. Some items carry
a secret: `PASS=` (the hotspot passphrase of FreeDMR-style masters such as ADN
Systems and QuadNet's self-service) and `KEY=` (FreeDMR's session key, which
later options must repeat). `ferrospot_config::options::mask` replaces the
value of each item whose key, trimmed and in any letter case, is `PASS` or
looks secret to `diagnostic.rs` (`KEY`, `PASSWORD`, `PASSPHRASE`, `TOKEN`,
...) with `[hidden]`, and keeps separators, empty items, a trailing `;` and
every other item byte for byte; an empty value has nothing to hide. It is
linear in the string's length. It is used in the preview's `changes`, in the
`excerpt` of config mistakes (on every string of the line, and between them
for the later lines of a multi-line string) and in the `Debug` output of a
network, and in `GET /api/v1/config` (where sending `[hidden]` back keeps the
stored value, see [Secrets in the API](#secrets-in-the-api)). The rendered
DMRGateway INI keeps the real value.

Length of `options` (#136). The G4KLX programs copy `options` into fixed
buffers without checking its length, so validation caps it at what fits.
DMRGateway sends a network's options at login from a 300-byte buffer after
an 8-byte header and with a closing NUL (`CDMRNetwork::writeOptions`), so
`dmr.networks[].options` is at most 291 bytes. The limit counts bytes, as the
copy does, so a letter with an accent takes 2 of them; the JSON Schema has no
`maxLength` for it (that would count characters) and states the byte rule in
its description. YSFGateway sends 36 bytes of options to a YSF reflector and
copies the whole string into a 50-byte buffer at offset 12 for an FCS room
(`CFCSNetwork::writeOptions`), so `ysf.options` is at most 36 bytes.

Log levels of the G4KLX programs (#137, NFR-4, decision 26). Each program
publishes a log line to `<service>/log` when its level (1 Debug, 2 Message,
3 Info, 4 Warning, 5 Error, 6 Fatal) is at least `[Log] MQTTLevel`, and prints
it to stdout, which s6 keeps, when it is at least `DisplayLevel`; 0 turns
either off, and the pinned programs have no log file. FerroSpot renders
`DisplayLevel=0` for all three. DMRGateway logs each network's whole `Options`
string at Info, so its `MQTTLevel` is 4: its `log` topic carries warnings and
errors (login failures, lookup failures, timeouts, socket errors) but not the
startup parameter dump or "logged in" messages. MMDVM-Host and YSFGateway log
no secret at any level, so they stay at 1. The only secret-bearing Debug
output, the packet dumps of DMRGateway and YSFGateway, needs a network's
`Debug=1`, and FerroSpot renders `Debug=0`. No network, MQTT or XLX password
is logged at any level. FerroSpot itself reads only `+/json`, so nothing it
shows depends on the `log` topics; `render.rs` tests pin these levels.

HTTP hardening: every response carries `X-Frame-Options: DENY`,
`X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and a strict
`Content-Security-Policy` (`default-src 'self'`, `frame-ancestors 'none'`).
API responses under `/api/v1/*` set `Cache-Control: no-store` and
`Pragma: no-cache` (`Cache-Control: no-cache, no-transform` for SSE). Requests
to `/api/*` enforce browser-origin CSRF checks when `Sec-Fetch-Site` (requiring
`same-origin` or `none`) or `Origin` (rejecting `null` and host/port mismatches
against the validated `Host`) headers are present, and config write/validate/preview
endpoints require `Content-Type: application/toml` (`415` otherwise) with a
128 KiB body cap (`413`). Internal I/O, render, and service-restart error
details are logged server-side and redacted from API responses.

What this means for deployments and clients:

- **Reverse proxies** must pass the browser's `Host` header through unchanged
  (nginx: `proxy_set_header Host $http_host;`). Otherwise `Origin` doesn't match
  `Host` and the browser's writes are refused with `403`. Add the public name to
  `FSP_ALLOWED_HOSTS`.
- **IPv6 addresses** in `FSP_ALLOWED_HOSTS` need brackets: `[2001:db8::1]` or
  `[2001:db8::1]:8080`. An entry without them is ignored with a warning.
- **Clients that write config** must send `Content-Type: application/toml`, e.g.
  `curl -T ferrospot.toml -H 'Content-Type: application/toml' <url>`.

Login (#10, [auth](auth.md), decisions 33, 37 and 41): `auth.rs` holds the
accounts (`FSP_ACCOUNTS`, Argon2id), the one-time setup code, in-memory
sessions, CSRF tokens and the login rate limits, and serves
`/api/v1/auth/{session,setup,login,logout}`. Its `require_login` middleware
(inside the origin guard) answers `401` on every other `/api` route without a
live session, except `/api/v1/health`, and `403` on a change without the CSRF
token. The server answers with the client's socket address attached
(`ConnectInfo`) for the rate limits.

Planned: host-file and backup endpoints.

## Data flows

1. **Config.** The user edits config through the UI/API (or the TOML file).
   `PUT /api/v1/config` validates and renders everything in memory first, so
   an invalid config changes nothing. It then writes the config and every
   changed file in `/run/ferrospot/rendered/` atomically (mode 0600: they hold
   passwords), removes INI files of disabled modes, and restarts only the
   services whose file changed (`s6-svc -r`, broker first), so no container
   restart and no Docker socket are needed. `mqtt-mode` in the same directory
   switches the embedded broker on or off. At startup the server reconciles
   the same way from the file on disk, so a hand edit takes effect on restart. That
   reconcile finishes before the API starts listening. If a write fails, the
   files already changed are rolled back and nothing is restarted. With the
   embedded broker, an empty internal broker password fails the apply.
   Restarts call `/command/s6-svc` with a 10 s timeout per service (3 s at
   startup); one that fails or times out is reported, not fatal.
   The directory is in memory (decision 16), so the `render-config` oneshot
   (`ferrospot --render-only`) renders all files again at every container start,
   before the services start. It also deletes the files that older versions left
   in `/data/rendered`. If `/run/ferrospot` is not in memory (no tmpfs on it or
   on `/run`), the oneshot links it to a private directory in `/dev/shm`. If the
   config is invalid, or neither place is in memory, nothing is rendered: the
   log says why, the radio services idle, and the API stays up.
   `FSP_RENDERED_DIR` moves the directory, which must be in memory too.
2. **Status.** MMDVM-Host and the gateways publish to MQTT
   (`<service>/json`, `<service>/log`; prefixed in external mode). The backend
   subscribes to `<prefix>+/json` (embedded broker with the internal account,
   or the external broker from the config; it reconnects after an apply that
   changes the broker), folds DMR/YSF call start/end, mode, modem and link
   events into a snapshot, and pushes it to browsers over Server-Sent Events.
   No log scraping. Field names follow the pinned upstream `schema.json`
   files, and the tests check every fixture against them. Station state
   (`feed/station.rs`, #37): the modem's firmware description, protocol,
   CPU, supported modes, connection, port and latest overflow report from
   MMDVM-Host's `Modem` message; each DMR network's latest `link` message
   (`failed` with reason `auth` is a wrong password); YSFGateway's latest
   `link` message. MMDVM-Host doesn't publish the frequencies, duplex,
   enabled modes or TCXO, so the frequencies, duplex and enabled modes come
   from the applied config (set at startup and after each apply), and so
   do the station facts in `station` (decision 39, #38): the DMR ID, the
   configured modem kind and port and, while DMR is on, the colour code,
   the timeslots and each DMR network's name, master and ESSID; never a
   password or a network's options. The TCXO is read by the web UI from the
   firmware description (MMDVM_HS firmware names it). Each mode's `fault` is the modem's problem,
   `modem_closed`, `unsupported` (the firmware lacks the mode) or `error`
   (MMDVM-Host's error mode). At most 16 DMR networks are kept.
   With `tls = true` (external mode), the MQTT client talks to a private Unix
   socket inside the backend, which a small tunnel (`feed/tls.rs`,
   rustls) forwards to the broker's `tls_port`. `rumqttc`'s own TLS support is
   not used, because it depends on crates with open RustSec advisories; #88
   tracks dropping the tunnel once it moves to a current rustls. The G4KLX
   programs still connect to `port` without encryption.
3. **Control.** Commands go to `<service>/command` and `display-in` topics,
   which only the internal account may publish on the embedded broker. With
   the embedded broker MMDVM-Host's remote commands are on (decision 11): on
   every (re)connect the feed publishes `modem` to `mmdvm-host/command` and
   reads the reply on `mmdvm-host/response`, so the modem state survives a
   restart of the server. The simulator answers it the same way.
4. **Host files.** Each image bundles the host-file set built by
   dvHostFileGeneration, seeded into `/data/hostfiles` on start. The hotspot's
   own updater, fetching DVRef's anonymous tier and the talkgroup lists on a
   schedule, is still to come (#11); it can use that repo's `dvhostfiles`
   crate as a library for the same checks. The DMR ID database is its first
   part (#184, decision 42; sources and checks in [host files](hostfiles.md)):
   `dmrid/updater.rs` downloads `RadioID.net`'s `user.csv` once a day at
   06:00 UTC plus a fixed per-process delay of up to 15 minutes (10 to 60 s
   after start when there is no copy for the configured URL yet; a config
   apply that changes the URL or turns the download on starts one too),
   conditional on the saved `ETag`. `dmrid/fetch.rs` is `hyper`'s HTTP/1.1
   client over the same `tokio-rustls` setup as the broker tunnel, with
   per-step timeouts, a body cap, at most three redirects and `Retry-After`;
   the body streams through a bounded channel to a blocking thread where
   `dmrid/index.rs` parses the CSV line by line and writes the index and
   `DMRIds.dat` next to their destinations, keeping only the IDs, offsets and
   callsign keys in memory (about 20 bytes per ID). The new files are checked
   (header, at most a tenth of the lines unusable, at most 10 % fewer IDs than
   the last copy from the same URL), renamed into place and handed to the feed
   (`Feed::set_callers`), which also names the calls already listed. On start
   the server opens and checks the copy on disk and writes `DMRIds.dat` again
   if it went missing. When `DMRIds.dat` is new, MMDVM-Host is restarted once,
   when no call is on air (with DMR on), because it rereads the file only
   every `[DMR Id Lookup] Time` = 24 hours. **Index** (`dmrids.idx`, version
   1): a 72-byte header, then the records (callsign, first name, city as
   length-prefixed UTF-8, and a 16-bit state/country number), the IDs in
   order, each ID's record offset, the callsign keys (the base callsign,
   before `/` or `-`, packed into 8 bytes, with the entry, sorted) and the
   state/country table. A lookup by ID binary-searches the first ID of every
   block of 64 (kept in memory), then reads one 256-byte block, one offset and
   one record with `pread`; a lookup by callsign binary-searches the key
   table on disk. `ferrospot --lookup-dmr-id <ID|CALLSIGN|bench>` looks
   entries up and times them, for troubleshooting and for measuring a board.

## Storage and runtime

| Path | Contents |
|---|---|
| `/config` | `ferrospot.toml` (source of truth) |
| `/run/ferrospot` | In memory (a tmpfs on `/run` or `/run/ferrospot` if mounted, otherwise `/dev/shm`): rendered INI files and `mqtt-mode` (`rendered/`) and the broker's runtime files with password hashes (`mosquitto/`). Rebuilt on every start |
| `/data` | The broker's internal password (`secrets/`), host files (`hostfiles/`: the bundled reflector snapshot, and the DMR ID database `dmrids.idx`, `dmrids.json` and MMDVM-Host's `DMRIds.dat`, about 21 MB, rewritten once a day when RadioID's file changed). Logs go to the container's stdout; last-heard is kept in memory only |
| `/backup` | Backup exports *(planned)* |

Run rootless with `--network host`, the minimal `devices:` for the hardware
profile, `--group-add keep-groups` (dialout/gpio/audio), `cap_drop: ALL` and
`no-new-privileges` (see the quadlet `deploy/ferrospot.container`, which
systemd starts at boot, and `compose.example.yaml`).

## Hardware interfaces

- **Serial MMDVM modems** (GPIO hats, USB): UART, usually 115200 baud. Binary
  frames (`0xE0`, length, command, payload): GET_VERSION, SET_CONFIG, SET_FREQ,
  SET_MODE, GET_STATUS polling, per-mode data, ACK/NAK. The modem does RF and
  the physical layer; MMDVM-Host does protocol logic; gateways do networks.
  On a Pi 3/4 and a Pi Zero 2 W the hat needs the full PL011 UART
  (`disable-bt`); on a Pi 5, UART0 (`dtparam=uart0=on`). Either way, no serial
  console on that UART ([host prep](host-prep.md); Pi 5 and Zero 2 W tested
  2026-12-19).
- **SX1255 / IQ (Phase 3)**: MMDVM-IQ runs the MMDVM firmware as a host process
  and talks to MMDVM-Host over UDP; hardware access through SoapySDR; IQ over
  I2S (Pi as I2S slave), chip set up over SPI. Timing-sensitive.
- **Displays**: I2C OLED (#148) and Nextion screens (#149, [nextion.md](nextion.md)) through MMDVM-Display.

## Build and delivery

- `Dockerfile`: cross-compiling stages on the build host (`tonistiigi/xx`)
  for the web UI, the Rust binary, the G4KLX programs and checksum-pinned
  s6-overlay; a small Debian runtime stage. Multi-arch amd64/arm64/armv7.
  The Rust binaries are built with `cargo-auditable` (pinned version), which
  embeds their crate list, so the image scan sees the Rust dependencies.
- CI (`.github/workflows/ci.yml`): rust, cargo-deny, web, diff-coverage,
  lint-misc, gitleaks, image smoke test; `CI OK` is the single required check.
- Resources (`resources.yml`, decision 22): on pull requests that touch the
  image or the web UI, a native arm64 runner builds the image, checks memory,
  CPU and writes against `docs/resource-budgets.toml` and runs the smoke test
  under the floor board's limits; the image size per architecture and the web
  bundle may not grow more than 10 % over `docs/resource-baseline.toml` (size
  ratchet). A nightly run soaks the image for 30 minutes on arm64 and checks
  that memory stays flat.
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
