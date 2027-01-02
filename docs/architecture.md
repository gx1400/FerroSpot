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
| `ferrospot` | `crates/ferrospot` | Binary: axum HTTP server, which serves the embedded web UI with the build-time gzip copies (`<file>.gz`, `scripts/precompress.mjs`) to browsers that accept gzip (decision 58, #267), with the hashed `assets/*` files cached for a year as `immutable` and `index.html` and the other unhashed files `no-cache` (the web app manifest `manifest.webmanifest` and its icons among them, #713; there is no service worker), so a repeat visit fetches only `index.html` and an update shows at the next load (#194); `apply.rs` (config apply; `apply/idle.rs` decides whether a restart would cut off a call, #179), `feed.rs` (MQTT status feed; `feed/m17.rs` reads m17-gateway's `m17-gateway/json` and its retained `m17-gateway/state/+` topics into M17 calls, the modem and an `m17_gateway` link, decision 51, #275; `feed/position.rs` reads the positions stations send from the services' log lines, #176), `stream.rs` (the typed live stream: events with ids, the replay ring, the in-memory history in `stream/history.rs`, the services' logs for the `log` topic in `stream/log.rs`; decisions 44 and 64), `dmrid.rs` (the DMR ID database: download, on-disk index, `DMRIds.dat`; data flow 4), `talkgroups.rs` (BrandMeister's talkgroup names as MMDVM-Display's `groups.txt` for a layout-3 Nextion, weekly, decision 52; it reuses `dmrid/fetch.rs`; `talkgroups/names.rs` puts those names on DMR group calls as `to_name`, #425), `about.rs` (build facts, the update check and the crate notices for the About page, decision 49; it reuses `dmrid/fetch.rs` for HTTP), `supervise.rs` (each managed service's run state, read from s6's 35-byte `supervise/status` file: no process spawned per request, only the fixed list of managed services, "unknown" when not under s6), `metrics.rs` (Prometheus metrics at `GET /metrics`, off by default and never anonymous: a session or an address in `[metrics] allow`; the hand-written text format and the fixed family table in `metrics/text.rs`, `/proc/self` figures in `metrics/process.rs`; decision 61, [observability](observability.md)). JSON API under `/api/v1`, the built web UI (`web/dist`, embedded with rust-embed) everywhere else. Listens on `FSP_LISTEN` (default `127.0.0.1:8080`); who may call each API route is one deny-by-default table, `auth/policy.rs` (decision 53): health and sign-in are open, the read-only dashboard routes are open while `[auth] anonymous_view` is on (redacted for viewers by `auth/viewer.rs`), everything else needs a login (#10). Until the admin account exists it refuses to start on a non-loopback address unless `FSP_ALLOW_UNAUTHENTICATED_NETWORK=1` is set, since the first-run setup page is then open to the network (decision 41); with an admin, any address works. A refused address exits with code 78 (`EX_CONFIG`) and the s6 `finish` script keeps the service down until the container restarts with a fixed `FSP_LISTEN`; the radio services keep running. SIGINT and SIGTERM shut it down gracefully: `main` installs both listeners right after binding, before the `ferrospot starting` log line and before `axum::serve` (#153; a signal before then, during the startup reconcile, still kills the process), then the open SSE streams end with their last chunk, the server logs `shutting down` and exits with status 0. No other task listens for signals. `host.rs` enforces the `Host` / HTTP/2 `:authority` allowlist (DNS-rebinding defence; rejects duplicate `Host` and mismatched authority; a request without `Host` passes, because browsers always send one): loopback names on the listen port (omitted port matches `:80`), the listen IP if specific, plus `FSP_ALLOWED_HOSTS` (comma-separated; no port = any port; `*` disables; behind a trusted reverse proxy it checks the forwarded host, and `[web] public_url`'s host always passes). A host that isn't allowed gets `403` from `host/reject.rs` (#444): a browser (a path outside `/api`, or an `Accept` that prefers `text/html`) gets a small self-contained page, in English only, that names the host (printable ASCII only, at most 100 characters, HTML-escaped) and the `FSP_ALLOWED_HOSTS` line to add, with a warning to add only a name or address the user uses for the hotspot themselves (not one from a link they don't recognise), and links the quick start's *Find the hotspot on your network*; an API client gets the JSON `{"error"}` naming the host and the setting. Both carry the app's security headers (`app::set_security_headers`: the `Host` check runs outside the app's own header layer), `Cache-Control: no-store` and `Vary: Accept`. The check's `400`s (duplicate `Host`, a `Host` that isn't visible ASCII, a `Host` that differs from the URI's authority; `host::reject::bad_request`, JSON `{"error"}`) carry the security headers too. `proxy.rs` (#205, decision 68) resolves every request once, in the outermost layer of both listeners, into a `proxy::Resolved` request extension: the client address, whether the browser used HTTPS and the host it asked for, read from the one configured header family (`[web] forwarded_headers`, `x-forwarded` by default) only when the socket peer is in `[web] trusted_proxies` (`FSP_TRUSTED_PROXIES`; empty by default, so forwarded headers are ignored), with an unknown client (never the proxy's address) when they don't name one, and `[web] public_url`'s host and scheme when it is set; the `Host` check, the origin guard, the session cookie's `Secure`, the sign-in limits and `[metrics] allow` all read it ([reverse proxies](reverse-proxy.md)). It also resolves the base path (#205 part B, decision 84): the *mount* the requests arrive under (`[web] base_path` / `FSP_BASE_PATH`, else `public_url`'s path), which `proxy::mount` cuts off the request path right after the resolution and before routing (the inner router is the outer one's fallback, since `Router::layer` runs after routing), so every route, check, metric and log sees the path it sees at the root (outside the mount `404`, except `/api/v1/health` at the root; the bare mount, and a `GET` or `HEAD` for `/` (#542), a `307` to it with a slash); and the *base* the browser sees (`public_url`'s path, else a trusted proxy's `X-Forwarded-Prefix` in front of the mount), which sets the cookie's `Path`, the redirects and the `index.html` the server rebases per request (`app.rs`, `rebase_html`: its root URLs under the base and `<meta name="ferrospot-base">`, uncompressed, `Vary: X-Forwarded-Prefix`). The web app is built once with Vite `base: './'` (chunks, preloads and CSS assets resolve relative to the bundle; `index.html` keeps root paths) and reads its base in `web/src/base.ts`. Optional HTTPS (#100, decision 24) is in `tls/`: off by default; with `[web.tls] cert_file` and `key_file` set, or `self_signed = true` (or `FSP_TLS_*`), a second listener serves the same router over TLS on `FSP_LISTEN`'s IP and the HTTPS port (default 8443), so the listen check above covers it. `tls/settings.rs` merges the config with the `FSP_TLS_*` overrides; `tls/files.rs` reads the user's PEM pair by path (a regular file of at most 1 MB) and re-reads it when its modification time or size changes (every 30 s), serving a new pair only if the key belongs to the certificate and the certificate hasn't expired, otherwise keeping the old one; none of it depends on ACME code; `tls/self_signed.rs` makes a certificate when no files are set and `self_signed` is on (own files win when both are), kept in `/data/tls/self-signed/` (folder 0700, files 0600) and re-issued for new names or addresses, 30 days before expiry, or when the stored one is missing or unusable, always with the stored key, so its SPKI pin stays the same; `tls/cert.rs` parses and describes a certificate (names, validity, fingerprint, SPKI SHA-256 pin) and flags one that is expired or not valid yet (a wrong clock); `tls/listener.rs` is the TLS listener (32 handshakes at once, 10 s handshake timeout, certificate swapped in without dropping connections); `tls/redirect.rs` is the opt-in HTTP-to-HTTPS redirect (never for `/api/v1/health`, nor for a request from a trusted proxy that says the browser used HTTPS: on the plain listener it sits inside the proxy resolution and before the `Host` check, `proxy::edge_with`); `tls/mod.rs` is the manager task that follows the applied config, and `tls/api.rs` serves `GET /api/v1/https` (signed in only), with a `proxy` object: the number of trusted proxy ranges, the `public_url` in effect and whether this request came over HTTPS through a trusted proxy. Without a usable certificate the HTTPS port stays closed and the status says why. Requests served over TLS carry the `host::ViaTls` extension, the one marker for "came over FerroSpot's own TLS": the `Host` check accepts the certificate's names and the HTTPS port only with it, and the session cookie gets `Secure` from it (`docs/auth.md`). `tls::listener::server_config` is the only place the server's TLS configuration is built, so the hub link (decision 32) can add a client-certificate verifier there instead of a second listener. |
| `ferrospot-sim` | `crates/ferrospot-sim` | Simulator (decision 8). Layer 1, MQTT traffic: `run` publishes endless seeded DMR/YSF traffic, `replay` publishes a JSONL capture in real time (timestamps rewritten, optional topic prefix; only `*/json` topics: control topics are an error unless `--allow-control-topics` adds them, other topics and serial records are skipped with one warning per topic (#80); retained only for link events on the gateway topics; at most 64 KiB per line and 100,000 records), `generate` writes a scenario, `check` validates a capture against upstream `schema.json` files, `scrub` writes copies of real-hardware captures with every callsign, station ID, name, position, address and secret replaced, for fixtures (SR-20, [methodology](methodology.md#scrubbing-a-capture)). Simulates DMRGateway's network login and YSFGateway's link too; network YSF calls come from the linked reflector. `--scenario` adds faults: `network-auth-failure` (the DMR network refuses the password: `link` `failed`/`auth` every minute, no DMR network calls) or `modem-fault` (every 3 minutes an overflow report, then the modem closed for 20 s), or `m17` (m17-gateway's messages instead of MMDVM-Host's: an SX1255 modem on SPI, a link to M17-M17 C, RF and network M17 calls with SMS, data and GNSS packets; #275). In the image as the s6 service `ferrospot-sim` (`FSP_SIM_SEED`, `FSP_SIM_SPEED`, `FSP_SIM_SCENARIO`), idle unless `FSP_SIMULATOR=1` (pair with `/usr/share/ferrospot/examples/simulator.toml`, a null-modem config; `FSP_SIM_SCENARIO=m17` needs a station whose `modem.kind` is `sx1255`, such as `examples/sx1255.toml`, or the feed ignores its m17-gateway traffic as from a service that doesn't own the radio). Layer 2, fake modem: `modem` speaks the MMDVM serial protocol (versions 1 and 2) on a pseudo-terminal (`--link` gives it a fixed path) or over UDP (`--udp`, which warns when bound beyond loopback without `--peer`, the filter that makes it answer only MMDVM-Host's address), so MMDVM-Host runs its real modem path without hardware. It ACKs the WPSD `SET_OFFSETS` and `SET_LIGHTS` commands when their lengths match what the pinned MMDVM-Host sends (24 and 9 bytes). A `--description` other than the default gets ` (sim)` appended, so a simulated modem stays recognisable in logs and on the dashboard. `--fault` and `--silent-after` reproduce the modem problems MMDVM-Host reports. `--record <file>` writes every frame to and from the host as `serial` capture records (`{"t","kind":"serial","dir":"to_modem"|"from_modem","frame":"<hex>"}`: one whole frame, start byte and length included; a line that isn't exactly one valid frame is refused with its line number; a new file only, and recording stops at 100,000 frames so the capture stays readable). `--replay <file>` answers from such a capture instead of simulating: each request gets the frames that followed the same kind of request in the recording, in recorded order, and the last ones again once they run out (status polls); timing isn't reproduced, and a request kind the recording never saw gets no answer (warned once per kind). It is a command-line tool, not an s6 service, and doesn't simulate RF calls yet. FerroSpot's own config reaches it only through the terminal's `/dev/...` path; UDP needs a hand-written MMDVM-Host INI. |
| Web UI | `web/` | React + Vite + TypeScript, built to static files at image build time; the design is `docs/ux.md` (decisions 25 and 27). No router library: `routes.ts` (route table, pure matching, redirects) and `location.ts` (History API, `useSyncExternalStore`) serve the five sections `/` (dashboard), `/activity`, `/networks`, `/system` and `/settings` (with `/settings/<page>`: station, radio, modes, networks, mqtt, hostfiles, profiles, advanced), plus `/system/logs` (#28, decision 69, one lazy chunk, `pages/Logs.tsx`), `/simple` (kiosk view, no chrome), `/setup` (first-run) and `/about` with `/about/attributions` (#259, one lazy chunk, `pages/About.tsx`); a release build's table (`routeTable(false)`) leaves out the settings pages not built yet (Profiles, Advanced), which only the demo build has (#575); `/links` and `/config` redirect with `replaceState`, and so does `/profiles` in the demo only (a release has no Profiles page to send it to), other paths get a not-found page. Deep links rely on the server answering every non-API path with `index.html`. **Shell** (`App.tsx`): skip link; the lost-contact banner (`ConnectionBanner.tsx`) between the status bar and the page (above the page alone on the kiosk view); `Sidebar.tsx` is one `<nav aria-label="Main">` that CSS lays out as a 220 px sidebar (≥ 1024 px, collapsible to a 64 px icon rail, saved in `localStorage` by `sidebarPrefs.ts`, Settings and the theme toggle at the bottom), an icon rail with tooltips (600–1023 px) or a bottom tab bar (< 600 px); `aria-current` on the section; in-app navigation moves focus to the page's `h1`. The app fills the viewport and scrolls inside `<main>`. **Status bar** (`StatusBar.tsx`, a `banner`, every page but the kiosk view): the Live pill first on every screen size (`LivePill.tsx`, pure state mapping in `live.ts`, #187: `connection.ts` keeps a separate `link` slice, updated by every stream event, with heartbeat count, last event and heartbeat, interval, connected-since, reconnects, clock skew and version; a stale timer at two intervals and an offline timer at 30 s, which also reopens a silent stream with backoff; `useNotLive` marks the cards stale; the dot remounts per heartbeat so its CSS pulse plays once, no per-frame JavaScript), station callsign slot, the host and frequency pills (`radioPills.ts`, #186), Now (idle, or RX green / TX red with mode, caller, target and a running timer that pulses only while active), modem, DMR/YSF/M17 mode pills (#186: link state plus the colour code from the station facts and the talkgroups heard per slot, the YSF room, or the M17 reflector and module, shown only on an M17 hotspot, #275; every radio pill opens a detail sheet; all pills are the shared `tiles/Pill.tsx`; which pills show is a display setting in `statusBarPrefs.ts` on the prefs store, edited in the display settings sheet; phones and tablets fold what doesn't fit into `+N` on the health pill; the host name comes through `currentRadio.ts`, decision 32's current-radio context, which today always holds the local radio, and also leads the page title), a *Feed* pill only for a problem behind a live stream (broker unreachable, unreadable update), the service-activity status region (`serviceActivity.ts`, which also keeps the server's restarts held for a call, `waiting` from the stream's `services` payload, for `RestartNotice.tsx`, the strip under the bar, #179) and the palette button; on phones Now plus one health pill that opens a sheet with every slot. Its model is derived by the pure `statusBar.ts` from the one shared feed in `connection.ts` (`useStatusFeed`, `useConnectionLost`). **Data layer** (#35, no runtime dependency): the feed and the connection state live in a small external store (`store.ts`: `createStore`, and `useStore(store, selector, isEqual)` on `useSyncExternalStore`, which returns the previous selection while it is equal). **Live stream** (#146, decision 44): `stream.ts` opens one EventSource on `/api/v1/stream` (with `?topics=…,history` once the Activity page has been shown: `wantFullHistory()` reopens it, without a *Connecting* state or a counted reconnect, and a page opened on `/activity` asks at once; the dashboard alone gets only the counters and the latest calls, so its first paint doesn't wait for the hour, #234) and keeps the checked status of the last `snapshot` event; each `call`, `modem`, `link`, `health` and `service` event is applied to it by the pure `events.ts` (`applyEvent`: a call replaces its older copy, matched by mode, slot, start time and caller as on the server, or goes in front, at most 50; `modem`/`link` fields replace theirs, `null` removes one; `link` carries `m17_gateway` too, #275) with only the event's own fields decoded (`decodeStatusPart`), never the whole status again, and the page gets the result once per 16 ms batch in a timer task of its own (not `requestAnimationFrame`, whose render would join the frame's layout in one long task), so a burst of RSSI updates costs one render (#234). A change that fails the decoders is dropped and the last good status kept (the *Unreadable update* row). The `snapshot` event's `history.calls` (at most 500 kept), `health` and `config` and the `health`/`config` events go to the call history and the query cache (`setQueryData`); an `apply` event refetches the services' run state. When the browser reconnects by itself it sends `Last-Event-ID` and gets the missed events; our own reconnect after an error reply starts from a fresh snapshot. Each frame is structurally shared with the last one (`share`), so parts that did not change (the calls list, the services map) keep their identity. `share` pairs array items by position, so for the calls list, where a new call arrives at the front and shifts the rest, `share.ts` matches each call with an equal one of the last frame by start time and caller instead (#154): calls that did not change keep their identity, and their memoised rows don't draw again whenever a call starts or ends. A frame equal to the last one, on an open feed, changes nothing. `format.ts`'s `clock()` reuses one `Intl.DateTimeFormat` rather than building a new formatter on every call, as `toLocaleTimeString` with options does. Together these keep live updates under 50 ms of main-thread work on decision 23's throttled phone, so the dashboard is interactive within its 3.5 s budget while calls arrive. Each dashboard card subscribes to its own slice through `feedSlice(...fields)` / `useFeedSlice` (`connection.ts`): the stream state plus the snapshot fields listed for it in `dashboard/fields.ts`. Its props are typed `FeedOf<fields>`, so a card can't read a field it does not subscribe to. `dashboard/live.tsx` wires each card to its slice and its REST queries, so a frame re-renders only the cards whose fields changed, and `Dashboard` itself never re-renders for data. The palette and the dashboard's heartbeat bar read the call history (below); the status bar, which shows nearly every field and ticks each second, reads the whole feed. REST reads go through `query.ts`, a keyed cache that replaces a query library: TanStack Query would add about 10.6 KB gzipped, past decision 22's 10 % ratchet on its own, while `store.ts`, `query.ts` and the card wiring add about 1 KB. `useQuery(key, fetcher, options)` returns the `Load<T>` the cards already use. Per key: one request in flight at a time, shared by every reader and by `fetchQuery` (the contact probe), so a tick or a focus during a request joins it; the last answer stays on screen during a refresh and is kept for 5 minutes after the last reader leaves (`cacheMs`; 0 for the services run state, which must never show stale); polling every `refetchMs` for a key that sets it (only the services' run state does), paused while the tab is hidden; `setQueryData(key, data)` for data the live stream pushed; a refresh on window focus, when the tab becomes visible, on `online` and when `contact.ts` reports the hotspot reachable again; an optional timeout with its own message; an abort when the last reader unmounts, with late answers ignored; and `invalidate(key)` for mutations to call, which refetches a shown key (dropping any request in flight) and forgets one nobody shows. `queries.ts` holds the health and config-status queries: while the stream is up (or opening for the first time) they aren't fetched at all, since the stream sends both (`live` option, #234), and pushed data is kept until invalidated; when the stream fails, both are fetched at once and then on mount, focus and when contact comes back, with no polling, and once more when the stream opens again after a failure, since a reconnect that replays the missed events carries neither unless it changed, and the card would keep the outage's errors (#512); `services.ts` the services query. The decoders in `api.ts`/`decode.ts` stay the trust boundary: the cache stores only decoded replies. **Settings** (`settings/`, #40, decision 62, one lazy chunk): the config pages generated from `GET /api/v1/config/schema` (`schema.ts`: kind, range, choices, default, secret and variant of each setting; `pages.ts`: which settings each page shows and their catalogue words), one draft for every page in `store.ts`, checked through `POST /config/validate` and `POST /config/preview` 400 ms after the last change and applied with `PUT /api/v1/config` (`?when=idle` while a call is on air, abortable); `toml.ts` reads and writes the TOML subset a config uses (tested byte for byte against `web/src/fixtures/config-redacted.toml`, the server's own `GET` output, and the schema fixture `config-schema.json`, both golden files of `ferrospot-config`). The demo answers the same API from `demo/config.ts`. **Command palette** (`Palette.tsx`, Ctrl/Cmd+K or the search button): a modal combobox over sections, settings pages and last-heard callsigns, ranked by `palette.ts`; planned actions show as "coming soon" in the demo only, and a release lists only entries it has (`paletteItems`, #575). Modal surfaces (`Sheet.tsx`, the palette) share `dialog.ts` (Escape, Tab trap, focus restore). Icons are inline SVG adapted from Lucide (ISC, notice in `icons.tsx`). **Dashboard** (`pages/Dashboard.tsx`, cards in `dashboard/cards.tsx`): Now, Activity (recent calls with RF/network filters, a 60-minute heartbeat bar from the pure `dashboard/heartbeat.ts` with a text summary, a detail sheet per call), Radio (modem, TRX, mode, the radio and DMR facts from the pure `dashboard/tiles.ts`, an SPI radio named by its description with no firmware, RSSI/BER sparklines; *Not reported* in place of the RSSI line when the RF calls are M17, `format.ts` `rssiNotReported`, #275), Modes (one chip per mode, M17 among them), Networks (one row per DMR network, the YSF reflector and, on an M17 hotspot, the M17 reflector and module from the stream's `m17_gateway` link, `m17RowStatus`/`m17On` in `status.ts`, #275; `dashboard/tiles.ts`; `m17Radio` tells an SX1255, which runs only M17, by `modes` listing M17, so the card's empty state and the Networks page name only M17 there), Services (run state from the live stream's `services.run`, or `/api/v1/services` while the stream is down, with the last MQTT message as detail, and an *n/m running* header chip; a *Display* row for MMDVM-Display, shown only once the supervisor knows it or it has sent a message (`OPTIONAL_SERVICES`, `shownServices`, #217), and the same for m17-gateway (#274, #275), so a hotspot without a screen reads *Off*, never *No messages yet*; see below), System health (one "All OK" line while healthy, expanded in its place when degraded). `dashboard/layout.ts` declares each card's variant per device class (`deviceClass.ts`, `matchMedia` at 600/1024 px): desktop is a rearrangeable grid ("Edit layout": pointer-event drag handles, Move up/down, Hide, Reset); phones and tablets get curated, CSS scroll-snap pages that fit the viewport (tab-list dots, previous/next buttons, arrow keys; the last page remembered), with cards left out or compact on phones. Layouts are validated on read and saved per device class in `localStorage`. **Activity** (`pages/Activity.tsx`, #39, docs/ux.md "Activity page"): the call history with callsign/DMR ID search, mode, target, time range and RF/network filters kept in the query string (pure `activity/filters.ts`; `location.ts` `useSearch`), a heartbeat bar of the matches, a detail sheet per call (`activity/CallDetail.tsx`, shared with the dashboard) and a windowed list: the pure `activity/virtual.ts` picks the rows in view of `<main>`'s scroll (fixed row height, measured from the drawn rows, a `ResizeObserver` for width changes) plus the focused row, so a few dozen rows are in the DOM whatever the length; no virtualisation library. Rows turn into two-line cards below 40 rem through a CSS container query. **Logs** (`pages/Logs.tsx`, #28, decision 69, docs/ux.md "Logs page"): `logs/stream.ts` opens an EventSource of its own on `/api/v1/stream?topics=log` and, after any error, a new one with backoff, so each connect starts from the snapshot's `logs` (log lines have no ids to replay); `logs/useLogs.ts` hands lines to the page every 250 ms, at most 3,000 kept; the pure `logs/model.ts` decodes lines, filters them (service, minimum level, text; in the query string), and writes the copy and download text (ISO 8601 times). The list reuses `activity/virtual.ts` inside its own scrolling box and follows the newest line until paused, which freezes the view. Noise reduction (#178, pure `activity/noise.ts`, shared with the dashboard card): kerchunks (finished calls under the display-settings threshold, never a late entry) are left out of the card and, unless `?kerchunks=show`, the page, while the heartbeat bar counts them and fades minutes that only had them; `?view=stations` folds the list to the newest call per station (mode plus the callsign cut at `-` or `/`); active calls sort first. **Per-browser preferences** (`prefs/store.ts`): `createPref` keeps one validated `localStorage` key per preference in a store that every reader subscribes to (`usePref`), follows other tabs through the `storage` event and keeps a choice for the page when storage refuses it; `parseJsonPref`/`serializeJsonPref` handle object prefs, storing only what differs from the defaults. `prefs/display.ts` holds the display settings (`ferrospot.display`: clock, time zone (this device's or UTC, #28; `useClock`, `useLogClock` and `useShortTime` apply it), units, history window, card rows, kerchunk threshold), edited in `DisplaySettings.tsx`, a sheet opened from the sidebar or the status sheet (`displaySheet.ts`) and mounted once by the shell, which also sets `data-clock` on `<html>` for the time columns. The theme is a pref too (`theme.ts` `themePref`, its own key so `theme-init.js` can read it before the first paint). **Call history** (`activity/history.ts`): every screen that shows past calls reads a `HistorySource` (`get`/`subscribe` of `{ calls, ready, stream }`) through `useCallHistory`. The source starts from the server's in-memory history (the `snapshot` event's last hour of calls, #146) and keeps the calls that scroll out of the feed's `last_heard`: each snapshot or history is the whole truth for the time it covers, older kept calls are appended (`mergeHistory`), capped at 500, in memory only, cleared when the last reader leaves; the shell keeps it subscribed on every page (`useKeepHistory`, no re-render). While contact with the hotspot is lost, the live cards (Now, Activity, Radio, Modes, Networks, Services) get a dashed border and a *Not live: last known values* chip in place of their own, and a call that was on air shows *Was on air* with its timer stopped. Design tokens (surfaces page < card < raised, one accent, status tones at 4.5:1, mode hues `--mode-*`, RX/TX, type, motion ≤ 200 ms) are CSS custom properties in `tokens.css`. Dark mode follows `prefers-color-scheme` unless the user picks light or dark: the choice is saved in `localStorage` and set as `data-theme` on `<html>`, and `public/theme-init.js`, a blocking external script (the CSP forbids inline scripts), applies it before the first paint. Cards are built from the tile kit in `web/src/tiles/` (#34), which has no runtime dependencies: `Tile`, `TileBoundary` (one error boundary per card, retries when its `resetKey` changes), `StatusChip`, `Stat`/`StatGroup`, `Sparkline` (geometry in the pure `sparkline.ts`), `Callsign` and `ModeTag` (mode label with its hue). Kit components are memoised, and the 1 s clock (`ticker.ts`) reaches only the leaf components that show a time. `api.ts` (REST, 10 s timeout; health, config status and the services' run state come from the live stream, and through `query.ts` only while the stream is down), `feed.ts` and `stream.ts` (EventSource on `/api/v1/stream`; when the browser gives up after an error reply, reconnects with backoff from 1 s to 15 s), `connection.ts` (one shared feed for the whole app, opened by the shell on every page, and whether the hotspot can be reached: API requests report contact through `contact.ts`, a network error, timeout or 502/504 counts as lost, and a health probe retries with the same backoff until the hotspot answers, through the query cache, so it joins the System health card's request and updates it; after 2 s without contact, a sticky `role="alert"` banner at the top of every page, kiosk view included, says so with a next step and a *Try now* button, the live dashboard cards are marked *Not live* with a `StatusChip`, and both go away by themselves once the feed opens or sends a frame again, announced in a polite live region), `status.ts`/`format.ts` (pure display mapping, unit-tested). Every REST reply and SSE frame passes a hand-written decoder (`decode.ts`, no schema library) before the UI sees it: wrong types reject the payload (a bad frame keeps the last good snapshot and the Live feed row says so), text from the air or the network loses control and BiDi characters and is cut to 128 characters, the config error is one line, the config mistakes (`errors`, at most 20, as `diagnostic.rs` sends them) and their `more` count are checked field by field, the services map keeps at most 64 entries (the known services always), the station state (#37) keeps at most 16 DMR networks, 16 modes and 8 modem modes like the server, with whole-number frequencies and counts, and the run-state reply of `/api/v1/services` must list at most five services (`MANAGED`), each with a known `state` and a whole-number `for_secs`, or it is rejected and the Services card falls back to the feed. Remote-station text renders in `<bdi>` with CSS width bounds. Services (`services.ts`) take the run state from the stream's `snapshot` and each `service` event (`services.run`, `since` in Unix seconds rounded down to 10 s, plus `next_try`, `delay_secs` and `reflector` when they apply, as in `/api/v1/services`, #742) while the stream is up, so nothing polls (#146); an `apply` event, a `snapshot` without the run state and the stream going down each ask `/api/v1/services` once. While the stream is down it is fetched through `query.ts` when the Services card mounts, on focus and when contact comes back, never on a timer, one request at a time with a 5 s timeout, not cached once the card is gone; the feed alone when the state is unknown. An error boundary around the routed page (cleared by navigating) and one around the whole app show what happened with *Try again* and *Reload page* instead of a blank page. Times that tick ("12 s ago", a call on air) come from one shared 1 Hz clock (`ticker.ts`) used only by the leaf components that show them; services beyond the known four are capped at eight plus a count. |
| Public demo | `web/src/demo/`, `web/demo/_headers`, `.github/workflows/demo.yml` | `npm run build:demo` (`vite build --mode demo`) builds the same UI with a browser-side fake of the transport: `fetch` for `/api/v1/*` and the status `EventSource` (decision 21). `scenario.ts` makes the hotspot state a pure function of wall-clock time (a 3-minute loop of DMR/YSF calls, replayed so the last-heard list is full at 50 like the server's, a YSF unlink, a simulated modem dropout and a DMR ID update held for the DMR calls from 82 to 114 s, #179), so every visitor sees the same thing. With `?demo-m17`, `m17.ts` is the hotspot instead (#275): m17-gateway on an SX1255 radio over SPI (MMDVM-Host and the gateways off), a reflector module that relinks once a loop, and RF and network M17 calls without RSSI, like `ferrospot-sim --scenario m17`; `m17Links.ts` answers its link control (`GET /api/v1/links`, `POST /api/v1/links/m17`, #704) with a simulated m17-gateway restart, holding the request while an M17 call is on air. `dstarLinks.ts` answers D-Star link control on the default hotspot (`POST /api/v1/links/dstar`, `GET /api/v1/hostfiles/dstar-reflectors`, #723) with a simulated DStarGateway whose links go out as `dstar_links`. Writes are refused (403) and nothing leaves the browser. **Prototypes** (`demo/prototypes/`, docs/ux.md): clickable mocks of screens not built yet, each with a visible "Prototype" marker and a "demo only, nothing was saved" notice on save: Settings (a list that drills down into mock forms per page, credentials masked), System (segmented tabs on phones: services with restart buttons that drive the status bar's activity slot, a paginated log, versions, host files, resources, modem) and the four-step first-run wizard at `/setup`. `main.tsx` loads the demo layer and `App.tsx` lazy-loads the prototypes only when `MODE` is `demo`, so normal builds drop both and keep the placeholder pages (CI checks `web/dist` for the `ferrospot-demo-build` marker). The Demo workflow deploys it on every push to `main` touching `web/` to the Cloudflare Pages project `ferrospot-demo`. Its `_headers` revalidates `/assets/*` (`max-age=0, must-revalidate`) instead of the appliance's year-long `immutable`, because Pages answers a missing asset with its `index.html` (200) and an immutable rule would pin that HTML under the chunk's name at the edge (#364, decision 72). Lazy page chunks go through `web/src/chunk.ts`: a chunk gone after an update reloads the page once (a 30 s guard in `sessionStorage` stops loops), and the duck's chunk fails quietly to no duck. |
| G4KLX programs | `upstream/` submodules | MMDVM-Host, DMRGateway, YSFGateway, MMDVM-Display and F4FXL's DStarGateway (decision 79: built without libcurl, its D-Star host files written by FerroSpot) built at pinned commits (MMDVM-Display with its OLED and Nextion drivers, linked against `upstream/ArduiPi_OLED` and FerroSpot's i2c-dev shim `container/oled/bcm2835-i2cdev.c` instead of the library's `/dev/mem` code, decision 28). Each runs via `run-when-configured`: it waits until its rendered INI exists in `/run/ferrospot/rendered/`, then (up to `FSP_BROKER_WAIT` s, default 15) until the MQTT broker in that INI accepts connections, because libmosquitto never retries a first connection that failed. YSFGateway then goes through `wait-for-dns`, which holds it until the host names it must resolve at start resolve (see YSFGateway and DNS at start below, #143). |
| Mosquitto | image package | Embedded broker; only the internal account `fsp-internal` may publish, others read. The display's account `fsp-display` (decision 28) may also publish, but only `mmdvm-display/log`, `mmdvm-display/json`, `mmdvm-info/command` and `mmdvm-host/display-in` (a Nextion on the modem's header, decision 43), and reads only the four topics MMDVM-Display subscribes to. m17-gateway's account `fsp-m17` (decision 51) may publish only `m17-gateway/#` and reads nothing. The broker also publishes its own log to `$SYS/broker/log/<level>` (`log_dest topic`), which only the internal account reads, for the Logs page (#28). See README "MQTT". |
| Display info | `crates/ferrospot/src/info.rs` | Answers MMDVM-Display's requests on `mmdvm-info/command` with the JSON G4KLX MMDVM-Info would publish on `mmdvm-info/json` (decision 28): `Addresses` (one entry from `host_addrs::read()`, the list `/simple` shows: the default route's interface from `/proc/net/route`, or the first interface of that list when the route's isn't in it; container plumbing such as `podman0` is never shown. The list is empty, `"Addresses": []`, when it is unknown: in a bridged container, and on a host whose only LAN addresses sit in `10.88.0.0/16` or `172.17.0.0/16` with no global IPv6, because those look like podman's and docker's default bridges; MMDVM-Display then shows no IP) followed by `CPU` (temperature, clock, load from `/sys` and `/proc`), and `Config MMDVM-Host` / `Config DMRGateway` with only the keys MMDVM-Display reads from the rendered INI files (callsign, ID, duplex, frequencies, mode `Enable` flags, location), never a password or `Options`. Its own MQTT connection on the feed's broker target; publishes nothing unless asked. |
| Bundled host files | `.github/workflows/image.yml`, `hostfiles/`, `rootfs/usr/local/lib/ferrospot/seed-hostfiles` | The image workflow bundles the `hostfiles-data` branch of [dvHostFileGeneration](https://github.com/gx1400/dvHostFileGeneration) (the DVRef generator and public site, split out of this repo; decision 14) into `/usr/share/ferrospot/hostfiles/`: `YSFHosts.json`, `P25Hosts.json`, `NXDNHosts.json`, `M17Hosts.txt`, `reflectors.json`, `reflectors.schema.json`, `manifest.json`, `ATTRIBUTION.txt`, `GENERATED_AT` (the site's `index.html`, `_headers` and `robots.txt` are left out). Hotspots never fetch from that branch or the site. |
| s6 services | `rootfs/etc/s6-overlay/s6-rc.d/` | `dstargateway` (decision 79, [dstar.md](dstar.md)) runs `ferrospot --dstar-hosts` to write its host files, then DStarGateway via `run-when-configured`. Its stdout goes through an s6-rc pipeline to `dstargateway-log` (s6-log), which copies each line to the container log and keeps the newest in memory for FerroSpot's D-Star poller (#634); `mqtt-secret-init` also creates `/data/secrets/dstar-remote.pass` for its loopback remote control. Oneshot `mqtt-secret-init` creates `/data/secrets/mqtt-internal.pass`, the password of the broker's internal account, `/data/secrets/mqtt-display.pass`, the display account's, and `/data/secrets/mqtt-m17.pass`, m17-gateway's, if there are none. Oneshot `render-config` runs after it and renders the files into memory. Then `mosquitto` starts. It reports ready to s6 (`notification-fd` 3, #477) once its port listens, through `mosquitto-ready`, so the services after it don't log a refused first connection. Fail-safe: after 10 s without a listener it reports ready anyway with one warning, and an idle broker (external mode, no memory for its files), a run-script error or a restart after the broker exited reports ready at once, so a broken broker never holds the dashboard back. `ferrospot`, `mmdvm-host`, `dmrgateway`, `ysfgateway`, `ferrospot-sim` depend on it, and so does `mmdvm-display`, which idles until `[display]` renders `MMDVM-Display.ini`, and `m17-gateway`, which idles until `[m17]` on (the SX1255, or an MMDVM modem with M17 alone, decision 137) renders `m17-gateway.ini` (and while the shield's SPI, GPIO or sound devices, or the modem's serial port, aren't in the container, saying which). Oneshot `hostfiles-seed` (before `ysfgateway`) copies the bundled snapshot to `/data/hostfiles` when that has none or an older one. |

## API (current)

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/health` | Liveness and version: the bare `Cargo.toml` version to anyone, and the full `version` and `revision` (as `/api/v1/about`, decision 86) only to a signed-in caller, a loopback caller or while the anonymous view is on (the stream's `health` and `heartbeat` events, for those who may open the stream, carry both); plus `busy` (modes with a call on air or within the hang time) for loopback callers, or anyone while the anonymous view is on, for the auto-update pre-check ([apply when idle](#apply-when-idle)), and for the same callers `modem_open` while a serial modem and the embedded broker are configured, for the container's health check (#190); and `under_voltage` (`ok` or `seen`, absent where it can't be read; [under-voltage](#under-voltage-on-a-raspberry-pi)) and `clock_synced` (`true` or `false`, absent where it can't be read; [clock synchronisation](#clock-synchronisation)) for the same callers and signed-in users |
| GET | `/metrics` | Prometheus metrics (text format 0.0.4; [observability](observability.md), decision 61). `404` while `[metrics] enabled` is off (the default); otherwise a signed-in session or a source address in `[metrics] allow`, never the anonymous view (`401`) |
| GET | `/api/v1/config` | The config without its secrets (TOML, see [Secrets in the API](#secrets-in-the-api)): parsed and written out again, so comments and layout are not returned; `writeOnly` settings read `"********"` and passphrases inside `options` `[hidden]`. `404` without a file, `409` (no text from it) for a file that doesn't parse |
| PUT | `/api/v1/config` | Apply a TOML config (`Content-Type: application/toml`, max 128 KiB): validate, write, render, restart changed services; returns what changed. Turning on a mode the radio can't run is `422` with `errors` ([mode capabilities](#mode-capabilities), override `?unknown_modes=allow` only for modes that can't be checked yet). `"********"` and `[hidden]` keep the stored secret. The file keeps its comments, key order and formatting (`ferrospot_config::layout`, #320): the document's values are written onto the file on disk with `toml_edit`, so a key the document leaves out is removed, a new one is added (unless it only restates a default), `[[dmr.networks]]` entries are matched by `name`, and comments in the submitted document win for the keys they sit on; if the result would load to a different config than the document, the document is written as sent. `?when=idle` first waits for the calls the restarts would interrupt to end (see [Apply when idle](#apply-when-idle)); `?when=now`, the default, applies at once. A station ID that is a BrandMeister login ID is `422` with a proposed `fix`; `?fix=dmr_id` applies it (#490, decision 97) |
| GET | `/api/v1/status` | Open to anonymous viewers without the modem's port and address and the DMR masters' address and port (decision 53), and without `addresses` unless the viewer is the hotspot's own kiosk (decision 145). Live status snapshot: the hotspot's `host` name (#186: read once at start from `/proc/sys/kernel/hostname`, control characters dropped, at most 64 characters; with host networking that is the Pi's own name, otherwise the container's `hostname:`/`HostName=`), the radio's stable `radio_id` and display name `radio_name` (#181, the host name for now; viewers get both, see [Radio id](#radio-id)), the Pi HAT's ID EEPROM as `hat` (`product`, `product_id`, `product_ver`, `vendor`, `uuid`, each absent when unknown; no `hat` without an EEPROM; viewers get it without `uuid`, see [HAT ID EEPROM](#hat-id-eeprom)), the host's IP addresses by interface as `addresses` (#972, `host_addrs.rs`: `[{"name", "ipv4"?, "ipv6"?}]`, wired first, then Wi-Fi, then the rest; `[]` when the host has none, absent while unknown, e.g. in a bridged container; read every 10 s; an anonymous viewer gets it only as the hotspot's own kiosk, decision 145), broker connection, mode, modem (open, problem, firmware, protocol, connection, port, overflows), the CW ID timer's `id_holdoff` (new network calls held off for an ID due) and `id_cut` (a call cut at the limit for it, #485), per-mode state, station facts from the applied config (`station`: DMR ID, modem kind and port, DMR colour code, timeslots and networks with their masters and ESSIDs, `dstar`: D-Star's `callsign` and `module` while D-Star is on, #633, `parrot`: per slot, the network an RF private call to BrandMeister's parrot 9990 reaches (`[{"slot", "private_call", "network"}]`, #446: the first enabled network passing that slot's private calls, if it is BrandMeister, and only while no enabled network has a `PCRewrite` or `TGDynRewrite` that takes the call), and `lookup`, the station's default for callsign lookup links from `[web] lookup`: `qrz`, `hamqth`, `radioid` or `off`, #304, which viewers get too; no secrets, decision 39), RadioID's word on the station's IDs (`station.radioid`, #441, signed in only; see data flow 4), DMR network login (`dmr_networks.<name>.state`: `logged_in`, `unlinked`, `failed` or `unknown`, next to upstream's raw `action`, whose `linking` is the logged-in state; also set from DMRGateway's `Logged into DMR Network` status text, and `unlinked` with reason `stopped`/`starting` while DMRGateway restarts, #193) and YSF link state, RX/TX frequency and duplex, per-service last seen, last heard (50; a DMR caller is named from the DMR ID database when the call starts: `from` becomes the callsign, plus `name`, `location` (city, state, country) and `lookup`, `found` or `not_found`; a YSF caller gets `name` and `location` by callsign; without a database there is no `lookup`; a DMR group call also has `to_name`, the talkgroup's name from `groups.txt`, on a slot whose talkgroups are BrandMeister's own and when the list has the number, #425, see docs/hostfiles.md) |
| GET | `/api/v1/status/stream` | Server-Sent Events: `status` event with the full snapshot now and after every change (bounded burst coalescing, max 32 concurrent subscribers, closes on graceful shutdown), and a `heartbeat` event every 5 s (`HEARTBEAT_INTERVAL`, #187; data `{"interval_ms":5000,"server_ms":<server clock, ms since the epoch>,"version":"<FerroSpot version>"}`; the first one interval after the first snapshot). The heartbeat replaces axum's keep-alive comment, so it also keeps proxies from closing a quiet stream. The web UI no longer uses it (#146 part 2); kept for the resource check (`scripts/resource-check.sh`) and the server tests until they move to `/api/v1/stream`. |
| GET | `/api/v1/stream` | The typed live stream (decision 44, `stream.rs`). `?topics=` picks events from `calls`, `modem`, `links`, `services`, `health`, `config`, `apply`, `log`, `gps`, plus `history` for the whole history in the `snapshot` (none: all but `log` and `history`; unknown: `400`). First a `snapshot` event: `{"status": <as /api/v1/status>, "history": {"calls": [newest first; without the `history` topic only the latest 8, as the dashboard shows], "minutes": [{"t","calls","rf","network","modes","on_air_s"}], "samples": [{"t","mode","slot","kind":"rssi"|"ber","value"}, only with the `history` topic], "radio_id"}, "health": {"status","version","broker_connected","under_voltage","clock_synced"}, "config": <as /api/v1/config/status>, "services": {"run": [{"name","state","since", "next_try"?, "delay_secs"?, "reflector"?: as in /api/v1/services}], "last_seen": {...}, "waiting": [...]}}` (plus `"logs"` with the `log` topic). Then: `call` `{"action":"start"|"update"|"end","call":{...},"radio_id"}` (updates carry live `rssi_dbm`/`ber_pct`, at most 4 a second per call; a DMR group call's `to_name`, see [Names on the stream](#names-on-the-stream)), `modem` (mode, modem, per-mode state, [capabilities](#mode-capabilities), radio, station facts, `dstar_ignored`: the newest RF D-Star header MMDVM-Host ignored, `null` when there is none, see [dstar.md](dstar.md#program-your-radio), the CW ID timer's `id_holdoff` and `id_cut`, the host's `addresses` as in the status, `null` while unknown, and for an anonymous viewer only as the local kiosk, decision 145), `link` (`ysf_link`, `dmr_networks`, `ysf_gateway`, `dmr_selected_tg`: the talkgroup [link control](#link-control) selected per DMR slot, `dmr_selected_tg_names`: slot → that talkgroup's name where one is known, see [Names on the stream](#names-on-the-stream), `dstar_links`: DStarGateway's repeater links, `m17_gateway`: m17-gateway's reflector link, `null` without one), `service` (same shape as the snapshot's `services`, with `waiting` as in `/api/v1/services`; on a run-state or `waiting` change, or new last-seen times at most every 10 s), `health` (on broker connect and disconnect, and when `under_voltage` or `clock_synced` changes), `config` (the config status, after an apply or when the file on disk changes), `apply` (`{"applied":true,"config_changed","changed","restarted","restart_errors":<count>}` or `{"applied":false,"reason":"invalid"|"error"}`), `log` (`{"t","service","level","message"}`, `target` too for FerroSpot's own lines: one line of a service's log, `level` `debug`, `info`, `warning` or `error`, masked as in *Service logs* below, no id; the snapshot's `logs` is every line kept, oldest first), `gps` (as `GET /api/v1/gps`, also in the snapshot as `"gps"`; at most one every 5 s, sooner only for a connection change or a new config, and only when it changed) and the `heartbeat` (as above, no id). Every other event has an id `<boot>-<seq>`; a reconnect with `Last-Event-ID` gets the missed events for its topics, or a fresh `snapshot` for its topics when they are gone. Open to anonymous viewers with the same redactions, the `gps` data reduced as for `GET /api/v1/gps`, without the `config`, `apply` and `log` events and the snapshot's `config` (decision 53, `auth/viewer.rs`). Shares the 32-subscriber limit, shutdown and session ending with `/api/v1/status/stream`. |
| GET | `/api/v1/gps` | GPS from gpsd (#284, `gps.rs`), the typed stream's `gps` data: `{"enabled", "sky_card", "location_precision", "location": {"source": "gps"\|"config", "lat", "lon", "alt_m", "locator"} or null}`, and while `[gps] enabled`: `connection` (`state` `connecting`, `connected`, `silent` or `error`; `error` a code, `unreachable`, `closed`, `silent`, `not_gpsd` or `refused`, with the English `message`; gpsd's `release`, the number of `devices`, the first `device`, `device_missing`), `fix` (`mode` `none`, `2d` or `3d`, `lat`, `lon`, `alt_m` (3D only), `speed_mps`, `track_deg`, `eph_m`, `epv_m`, `used` and `visible` satellites, `hdop`, `pdop`, `good`: at least `min_fix`), `clock` (`{"offset_ms": host minus GPS, the median of gpsd's last 9 `TOFF` reports, or of the last 9 fixes when gpsd sends no `TOFF`, rounded to 10 ms, "warn": above 1 s}` or null) and, with `sky_card`, `satellites` (`[[prn, gnss, azimuth, elevation, snr, used], …]`, those above the horizon). `location` is the fix when `use_location` and the fix is good, else `[station]` latitude and longitude (null when both are 0). Open to anonymous viewers, reduced by `location_precision`: `grid6`/`grid4` give the locator square's centre and drop `fix` coordinates, height, speed and heading, `off` drops `location` (`gps::redact`); never the device path |
| GET, PUT | `/api/v1/gps/settings` | Settings → GPS: `[gps]` as the config file says, as JSON (the defaults without a file); `PUT` with the same JSON replaces the `[gps]` section in the file in place (the rest keeps its comments) and applies it like `PUT /api/v1/config` (`422` with `errors` for invalid settings, `409` without a config file or with one that isn't TOML). Signed in; `PUT` needs the CSRF token |
| POST | `/api/v1/gps/test` | Settings → GPS's connection test: `{"host", "port", "device"}`; connects (3 s per step), reads gpsd's greeting, sends `?WATCH` and waits for the device list and a first `TPV`; answers `{"ok", "error", "message", "release", "devices", "fix"}`. Only gpsd's parsed fields come back, never what another server sent. Signed in, with the CSRF token |
| GET | `/api/v1/links` | [Link control](#link-control) (#241): each link provider's `mode`, `call_mode`, `capabilities` (`how`: `live`, `restart` or `unavailable` with a `reason`; `actions`; mode-specific `targets`; `parrot`) link `state`, and for YSF and D-Star `returns` (where the link goes back to by itself, #610). Open to anonymous viewers while the anonymous view is on, with the same answer (#509, decision 98) except M17's `own` (your own reflectors with their addresses, #740), which is signed in only: a viewer gets `"own": []` |
| POST | `/api/v1/links/{mode}` | Link or unlink now: `{"action": "link"\|"unlink", "target", "slot", "confirm"}` → `202` with the commands `sent`; the result comes as the stream's `link` event. `409` with `"confirm_required": true` while a call is on air on the mode (send `"confirm": true` to go ahead). `{"action": "keep", "target"}` (YSF, D-Star, #610) makes the target the startup link instead: it changes only `ysf.default_link` or `dstar.default_link` and answers like `PUT /api/v1/config?when=idle`; with `"preview": true` it changes nothing and answers like `POST /api/v1/config/preview`. Signed in, with the CSRF token; see [Link control](#link-control) |
| POST | `/api/v1/links/m17/test` | M17 link test (#786): `{"address", "port", "module"}` → `{"result", "ms"?, "listed_as"?}` after one `CONN`/`ACKN`/`DISC` handshake; nothing on the radio or the gateway changes, and the reflector the hotspot is linked to now is never sent to (`linked`), nor anything while its address is unknown (`link_unknown`). One per 5 s per account (`429`, `too_soon`). Signed in, with the CSRF token; see [Link control](#link-control) |
| GET | `/api/v1/modem/ports` | The first-run setup's modem step (#127 part A, [modem probe](#hardware-interfaces), decision 93): `{"ports": [{"path", "kind": "uart"\|"usb", "alias_of"?, "configured", "in_use", "reason"?}]}`, the allowlisted character devices in `/dev`. `alias_of`: the device a symlink resolves to; `configured`: the rendered `[Modem] UARTPort`; `in_use`: the busy rule refuses it, and `reason` says why with the probe's refusal code (`in_use`, `assigned`, `modem_port_unknown` or `config_unreadable`). Opens nothing. `500` `failed` if listing fails (#517). Signed in. |
| POST | `/api/v1/modem/probe` | `{"port": "/dev/ttyACM0"}`, a path the list gives. `200` with `{"port", "outcome", ...}`: `found` (`speed`, `protocol` 1 or 2, `description`), `unknown_protocol` (`speed`, `protocol`, `message`), `no_answer` (`tried`, `message`) or `unavailable` (`reason`: `permission`, `missing`, `not_serial`, `in_use` or `io`; `message`). Refusals `{"code", "error"}`: `400` `unknown_port` or `bad_request`; `409` `in_use` (MMDVM-Host may hold it), `assigned` (the config gives it to the screen or GPS), `modem_port_unknown` (MMDVM-Host may be up, but its rendered port can't be read: every port is refused, #516), `config_unreadable` (`ferrospot.toml` can't be read or isn't TOML: every port is refused) or `busy` (another probe or an apply holds the serial lock); `500` `failed` if the probe's task fails (#517: logged with the route, never answered as an outcome). Signed in, with the CSRF token. |
| GET, PUT, DELETE | `/api/v1/setup/draft` | The first-run setup's progress (#127 part B, `setup_draft.rs`), so a reload or a restart keeps it: `{"version": 1, "step", "config"}`, where `step` is the step the user is on (1 to 32 of `a-z`, `0-9` and `-`) and `config` the settings so far as a JSON object, checked as JSON only (it may still have mistakes; the setup's last step validates before it applies). Every `writeOnly` setting except the placeholder is taken out before it is stored, so no password is ever kept in it (decision 96). `GET` answers `null` while there is none, or when the file is damaged. `PUT` (JSON, max 64 KiB, CSRF token) answers `204`; `422` with a reason for another `version`, an unknown field, a missing one or a bad `step`, and, naming its path (`config.dmr.networks: must be a list.`), for a shape the secrets can't be taken out of: `dmr`, `mqtt` or a `dmr.networks` entry that isn't an object, `dmr.networks` that isn't a list, or an `options` anywhere that isn't a string (`null` counts as not set); `413` too big, `400`/`415` not JSON. `DELETE` (CSRF token) answers `204`, also when there was none. Any successful apply drops the draft too, whichever client made it (`PUT /api/v1/config`, a link, the GPS or security settings; `apply::apply` calls `setup_draft::forget_after_apply` once the config is applied), so an old draft can't come back as changes when setup opens by itself; a refused or failed apply keeps it. Saves, removals and that removal take one lock, so a save under way when an apply ends is dropped with it; a removal that fails is logged at warn and the apply still succeeds. The setup still sends its own `DELETE` after its apply, which is harmless and drops it at once. Signed in only: never a viewer (`401`) |
| GET | `/api/v1/config/schema` | JSON Schema of the config file |
| GET | `/api/v1/config/band-plan` | The band plan the Radio page pairs frequencies from (#172, decision 80): `{"itu1": {"name": "ITU Region 1", "bands": [{"name": "2 m", "low_hz", "high_hz", "source", "segments": [{"tx_low_hz", "tx_high_hz", "offset_hz", "direction": "up"\|"down", "source"}], "default_offset": {"offset_hz", "direction": "up"\|"down"\|null, "source"} \| null}]}, "itu2": …, "itu3": …}`, from `ferrospot_config::band_plan::plan_json`. Signed in |
| POST | `/api/v1/config/validate` | Validate a TOML document (`Content-Type: application/toml`, max 128 KiB) without applying it (200 with `warnings`, or 422 with `errors` and `more`, see below). Also checks the modes it turns on against the radio ([mode capabilities](#mode-capabilities); `?unknown_modes=allow` is the override for modes that can't be checked yet). `fix` and `?fix=dmr_id` as for `PUT` |
| POST | `/api/v1/config/preview` | What applying a TOML document (`Content-Type: application/toml`, max 128 KiB) would do, without applying it: the changed settings and the services that would restart (see below; 422 with `errors` and `more` like `validate` when invalid, and `fix` and `?fix=dmr_id` as for `PUT`). Writes and restarts nothing |
| GET | `/api/v1/config/status` | Whether the config file exists and is valid; if not, `error` (one line), `errors` (see below, without `excerpt`) and `more`; if valid, `warnings` (see below). Never echoes config contents |
| GET | `/api/v1/services` | Run state of each managed service from the supervisor: `{"services": [{name, state, for_secs}], "waiting": [...]}` (`waiting`: restarts held for a call, [apply when idle](#apply-when-idle)), one entry per managed service (`mosquitto`, `mmdvm-host`, `dmrgateway`, `ysfgateway`, `mmdvm-display`, `m17-gateway`); `state` is `running`, `starting`, `waiting_for_config`, `off`, `waiting_for_network` (up, but waiting for DNS before it starts the program: the service directory has a `dns-wait` file, #143), `backing_off` (up, holding the next start of a program that kept exiting, with `next_try`, Unix seconds, and `delay_secs`; #742), `waiting_for_reflector` (m17-gateway's run script waits for its reflector to be listed, with `reflector`; #742), `restarting`, `stopping`, `stopped` or `unknown`; `for_secs`, seconds since the last up/down change, only when known |
| POST | `/api/v1/services/{name}/restart` | Restart one managed service now (#112, `app/restart.rs`): `{"restarted": "<name>"}`. Only the names in `GET /api/v1/services` (`apply::MANAGED`); any other name is `404` and restarts nothing. A service that is off may be named: s6 leaves it down. Waits for a running config apply (the apply lock); `503` while the server shuts down; `502` with a fixed message when the supervisor refuses (its error goes to the log only). Signed in, with the CSRF token; never the anonymous view. `?when=idle` (#126) goes through the restart-when-idle gate: with no call on air that the restart would cut off it restarts at once (`200` as above); otherwise `202 {"waiting": "<name>", "modes": [...]}` and the restart waits in the background (see [Apply when idle](#apply-when-idle)); `400` for a `when` that is neither `now` nor `idle`, `429` when four changes already wait. A restart without `when=idle` while one waits for that service replaces the wait (*Restart now*) |
| DELETE | `/api/v1/services/{name}/restart` | Stop a restart waiting for idle (#126, *Stop waiting*): `{"stopped": true}`, or `false` when none waited (it already restarted, gave up, or was stopped from another tab). Same names, `404` and sign-in as the `POST` |
| GET | `/api/v1/system` | The System page (#126), signed in only (decision 53): `{"services": [{name, state, for_secs, last_exit?: {code\|signal}, restarts, last_restart?: {result, at, modes?}, next_try?, delay_secs?, reflector?}], "waiting": [...], "resources": {cpu_seconds, rss_bytes, open_fds, uptime_secs, data: {free_bytes, total_bytes}, budgets: {rss_bytes, container_bytes, idle_cpu_percent}}, "hostfiles": [{file, source, url?, fetched?, checked?, entries?, last_ok?}]}`. `last_exit` from the supervisor's wait status (absent for none or a clean exit); `restarts` counted by a 5 s look at the status files for as long as the server runs (`system.rs`); `last_restart` is how the last restart through `POST /api/v1/services/{name}/restart` ended since the server started (#126: `result` is `restarted`, `failed`, `busy` with the `modes` still on air when the wait gave up, or `cancelled`; `at` in Unix seconds); `waiting` is the restarts waiting for idle, as in `GET /api/v1/services`; `next_try` (Unix seconds) and `delay_secs` while a service is `backing_off`, and `reflector` while m17-gateway is `waiting_for_reflector`, as in `GET /api/v1/services` (#742); `data` is the filesystem holding `/data/hostfiles`; `budgets` are decision 22's floor-board limits (`docs/resource-budgets.toml`); host files: `dmr_ids` and `talkgroups` from their updaters' metadata (`source: "download"`), `ysf_hosts` and `fcs_rooms` from the image (`source: "image"`, `fetched` = file time). A few small reads and one `statvfs`; nothing spawned. |
| GET | `/api/v1/hostfiles/ysf-reflectors` | The list the YSF startup picker shows (#353, `app/reflectors.rs`), parsed on the server: `{"ysf": {"state": "ok"\|"missing"\|"unreadable", "generated_at": <the host-file snapshot's `GENERATED_AT`, RFC 3339 UTC, or null>, "modified": <`YSFHosts.json`'s modification time, Unix seconds, or null>, "entries": [[id, "<country>-<name>", description], ...]}, "fcs": {"state": "ok"\|"missing", "entries": [["FCS00290", name], ...]}}`. Each entry's name is exactly what `ysf.default_link` stores (see *YSF startup reflector* below). Arrays, not objects: about 4,000 entries. Built again only when `YSFHosts.json`, `GENERATED_AT` or `FCSRooms.txt` changes (size or modification time); carries an `ETag` and answers `If-None-Match` with `304`, with `Cache-Control: private, no-cache` instead of the API's `no-store` so the browser revalidates. Signed in |
| GET | `/api/v1/hostfiles/dmr-talkgroups` | BrandMeister's talkgroup names for the DMR talkgroup picker (#603, decision 109, `app/talkgroups.rs`), from the host file `groups.txt` (`talkgroups.rs`; the browser never calls BrandMeister): `{"state": "ok"\|"missing"\|"unreadable", "fetched_at": <Unix seconds or null>, "checked_at": <Unix seconds or null>, "entries": [[number, name], ...]}`, sorted by number. `missing` = no copy (not downloaded yet, or the download is off or not needed); a file of the user's own may be JSON or `91 Worldwide` lines. `fetched_at`/`checked_at` are when the copy was downloaded and last confirmed current (`talkgroups.json`), or the file's modification time for a copy without it. Built again only when `groups.txt` or `talkgroups.json` changes; `ETag`, `304` and `Cache-Control: private, no-cache` as the reflector list. Signed in |
| GET | `/api/v1/hostfiles/dstar-reflectors` | The D-Star reflectors for the reflector picker (#603, `app/targets.rs`): an entry for each name the hotspot wrote into DStarGateway's host files from `reflectors.json` (`lists.urf`, the same entries as `dstar_hosts.rs`, so every name can be linked): `{"state": "ok"\|"missing"\|"unreadable", "generated_at": <as the YSF list>, "modified": <`reflectors.json`'s modification time, Unix seconds, or null>, "entries": [[name, listed name, country, description, [[module, its name], ...]], ...]}`, e.g. `["XRF757", "XRF757 Spain", "ES", "…", [["A", "ENG"]]]`. A reflector that takes DExtra and DCS has an `XRF` and a `DCS` entry. Listed names (at most 64 characters) and descriptions (240) are plain text: tags dropped and entities decoded on the server (`ferrospot_config::targets::plain_text`), never to be rendered as HTML. Country is ISO 3166-1 alpha-2 or empty; the module list is empty when the list names none. REF and XLX names and the user's own host files aren't listed (link control takes them typed). `ETag`, `304` and `Cache-Control: private, no-cache` as the YSF list. Signed in |
| GET | `/api/v1/hostfiles/m17-reflectors` | The M17 reflectors for the reflector picker (#603, `app/targets.rs`): an entry for each name in `M17Hosts.txt`, which is what M17 link control accepts, with details from `reflectors.json` (`lists.m17`): `{"state": "ok"\|"missing", "generated_at": ..., "modified": <`M17Hosts.txt`'s modification time, Unix seconds, or null>, "entries": [[name, listed name, country, description, [[module, its name], ...], encrypted modules, type], ...]}`, e.g. `["M17-SEC", "Tri-State", "US", "…", [["C", "Tri-State"], ["K", ""]], "D", "m17"]`: the modules a hotspot can use with their listed names (or `""`), the encrypted ones apart as letters, and `type` `urf` for a `URF…` name (a URF reflector that serves M17 among other modes, #845) or `m17` (#844, for the link panel's module choice). Without `reflectors.json`, or for a name it doesn't have, the details are empty (`""`, `[]`) and the name still lists. Plain text, country, `ETag` and caching as the D-Star list. Signed in |
| GET | `/api/v1/about` | The About page (#259, decision 49): `version` (SemVer: `0.1.0`, `0.1.0-rc.1` or `0.1.0-dev.42+gfbe8c29`), `revision` (the full commit, or `null`) and `channel` (`dev`, `rc` or `release`) at the top for scripts (#420, decision 86); `build` (the same `version` and `channel`, `commit`, ref, build time, image tag, architecture and the pinned upstream commits, from the image's `FSP_BUILD_*` variables; anything missing is left out, and a missing or wrong `FSP_BUILD_VERSION` reads `<Cargo version>-dev+unknown`) and, signed in only (decision 53), `updates` (`check_daily`, `url`, and the `last` check if one ran since the start) |
| GET, PUT | `/api/v1/auth/settings` | Settings → Security (decision 53): `{"anonymous_view": bool}` as the config file says; `PUT` sets `[auth] anonymous_view` in the file in place and applies it (`409` without a config file or with one that isn't TOML). Signed in; `PUT` needs the CSRF token |
| GET, PUT | `/api/v1/me/layout` | The signed-in account's dashboard layout (#296, `layout.rs`): `{"version": 2, "desktop": {"items", "hidden"} \| null, "desktop_narrow": {"items", "hidden"} \| null, "tablet": {"pages", "hidden"} \| null, "phone": {"pages", "hidden"} \| null, "folded": {"collapsed"?, "open_on_problems"?} \| null}`. `items` are the desktop grids' cells (#426), `[{"id", "x", "y", "w", "h"}]` in cells from the top and the inline start, `desktop_narrow` the narrow grid's own once edited there; the other lists are card ids (`open_on_problems` too: the cards that open when they have a problem, not a flag); a `tablet` or `phone` may also carry `sizes`, card ids mapped to `compact` or `tall` (the card heights on the pager, #811; a card left out is Normal); `null` (or left out) is the built-in default. `GET` answers `null` while the account has none, and a file saved before #426 as it is: version 1, with `desktop: {"order", "hidden"}` and no `desktop_narrow`, which the web app lays out in that order. `PUT` (JSON, max 16 KiB, CSRF token) answers `204`; `422` with a reason for another `version` (version 1 too, so a page still on an older dashboard can't write an order over the cells), an unknown field, an id that isn't 1 to 32 of `a-z`, `0-9` and `-`, an id listed twice (in a list, or across a device class's pages), more than 64 ids or 32 pages, a cell value that isn't a whole number from 0 to 500 or a `w`/`h` of 0, a size other than `compact` or `tall`; `413` too big, `415` not JSON. Overlapping cells and sizes past a card's limits are kept, and the web app settles them when it draws. Ids the server doesn't know are kept. Signed in only: never a viewer (`401`). While `[dashboard] disable_user_layouts` is on (#426 part B6c), `PUT` answers `403` `{"error", "code": "user_layouts_disabled"}` for every account, and `GET` still answers the saved layout, which is kept for when the key goes off |
| GET | `/api/v1/layout/policy` | `{"user_layouts_disabled": bool}`: `[dashboard] disable_user_layouts` as last read (at startup and after each apply, #426 part B6c). While `true`, everyone sees the station default and only an admin changes it, through `PUT /api/v1/layout/default`. Open to viewers like the default (`Access::Viewer`) |
| GET, PUT, DELETE | `/api/v1/layout/default` | The station default layout, same body: `default.json` when an admin set one, else the layout in the file `[dashboard] default_layout` names (#426 part B6b, read at startup and after each apply), else `null`. `GET` is open to anonymous viewers (decision 53); `PUT` and `DELETE` need an admin's session and the CSRF token (the policy table's `Access::Admin` rows, #426). `DELETE` (*Reset the default*) removes `default.json` and answers `204`, also when none was set, so the config file's or the built-in layout is the default again. The web app's *Export layout* file (`web/src/dashboard/layoutFile.ts`) wraps this body as `{"kind": "ferrospot-layout", "exported", "ferrospot", "layout"}` |
| GET | `/api/v1/layout/default/source` | Where the station default comes from, for the admin's *This hotspot's default* group (#426 part B6b): `{"source": "here" \| "file" \| "built_in", "path": string \| null, "problem": "not_found" \| "unreadable" \| "not_layout" \| "newer" \| "damaged" \| null}`. `path` is `[dashboard] default_layout` when set, `problem` why its file isn't used. An admin's session only (`Access::Admin`), since it names a path in the config. A file that can't be used also shows on `GET /api/v1/health` as `default_layout: {"problem", "path"?}` (the path for a signed-in session only) |
| POST | `/api/v1/about/check-update` | Run the update check now (`about.rs`): ask `[updates] url` on the GitHub API for the latest release and, for a branch build, the branch's newest commit; answers `{checked_at, automatic, status, release?, branch?, error?}` with `status` `up_to_date`, `update_available` or `error`. A second press within 60 s gets the same answer. Needs the CSRF token like every change |
| GET | `/third-party/rust.json` | Not under `/api`, so no login: the Rust crates' licence notices that cargo-about made in the image build (`/usr/share/ferrospot/third-party/rust.json`); 404 without them. Like the web UI's files (decision 58), the image build writes a gzip copy beside it (`rust.json.gz`, `scripts/precompress.mjs`), sent with `Content-Encoding: gzip` and `Vary: Accept-Encoding` to a browser that accepts gzip: about 40 KB instead of 370 KB on the Attributions page's first load (#908). `/third-party/npm.json` comes with the web UI |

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
| `list_line` | Only on `hostfiles.own.<list>` (#740), also in the errors of a refused `PUT /api/v1/config`: `{kind, line, value, other_line, count}`, the line of the list (not of the TOML) and the kind of mistake, see [host files](hostfiles.md#entries-of-your-own). Host files hold no secrets, so `value` is the name, address or port as typed |

`warnings` lists settings that are allowed but probably not what the operator
wants, as `{path, message}` (`validate::warnings`); they never stop a config
from loading or applying. Today they are `station.cw_id.enabled` when a
config with a serial modem has CW ID off ("Station identification is off ...",
FR-19, decision 34), and `ysf.default_link` when it can't be checked against the
host file or (for the config on disk) matches no reflector in it (#192). DMR IDs that break the rules an apply checks but the stored file already had are warnings too (#490, decision 97). The dashboard shows the first one on the Configuration
row with a warn tone.

`POST /api/v1/config/preview` (#40, FR-7) answers `200` with:

| Field | Meaning |
|---|---|
| `valid` | `true` (an invalid document gets `422`, `valid: false`, `errors` and `more` as above) |
| `current` | What it was compared with: `valid` (the config file), `missing` (no file yet) or `invalid` (the file has mistakes); for the last two every setting is `added` |
| `changes` | At most 500 changed settings, sorted by name within each table: `{path, kind, old, new, secret}`. `path` as in `errors` (`dmr.networks[0].port`); `kind` is `added`, `removed` or `changed`; `old` and `new` are the values (`null` when absent). Networks are compared by position (their order is the routing order); other arrays are one value. Defaults count as set, so leaving out a default is no change |
| `more` | Changed settings left out of `changes` |
| `restarts` | Services the apply would restart, in its order (broker first): those whose rendered file would change |
| `busy` | Modes (`DMR`, `YSF`) with a call on air now, or one that ended within the hang time, that those restarts would interrupt (#179); `[]` when applying now cuts nobody off. A UI can then offer "apply now" or "apply when idle" |

Secret settings (`writeOnly` in the JSON Schema: `mqtt.password`,
`dmr.networks[].password` and `dmr.networks[].api_key`; never a setting for
its name alone, decision 82)
never carry a value: `secret` is `true` and `old` and `new` are `null`. In an
`options` string (`dmr.networks[].options`, `ysf.options`) only the passphrase
items are hidden, so the talkgroups stay readable: `TS1=1;PASS=abc;TS2=91` is
shown as `TS1=1;PASS=[hidden];TS2=91`. A change to the passphrase alone is
still `changed`, with equal masked `old` and `new`. Other current values may
appear in `old`, as they do in `GET /api/v1/config`. The preview
renders the candidate as an apply would and compares it with the rendered files
on disk, through the same functions the apply uses to decide what to restart
(`apply/impact.rs`), so the two can't disagree; it waits for a running apply to
finish. Nothing from the request body is logged.

### Apply when idle

FerroSpot doesn't have to restart services in the middle of a call (#179,
`apply/idle.rs`). A mode is **busy** while the feed has a call on it on air
(its start heard, its end not yet) and for a **hang time** of 5 s after the
last one ended, so a reply isn't cut off. The feed records when each mode's
calls start and end (`Feed::busy_modes`) as it folds in MMDVM-Host's
messages; a call "on air" for over 15 minutes is taken to have lost its end
and stops counting. Which modes a restart interrupts:

| Service | Modes |
|---|---|
| `mosquitto`, `mmdvm-host` (and any service not listed) | all |
| `dmrgateway` | DMR |
| `ysfgateway` | YSF |
| `mmdvm-display` | none |

`PUT /api/v1/config?when=idle` previews the apply (as `POST
/config/preview` does) to learn its restarts, then, if any mode they
interrupt is busy, holds the request until none is, looking every 0.5 s for
at most 10 minutes. It writes nothing and holds no lock while it waits; when
the modes go idle it applies exactly as `?when=now` does and the `200`
answer adds `"waited": true` (or `false` when there was nothing to wait
for). A body that doesn't preview (invalid, or files that can't be read)
doesn't wait: the apply answers with its usual error. The server has no
request timeout, so holding the request is safe; a client that gives up
closes the connection, which drops the wait, and nothing is applied. Other
answers, all with `"applied": false` and a plain-language `error`, and
nothing changed:

| Status | When |
|---|---|
| `400` | `when` is neither `now` nor `idle` |
| `409` | Still busy after 10 minutes; `busy` names the modes. Apply now, or try again |
| `429` | Four applies are already waiting |
| `503` | The server is shutting down |

A call may start in the moment between the wait ending and the restart;
that window is a few milliseconds.

**One gate for every restart FerroSpot starts by itself.** All of them go
through `apply::idle::restart_when_idle`: it returns at once when nothing
the restarts would interrupt is busy; otherwise it logs `<job>: a call is
in progress on DMR; restarting <services> when it ends (at most 600 s)`,
waits (0.5 s polls, at most 10 minutes), and logs how the wait ended
(`the call ended; restarting after N s` or `still busy on DMR after 600 s;
not restarting now`). While it waits it is listed as `waiting` in
`GET /api/v1/services` and in the live stream's `services` payload, so the
status bar can say what is held back on any page:

```json
"waiting": [{ "job": "apply", "services": ["mmdvm-host", "dmrgateway"],
              "modes": ["DMR"], "since": 1797563405, "until": 1797564005 }]
```

`job` is `apply` (a config apply with `?when=idle`), `restart` (one service
restarted with `?when=idle`, #126) or `dmr_ids` (the DMR ID
updater); `modes` follows the feed while it waits; `since`/`until` are Unix
seconds (`until` is when it gives up). A client that drops a waiting apply
removes its entry. Every restart path (#179):

| Path | Restarts | Gate |
|---|---|---|
| `PUT /api/v1/config` (default `?when=now`) | the services whose file changed | none: the user chose "now"; the preview's `busy` lets a UI ask first |
| `PUT /api/v1/config?when=idle` | the same | `restart_when_idle` (`apply`); `409` after the bound |
| `POST /api/v1/services/{name}/restart` (#112) | that one service | none: the user asked for it; it waits for a running apply |
| `POST /api/v1/services/{name}/restart?when=idle` (#126) | that one service | `restart_when_idle` (`restart`), in the background (below) |
| DMR ID updater, new `DMRIds.dat` (data flow 4) | `mmdvm-host` | `restart_when_idle` (`dmr_ids`); after the bound the next poll (30 s) waits again, so it never forces a restart |
| BrandMeister talkgroups (`talkgroups.rs`, decision 52) | nothing: MMDVM-Display rereads `groups.txt` when its time stamp changes | not needed |
| HTTPS certificate reload (`tls/`) | nothing: the listener swaps the certificate in, connections stay | not needed |
| Startup reconcile (`main.rs`) | services whose file differs from the config on disk | none: it runs before the feed connects; after a container start the services start fresh anyway. Only a `ferrospot` process restart after a hand-edited config restarts a running service here |
| Podman auto-update (host timer, #190) | the whole container | the wait-idle pre-check, an opt-in drop-in below |

**A service restart when idle** (#126, `app/restart.rs`, decision 106)
doesn't hold its request, unlike an apply: it answers `202` and waits in a
background task, so the wait survives a reload and shows in every tab. One
wait per service: a second `?when=idle` for it joins the first. It counts
against the same bound of four waiting changes as the applies. It ends in one
of these ways, and the result is kept per service as `last_restart` in
`GET /api/v1/system`: the call ended and the service restarted (`restarted`,
or `failed`); still busy after 10 minutes, so nothing restarted (`busy`, with
the modes); stopped with `DELETE` (`cancelled`); or replaced by a restart
without `when=idle` (then that restart's own result). A shutdown ends it
without a restart or a result.

**Podman auto-update.** `podman auto-update` runs on the host, so FerroSpot
can't hold it from inside. `/api/v1/health` adds `busy` (the modes with a
call on air or within the hang time) for callers on loopback, and for
everyone while the dashboard is open to anonymous viewers, who see the
calls anyway (decision 53). `ferrospot --wait-idle <SECONDS>` asks it every
0.5 s on `FSP_LISTEN` (all interfaces: loopback) and exits 0 once nothing is
busy, 75 if a call is still on at the end, and 0 when it can't tell (no
answer, or no `busy` for this caller), so a broken container still gets
its update. [`deploy/podman-auto-update.service.d/50-ferrospot-wait-idle.conf`](../deploy/podman-auto-update.service.d/50-ferrospot-wait-idle.conf)
runs it as an `ExecCondition=` of `podman-auto-update.service`
for every running container auto-update would restart, whatever its name
(`podman ps --filter label=io.containers.autoupdate`, then
`podman exec <name> ferrospot --wait-idle 600` in turn, #661): exit 75 from
any of them skips that run without failing the unit, and the timer tries
again at its next run. A container without the `ferrospot` command (exit
126 or 127) is passed over; any other failed check is logged with its exit
status and doesn't hold the update back
([quick start, step 4.3](quick-start.md#43-automatic-updates-every-hour)).
The check runs before the pull, so a call that starts while the image
downloads is still cut off; with a specific non-loopback `FSP_LISTEN` and
the anonymous view off the check can't see calls and lets the update run.

**Health check and rollback (#190, decision 94).** The shipped quadlet sets
`AutoUpdate=registry`, so the timer (once enabled) updates the container.
It also has `HealthCmd=["/usr/local/bin/ferrospot", "--health-check"]`
(every minute, no shell, run by Podman inside the container with the
container's own rights) and `Notify=healthy`. `--health-check` asks
`/api/v1/health` on `FSP_LISTEN` (all interfaces: loopback) once a second
for at most 20 s and exits 0 when the answer is `ok` and, if the answer
carries `modem_open`, it is `true`; otherwise 1, with the reason on stdout
(Podman's health log). `/api/v1/health` adds `modem_open` for the same
callers as `busy`, and only while the config in use has a serial modem
(`[modem] kind = "serial"`) and the embedded broker: `true`/`false` as
MMDVM-Host last reported in its `Modem` message, `null` before its first
report (it reports nothing when it can't open the serial port at all).
No config, `kind = "null"` (the simulator), the SX1255 shield (m17-gateway
has no modem report) and an external broker check the answer alone:
MMDVM-Host sends `Modem` once, without retain, and the feed can ask for it
again only through the embedded broker's remote commands (decision 11), so
with an external broker a missed report would keep `modem_open` at `null`
and fail every start. As for `busy`, with a specific non-loopback
`FSP_LISTEN` and the anonymous view off the check can't see `modem_open`
and checks the answer alone (it fails open). With `Notify=healthy` a start
isn't done until the first check passes, so a container that doesn't get
there within `TimeoutStartSec` (300 s) fails its start; `podman
auto-update` sees the failed restart, puts the previous image back under the
tag and restarts again. Once
running, an unhealthy check changes nothing (no `HealthOnFailure=`):
MMDVM-Host has its own reopen loop, and restarting the container wouldn't
bring a lost modem back.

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

CW ID timer (decision 92, `crates/ferrospot/src/cw_id.rs`). MMDVM-Host's
own ID waits for idle, so on a busy channel the gaps grow past the interval.
While `[station.cw_id]` is on with a serial modem and the embedded broker,
a task follows the feed (calls on air, MMDVM-Host's mode, and its JSON
message `Sending CW ID`, counted in `Feed::cw_ids`) once a second. When more
than `interval_min` has passed since the last reported ID, it publishes
`cw <callsign>` on `mmdvm-host/command` in the first gap: no call on air
(one on air longer than 15 min lost its end), 10 s (`RFModeHang`) after the
last call ended, and the mode `idle` or not reported. Every reported ID
restarts the interval once it has had time to go out whole, and the mode is
read afresh after it, so a stale non-idle mode (its `idle` message lost)
keeps holding the timer off. Neither MMDVM-Host nor the modem firmware holds
a network call back while CW is keyed: the call's first frame takes the
transmitter and cuts the ID short (#485). So an ID counts only if no call
starts and no other mode is newly reported within its length (from the
callsign at the firmware's 24 WPM, its 8 units of silence before and 5 after
included: 3.55 s for `NZ0P`) plus a 2 s margin for the 1 s tick and the
feed's delay. A cut one leaves the ID due, logs `cw_id: the CW ID was cut
short by a call; trying again at the next gap` and goes again at the next
gap; an ID while the feed was down doesn't count either. If no call came
since the last ID, MMDVM-Host's own ID is due on time, so the timer waits
15 s more before stepping in. An ID
not reported within 5 s, or a failed publish, is tried again after the
channel was busy and is free again, or after 30 s of quiet. A new timer
(FerroSpot's start, or a config apply that changes its settings) reads the
time of the last whole ID from `/data/cw-id-last` (#654, `cw_id/last.rs`,
beside `radio-id`): UTC milliseconds since the Unix epoch on one line,
written atomically (a synced temporary file in the same directory, then a
rename) each time an ID counts as whole, so about 6 small writes an hour on
a busy channel (#93). The write runs in a task of its own, one at a time,
the latest time waiting for any write still running, so a write that hangs
on a failing card never holds the timer up. A failed write, or one with no
answer in 10 s (`SAVE_TIMEOUT`), logs a warning once per run of failures
and the timer goes on. A stored time within the interval counts as that
ID, with the channel taken as busy since (#660): whether a call came after
it isn't known, and MMDVM-Host's own ID timer starts again with its
process, a quarter of the interval after its start. So the limit across a
restart stays the interval after it, also on a channel quiet since the
start, where the ID goes at the first gap from the lead before that limit
with no calls held off (MMDVM-Host's own ID counts if it comes first); the
time on the wall clock is mapped to the monotonic one once, at the start,
and a clock stepped back between the write and the start by less than the
ID's age stretches that gap by the step (decision 92).
With none known (no file, an unreadable one, a time more than 2 s in the
future, or one older than the interval) an ID is due at the first gap 1 min
after the start, and the limit is 2 min after it (the start wait plus the
lead). A FerroSpot restarting more often than every minute sends none, so a
restart loop can't cause an ID storm. A channel with no gap at all (#485
part B) would hold the ID off forever, so within `LEAD` (1 min) of the
limit, the interval after the last whole ID (or 2 min after a start with
none known), the timer holds new calls off: at the first
moment no call is on air it publishes `disable <mode>` for each MMDVM-Host
mode on (`dmr`, `ysf`, `dstar`). MMDVM-Host then clears and drops what that
mode's network sends, and the modem stops hearing that mode on RF, while
the transmitter stays free for CW (`listen on` and `transmit off` would
block the `cw` itself). The ID is due at the next gap. A call still on air
`CUT_LEAD` (4 s) before the limit is cut, so the ID keys up by the limit:
the cut comes at the next tick (up to 1 s), MMDVM-Host skips `cw` while the
modem still sends a cut network call (its 1.5 s network watchdog and the
250 ms `hasTX` poll), and `cw` goes again every 2 s. The hold-off starves
the cut call, and the feed ends it as `lost` at once (`Feed::end_calls`):
with a mode disabled MMDVM-Host passes none of its modem frames on and has
no RF watchdog, so an RF call's end would never come. Once the ID went out
whole, calls are let in at once, waiting for no call's end (none can be on
air in the disabled modes, so a call whose start raced the disable into the
feed is ended then too): `mode lockout`, `enable <mode>`, then
`mode idle`. The feed's calls are the timer's input, so ending the raced
call lets the next ID go in a gap again (left listed, it kept the timer
from seeing one for up to 15 min, and the next ID went as a cut at the
limit); the timer sees a call end after the ID, so it keeps the next limit
itself, also on a channel quiet from then on. A release whose commands
failed is tried again without ending calls a second time: a mode may be
enabled by then, and a call on air in it is real. The lockout resets each
mode's controller (MMDVM-Host's
`setMode` calls `enable(false)` on the controllers of the modes it leaves,
`mode idle` does not), since a DMR slot or YSF controller an RF call was
cut in stays in its RF audio state and ignores network frames
(`DMRSlot.cpp`, `YSFControl.cpp` `writeNetwork`). The interval restarts
from the ID. The hold-off is let go too on an apply (the timer's run is
dropped), when the feed is lost (sent once it is back, unless the ID is
still due), and after twice the lead with no ID (a stuck hold-off is worse
than a late ID; none comes again for an interval). MMDVM-Host keeps modes
disabled until told otherwise, so every start of the timer sends
`enable <mode>` first (once no call is on air, and without the lockout),
which changes nothing unless a run that died left a hold-off on. That start
release is the guarantee; the one on shutdown is best effort, as the
command is only queued and the process may end before it is sent. The status and
the `modem` event carry `id_holdoff` and `id_cut`. The log has one info line
each for the hold-off starting, a call cut at the limit and calls let in
again (each `cw` sent at the limit, and each MMDVM-Host skipped there, is a
debug line); MMDVM-Host drops held-off calls without a trace, so they can't be
counted. A config apply that turns the timer off stops it. The callsign is
the validated one, checked again (1 to 16 of `A-Z`, `0-9`, `/`) before it
goes into the command. The state machine (`Timer`) takes the time as
input; its tests run on a fake clock, and end-to-end tests play three
hours of simulator traffic, and an hour of back-to-back overs shaped like
rig-pi5's, against a fake MMDVM-Host remote control that drops calls while
held off, gives a cut network call 1.75 s more on air (skipping `cw`
meanwhile) and an RF one no end at all, fails on any `cw` during a call or
its mode hang while calls are let in, and checks that every whole ID keys
up within the interval of the one before and that no `cw` follows a whole
ID sooner than the interval less the lead. Network bursts with gaps shorter
than a tick (a looped talkgroup, as rig-pi5 relayed one) get an ID each
interval too, also with FerroSpot restarted 9 min 50 s after each ID.

Frequency calibration (#438). MMDVM-Host.ini's `[Modem] RXOffset` and
`TXOffset` are a serial modem's `[modem] rx_offset_hz` and `tx_offset_hz`
(signed whole hertz, 0 by default and for a null modem). MMDVM-Host adds
each to its frequency before sending it to the modem (`TXOffset` also moves
the POCSAG frequency) and checks no range, so validation does: -10000 to
10000 Hz (`MAX_MODEM_OFFSET_HZ` in `model.rs`, with the reasoning: crystals
are rarely more than about 1 kHz off, and more is a wrong frequency, not a
calibration). The schema carries the range, so the settings page checks it
too. Golden files: `MMDVM-Host.ini` (no offsets) and `MMDVM-Host-offsets.ini`,
which differs from it only in those two lines. The SX1255 has one
`frequency_correction_hz` instead, m17-gateway's `[Radio] FrequencyCorr`
(-32768 to 32767, added to both frequencies).

### Mode capabilities

Which modes the connected radio can run (#419, decision 83,
`crates/ferrospot/src/capabilities.rs`). The snapshot (`/api/v1/status`, the
stream's `snapshot` and `modem` events) carries `capabilities`: every mode
FerroSpot knows (`D-Star`, `DMR`, `YSF`, `M17`, `P25`, `NXDN`, `POCSAG`) →
`{"status": "supported"}` (`"assumed": true` for protocol 1 firmware),
`{"status": "unsupported_by_modem", "radio": "mmdvm"|"sx1255", "firmware",
"protocol"}`, `{"status": "unsupported_by_software", "needs"}` or
`{"status": "unknown"}`. It is worked out from the applied `[modem] kind` and
MMDVM-Host's `Modem` report:

- **MMDVM modem.** The firmware's `GET_VERSION` reply gives its protocol
  version and description; MMDVM-Host publishes them with the `modes` it will
  run, and turns off any enabled mode not in that list. Protocol 2 firmware
  sends a capability bit per mode, so `modes` is the firmware's word.
  Protocol 1 firmware (both test beds' `MMDVM_HS` hats) sends no bits:
  MMDVM-Host assumes D-Star, DMR, YSF, P25, NXDN and POCSAG, hence
  `assumed`. Until a report lists the modes, every MMDVM mode is `unknown`.
- **M17.** On an MMDVM modem M17 runs on its own through m17-gateway
  (decision 137, #838). Protocol 1 firmware has no mode bits and the pinned
  MMDVM-Host drops protocol 2's M17 bit, so the firmware's version decides:
  one that names M17 (`MMDVM_HS_Hat-v1.6.2-m17`, `(M17)`) is `{"status":
  "supported", "from": "firmware_version"}`, any other `unknown` (turning M17
  on then needs `unknown_modes=allow`, with a message naming the version).
  While m17-gateway has the modem its `Modem` report lists only M17, so the
  other modes follow the protocol (`assumed` for 1, `unknown` for 2). The
  null modem gets `needs: "m17_radio"`. The SX1255 runs M17 only (decision
  51).
- **Gateways.** P25, NXDN and POCSAG need gateways the image doesn't ship
  (`p25_gateway`, `nxdn_gateway`, `dapnet_gateway`, #13).
- **Null modem.** MMDVM-Host's null controller answers as a protocol 2 modem
  with every bit set, so every MMDVM mode is supported.

Single-receiver hats such as `MMDVM_HS` hear one mode at a time: every
supported mode can be on, but a call in one holds the others off until it
ends. That is not a capability and isn't in this model.

**Checking a config.** `POST /api/v1/config/validate` and
`PUT /api/v1/config` check each mode the document turns on, against the config
in use and the feed's modem report (the report counts only while the serial
port stays the same):

- not supported by the modem's firmware (or D-Star on the SX1255): an error
  naming the firmware and protocol (`must be false: this modem's firmware
  (MMDVM_HS_Hat-v1.6.1, protocol 2) doesn't support D-Star. ...`);
- `unknown` (MMDVM-Host hasn't reported the modem yet): an error unless the
  query has `unknown_modes=allow`, then a warning. The first config and a
  changed radio (another `[modem] kind` or serial port) need no override:
  nothing has run that radio yet to report, so they only get the warning;
- a mode that is already on in the config in use is only warned about, here
  and in `GET /api/v1/config/status`'s `warnings`, so a stored config never
  stops loading over it (NFR-12).

An applied `PUT` carries these warnings in its answer as `warnings`.

What never changes at run time stays in the config's own validation: DMR and
YSF on the SX1255, M17 with another mode on an MMDVM modem (decision 137).

### Link control

Link control (#241, decision 77, `links.rs`) changes what a mode is linked to
on the running hotspot: a YSF reflector or FCS room, a DMR talkgroup per
slot, later an M17 reflector or a D-Star reflector. Startup links stay
settings (`ysf.default_link`, decision 25): link control is "link now", the config
is "start on".

**Routes.** `GET /api/v1/links` lists every provider:
`{"providers": [{"mode": "ysf", "call_mode": "YSF", "capabilities": {...}, "state": {...}}]}`.
`POST /api/v1/links/{mode}` takes `{"action": "link"|"unlink", "target":
"<what>", "slot": 1|2, "confirm": true}` (unknown fields: `400`). `GET`
is open to anonymous viewers while the anonymous view is on, with the same
answer (#509, decision 98: it holds link state and what the hotspot could
change, no addresses or secrets). M17's `own` (your own reflectors with
their addresses, #740) is signed in only: a viewer gets `"own": []`, while
the names stay in `reflectors`. `GET /api/v1/links?watch=dmr` is the same
list, with BrandMeister's profile at most 30 s old for a signed-in client
(see *What BrandMeister has linked* below). `POST` is signed in only
(`auth::policy::ROUTES`; the `links:control` scope once keys exist, #183),
never open to the anonymous view, and needs the CSRF token. Answers: `202` `{"mode", "action", "how": "live", "sent": ["<command>", …]}`
once the command is published; the result arrives as the stream's `link`
event. `404` for a mode with no provider, `409` when there is no valid config,
the mode is off, the provider is unavailable (its `reason`), or a call is on
air on the mode (`"busy": ["YSF"], "confirm_required": true`; send again with
`"confirm": true` to go ahead: the change cuts that call off), `422` for a
target or slot the provider refuses, `503` when the command can't be sent
(the feed isn't connected to the embedded broker, or its queue is full).
Every error is an `{"error"}` sentence with a next step. Each action is logged
as `ferrospot::audit` (mode, action, target, slot, what was sent) until the
audit log of #183.

**Capabilities.** `how` is `live` (a remote command to the running gateway:
no restart; M17 while m17-gateway's control socket answers, decision 135,
where m17-gateway holds the change until no call is on air, so no `confirm`
is asked for, and the change is saved as the startup link without a
restart once m17-gateway reports it made, decision 144), `restart` (a config change applied when
idle, the gateway restarts) or `unavailable` (`reason` says why in plain words: no config, mode
off, an external broker, no rule to change). `actions` lists what `POST`
takes. `targets` is mode-specific, for the UI's picker. `parrot` says how to
run an echo test, or is missing.

**Where a link returns, and keeping it (#610).** A link made here lasts until
the gateway restarts or its own timer acts, so the YSF and D-Star entries
carry `returns`, read from the applied config:

```json
{"startup": "US-KCWide", "found": true, "quiet": {"minutes": 15, "to": "startup"}, "fixed": false}
```

- `startup`: `ysf.default_link` or `dstar.default_link` as written, `null` without one
  (the gateway then starts unlinked).
- `found`: YSF only, the check Settings and the apply make: `true` when the
  host file has the reflector, `false` when it doesn't (the gateway would
  start unlinked), `null` when there is nothing to check (no startup, an FCS
  room, no host file yet, D-Star).
- `quiet`: what the gateway does after `minutes` without traffic, `null`
  when it does nothing. YSF: `inactivity_timeout_min`, `to` is `startup`
  with `revert` and a startup, else `unlink` (also from the startup
  reflector). D-Star: `reconnect` in minutes, `startup` with a startup
  reflector, else `unlink`.
- `fixed`: D-Star `reconnect = "fixed"`: the gateway stays on `startup`
  whatever is asked.

A mode whose link is already a setting (M17) or has no startup link (DMR's
dynamic talkgroup) has no `returns`, and neither has a mode that is off.
Viewers get `returns` too (decision 98: it is link state, the same names
`state` shows); the web shows it only to someone signed in.

`{"action": "keep", "target": "<what>"}` makes `target` the startup link.
The provider checks the target as it does for `link` and returns a
`Plan::Config` that changes only `<mode>.default_link` (YSF writes the reflector's
name from the host file, since YSFGateway links at start only by name; an ID
or any case is accepted). It is applied like `PUT /api/v1/config?when=idle`:
validated, waiting for calls to end instead of asking for `confirm`, and
answered with the apply report. Nothing is sent to the gateway by `keep`
itself; the restart the apply makes links the new startup. With
`"preview": true` any config-changing request changes nothing and answers
what `POST /api/v1/config/preview` answers for the config it would apply
(`changes`, `restarts`, `busy`), which is where the web's confirmation gets
its restart note; on a live command `preview` is refused (`422`). `keep` on
DMR or M17 is `422`. `capabilities.actions` lists `keep` where it works.

**Commands go only over the embedded broker** (decision 11): its ACL lets
only FerroSpot's internal account publish, so a provider's commands can't be
sent by anyone else. With an external broker every live provider is
`unavailable`. `Feed::command` publishes on the feed's own connection
(`feed.rs`), so link control needs no second MQTT client.
The exception is D-Star (decision 79): DStarGateway has no MQTT, so its
provider (`links/dstar.rs`, a `Plan::Call`) uses the gateway's remote control
on `127.0.0.1:4242` with the password in `/data/secrets/dstar-remote.pass`
(the image's build binds it to loopback), and works with an external broker
too. A poller reads the links every 5 s into `dstar_links` (see
[dstar.md](dstar.md#link-control)).

**Testing an M17 reflector by address** (#786 part A, `links/m17_probe.rs`).
`POST /api/v1/links/m17/test` with `{"address": "m17.example.org", "port":
17000, "module": "C"}` makes the reflector protocol's own handshake (M17
spec, Part II §3) from a UDP socket of its own, never m17-gateway's: `CONN`
with the M17 callsign (`[m17] callsign`, else the station's) in base 40 and
the module, then, after an `ACKN`, `DISC`, so the reflector keeps no client.
After a timeout or an answer that isn't M17 a best-effort `DISC` goes too,
in case an `ACKN` comes late (none follows a `NACK`, which took no client).
Nothing is transmitted, the running link and m17-gateway are left alone.
The input is checked first, with the Host files rules (`own_hosts::
check_address`, port 1 to 65535, module `A` to `Z`): a mistake is `422`
`{"error", "field"}` and sends nothing. The name is then resolved once, and
each address held to #741's policy (`ferrospot_config::outbound`) through
the probe's own `Reach`, which has no "any": `PublicOnly`, or `OwnNetwork`
(private and carrier NAT addresses too) with `[links] allow_local = true`.
Only test builds have a third, `PublicOrLoopback`, for the fake reflectors
the tests run. Loopback, link-local, metadata
and reserved addresses, and any address of this machine's own (one it can
bind to), are refused whatever the setting. The datagrams go only to an
address that passed, IPv4 first, and the whole test takes at most 5 s.
**The running link is never disturbed:** the reflector m17-gateway is
linked to (its latest `link` message's, unless it unlinked; before one, the
configured `[m17] reflector`) is looked up in the same lists, and when its
port matches and its address as written, or any address it resolves to, is
among the addresses the typed name resolved to and the policy admits (all
of them, so a name with several addresses can't reach it through another),
nothing is sent and the result is `linked`. While that reflector's address
can't be known (M17Hosts.txt can't be read, its name is in neither list, or
m17-gateway's message names no reflector), nothing is sent anywhere and the
result is `link_unknown`. The typed name and the current link's name are
looked up at the same time, both within the 5 s, so a slow answer for one
doesn't eat the handshake's time; if the current link's lookup hasn't come
back by the deadline, nothing is sent and the result is `timeout` (#860). The
answer is `200` `{"result"}`, one of `ok` (with the round trip in `ms`),
`refused` (`NACK`, which carries no reason), `timeout` (no answer, or no
route), `closed` (ICMP port unreachable, seen as `ECONNREFUSED` on the
connected socket), `wrong_protocol` (any other answer; a `PING` is skipped),
`unresolved`, `private` (your own network, with `allow_local` off),
`never_allowed`, `linked` or `link_unknown`. A second test within 5 s by the same account is `429`
`{"result": "too_soon", "retry_after_s"}` with `Retry-After` (the auth
crate's `Limiter`, in memory). `listed_as` names the reflector of your own
entries or the downloaded `M17Hosts.txt` at that port and at the address as
typed or one it resolved to. Each test is logged as `ferrospot::audit`,
naming the account ("the owner" before an account exists), the address,
port, module and result.

#### What each provider sends

| Mode | Action | Sent | On the air |
|---|---|---|---|
| YSF | link to a reflector (`US-KCWide` or its ID `32453`) | `LinkYSF 32453` on `ysf-gateway/command` | Nothing is transmitted. YSFGateway unlinks what it was linked to, links the reflector and polls it; traffic from it plays on RF as it arrives |
| YSF | link to an FCS room (`FCS00290`) | `LinkFCS 00290` | The same, for the FCS room |
| YSF | unlink | `UnLink` | Nothing is transmitted; the hotspot stops relaying the reflector |
| YSF | keep a reflector or room (#610) | nothing on MQTT: `[ysf] default_link` is set in the config, applied like `PUT /api/v1/config?when=idle` | YSFGateway restarts once no call is on air and links the startup reflector; nothing is transmitted |
| D-Star | keep a reflector module (#610) | nothing over the remote control: `[dstar] default_link` is set the same way | DStarGateway restarts once no call is on air and links the startup reflector, as when `default_link` is changed in Settings (the gateway announces a link in its voice on RF) |
| D-Star | link to a reflector module (`XRF757 C`, `DCS001 C`, `XLX020 A`; `REF001 C` with `dplus`) | remote control `LNK` (after `LIN`/`SHA` login), then `GRP` to read the links back | The gateway drops the old link and links the module; it then announces the link in its voice on RF (a short D-Star transmission on the hotspot's frequency) |
| D-Star | unlink | `GRP`, then `UNL` per link | The gateway announces "not linked" on RF |
| DMR | link a talkgroup on a slot (`DynTG` rule needed) | `DynTG <slot> <tg>` on `dmr-gateway/dynamic` | Nothing is transmitted, nothing is sent to the network. The radio stays on the rule's talkgroup (e.g. TG 9); DMRGateway carries it to and from `<tg>`. A network that subscribes on traffic (BrandMeister dynamic groups) starts sending `<tg>` after your next key-up |
| DMR | clear a slot | `DynTG <slot> <disconnect PC>` per rule on the slot | Nothing is transmitted; the slot's dynamic talkgroup is dropped in DMRGateway |
| DMR | parrot | nothing: a private call to 9990 from your radio | Your radio transmits; BrandMeister plays it back a few seconds later through the hotspot on the same slot, as normal hotspot use |
| M17 | link to `<reflector> <module>` (`M17-M17 C`, a reflector from `M17Hosts.txt` or one of your own, `[hostfiles.own] m17`) | **Live** (`how: live`, while m17-gateway's control socket answers, decision 135): `PUT /v1/link` `{"reflector","module","when":"idle"}` on the socket the rendered INI names (`[Control] Socket`); once m17-gateway's `link` message reports it made (a link `linking`/`established` for that reflector and module, an unlink no link for `Saves::settle`), `[m17] reflector`/`module` are saved as the startup link without a restart (decision 144, `links/settle.rs`). A `failed` for it, a newer M17 request, or no report within 15 min saves nothing. The answer's `kept` is `"pending"`: the save comes after it, and open pages see it as a config change on the stream. A save that would restart a service after all (a rendered file that differs in more than the link) waits for idle first, as `when=idle` does, and saves nothing if a call is still on air after the wait. **Fallback** (`how: restart`, no socket answers): nothing on MQTT; `[m17] reflector`/`module` are set in the config, which is applied like `PUT /api/v1/config?when=idle` (*applies after a short restart*); when that link then fails or isn't established within 15 min, the startup link from before is put back without another restart, unless the settings changed meanwhile. FerroSpot renders `[MQTT] Commands=false` | Live: m17-gateway keeps running and holds the change until no call is on air, then relinks (its `link` message, reason `remote`); restart: it restarts once no call is on air and links at start. Either way, with `announce_links` on (the default) it **transmits** a spoken "linked to" announcement on its TX frequency, and then relays the module's traffic |
| M17 | unlink | Live: `DELETE /v1/link` with `when: idle`, then, once m17-gateway reports no link and no newer request follows within 2 s (*Try again* unlinks and links at once), `reflector` and `module` cleared in the saved config, no restart; fallback: clears them the same way and restarts | m17-gateway goes RF only once no call is on air; no announcement (no reflector) |
| M17 | parrot | nothing: set the radio's destination to `ECHO` (no `#`; `/ECHO` works too) | Your radio transmits; m17-gateway records and plays it back on its TX frequency, and sends nothing to the reflector ([testing with echo](quick-start-sx1255.md#testing-with-echo)) |

The sources, as pinned in `upstream/`:

- **YSF:** `CYSFGateway::writeCommand` (upstream/YSFClients/YSFGateway/YSFGateway.cpp, `LinkYSF` at line 1012, `LinkFCS` 1050, `UnLink` 1099; `status` and `host` answer on `ysf-gateway/response`), subscribed when `[Remote Commands] Enable=1` (line 234). `LinkYSF` looks the ID up with `findById` first; its `findByName` fallback upper-cases the name it is given but not the list, so FerroSpot always sends the ID, resolved from `YSFHosts.json` (with reflectors of your own, from the merged `YSFHosts-merged.json` YSFGateway reads, decision 139), and checks a room against `FCSRooms.txt` first (an unknown one would only be logged). FerroSpot renders `[Remote Commands] Enable=1` in `YSFGateway.ini` with the embedded broker only.
- **DMR:** `CDMRGateway::processDynamicTGControl` (upstream/DMRGateway/DMRGateway.cpp line 1496, subscribed on `dynamic` at line 300 when `[Dynamic TG Control] Enable=1`, which FerroSpot always renders) calls `CRewriteDynTGRF::tgChange` (upstream/DMRGateway/RewriteDynTGRF.cpp line 147) for every `TGDynRewrite` rule. It parses the numbers with `std::stoi` and crashes on anything else, so FerroSpot only ever sends numbers it checked against the rule's range (`slot,fromTG,discPC,statusPC,toTG,range[,excluded…]`, Conf.cpp line 386). DMRGateway's `[Remote Commands]` (`enable`/`disable` a network, `link`/`unlink xlx`, RemoteControl.cpp) has no talkgroup command, and MMDVM-Host's remote commands (`mode`, `enable`, `page`, `cw`, …) none either.
- **No pinned program can originate a DMR call**, so on a slot that passes every talkgroup to the network (`pass_all_tg`, the common BrandMeister setup) there is nothing to send: the talkgroup is the one the radio keys up, a private call to 4000 drops BrandMeister's dynamic groups (never its statics). The DMR provider reports such a slot as `"how": "radio"`.
- **What BrandMeister has linked (read only, #413, #509, decisions 85 and 105, `links/profile.rs`):** for the first enabled BrandMeister network, `GET /api/v1/links` reads the device's profile from BrandMeister's public API, `GET <dmr.brandmeister_api>/device/<id>/profile` (default `https://api.brandmeister.network/v2`, no key; `<id>` is the network's `id`, the DMR ID plus the ESSID, else `station.dmr_id`), directly from the hotspot (no vendor proxy). From it, each slot gets five lists of `{"talkgroup", "name"}` (names from the talkgroup host file `groups.txt` when present): `statics` (`staticSubscriptions`), `dynamic` (`dynamicSubscriptions`, with `"until": <unix s>` from BrandMeister's `timeout`), `timed` (`timedSubscriptions`, SelfCare schedules, listed once per talkgroup), `auto_static` (`autoStatic`, a simplex device's) and `blocked` (`blockedGroups`; slot 3 counts as both slots). Slot 0 is a simplex hotspot's one slot, shown on the slot it uses (2). The lists are there only when the profile was read: a missing list means *unknown*, an empty one *none*. `targets.profile` says `{"network", "source": "brandmeister_api", "fetched_at": <unix s>, "editable": false}`; `editable` is the hook for #352 (changing statics with an API key); nothing here writes. The profile is cached per device URL: 5 minutes, or 30 s for a signed-in client that sends `?watch=dmr` while the DMR card is open (a viewer's `watch` is ignored), so there's never more than one fetch per 30 s per device. A fetch takes at most 4 s; a failure backs off from 30 s doubling to 30 min (longer if a `429`/`503` says `Retry-After`), logs one debug line and shows nothing (no error). After an answer with `x-ratelimit-remaining: 0` the watched refresh waits the 5 minutes too. `POST` never reads it.
- **Why a slot is switchable or not (#509):** each slot has a `reason` with its `how`. `live`: `{"kind": "rule", "talkgroup": 9}`, the talkgroup the radio keys (`toTG` of the slot's first `TGDynRewrite` rule; a rule wins over pass-all). `radio`: `{"kind": "pass_all" | "rewrite", "config_key": "dmr.networks[].tg_dyn_rewrite"}`, so the UI can point to the setting (#510): `pass_all` when an enabled network passes all the slot's talkgroups (`pass_all_tg`), else `rewrite` when one has a `tg_rewrite` or `type_rewrite` whose from-slot (field 0) is the slot. `unavailable`: `{"kind": "no_brandmeister" | "not_routed", "text": "<plain sentence>"}` when no BrandMeister network is on, or no enabled network routes the slot's talkgroups (no rule, pass-all or rewrite on it).
- **The BrandMeister API key (#508, decision 116, `bm_api.rs`):** the BrandMeister network's write-only `api_key` is sent as `Authorization: Bearer` to `<dmr.brandmeister_api>/device/<id>/…`, over HTTPS (or loopback) only, never through a redirect, and only for a `bm_api::Action` on this device's own login ID (`getRepeater`, add or remove a static, drop dynamics, drop the call; nothing else can be built). One task checks the key with `getRepeater` whenever what it checks changes (the network's name or key, the device's login ID, `dmr.brandmeister_api` or `station.callsign`, or DMR or the network being turned on) and then every 6 h (10 min after no answer, a timeout, a 5xx, a 429 or a redirect; 6 h after any other 4xx, such as a 404 for a device BrandMeister doesn't know), at most once a minute (saves in a row are checked once, with the last key), and sleeps in between. For a signed-in client the DMR provider's `targets` carry `"api_key": {"network": "BM", "status": "valid" | "refused" | "unreachable" | "not_set", "checked_at": <unix s> | null}` while DMR has an enabled BrandMeister network; anonymous viewers don't get it. A change withdraws the last answer: `api_key` is absent, as before the first answer after boot, until the changed settings' check answers, so it is never an answer about a key that is no longer stored (an answer to a call still out when the settings change is dropped). The static and drop actions are typed and tested but unused until #511. Settings → Network logins reads `api_key` from the same shared `GET /api/v1/links` store as the Networks page (`links/store.ts`), passively (`useLinksSnapshot`, which doesn't ask the hotspot), so the page's first load makes no request for it: it asks once per page open after the page has settled (`whenIdle`: `requestIdleCallback`, or 2 s), even when the store already holds a report from an earlier page, again after an apply, and every 15 s only while the list has answered and a saved key's report is absent (the check is still to come), for at most 2 minutes; a failed request isn't an answer, so a list that never answered gives no line and no asking; it never fetches anything of its own.
- DMRGateway doesn't report its dynamic talkgroup, so FerroSpot remembers what it selected (`dmr_selected_tg` in the snapshot and the `link` event); a selection from the radio or a gateway restart isn't seen.

#### The provider contract

A provider is one type implementing `links::Provider` in its own file under
`crates/ferrospot/src/links/`, plus one entry in `links::PROVIDERS`. The
routes, the sign-in check, the on-air check, sending, the audit line and the
answers are shared; a provider only decides.

| Method | Returns |
|---|---|
| `mode()` | The `{mode}` of the route, lower case: `ysf`, `dmr`, `m17`, `dstar` |
| `call_mode()` | The mode's name in the feed's calls (`YSF`, `M17`, `D-Star`), for the on-air check and messages |
| `enabled(config)` | Whether the mode is on; when it isn't, the shared code answers `409` and lists the provider as `unavailable` |
| `capabilities(ctx)` | `Capabilities { how, reason, actions, targets, parrot }` for this config. `Capabilities::unavailable(reason)` for "can't here"; use `links::EXTERNAL_BROKER` when it needs the embedded broker (`ctx.commands()`) |
| `state(snapshot)` | The link state as JSON, from the feed's snapshot (what the feed folds in from the gateway's `json` topic) |
| `plan(ctx, request)` | `Plan::Command { topic, payloads, then }` to publish commands, `Plan::Config { toml }` to change the config, or a `Refusal` (`Refusal::target(msg)` for a bad target: `422`) |

`ctx` carries the applied `config`, its `config_text` and the `paths`
(host files, FCS rooms). Rules every provider keeps:

1. **Use only what the pinned upstream program supports**, cited in the
   module's doc comment with the file and function, and check every value it
   sends against what that program accepts (they crash or ignore bad input
   silently).
2. **Live commands** (`how: live`): publish on `<service>/<topic>` through
   `Plan::Command` (embedded broker only, so return
   `Capabilities::unavailable(EXTERNAL_BROKER)` when `!ctx.commands()`). The
   gateway's own `json` messages carry the result; if it reports nothing, set
   the remembered state in `then` (like `Feed::set_dmr_selected`) so the
   `link` event shows it. The shared code asks for a confirmation while a
   call is on air on `call_mode()`.
3. **Config plus restart** (`how: restart`, a gateway without a live
   command, e.g. M17's m17-gateway): `plan` edits `ctx.config_text` with
   `toml_edit` (as `ferrospot_config::with_anonymous_view` does) and returns
   `Plan::Config { toml }`. The shared code applies it like
   `PUT /api/v1/config?when=idle`: it waits for calls on the restarted
   services to end (up to 10 minutes, #179), restarts only the services whose
   rendered files changed and answers with the apply report. No confirmation
   is asked: it waits instead. The new link then shows from the gateway's
   messages after the restart.
4. **Words:** every `reason` and `Refusal` message is a whole sentence with a
   next step and no jargon (the plain-language check of #108; the web shows
   the server's text only when it passes).
5. **Tests** in `links/tests.rs` style: through the router with a session,
   the feed connected to `FakeBroker`, asserting the exact payloads published
   and each refusal.
6. **Docs:** a row per action in the table above (what is sent, what happens
   on the air, the upstream source line), and the web's per-mode sheet
   (docs/ux.md → *Link control*).

The web reads `GET /api/v1/links` and shows only what a provider says it can
do, so a new provider appears in the Networks page without UI work beyond its
target picker.

### Names on the stream

A screen that shows the stream (the web, a FerroScreen, a status display)
should say `TG 3100 · USA Nationwide`, not only numbers, and shouldn't need
its own copy of the host files (#245). So the hotspot adds the names it
knows (`talkgroups/names.rs`, decision 140). They are in
`GET /api/v1/status`, the stream's `snapshot`, its `call` and `link` events
and the call history.

| Field | Where | What | From |
|---|---|---|---|
| `to_name` | a call | DMR group call: the talkgroup's name | `groups.txt` |
| `dmr_selected_tg_names` | link state | DMR slot → the name of the talkgroup in `dmr_selected_tg`, only for slots whose talkgroup has one | `groups.txt` |

- **Left out when unknown.** No list, a number the list doesn't have, a
  private call: the field is absent, never empty. In a `link` event
  `dmr_selected_tg_names` is `{}` when no slot has a name.
- **One rule for both fields: talkgroup names only where the list fits.**
  `groups.txt` is BrandMeister's
  ([hostfiles.md](hostfiles.md#brandmeister-talkgroup-names)), and a
  talkgroup number alone doesn't say which network a call is on. So only a
  slot whose talkgroups reach BrandMeister under their own number is named:
  no other network carries the slot, no `tg_rewrite`, `type_rewrite` or
  `src_rewrite` renumbers it, and the radio-side talkgroup of a dynamic rule
  (TG 9 in *Radio and web*) is never named. hostfiles.md lists the cases.
- **Nothing is fetched** for a name, and nothing is read per event: the
  hotspot keeps one copy of the list in memory, read again only when the
  file's time stamp or the config changes, and only while a slot is named.
- **A call is named when it starts**, so a list that arrives later names the
  next call, not the ones already listed.
- **The link state follows the naming of the moment.** `dmr_selected_tg` is
  current state, so `dmr_selected_tg_names` is worked out again when a
  talkgroup is selected, when a config apply changes which slots are named
  and when the list appears, changes or goes away. Each change sends a
  `link` event, `{}` when no slot has a name any more.
- Names are cleaned like every other string on the stream (decision 44: no
  control characters, at most 128 characters) and are host-file data, so
  anonymous viewers get them too.

**Topics for a screen.** A glanceable screen needs
`?topics=calls,modem,links,services,health`: who is on the air and where
(`calls`), the mode, frequencies and modem state (`modem`), what the hotspot
is linked to, with the names above (`links`), whether the services run
(`services`), and the broker and supply state (`health`). It can leave out
`config`, `apply`, `gps`, `log` and `history`; the `snapshot` still carries
the latest 8 calls and the per-minute counters.

### Secrets in the API

No API response carries a stored secret (decision 36, NFR-4).
`GET /api/v1/config` parses the file, replaces the value of every setting the
JSON Schema marks `writeOnly` (today `dmr.networks[].password`,
`dmr.networks[].api_key` and `mqtt.password`) with `"********"` and every passphrase item of an `options`
string with `[hidden]`, and writes the settings out again. The secret
settings are read from the schema's `writeOnly` markers
(`ferrospot_config::secrets`), not from a list or a name, and a test fails if
a setting whose name looks secret (`diagnostic.rs`'s words: `password`,
`token`, `key`, ...) isn't marked. Settings that hold a path are the named
exception and stay unmarked: `web.tls.key_file` says where the private key
is, which is no more secret than `cert_file` beside it; the key itself is
never read into the config, copied, logged or returned (decision 82). The
same `writeOnly` settings are the ones the preview's diff masks. Comments are not returned, because they could hold
anything; neither is a file that doesn't parse (`409`, see
`/api/v1/config/status`). A file that parses but has mistakes is returned, so
it can be fixed.

`PUT /api/v1/config`, `POST /api/v1/config/preview` and
`POST /api/v1/config/validate` fill the placeholders back in from the config
file before anything else (so the editor's check of a document it loaded
validates the stored values, never `********`), so a client can GET,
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
not FCS to the gateway, but with the FCS rooms file loaded (#142,
`/usr/local/share/ysfgateway/FCSRooms.txt` from the pinned YSFClients,
docs/hostfiles.md) it matches the upper-cased room entry and goes down the
YSF path, a link attempt with no address. The FCS room list (`FCSRooms.txt`) names every
room as `FCS` and 5 digits, so when YSF is on, validation accepts a startup
that begins with `FCS` in any case only as upper-case `FCS` and 5 digits
(`FCS00290`: room 90 on FCS002), and tells a wrong-case one to use upper
case. With YSF off, YSFGateway isn't rendered, so a leftover startup is not
checked for this (NFR-12: a DMR-only config that loads today keeps loading,
and with it reconcile and the feed broker). Any other startup is a YSF
reflector name (at start the gateway only looks a name up; it looks up IDs
only on reconnect, which FerroSpot renders off).

The same rule covers the rest of a switched-off mode (#356). Settings hides a
mode while it is off, so with DMR off the `[[dmr.networks]]` entries, and with
YSF off the startup text, are checked only for what guards the stored file:
no control characters, and the same length and count caps (16 networks, the
rewrite lists, the 64-character startup). The checks that only matter once the
gateway runs (an empty value, a host's shape, ports, IDs, unique names, rewrite
slots and ranges, an enabled network's password) wait until the mode is turned
on, and run before anything is rendered. This only loosens validation, so every
config that loaded before still loads (NFR-12).

An enabled DMR network needs a password, not just spaces (#457): DMRGateway
asserts one when it builds the network, and the image builds it with asserts
on, so a network without one aborted DMRGateway and took every DMR network
down. The message names the network and where its password comes from
(BrandMeister's *Hotspot Security* in SelfCare for a BrandMeister master).
Settings can't save a config without one: apply and validate refuse it.

A config on disk from an older image can still have one (decision 91). If that
is its only mistake, startup (and `--render-only`) renders it with each such
network written as `Enabled=0`, exactly as with `enabled = false`, so DMRGateway
starts with the other networks and YSF keeps working (NFR-12). The log says so
at ERROR, naming the network but never a password (`DMR network "BM" has no
password; rendered switched off until one is set`), and the config status (the
config card, Settings) still reports the mistake until a password is set or the
network is switched off. Any other mistake, alone or with this one, is handled
like any invalid config on disk: nothing is rendered or restarted, and the files
rendered before stay.

Renamed keys (#841, NFR-12). `ysf.startup` and `dstar.startup` are now
`ysf.default_link` and `dstar.default_link`. Every reader of the stored file
(the startup reconcile and `--render-only`, the followers, the API, link
control) takes it through `crate::stored`, which renames an old key in
memory (`ferrospot_config::migrate`): only the key's text changes, so its
value, comments and order stay. The file itself isn't written at start, so
an image that fails its health check and is rolled back (decision 94) finds
it as the older image wrote it. The new name reaches the file only with a
save: `PUT /api/v1/config`, the GPS and security settings (the same apply)
and link control's *Keep after restart*. Each starts from the renamed text,
so a stored `startup` never ends up beside `default_link`.
`GET /api/v1/config` shows the new name. `PUT /api/v1/config`, `validate` and
`preview` rename old keys in what they're sent too, so a page opened before
an update still saves. A table with both names isn't renamed: it is refused
with ``[ysf] has both `startup` (the old name) and `default_link` ``; a table
whose old key is written in a form the rename doesn't match (an escape) is
left for the same check, and the other tables are still renamed. The
rendered INI files don't change (`Startup=`, `reflector=`). After a save, an
image from before the rename doesn't know `default_link`, so going back to
one by hand needs the old name put back (quick start, *unknown field*).

DMR IDs (#490, decision 97, `ferrospot_config::dmr_id`). The station ID
(`station.dmr_id`) goes on air as MMDVM-Host's, DMRGateway's and
YSFGateway's `[General] Id`, so it must be a 6-digit repeater ID or a 7-digit
radio ID (100000 to 9999999; a TOML integer has no leading zeros, so its
digits are its size). A network's login ID (`id`, decision 39's ESSID) is at
most 9 digits: DMRGateway reads `[DMR Network N] Id` with `atoi` into an
`int` (`Conf.cpp`) and sends it as 4 bytes (`DMRNetwork.cpp`). A BrandMeister
network (`DmrNetwork::is_brandmeister`) takes only the station ID, or a
7-digit radio ID plus a suffix from 01 to 99: not 00, and not a 6-digit
repeater ID with a suffix. Other networks (TGIF, FreeDMR, DMR+) take any
login ID up to 9 digits. A login ID on another radio ID than the station's is
allowed and saved as sent; nothing is ever rewritten, cut or wrapped.

A network can take only the hotspot suffix instead (`essid`, 1 to 99; #622,
decision 112): `DmrNetwork::login_id` gives `id` as stored, else
`station.dmr_id × 100 + essid`, else the station ID. The renderer, the
snapshot's `station` networks, the RadioID check and BrandMeister's device
profile all read it, so a suffix follows the station ID. `essid` is refused
(while DMR is on) at 0 or over 99, next to `id`, and on a station ID that
isn't 7 digits.

Only what never loaded stops a config from loading: a station ID past the
24 bits DMR sends (any 9-digit one) and a login ID past 9 digits. The rest
is checked by `PUT /api/v1/config`, `validate` and `preview` (also the GPS
and Security settings, which apply the stored config edited), and only for
a value that isn't in the config on disk already. A config from an older
image with such a value still renders at startup (NFR-12), and
`GET /api/v1/config/status` lists it under `warnings`; saving another change
keeps it.

A station ID that is a BrandMeister login ID (Pi-Star put it in the General
ID) is refused with both values named: "Put 3192577 here, and the suffix 03
on your BrandMeister network (`essid = 3` under [[dmr.networks]])". With
several BrandMeister networks it names the ones the suffix can go on. Where
each has another login ID it names those instead, without `essid`, which is
refused beside an `id`: "Put 3192577 here, and check the login ID your hotspot
has for BrandMeister: "BM" has `id = 319257704`". Every station ID error names the value
and why ("12345601 has 8 digits", "319257700 ends in 00").

Such a config also gets a proposed fix, the same edit the error describes:
the `422` answer carries `fix`,
`{field: "station.dmr_id", old, station_id, essid, network, network_name}`,
where `station_id` is the first 7 digits and `essid` the last 2, the suffix
for the one BrandMeister network that has no login ID or that one (decision
112: the DMR ID is entered once). That network then logs in with `old`, as
before. The client shows the values; sending the same document again with
`?fix=dmr_id` applies (or validates, or previews) it with the fix made,
editing only `station.dmr_id` and that network's `essid` so comments stay,
and removing its `id` when that was `old`. Cancelling sends nothing, so the
config on disk stays as it was. A value that can't be split (not 9 digits,
or a suffix of 00), no single BrandMeister network to take it, or a network
with another `essid` gets no `fix`; for the last, the error names both
suffixes ("Its suffix 03 isn't the suffix 04 your BrandMeister network
"BM" has (`essid = 4`)"). A fix is offered only when the config it makes
is valid (`ferrospot_config::validate`), so confirming it never meets an
error the fix made; a document with another mistake gets the fix once that
is corrected.

DMR network presets (#636, decision 111, `ferrospot_config::dmr_presets`).
`crates/ferrospot-config/data/dmr-networks.toml` lists the networks a user can pick instead of a
blank form (BrandMeister, TGIF, HamThings, System X, AmComm, ADN Systems,
BC-TRBO NextGen, FreeDMR), each with its servers, port, password kind
(asked, one shared public value, or shared unless the user set one), login-ID
rule, preferred dial prefix, docs link, sources and the date they were read.
Loading checks it (no host in two presets, descriptions at most 60
characters, a date and sources on every entry); a broken file gives an empty
list. A stored address is matched to a preset by its host list or domain,
lower-cased and without a trailing dot, never by port. The recommended
server: a network's only server; else the one server in the station's country
(the first three digits of its DMR ID and of the server's number, looked up
in a `CountryTable` the hotspot builds from its own downloaded `user.csv`,
decision 113: a prefix gets the country holding 95 % and at least 5 of its
IDs; nothing derived from RadioID's file is in the repo or the image, and
with no download yet the table is empty); for BrandMeister one of several there by
DMR ID modulo their count, sorted by number; else the address the network
itself names (HamThings); else none, and the user chooses. The first network
passes all talkgroups and private calls; each later one gets
`TGRewrite=<slot>,<p>000001,<slot>,1,999999` on the hotspot's slots, its
preferred digit `p` or the next free one (up to 9, then from 2). A digit is
taken when a group-call rule (`TGRewrite`, `TypeRewrite`, `TGDynRewrite`
other than *Radio and web*'s) on the same slot meets its range; with none
free the pick is refused naming the rule ("TGIF's rule
TGRewrite=2,5000001,2,1,999999 already takes talkgroups 5000001–5999999 on
slot 2."). `DMRGateway.ini` writes such prefixed networks (a prefix
`TGRewrite`, no pass-all) first and the rest in the config's order, because
DMRGateway tries every network's rewrites in list order and *Radio and web*
(decision 107) claims 1 to 9999999. Nothing in the UI uses the presets yet
(#636 part 2).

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

The YSF startup picker (#353). Settings → Network logins picks `ysf.default_link` from
`GET /api/v1/hostfiles/ysf-reflectors`, so it stores exactly what the pinned
YSFGateway's `CYSFGateway::startupLinking` links to: a startup that begins
with `FCS` goes to the FCS network as it is (`CFCSNetwork::writeLink`), so an
FCS room is stored as its `FCSRooms.txt` room, `FCS00290`; any other startup
is looked up with `findByName`, so a reflector is stored as
`<country>-<name>` (`XX-<name>`), never its ID. The server parses both files
(`ferrospot_config::hosts`: `YsfHosts::reflectors`, with the description,
and `parse_fcs_rooms`, which reads `FCSRooms.txt` as
`readFCSRoomsFile` does: `#` lines skipped, the first two non-empty
`;`-separated fields, and only rooms in the `FCS` + 5 digits form validation
accepts), so the browser, often a phone, never parses 0.5 MB of host files.
The picker is its own lazy chunk (`settings/ysf/`), loaded when the YSF
section first shows; it filters in memory and draws at most 40 options per
group.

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

Back-off for a program that keeps exiting (#742). Without a `finish` script
s6 starts a service's `run` again a second after it exits, so a program that
exits at start on a config error (m17-gateway with a reflector its host
files don't list: 409 restarts in 15 min on a test rig, each one setting up
the SX1255 again) loops for ever. The radio services (`mmdvm-host`,
`dmrgateway`, `ysfgateway`, `dstargateway`, `mmdvm-display`,
`m17-gateway`) have a one-line `finish` that execs the shared
`backoff-finish`. After an exit s6 didn't ask for it logs one line and
writes `<exits in a row> <delay s> <next try, Unix s>` to `backoff` in the
service directory: 2 s, doubling up to 5 min, starting from 2 s again once
the program ran a minute. `run-when-configured` runs every program through
`backoff-wait`, which sleeps until the next try (in the background, so a
TERM ends it at once) and then starts the program and stays its parent.
That is how `finish` tells a stop s6 asked for from one the program made:
the radio programs catch TERM and exit 0, the status DStarGateway also
gives for a bad configuration. s6's TERM (`s6-svc -d` or `-r`: an apply,
the System page's Restart, the container stopping) goes to `backoff-wait`,
which passes it on, waits for the program and exits 143, and
`backoff-finish` then removes the file, so the next start is immediate.
INT is a stop too (passed on as TERM, exit 130); HUP is passed on and isn't
a stop. Any other exit passes the program's own status on (128 + n when
signal n killed it) and backs off. The parent is one `sh` (dash) per running
radio program: about 0.3 MiB PSS and 0.12 MiB private memory each, measured
in the image, well inside `memory_steady_mib` (NFR-1).
m17-gateway's run script also checks the reflector before it starts
(part A): while it waits, `reflector-wait` in the service directory names
the reflector, and `backoff-finish` removes a leftover one. `ferrospot`
keeps its own `finish` (exit 78 keeps it down). `supervise.rs` reads both
files (one line each, at most 64 bytes) for a service whose run script is
up: `backing_off` while the next try is still to come, with `next_try` and
`delay_secs`, and, for m17-gateway, `waiting_for_reflector` with the name
(plain ASCII, at most 32 characters, else left out). The Services rows read
a back-off as *Restarting* below 30 s and as *Keeps stopping* with *Next
try at* from 30 s, and the reflector wait as *Waiting for a reflector*.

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
is logged at any level; `render.rs` tests pin these levels.

Service logs (#28, decision 64). The feed also subscribes to `<prefix>+/log`
and, with the embedded broker, to the broker's own log: the mosquitto run
script adds `log_dest topic` (errors, warnings and notices to
`$SYS/broker/log/<E|W|N>`, still to stdout too), which only the internal
account may read (`topic read $SYS/broker/log/#`; anonymous clients still
can't read `$SYS`). `stream/log.rs` keeps them with FerroSpot's own `tracing`
events (info and up) as one history per service, in memory only: MMDVM-Host,
DMRGateway, YSFGateway, MMDVM-Display, Mosquitto and FerroSpot, each at most
300 lines and 48 KiB of line data (288 KiB for all six; other `<name>/log`
topics are dropped, so the store can't grow). A G4KLX line's level letter
(D, M, I, W, E, F) becomes `debug`, `info`, `info`, `warning`, `error`,
`error`, and its UTC time prefix goes (the line gets the time it arrived);
the broker's Unix-time prefix goes too. Before a line is kept, control
characters are dropped, it is cut to 512 characters, and anything
credential-like is replaced by `<redacted>` (`mask`: a value after a key
named like `pass`, `secret`, `token`, `key`, `auth`, `credential` or
`cookie` and `=` or `:`, the word after `Bearer`, a URL's `user:password@`,
the secret part of an `fsp_` API key). DMRGateway's `MQTTLevel` stays 4 all
the same. The setup and recovery codes never reach it (`auth::code` is
console-only). The lines go out on the typed stream's `log` topic, which
needs a sign-in (decision 53).

HTTP hardening: every response carries `X-Frame-Options: DENY`,
`X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and a strict
`Content-Security-Policy` (`default-src 'self'`, `frame-ancestors 'none'`).
API responses under `/api/v1/*` set `Cache-Control: no-store` and
`Pragma: no-cache` (`Cache-Control: no-cache, no-transform` and
`X-Accel-Buffering: no` for SSE, and for any `text/event-stream` answer, so
proxies neither cache nor buffer it). Requests
to `/api/*` enforce browser-origin CSRF checks when `Sec-Fetch-Site` (requiring
`same-origin` or `none`) or `Origin` (rejecting `null` and host/port mismatches
against the validated `Host`) headers are present, and config write/validate/preview
endpoints require `Content-Type: application/toml` (`415` otherwise) with a
128 KiB body cap (`413`). Internal I/O, render, and service-restart error
details are logged server-side and redacted from API responses.

What this means for deployments and clients:

- **Reverse proxies** (#205, decisions 68 and 84,
  [reverse proxies](reverse-proxy.md)): request handling runs
  `proxy::layer` (resolve client, scheme, host and base path), then
  `proxy::mount` (cut the base path off), then `host::check`, then
  the metrics counter, security headers, origin guard and sign-in, then the
  route. Without `[web] trusted_proxies` (the default) a proxy must pass the
  browser's `Host` header through unchanged (nginx:
  `proxy_set_header Host $http_host;`), otherwise `Origin` doesn't match
  `Host` and the browser's writes are refused with `403`. With the proxy
  trusted, its `X-Forwarded-Host` / `Forwarded: host=` (or `public_url`'s
  host) is checked as well as `Host`, and the origin is compared with it and
  its scheme. Add the public name to
  `FSP_ALLOWED_HOSTS`, or set `[web] public_url` (`FSP_PUBLIC_URL`), whose
  host is accepted.
- **The hotspot's own name** (decision 127, #444, `host/own_name.rs`): the
  `Host` check allows the host's name and `<name>.local` on the listen port
  without a setting, and `FSP_ALLOWED_HOSTS` adds to them. The name is read
  once at start from `/proc/sys/kernel/hostname`, the source the self-signed
  certificate and `/api/v1/status` use. With host networking (the quadlet
  and the compose example) that is the host's own name, not the
  container's: Podman 6.2 shares the host's UTS namespace there and refuses
  `--hostname`, and `scripts/smoke-test.sh` compares the name inside the
  running image with the machine's and requests both forms. Nothing extra
  is allowed when the name can't be read or isn't a valid host name, when it
  is `localhost`, when it looks like a container ID (12 or 64 hex digits,
  the name a container gets without host networking), or when its last
  label is a number (a browser reads that as an address). A name with dots
  (`pi.example.org`) is allowed as it is, without a `.local` form. A renamed
  host is picked up at the next start. The 403 page and the IP address are
  unchanged: an address still has to be in `FSP_ALLOWED_HOSTS`, unless it is
  the listen address.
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

Dashboard layouts (#296, `layout.rs`): `/api/v1/me/layout` for the signed-in
account and `/api/v1/layout/default` for the station default, stored as one
small JSON file each under `FSP_LAYOUTS_DIR` (default `/data/layouts`). The
web app keeps drawing from `localStorage` and keeps it in step with the
hotspot (`web/src/dashboard/layoutSync.ts`; [UX](ux.md#dashboard)). A
viewer with no edits of their own, and an account with nothing on the
hotspot and nothing to migrate, follow the station default on every load: a
layout taken from it is marked seeded (owner `@default` in `localStorage`)
and replaced by the current default at each load, until an edit clears the
mark. A seeded layout is never migrated, and an account writes no file until
the user edits (decision 73). After a sign-out, a viewer's browser holding
an account's layout follows the default again, unless that layout has a change
the hotspot never got. Optional cards (#296 part B, the Satellites card first)
declare a condition in the card registry (`web/src/dashboard/layout.ts`,
`availability.ts`); while it fails, the card isn't drawn and keeps its slot.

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
   With `?when=idle` the apply first waits, bounded, until the restarts
   would cut off no call ([apply when idle](#apply-when-idle)).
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
   subscribes to `<prefix>+/json` and `<prefix>+/log` (embedded broker with the internal account,
   or the external broker from the config; it reconnects after an apply that
   changes the broker), folds DMR/YSF call start/end, mode, modem and link
   events into a snapshot, and pushes it to browsers over Server-Sent Events.
   Status never comes from log lines: `+/log` feeds the Logs page
   (*Service logs* above), and the positions below. Field names follow the pinned upstream `schema.json`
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
   **Positions** (#176): the pinned upstreams publish a
   station's GPS only as a log line, so `feed/position.rs` reads two of them
   from `+/log`, each checked by a fixed prefix first: MMDVM-Host's DMR
   `GPS position [<lat>,<lon>] (Position error …)` (`DMRSlot.cpp`
   `logGPSPosition`, RF and network calls, with `[DMR] DumpTAData` on, its
   default), given to the call on air on the slot its Debug line `DMR Slot
   <n>, Embedded GPS Info` just named (with no slot named, only to the one
   DMR call on air); and YSFGateway's `GPS Position from <callsign> of
   radio=<model> lat=<lat> long=<lon>` (`YSFGateway/GPS.cpp`, RF calls, only
   with YSFGateway's `[APRS] Enable=1`, which FerroSpot does not render yet),
   given to the YSF call on air from that callsign. Coordinates off the
   globe, not finite or exactly 0, 0 are dropped, and none is ever logged.
   The call keeps it in memory as `position`, but nothing sends it yet: not
   the status, not a `call` event, not the history, and its arrival sends no
   update. #176 part A1b puts it on the wire with #176's rule for anonymous
   viewers. The station's own position is the `gps` location (decision 67).
3. **Control.** Commands go to `<service>/command` and `display-in` topics,
   which only the internal account may publish on the embedded broker. With
   the embedded broker MMDVM-Host's remote commands are on (decision 11): on
   every (re)connect the feed publishes `modem` to `mmdvm-host/command` and
   reads the reply on `mmdvm-host/response`, so the modem state survives a
   restart of the server. The simulator answers it the same way.
   [Link control](#link-control) publishes YSFGateway's `LinkYSF`/`LinkFCS`/
   `UnLink` on `ysf-gateway/command` and DMRGateway's `DynTG` on
   `dmr-gateway/dynamic` on the same connection (`Feed::command`), embedded
   broker only.
4. **Host files.** Each image bundles the host-file set built by
   dvHostFileGeneration, seeded into `/data/hostfiles` on start. A hotspot
   never calls DVRef; by the method of decision 87 (#431) it fetches
   `reflectors.json` from project hosting every 6 hours
   (`reflectors/schedule.rs`, decision 133; `[hostfiles.reflectors]`) and
   renders the gateway files with the pinned `dvhostfiles` crate
   (`reflectors/render.rs`). Its status API and the Host files page are
   still to come (#741). The DMR ID database is its first
   part (#184, decision 42; sources and checks in [host files](hostfiles.md)):
   `dmrid/updater.rs` downloads `RadioID.net`'s `user.csv` once a day at
   06:00 UTC plus a fixed per-process delay of up to 15 minutes (10 to 60 s
   after start when there is no copy for the configured URL yet; a config
   apply that changes the URL or turns the download on starts one too),
   conditional on the saved `ETag`. `dmrid/fetch.rs` is `hyper`'s HTTP/1.1
   client over the same `tokio-rustls` setup as the broker tunnel, with
   per-step timeouts, a body cap, at most three redirects and `Retry-After`,
   and an address policy per request (`AddressPolicy`: any address, or
   public addresses only, checked on what the host resolves to before each
   connection; [security](security.md#entry-points));
   the body streams through a bounded channel to a blocking thread where
   `dmrid/index.rs` parses the CSV line by line and writes the index and
   `DMRIds.dat` next to their destinations, keeping only the IDs, offsets and
   callsign keys in memory (about 20 bytes per ID). The new files are checked
   (header, at most a tenth of the lines unusable, at most 10 % fewer IDs than
   the last copy from the same URL), renamed into place and handed to the feed
   (`Feed::set_callers`), which also names the calls already listed and
   checks the station's own IDs (#441, `dmrid/check.rs`): the DMR ID and
   each enabled network's own `id` (a 9-digit one without its two-digit
   ESSID; IDs of other lengths aren't checked), each one indexed lookup,
   against the callsign. The result, `ok`, `missing` or `other` (with the
   callsign RadioID lists) per ID, each ID once and named after its first
   login (the station before any network; a field's warning finds it by
   base ID, so BM on the station's ID plus an ESSID warns too), is
   `station.radioid` in the status, the
   snapshot and the `modem` event; it is absent while unknown (no database
   yet, the download or DMR off: a copy left from before the download was
   turned off may miss a new ID) and for anonymous viewers, since it says
   which setting has a mistake, as the config status does. A config apply
   (`Feed::set_config`) checks the new config at once, with no network call
   of its own (NFR-3). On start
   the server opens and checks the copy on disk and writes `DMRIds.dat` again
   if it went missing. When `DMRIds.dat` is new, MMDVM-Host is restarted once,
   when no call is on air and none ended in the last 5 s (through the
   restart gate of [apply when idle](#apply-when-idle); with DMR on), because it rereads the file only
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

## Backup import

A Pi-Star or WPSD Classic backup (FR-12a) is read file by file by the
tolerant INI reader (`ferrospot-config/src/import/reader.rs`, #493), and each
file's mapping fills a draft config and the report: every source key is
mapped (with its config field), ignored (with a reason code and the reason)
or unknown, and the report holds no values (NFR-4). `mmdvmhost` makes the
draft (#494); the gateways add to it (#495):

- **`dmrgateway`:** each `[DMR Network N]` becomes one `[[dmr.networks]]`
  entry in file order, disabled ones included as `enabled = false`: `Name`,
  `Enabled`, `Address`, `Port`, `Password`, `Options`, `Location`, `Id`, and
  each `TGRewrite*`, `PCRewrite*`, `TypeRewrite*`, `SrcRewrite*`,
  `TGDynRewrite*`, `IdRewrite*`, `PassAllTG*` and `PassAllPC*` key as one
  entry of its list, in file order. A key the network lacks gets
  DMRGateway's default where it differs from FerroSpot's (`Enabled` off,
  `Location` on); flags are on only at `1`, as DMRGateway reads them; a rule
  that can't be read is left out with `invalid_rule`. **Login ID**
  (decision 39): the station ID plus a suffix from 01 to 99 becomes `essid`
  (decision 112), a network without `Id` takes the `mmdvmhost` suffix, and
  one #490's rules refuse (decision 97) is left out and its network is
  imported disabled, so nothing logs in with an identity the backup didn't
  have: the report gives `login_id_refused` on the network's `Id` and
  `Enabled` rows, the import's notes name the field, the value and the
  reason, and the user sets the ID and enables the network. **Names** FerroSpot refuses, or that an earlier network has,
  get a proposed name (allowed characters kept, else the section name; a
  number added to a duplicate), and the notes give the original and the
  proposed one. `[XLX Network]` is ignored ("XLX not supported yet");
  `[General]`, `[Info]`, `[Log]`, `[Voice]`, `[APRS]`, `[GPSD]`, `[MQTT]`,
  `[Dynamic TG Control]`, `[Remote Control]` and `[Remote Commands]` are
  ignored ("FerroSpot renders its own").
- **`ysfgateway`:** `Startup`, `Options`, `InactivityTimeout` and `Revert`
  come from `[Network]`, where `YSFGateway` reads them, or the pre-2018
  `[YSF Network]` (a key in both is taken from `[Network]`, the other is
  `superseded`), `Suffix` and
  `WiresXCommandPassthrough` from `[General]`, into `[ysf]`. `Options` is
  imported only as digits and `;`. The `[FCS Network]` enable is ignored
  ("FerroSpot keeps FCS on", decision 31); its other keys, `[APRS]`,
  `[GPSD]` and the rest are ignored ("FerroSpot renders its own").

Passwords and options go into the draft only: the report lists the fields a
secret filled, never a value. Golden files under
`crates/ferrospot-config/tests/golden/import/` pin each mapping, from
synthetic fixtures (fake values only).

## Radio id

Each FerroSpot names its radio with a `radio_id` (#181, decision 32,
`crates/ferrospot/src/radio.rs`): 128 random bits from the system's secure
random source, written as 26 Crockford base-32 characters (`0`-`9`, `A`-`Z`
without I, L, O and U; the first is `0`-`7`). A fleet hub (#45, [fleet.md](fleet.md))
tells radios apart by it, so the status, the stream's history and every `call`
event carry it.

- **Where:** `FSP_RADIO_ID_FILE` (default `/data/radio-id`), one line, mode
  0600, written atomically like the other `/data` files.
- **Lifecycle:** read once at start. Missing: a new id is made and saved (one
  `info` line). Read but not an id (including not text): one warning, then a
  new id is saved. There but unreadable (permissions after a restore, a failing
  card): one warning, a new id for this run only, and the file is left as it
  is, so fixing it brings the old id back rather than making a new radio. If
  a new id can't be saved (a read-only `/data`): one warning, and the id lasts
  until the next restart; FerroSpot runs on. So the file is written once in a
  radio's life (decision 22), and an upgrade keeps it (NFR-12).
- **A new radio:** deleting the file (or a fresh `/data`) makes the hotspot a
  new radio at its next start; a hub then sees it as one it doesn't know.
  Restoring `/data` from a backup keeps the id, so two hotspots restored from
  one backup share it until one's file is deleted.
- **Not a secret:** it says nothing about the station, so anonymous viewers
  get it too (decision 53), as they get the host name. Nothing accepts it as
  a credential: pairing with a hub has its own (decision 33).
- **Name:** `radio_name` is the host name for now; the web UI shows neither
  yet.

## Storage and runtime

| Path | Contents |
|---|---|
| `/config` | `ferrospot.toml` (source of truth), and while the first-run setup is under way its progress, `setup-draft.json` (#127, `setup_draft.rs`: mode 0600, written atomically like the config, no secrets (decision 96), removed after any successful apply and when the setup is started again) |
| `/run/ferrospot` | In memory (a tmpfs on `/run` or `/run/ferrospot` if mounted, otherwise `/dev/shm`): rendered INI files and `mqtt-mode` (`rendered/`) and the broker's runtime files with password hashes (`mosquitto/`). Rebuilt on every start |
| `/data` | The radio's id (`radio-id`, `FSP_RADIO_ID_FILE`, #181: see [Radio id](#radio-id)), the time of the last whole CW ID beside it (`cw-id-last`, #654: see *CW ID timer*; no secret), dashboard layouts (`layouts/`, `FSP_LAYOUTS_DIR`, #296: `users/<user name in lower case>.json` per account and `default.json`, mode 0600, written atomically; no secrets, read on each request and never cached), the broker's internal password (`secrets/`), host files (`hostfiles/`: the bundled reflector snapshot, and the DMR ID database `dmrids.idx`, `dmrids.json` and MMDVM-Host's `DMRIds.dat`, about 21 MB, rewritten once a day when RadioID's file changed). Logs go to the container's stdout; last-heard is kept in memory only |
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
- **Modem probe** (#127 part A, `crates/ferrospot/src/modem_probe/`,
  decision 93): the first-run setup finds the modem instead of asking for its
  type. It opens one port, sends *get version* (`E0 03 00`) and nothing else
  at 115200, 460800, 230400, 57600 and 38400 baud in that order (never 1200:
  the "1200 bps touch" erases an Arduino Due), and reads at most one reply
  frame per speed: at most 1020 bytes and 1 s. The reply is frame type
  `0x00`: protocol 1 is the version byte and the description (up to a NUL);
  protocol 2 puts two capability bytes, the CPU type and a 16-byte chip ID
  before the description. It first waits 2 s for boards that restart when
  the port opens, as MMDVM-Host does; 2 s and 5 × 1 s fit the 8 s limit,
  inside the 10 s cap (`PROBE_CAP`). One info log line per probe: the port,
  the speed and the result, never the modem's bytes.
  - **Ports** (`ports.rs`): a fixed allowlist of names in `/dev` (`serial0`,
    `serial1`, `ttyAMA<n>`, `ttyS<n>`, `ttyACM<n>`, `ttyUSB<n>`); after
    symlinks, the port must be a character device under `/dev`.
  - **Serial I/O** (`serial.rs`, termios through `rustix`, no unsafe code):
    `O_NOCTTY | O_NONBLOCK`, then `TIOCEXCL` while it holds the port; raw,
    8N1, `CLOCAL`, no flow control; `poll` bounds every read and write. On
    close it drops unsent bytes, puts the termios back as found and clears
    `TIOCEXCL`. It never sets or clears DTR or RTS; with `HUPCL` set the
    close drops DTR, as MMDVM-Host's own close does.
  - **Busy rule** (`busy.rs`): never the rendered `[Modem] UARTPort` while
    MMDVM-Host may hold it (every s6 state but `stopped`, `off` and
    `waiting_for_config`; `unknown` counts as held under s6), and never a
    port the config gives to a Nextion screen (`[display] port`) or to GPS
    (`[gps] device`, while enabled). Compared after symlinks. Both sides
    fail closed (#516): while MMDVM-Host may hold its port and the rendered
    `MMDVM-Host.ini` can't be read or names no port, every port is refused
    (`modem_port_unknown`), and so is every port while `ferrospot.toml`
    can't be read or isn't TOML (`config_unreadable`); each logs a warning
    saying why.
  - **Serial lock** (`State::serial_lock`): a probe holds it for its whole
    run, and an apply (`PUT /api/v1/config`, the link providers, the GPS
    settings) takes it after `apply_lock` while it renders and restarts, so
    MMDVM-Host can't start on a port halfway through a probe. An apply waits
    at most `PROBE_CAP` for it.
- **Radio kinds** (decision 51): `[modem] kind = "serial"` (the serial
  modems above, every MMDVM mode), `kind = "null"` (no radio) or
  `kind = "sx1255"` (the M17 Project SX1255 shield, **M17 only**, 400–510
  MHz). The SX1255 shield has no modem MCU: I/Q
  over I2S (Pi as I2S slave), chip control over SPI (`/dev/spidev0.0`), reset on
  GPIO25, and the Pi does the modulation. m17-gateway (jancona/m17) drives it
  directly from `m17-gateway.ini` in the rendered directory, which
  `ferrospot_config::m17` renders from `[modem]` and `[m17]` (#273, golden
  file `tests/golden/m17-gateway.ini`): `[Reflector]` from `m17.reflector` and
  `m17.module` with `HostFile` = the bundled `M17Hosts.txt` and, when
  `[hostfiles.own] m17` lists reflectors of your own, `OverrideHostFile` =
  `M17Hosts-own.txt`, rendered next to it (decision 119,
  [hostfiles](hostfiles.md#entries-of-your-own)). A reflector neither file
  lists is refused at apply, preview and validate, and only warns for the
  stored config, like `ysf.default_link`; the run script waits, checking every
  minute, instead of starting m17-gateway with an unlisted name, which would
  exit at once and be restarted by s6 every 2 s (#742). `[MQTT]` on the
  embedded broker with its own account `fsp-m17`, `[Log] Level=INFO` to
  standard error. With `kind = "sx1255"` no `MMDVM-Host.ini` is rendered, so
  MMDVM-Host idles, and the snapshot's `modes` lists `M17` from the config
  alone (DMR and YSF off). It reports over MQTT on `m17-gateway/json` and
  `m17-gateway/state/#`. Container devices: `/dev/spidev0.0`,
  `/dev/gpiochip0`, `/dev/snd`. Packaging in #16, the feed in #275.
- **M17 alone on an MMDVM modem** (decision 137, #838, example
  `examples/m17-mmdvm.toml`): `kind = "serial"` with `[m17] enabled = true`
  and DMR, YSF and D-Star off renders only `m17-gateway.ini`, with
  `[Modem] Type=mmdvm`, `Protocol=uart`, the port and speed, and the values
  MMDVM-Host's `[Modem]` gets (`TXInvert=true`, `TXDelay=100`, levels 50,
  `RFLevel=100`); `[Radio]` has the frequencies with the calibration offsets
  added, `FrequencyCorr=0` (m17-gateway requires it, and one value can't
  carry separate RX and TX offsets) and `Duplex` (golden file
  `tests/golden/m17-gateway-mmdvm.ini`).
  MMDVM-Host and the other gateways idle. The run script checks the serial
  port instead of the SX1255's devices. The feed's radio owner
  (`StationSettings.modem_owner`, in the snapshot's `station`) follows the
  config: `m17-gateway` whenever it runs, `mmdvm-host` otherwise. When an
  apply moves the modem from one to the other (`apply/impact.rs`
  `handover`), the program giving it up restarts first, right after the
  broker, with `s6-svc -wr` (`Services::restart_released`: it returns once
  the old process has exited, so the port is free; if waiting fails the
  plain restart is sent and the newcomer retries when s6 starts it again),
  and the preview lists that order. The CW ID timer is off while M17 has the
  modem, with a config warning.
- **SX1255 / IQ via MMDVM-IQ (later, #277)**: MMDVM-IQ runs the MMDVM firmware
  as a host process and talks to MMDVM-Host over UDP; hardware access through
  SoapySDR. It would bring DMR/YSF to the same shield, but its Soapy driver
  targets the SXceiver and it has no M17 (decision 51). Timing-sensitive.
- **Displays**: I2C OLED (#148) and Nextion screens (#149, [nextion.md](nextion.md)) through MMDVM-Display.

## Build and delivery

- `Dockerfile`: cross-compiling stages on the build host (`tonistiigi/xx`)
  for the web UI, the Rust binary, the G4KLX programs and checksum-pinned
  s6-overlay; a small Debian runtime stage. Multi-arch amd64/arm64/armv7.
  The Rust binaries are built with `cargo-auditable` (pinned version), which
  embeds their crate list, so the image scan sees the Rust dependencies.
  cargo-chef (pinned) builds the dependencies in a layer of their own
  (`rust-planner` stage writes the recipe), so the build cache keeps them
  until `Cargo.lock` changes. The runtime stage's `apt-get upgrade` is keyed
  on `UPGRADE_EPOCH` (ISO week), so its cached layer is never older than a week.
- G4KLX artifact (#255, decision 47): the G4KLX programs come from
  `ghcr.io/gx1400/ferrospot-g4klx`, built from the Dockerfile's
  `g4klx-source` stage by `g4klx.yml` on `main` once per input hash and
  attested; the Dockerfile pins it by tag (input hash) and digest
  (`G4KLX_IMAGE`), CI verifies the attestation before use and builds from
  source while the pin is stale; `G4KLX_FROM=source` builds locally from the
  submodules. `scripts/g4klx-pin.sh` computes, checks and updates the pin.
  The same stage builds **m17-gateway** (decision 51, #274) from
  `upstream/m17` with the digest-pinned Go toolchain of the `go` stage
  (`CGO_ENABLED=0`, Go's own cross-compiler, `-trimpath`, empty build ID),
  plus its voice clips (`/usr/local/share/m17-gateway/audio`, which
  `[General] AudioDir` names) and its Apache-2.0 licence; the `go` stage's
  `FROM` line is part of the input hash.
- Image layers (#256): the runtime stage goes from rarely to often changed, so
  a hotspot's update downloads only the top layers. Podman and Docker fetch a
  layer only when they don't hold a blob with the same digest, whatever its
  position; but a build reuses a cached layer only when every layer below it
  is cached too, and a layer built again gets new file times, so a new digest.
  The order: Debian base; packages and the `ferrospot` account (changes with
  the base image); the weekly `apt-get upgrade`, which holds only the packages
  updated since the base snapshot; s6-overlay and the `/run` ownership; the
  G4KLX programs; examples; `rootfs/`; the Rust third-party notices; the DVRef
  host files; the `ferrospot` binary with the web UI last. Compressed sizes
  and what each kind of update downloads:

  | Update | Before (`:main` today) | Measured after (amd64, local build with cache) |
  |---|---|---|
  | Any merge (no build cache yet) | 17.9 MB of 51.4 MB per arm64 pull: 8 of 10 layers new on every build; rig-zero pulled 18.9 MB (interface counters) for `sha-892cf8f` → `sha-38db2c4` | n/a |
  | Code or web change, same week | | 4.41 MB, 1 of 11 layers (the binary); the old order with #255's cache: 4.43 MB, 5 layers |
  | Weekly upgrade, no code change | | 7.75 MB, 5 of 11 layers; the old order: 12.53 MB |
  | DVRef refresh only | | the host-file layer alone (0.37 MB on arm64 today): a layer copied again from a cached stage keeps its digest, as the binary and G4KLX layers did in the weekly case |

  The first update to this layout downloads every layer from the packages
  upward once.
- Build cache (#255, decision 46): a `type=registry` cache in GHCR
  (`ghcr.io/gx1400/ferrospot-cache`), written only from `main`, read by every
  build; pull requests keep a PR-scoped GHA cache that `cache-prune.yml`
  deletes once they close. Runs on `main` queue rather than cancel. Details and
  timings: [methodology](methodology.md#ci-build-speed-and-caching).
- CI (`.github/workflows/ci.yml`): changed paths (docs-only fast path),
  rust, cargo-deny, web, diff-coverage, lint-misc, gitleaks, the amd64 image
  built once and its smoke test; on pull requests also the UX suite and the
  amd64 size check on that image. `CI OK` is the single
  required check, waits for the UX suite on pull requests that reach it
  (`scripts/ci-ok.sh`) and runs on `merge_group` too (#256,
  [methodology](methodology.md#the-ux-suite-is-required)).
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
  policy, signs every platform image and the index
  with cosign (the project key and the workflow's keyless identity, decision
  126, [the image signing key](security.md#the-image-signing-key)), pulls
  each one with Podman under the policy files in `deploy/signing`, attests
  its provenance to GitHub's attestation store only (not the registry: a
  bundle on the index would hide its signatures from `cosign verify`,
  decision 141), and only then tags it. A digest that fails the scan, the signing or that pull stays
  untagged in GHCR. On a `v*` tag the tags are the version tags
  `scripts/release.mjs` names (`:X.Y.Z-rc.N`, or `:X.Y.Z` with `:X.Y` and
  `:latest` while it is the newest release), and a last job creates the
  GitHub release with notes generated from the merged pull requests
  (decision 143, [methodology](methodology.md#versions-and-releases)); other
  runs print a dry run of both. The logic of those steps lives in
  `scripts/image-platforms.sh`, `image-scan.sh`, `image-sign.sh`,
  `image-verify-signed.sh`, `image-tag.sh` and `check-cargo-crates.sh`;
  `scripts/test-image-scripts.sh` tests them with stub `docker`, `grype` and
  `cosign` in every image workflow run, since the publish job itself only
  runs on `main` and tags, and `scripts/test-image-signing.sh` (job *Image
  signing test*) signs and pulls for real against a local registry with a
  throwaway key.

## HAT ID EEPROM

Which add-on board is fitted (#751, `hat.rs`), for the Radio card and
About. At boot the Pi firmware reads a HAT's ID EEPROM into the device
tree, and Linux shows it as `/proc/device-tree/hat/`: one file per
property, each a NUL-terminated string. The M17 Project SX1255 shield has
one (rev B, and rev A with the EEPROM retrofitted); most MMDVM hats don't.
On rig-pi5sx it reads `product` `SX1255 HAT rev A`, `product_id` `0x1255`,
`product_ver` `0x0001`, `vendor` `M17 Foundation`, plus a `uuid`.

`/proc/device-tree` is a link into `/sys/firmware`, which rootless Podman
and Docker mask with an empty tmpfs, so inside the container it shows
nothing. An optional line in the SX1255 drop-in binds the host's
`/proc/device-tree` read-only at `/run/device-tree` ([host-prep](host-prep.md#m17-project-sx1255-shield),
step 6). No device, capability or privilege is needed (NFR-2): the files
are world-readable. FerroSpot looks at `/run/device-tree/hat` first, then
`/proc/device-tree/hat` (outside a container).

FerroSpot reads it once at start, since nothing changes it after boot.
Each of the five files is read up to 256 bytes; the value is the text
before the first NUL, without control characters, invalid UTF-8 replaced,
trimmed, and left out when empty. A missing directory, no bind, or nothing
readable means no `hat` in the status, never an error. The values are
passed on as the EEPROM has them, whatever HAT it is: the web UI decides
from `product_id` whether it names the radio. `uuid` identifies the one
board, so anonymous viewers don't get it (`auth/viewer.rs`, decision 53).

## Under-voltage on a Raspberry Pi

System health's *Power* row (#443, `power.rs`). The kernel's
`raspberrypi-hwmon` driver is registered by the Pi firmware driver at boot
on every Pi kernel (Raspberry Pi OS builds it as a module that loads by
itself). It asks the firmware for its throttling flags (what
`vcgencmd get_throttled` shows) every 2 s, keeps the *under-voltage
occurred* bit (bit 16), then clears it in the firmware, and exposes it as
`/sys/class/hwmon/hwmonN/in0_lcrit_alarm` under the hwmon `name` `rpi_volt`.
The file is mode 0444, so anyone can read it. `/sys` is mounted read-only
in every unprivileged container (rootless Podman binds the host's `/sys`
read-only with host networking; Docker mounts sysfs read-only), and neither
masks `/sys/class/hwmon`. So the reading needs no device, capability or
`--privileged` (NFR-2). The other way to these flags, the firmware mailbox
(`/dev/vcio`), needs a device, so FerroSpot doesn't use it.

The file only covers the driver's last 2 s, so FerroSpot reads it every
second and latches it: once seen, `under_voltage` is `seen` until FerroSpot
restarts, and it stops reading. Under-voltage before FerroSpot started only
shows in the kernel log ("Undervoltage detected!"), which an unprivileged
container can't read. Where there is no `rpi_volt` hwmon (not a Pi, or a
kernel without the driver) it looks again every minute, and
`under_voltage` is absent. Each read opens one small sysfs file: no process
is spawned and nothing is written (NFR-1). The state goes out in the
stream's `health` data (snapshot and event) and in `GET /api/v1/health`;
anonymous viewers get it too (`auth/viewer.rs`): it says only that the
hotspot is a Pi whose supply dipped.

## Clock synchronisation

System health's *Clock* row (#442, `clock.rs`). A Pi has no battery-backed
clock, so after a power cut it starts with a wrong time until an NTP client
sets it, and networks refuse a hotspot whose time is off. The kernel keeps
the NTP state for whichever client the host runs (systemd-timesyncd,
chrony, ntpd), and `adjtimex()` with `modes = 0` only reads it. That read
needs no capability (`CAP_SYS_TIME` is for changes), Docker's and Podman's
default seccomp profiles allow the call, and a time namespace doesn't cover
the realtime clock, so the container gets the host's state with nothing
mounted (NFR-2, NFR-12).

The rule is the one systemd's `timedated` uses for `timedatectl`'s *System
clock synchronized*, so the row agrees with the host: the clock counts as
synchronised while the kernel's `maxerror` is under 16 s. The kernel starts
`maxerror` at 16 s, an NTP client lowers it, and it grows by 500 µs each
second while nothing disciplines the clock, so `clock_synced` turns `false`
again by itself about 9 hours after the client stops. The `STA_UNSYNC` flag
isn't used: timesyncd leaves it set on purpose when the RTC runs in local
time, and chrony clears it only with `rtcsync`.

FerroSpot asks every 30 s: one system call, no process and no file
(NFR-1). `clock_synced` goes out in the stream's `health` data (snapshot
and event) and in `GET /api/v1/health`, to the same callers as
`under_voltage`. Where the call can't be made (a build that isn't Linux) or
is refused (a stricter seccomp profile), or the answer makes no sense, the
field is absent and there is no row: FerroSpot never guesses. It only
reads the state; setting the clock stays the host's job
([host prep](host-prep.md)).

Reading it is the one place the workspace uses `unsafe` (decision 128): no
crate in the tree offers a safe `adjtimex` (`rustix` has none). The
workspace lint is `unsafe_code = "deny"`, `clock.rs`'s
`kernel_max_error_us` is the only function with `#[allow(unsafe_code)]`,
and `clippy::undocumented_unsafe_blocks` is denied, so the block must carry
its `// SAFETY:` comment. It passes the kernel a pointer to a zeroed local
`timex` and reads `maxerror` back; nothing else is in the block. Tests
drive the rule and the watcher through a fake source (unsynchronised,
synchronised, unreadable) and call the real function once.
