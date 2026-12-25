# Authentication, API keys and permissions

This page covers decision 33 (2026-12-18, Hermes as maintainer delegate for Derek), as amended by decision 53 (the anonymous read-only view, below), which builds on decision 32 (`docs/fleet.md`). It describes who can do what on a radio (a node) and on a hub, and how people, scripts and hubs prove who they are. It is the design for FR-13 and #10, plus the follow-up issues listed at the end.

## Principles

1. **No open admin, no default password.** Looking is open by default (decision 53), changing never is. First-run setup creates the first admin account. A one-time setup code gates it, so the first device on the LAN can't claim the hotspot (see below).
2. **People log in; machines use keys.** Browsers get sessions. Scripts, integrations and hubs get API keys. There are no shared passwords between machines.
3. **Least privilege, fine-grained.** Every key carries an explicit list of **scopes**. On a hub, a key is also limited to the radios it lists. A key can never do more than the person who made it.
4. **Secrets are write-only.** No scope can read a stored secret back: network passwords, the MQTT password, key hashes. This already holds for the config API; it stays true for every key.
5. **The node is the authority.** A hub acts on a node only through a credential the node issued and can revoke. The node enforces it, whatever the hub claims.
6. **Everything that changes something is audited.** Each record names the key or user, the hub user if there is one, the action and the result.

## Principals

| Principal | How it authenticates | Typical use |
|---|---|---|
| **User** (a person) | Username and password, then a session cookie | The web UI |
| **API key** | `Authorization: Bearer fsp_…` header | Scripts, Home Assistant, Grafana, monitoring, CI |
| **Hub link** | An API key the node issued to one hub at pairing, pinned to the hub's TLS identity | Hub ↔ node (decision 32) |
| **Anonymous viewer** (on by default, decision 53) | Nothing | The read-only dashboard for anyone who can reach the hotspot; the owner can turn it off |

## Sessions (the web UI)

- Passwords are hashed with Argon2id under `/data`. Failed logins are rate-limited per account and per source address.
- The session cookie is `HttpOnly`, `SameSite=Strict` and `Secure` when served over HTTPS (#100). Sessions expire after 12 hours idle and 30 days at most. The session ID changes at login, and logging out ends the session on the server. Changing the password ends every session of the account and gives the browser that changed it a new one (decision 118).
- CSRF protection: every request that changes something needs `SameSite=Strict` plus a CSRF token header. Requests authenticated with an API key don't use cookies, so they don't need it.
- The live stream (SSE) uses the session cookie, because `EventSource` can't send headers. API keys never go in URLs or query strings, since those end up in logs.

## First admin: the setup code

On first start with no accounts, FerroSpot prints a **one-time setup code** to the container log and console, for example `Setup code: 7Q4K-M2XD (valid 30 minutes)`. The first-run wizard (#127) asks for it before it creates the admin account. Anyone who can read the logs owns the box anyway, so this proves ownership without a default password. A new code appears on restart while no admin exists.

This answers the two questions on #10. Browsers use sessions and machines use API keys; the first admin is created in first-run setup, gated by the setup code; no password is generated and shown.

## v0.1 implementation (#10)

Decisions 37 and 41. The code is `crates/ferrospot/src/auth.rs` and `auth/`;
the web side is `web/src/auth/` (pages in [ux](ux.md#signing-in)).

- **What needs a login.** The route policy table below says (decision 53).
  A route that needs a session answers `401 {"login_required": true}`
  without one, and every request other than `GET`, `HEAD` and `OPTIONS` also
  needs the session's `X-CSRF-Token` (`403`). The web app's static files load
  without a session: they hold no data, and the app needs them to show the
  sign-in page. The live stream ends when its session does (checked at every
  event, so within one heartbeat of a sign-out or expiry), and an anonymous
  viewer's when the anonymous view goes off.
- **Listening (decision 41, #81).** Once an admin account exists, any
  `FSP_LISTEN` address works without `FSP_ALLOW_UNAUTHENTICATED_NETWORK`; the
  server then logs that the override can go. Before that, an address other
  than loopback still needs the override, because the first-run setup page is
  open to the network (it needs the setup code). Existing installs that set it
  get the setup page on the first visit and keep working (NFR-12).
- **Changing your password (#701, decision 118).** `POST /api/v1/auth/password`
  with the current and the new password, from a signed-in session with its
  CSRF token. The new password follows the setup rules. A wrong current
  password is `403 {"wrong_password": true}`, leaves the session signed in
  and counts as a failed sign-in for the address and the account (the same
  counts and the same `429`, so guessing here gains no extra tries); the
  hash takes the same one-at-a-time slot (`503` when the queue is full). On
  success the account file is rewritten the usual way (atomically, 0600),
  **every session of the account ends**, other browsers and their live
  streams included, and the caller's browser gets a new session ID and CSRF
  token: `204` with the new cookie, and the token is in
  `GET /api/v1/auth/session`. The check, the write and the ending of the
  sessions run as one piece of work that doesn't stop when the request
  does, so a client that goes away mid-change can't leave old sessions
  alive beside the new password; it finds itself signed out and signs in
  with the new one. A sign-in whose password check began before the change
  finished starts no session (`503` with `Retry-After`; the retry is checked
  against the new password). The log names the user and the client address,
  never a password or hash. The Settings → Account page that calls it is the
  second part of #701.
- **Forgotten password.** Until the recovery code (#204): stop the container,
  delete `accounts.json` in the data volume, start it again; a new setup code
  appears. With a non-loopback `FSP_LISTEN` and no override, the server then
  refuses to start and says why.

- **Identity sources.** People's identities come from an `IdentitySource` (`has_admin`, `verify_password`, `create_admin`, `change_password`). Local accounts are the only one today. OIDC (decision 35, #204) becomes another source that ends in the same session, so nothing after sign-in changes.
- **Account file.** `FSP_ACCOUNTS`, default `/data/secrets/accounts.json`: user name, role and Argon2id PHC hash per account, mode 0600 in a 0700 directory, written atomically. New hashes use OWASP's baseline cost (19 MiB, 2 passes, 1 lane, about 0.2 s on the Pi Zero 2 W); checks use the cost stored in each hash, so a later change needs no migration. One hash runs at a time, so parallel logins can't exhaust the floor board's memory (NFR-1). Its 19 MiB block goes back to the system after each check: the `ferrospot` run script fixes glibc's mmap threshold at 256 KiB (`MALLOC_MMAP_THRESHOLD_`), so a sign-in doesn't leave the block in a malloc arena (decision 74). A file that can't be parsed is renamed to `accounts.json.invalid` and first-run setup runs again with a new setup code: a damaged file can't lock the owner out (NFR-12).
- **Setup code.** 8 characters of Crockford base 32 (40 bits, no I, L, O or U; typed in any case, with or without the dash), logged at `WARN` as `Setup code: 7Q4K-M2XD (valid 30 minutes; ...)`. A code is replaced, and the new one logged, after 30 minutes or 5 wrong tries, and at every restart while no admin exists. It is never stored or returned by the API, and neither it nor the recovery code reaches the live stream's `log` topic (#146): `stream::log` skips `auth::code`'s log lines. The same `OneTimeCode` type, with the `Recovery` purpose, is the break-glass code of decision 35.
- **Accounts.** User names are 1 to 32 letters, digits, `.`, `-` or `_` (compared without case at login). Passwords are 12 characters to 256 bytes, without control characters.
- **Sessions** live in memory (no SD-card writes, #93), so a restart signs everyone out. IDs and CSRF tokens are 32 random bytes in hex; the server keeps only the SHA-256 of each ID. At most 64 sessions; the least recently used goes first. The cookie is `fsp_session=<id>; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`, plus `Secure` when the request came over HTTPS: over FerroSpot's own HTTPS listener (#100), with `https` from a trusted reverse proxy (`[web] trusted_proxies`, decision 68) or its `public_url`, for a request to `[web] public_url`'s host when that URL is https, or with `X-Forwarded-Proto: https` or `Forwarded: proto=https` from anyone (these can only make the cookie stricter, so they are still read from anyone). Under a base path (#205 part B, decision 84) `Path` is that path, such as `Path=/ferrospot`, the one the browser sees (with a trusted proxy's `X-Forwarded-Prefix` in front); sign-out clears the cookie on the same path.
- **Over TLS:** the `host::ViaTls` request extension is the one marker that a request came over FerroSpot's own TLS (decision 24). Only the HTTPS listener (`tls::listener`) sets it, and a test shows requests on the plain listener never carry it. Code that needs to know whether a request was encrypted to FerroSpot reads it, not the port or a header. A trusted reverse proxy never sets it (decision 68); whether the browser used HTTPS behind one is `proxy::Resolved::https`.
- **Rate limits.** At most 10 failures (wrong passwords or setup codes) per source address and 20 wrong passwords per account in 15 minutes; then `429` with `Retry-After`, even for the right password. An attempt is counted when it starts, before the password hash, so requests sent in parallel can't get more tries than this (#564); a successful sign-in clears its address's and account's counts, and a request turned away before the hash (by the other limit, or because the server is busy) doesn't count. At most 1024 addresses and 1024 accounts are tracked; when the table is full, the key with the fewest attempts is dropped first and one that has reached its limit never is, so made-up user names can't reset a real account's count. While every tracked address (or account) is at its limit, a new address (or account) is refused with `429` too, even if it never failed a sign-in. Password hashing runs one at a time, and at most 32 sign-ins (and setups) may hash or wait to hash at once; beyond that the server answers `503` with `Retry-After: 5` straight away instead of queueing them. Both slots belong to the hash itself, not to the request, so a client that goes away mid-hash doesn't free them before the hash ends. IPv6 addresses count per /64. Behind a reverse proxy all clients share the proxy's address unless the proxy is in `[web] trusted_proxies`; then each client counts by its forwarded address, and clients the proxy doesn't name share one `unknown` bucket ([reverse proxies](reverse-proxy.md), decision 68). A wrong user name costs the same hash as a wrong password. Anyone who can reach the sign-in page can use up an account's 20 tries and keep its owner out for 15 minutes at a time; the limits live in memory, so **restarting the container clears them** (decision 101).

| Endpoint | Does |
|---|---|
| `GET /api/v1/auth/session` | `{"authenticated": true, "user": {"username", "role"}, "csrf_token"}`, or `{"authenticated": false, "setup_required": bool}` (logs a new setup code if the old one expired) |
| `POST /api/v1/auth/setup` | JSON `{"setup_code", "username", "password"}`: creates the first admin and signs in (`201` + cookie). `403` wrong code, `409` an admin exists, `422` a rule broken, `429`, `500` the account can't be saved, `503` busy (with `Retry-After`) |
| `POST /api/v1/auth/login` | JSON `{"username", "password"}`: `200` + cookie, `401`, `409` no admin yet, `429`, `503` busy (with `Retry-After`) |
| `POST /api/v1/auth/logout` | Ends the session on the server and clears the cookie (`204`). With a live session it needs the `X-CSRF-Token` header (`403` otherwise) |
| `POST /api/v1/auth/password` | JSON `{"current_password", "new_password"}`, signed in with the `X-CSRF-Token` header: changes the password, ends the account's other sessions and re-issues this one (`204` + a new cookie; the new CSRF token is in `GET /api/v1/auth/session`). `401 {"login_required": true}` no live session, `403 {"wrong_password": true}` wrong current password (counted like a failed sign-in), `403` without that flag for the CSRF token, `422` a rule broken, `429`, `500` the account can't be saved (nothing changed), `503` busy (with `Retry-After`) |

`setup`, `login` and `password` answer a body that isn't that JSON with `400`, `413`, `415` or `422`, from the JSON reader.

## Anonymous read-only view

Decision 53 (2026-12-19, Hermes, delegated by Derek, #228), amending 33 and
35. Opening the web UI shows the dashboard without signing in, like a
classic hotspot dashboard: Activity, network and link status, modes, the live
stream and the health summary, **read-only**. Signing in is needed for
settings and for every change. A *Sign in* button sits in the header; the
Settings, System and setup pages send a viewer to `/login?next=<page>` and
back after signing in (same-origin paths only); controls that change
something are not rendered for a viewer at all.

**The setting.** `[auth] anonymous_view` in `ferrospot.toml`, `true` by
default, or *Settings → Security → Show the dashboard without signing in*.
Off, every page and API call needs a session or key (the v0.1 behaviour).
It is read at startup and after every apply; the Security page writes just
that line into the config file (comments stay) and applies it at once.
`GET /api/v1/auth/settings` returns `{"anonymous_view": bool}`; `PUT` with
the same JSON changes it (session and CSRF token; `409` without a config file
or with one that isn't TOML, `422` for any other body). The setting **fails
closed**: a config file that isn't TOML, or an `auth`/`anonymous_view` of the
wrong type, means off, so a typo can't open a dashboard its owner closed.
Before the first admin exists there is no anonymous view: the setup page is
all there is (decision 41). `FSP_ALLOW_UNAUTHENTICATED_NETWORK` stays the
separate network-exposure switch; this setting is about reads only, never
writes.

**Route policy.** One table, `auth::policy::ROUTES`, deny by default. Every
`/api` route is registered with `api_route`, which refuses a path without a
row, and a request that matches no row needs a session. Tests walk the table
and the router: every mutating route rejects the anonymous principal, the
anonymous routes are exactly an explicit allowlist, and every method the
router answers has a row.

| Route | Who |
|---|---|
| `GET /api/v1/health`, `GET /api/v1/auth/session`, `POST /api/v1/auth/setup`, `/login`, `/logout` | Anyone |
| `GET /api/v1/status`, `/status/stream`, `/stream`, `/services` | Viewers (see below) and signed-in users |
| `GET /api/v1/about` | Viewers get the build facts only; signed-in users also the update settings and the last check |
| `GET /api/v1/layout/default` (#296) | Viewers and signed-in users: the station's default dashboard layout |
| `GET`/`PUT /api/v1/me/layout`, `PUT /api/v1/layout/default` (#296) | Signed in: an account's own layout, never a viewer's (and, with #183, never an API key's); the default needs an admin |
| `GET`/`PUT /api/v1/config`, `GET /api/v1/config/status`, `/config/schema`, `POST /config/validate`, `/config/preview` | Signed in |
| `GET /api/v1/hostfiles/ysf-reflectors` (the YSF startup picker's list, #353) | Signed in |
| `GET /api/v1/hostfiles/dmr-talkgroups` (BrandMeister talkgroup names, #603) | Signed in |
| `GET /api/v1/hostfiles/dstar-reflectors`, `/m17-reflectors` (the D-Star and M17 reflector pickers' lists, #603) | Signed in |
| `GET /api/v1/config/band-plan` (the band plan the Radio page pairs frequencies from, #172) | Signed in |
| `GET /api/v1/gps` | Viewers get the position only as `[gps] location_precision` allows (default the 6-character locator) and no device path; signed-in users all of it (#284) |
| `GET /api/v1/modem/ports`, `POST /api/v1/modem/probe` (the first-run setup's modem probe, #127, decision 93: it opens serial hardware; `config.radio:write` once scopes land) | Signed in |
| `GET`/`PUT`/`DELETE /api/v1/setup/draft` (the first-run setup's progress, #127; no secrets in it, decision 96; once scopes land, `config:read` to read it and a `config.*:write` scope to change it) | Signed in, with the CSRF token on `PUT` and `DELETE`; never the anonymous view |
| `POST /api/v1/services/{name}/restart` (#112) | Signed in, with the CSRF token; never the anonymous view, whatever `anonymous_view` says. `services:restart` once API keys exist (#183) |
| `POST /api/v1/about/check-update`, `POST /api/v1/auth/password`, `GET`/`PUT /api/v1/auth/settings`, `GET /api/v1/https`, `GET`/`PUT /api/v1/gps/settings`, `POST /api/v1/gps/test` | Signed in |
| `GET /metrics` (#299, decision 61) | A signed-in session, or a source address in `[metrics] allow`; never the anonymous view (`Access::Scrape`). `404` while `[metrics] enabled` is off. API keys with `metrics:read` later (#183) |
| Anything else, and every route added later without a row (logs, audit, users and keys, exports) | Signed in |

**What a viewer doesn't get.** The status snapshot (REST and both streams)
without the modem's device path, bus, UDP port and address, and without each
DMR network's master address and port, and without the HAT's UUID (the
fitted board's own id, #751); callsigns, talkgroups, frequencies,
network names and their login states stay. The typed stream sends a viewer no
`config` (which settings have mistakes), `apply` (what was changed) or `log`
events; asking for `?topics=log` is `401`. The config's status, and with it
the health card's *Configuration* row, is for signed-in users. Link control
(`GET /api/v1/links`) answers a viewer without the addresses of your own M17
reflectors (`"own": []`, #740); their names stay in the reflector list.

## API keys

### Format and storage

- `fsp_<keyid>_<secret>`. `keyid` is 8 characters and public: it is shown in lists and logs. `secret` is 32 random bytes, base64url-encoded. The fixed `fsp_` prefix lets secret scanners catch leaked keys: `.gitleaks.toml` adds a rule for the key's shape to the default rules, so CI's secret scan refuses a real key in this repository (tests make theirs at run time).
- The secret is **shown once** when the key is created. FerroSpot stores only `HMAC-SHA256(server_pepper, secret)`. The secret is random and high-entropy, so a fast keyed hash is enough. The pepper lives in `/data`, outside the config file. Comparisons are constant-time.
- Each key records its name, creator, creation time, **expiry** (default 90 days; "never" must be chosen explicitly and is flagged), scopes, radios (on a hub), optional allowed source addresses (CIDR), and last-used time and address. A revoked key is removed.
- Keys are excluded from backups (#12); after a restore you create them again. Revoking a key takes effect immediately.

### The key store (#183)

Built: `crates/ferrospot/src/auth/keys.rs` makes, lists, revokes and checks keys. **Nothing reads an `Authorization` header yet**, so no key can be made or used on a running hotspot; the bearer check, the scope on each route and the key endpoints are the next part of #183, then the audit log and the per-setting check.

- **Files.** `/data/secrets/api-keys.json` holds, per key, the fields above and the hex `HMAC-SHA256(pepper, secret)`; never the secret. The pepper is 32 random bytes, in hex, in `api-keys.pepper` beside it, made with the first key. Both are 0600 in the 0700 directory and written atomically.
- **The key.** `fsp_`, the key id (8 hex digits), `_`, then the secret (43 base64url characters). `create` returns it once; it is not kept, logged or in any debug output. The log names a created or revoked key by its id.
- **Checking a key.** The shape first, then the HMAC against the stored one in constant time (an unknown key id costs the same HMAC and comparison). Only when the secret matched: the expiry, the allowed addresses, and the creator. So a caller without the secret can't learn whether a key exists, has expired or is limited to addresses. The reason for a refusal is for the log and the audit record; every refusal gets the same answer.
- **Never more than the creator.** A key can't be made with a scope its creator lacks, and at each use its rights are its scopes ∩ what the creator's account may do now. A key whose creator is gone, or is left with none of the key's scopes, is refused.
- **Expiry** is 1 to 3650 days (90 unless chosen), or never. An expired key is refused and stays listed until it is removed.
- **Allowed addresses:** up to 16 addresses or ranges (`192.168.1.0/24`, `fd00::/8`); empty means any. With a list, a request whose client address is unknown is refused. Behind a reverse proxy the address is the one the proxy resolver gives (decision 68).
- **Revoking removes the key** from memory first, so it is refused from that moment even if the file can't be written (the caller is told: it would be back after a restart). Its history is the audit log's.
- **Last use** (time and address) is current in memory and reaches the file at most once an hour per key (#93).
- **Limits (NFR-1):** 64 keys; names of 1 to 64 characters, unique per creator (compared without case).
- **A lost pepper.** While keys exist and the pepper is missing or malformed, every key is refused and none can be made: a new pepper would orphan the existing keys for good. They stay listed so they can be revoked; once none is left, the next key gets a new pepper. Restoring the pepper file brings the keys back.
- **A damaged key file** is moved to `api-keys.json.invalid` and the hotspot starts with no keys: unlike the account file, losing it locks nobody out, so it fails closed. A scope name this version doesn't know is dropped from a key, so a file from a newer version grants less, never more.

### Scopes on a radio (node)

Scopes are `area:action`. Dangerous scopes are marked ⚠ and are never part of a preset except Admin. In the code the scopes and presets are `auth::scope` (#183); a test keeps that list and this table in step. Nothing checks a scope yet.

| Scope | Allows |
|---|---|
| `metrics:read` | `GET /metrics` ([observability](observability.md)); until keys exist, `[metrics] allow` lists the addresses that may scrape without a session |
| `status:read` | Health detail, snapshot, live stream, HTTPS status (`GET /api/v1/https`) (no secrets). On `/api/v1/stream` (decision 44) it covers every topic but `calls`, the history and `log` |
| `activity:read` | Call history, last heard, positions and messages (#176, #177); on `/api/v1/stream`, the `calls` topic and the snapshot's `history` |
| `logs:read` | Service logs (masked where they are kept, decision 64: no credential reaches the stream, a copy or a download); on `/api/v1/stream`, the `log` topic |
| `config:read` | `GET /api/v1/config` with secrets masked, preview, diff |
| `config.station:write` | Callsign, IDs, location, description |
| `config.radio:write` | Modem, frequencies, offsets, power (#172) |
| `config.modes:write` | Enable or disable modes and their options |
| `config.networks:write` | DMR networks, YSF and other reflectors, network passwords (write-only) |
| `config.mqtt:write` | Broker settings, including the external-broker acknowledgement (#173) |
| `config.display:write` | OLED and Nextion settings (#148, #149) |
| ⚠ `rf:band_override` | Turn on the band-check override (#172). It needs this scope in addition to `config.radio:write` |
| `services:restart` | Restart a service (#112, `POST /api/v1/services/{name}/restart`). Until keys exist, a session; never the anonymous view |
| `modes:control` | Pause and resume modes at runtime (#41) |
| `links:control` | Link and unlink reflectors and rooms, set or clear a DMR talkgroup, now (#241, `POST /api/v1/links/{mode}`; decision 77). Not ⚠: no RF setting changes. Never power, reboot, config or RF settings. Until keys exist, a session; never the anonymous view |
| `hostfiles:refresh` | Refresh host files now (#11) |
| `backup:create` | Download a backup (secrets encrypted, #12) |
| ⚠ `backup:restore` | Restore a backup (equal to admin: it replaces everything) |
| ⚠ `firmware:flash` | Flash modem firmware (#14) |
| ⚠ `system:update` | Reserved, no endpoint behind it. FerroSpot has no host API (#617, option A): the update check only reports (decision 49), updates arrive through Podman auto-update or a pull (decision 94), and host restart and power-off are not API calls |
| ⚠ `auth:manage` | Users, API keys, hub links, security settings, including `[web.tls]` and its `self_signed` switch (whoever controls the certificate controls what browsers and hubs trust) |

`config.*:write` scopes are checked **per changed setting**. The config diff (#40) already says which settings a `PUT` changes, so a key with `config.station:write` can change the callsign but gets `403` for a frequency change in the same request. The response lists every setting it refused.

### Scopes on a hub

A hub key has hub scopes, plus radio scopes limited to the radios it lists (`radios: ["pi5", "zero"]` or `*`).

| Scope | Allows |
|---|---|
| `fleet:read` | Fleet overview, merged activity, map, band view, alerts |
| `fleet.history:read` | The hub's long history and statistics, export |
| `fleet.alerts:manage` | Alert rules and where alerts go |
| ⚠ `fleet.nodes:manage` | Enroll and unenroll nodes, rename them, change their colours |
| ⚠ `fleet.config:apply` | Bulk changes and profiles across several radios. Each radio still checks the matching `config.*:write` scope |
| ⚠ `hub.auth:manage` | Hub users, keys and security settings |
| *radio scopes* | Act on the listed radios through their hub links (below) |

### Presets (roles)

Presets give people sensible starting points. When creating a key you can start from a preset and untick scopes.

| Preset | Scopes |
|---|---|
| **Viewer** | `status:read`, `activity:read` (hub: + `fleet:read`) |
| **Monitor** (Grafana, Home Assistant, Uptime Kuma) | Viewer + `logs:read` |
| **Operator** | Monitor + `services:restart`, `modes:control`, `links:control`, `hostfiles:refresh` |
| **Editor** | Operator + `config:read` and every `config.*:write` except the ⚠ scopes |
| **Admin** | Everything |
| **Screen** (a paired FerroScreen, #244; not built yet) | `status:read`, `activity:read`, `logs:read`, `links:control`, `modes:control`, `services:restart`: Operator without `hostfiles:refresh`, plus the scope #183 names for the System page's reads and the update check. No ⚠ scope, no backup scope, no `config:read` and no `config.*` scope |

**The Screen preset** follows the maintainer's decision on FerroScreen #4
(2026-12-22): a paired screen is a local control point, with status and logs,
link, talkgroup and mode control, and service restarts on by default. It never
gets accounts, API keys, secrets or settings (SR-19 in the
[security model](security.md)). A screen gets its key when an admin approves
it in *Pair a screen* (#244). Restarting or powering off the host, system
updates and Wi-Fi are not in this API (#617); a FerroScreen does them on its
own box.

User accounts get a preset as their role too. A key's effective rights are always **key scopes ∩ the creator's current rights**: if the creator is downgraded or removed, their keys shrink or stop working with them.

## Hub links (decision 32)

1. **Pairing:** on the node, *Settings → Security → Hubs → Pair a hub* shows a pairing code (valid 10 minutes) and the scopes this hub will get. The node's owner chooses them; the default is Viewer + `logs:read` + `config:read`, and "Allow this hub to change settings" adds the `config.*:write` scopes.
2. On the hub, *Hub settings → Nodes → Add* asks for the node's address and the code. The node issues a **hub link** key and **pins the hub's TLS certificate** to it, so the key is useless from anywhere else. The hub stores the key encrypted.
3. **Acting through the hub:** when a hub user changes something on a radio, the hub first checks that user's hub rights for that radio. It then calls the node with the hub link key and an `X-FerroSpot-Acting-User: derek@hub-unraid` header for the audit. The node allows only what the hub link's scopes allow. Effective rights = hub user's rights ∩ hub link scopes.
4. **Revoking:** either side can unpair. Revoking on the node cuts the hub off immediately, even if the hub is compromised.
5. For node → hub connections (decision 32, NAT and remote sites), the node dials out, but the same rules apply: the node still issues and enforces the hub link.

## Audit log

- Logged: logins (success and failure), key creation and revocation, every request that changes something (`PUT`, `POST`, `DELETE`), and band and MQTT overrides. Each record has the time, principal (key ID or user, plus the acting hub user), action, target and result.
- Stored in memory, with a small rotated file under `/data` (about 1 MB, within the SD-card write budget #93). Shown in *System → Security*. Never logs secrets or key secrets.
- Each key shows when and from where it was last used, so stale keys are easy to spot and remove.

## Single sign-on with your own OIDC provider

Decision 35 (2026-12-19, Derek). Instead of FerroSpot's own usernames and passwords, a user can sign in to the web UI with their own OpenID Connect provider: Authelia, Authentik, Keycloak, Pocket ID, Zitadel, Google, Microsoft Entra and so on. It's optional and set by the user. Local login stays the default.

### Modes

| `[auth] mode` | People sign in with | Local passwords |
|---|---|---|
| `local` (default) | FerroSpot accounts (sessions above) | Used |
| `oidc` | The OIDC provider only | Disabled for login. Only the break-glass path below remains |
| `both` | Either one; the login page shows both | Used |

API keys (machines) and hub links work the same way in every mode. OIDC is for people in a browser. In every mode `[auth] anonymous_view` (decision 53) decides whether people may look at the dashboard without signing in; the anonymous viewer is not a role and never maps to one.

### How it works

- **Flow:** Authorization Code with PKCE (S256) and a `state` and `nonce`, as a confidential client (client ID plus secret) or a public client with PKCE only, whichever the provider supports. Implicit and hybrid flows aren't supported.
- **Discovery:** the user enters the **issuer URL**, client ID and secret. Everything else comes from `/.well-known/openid-configuration`. The ID token is checked against the provider's JWKS (signature, `iss`, `aud`, `exp`, `nonce`), and keys rotate automatically.
- **After login** FerroSpot creates its own session, as in local mode (`HttpOnly`, `SameSite`, CSRF token). It doesn't keep the provider's tokens beyond the login, so it adds no refresh-token handling or token storage. Each request is checked against FerroSpot's session, never against the provider.
- **Redirect URI:** `https://<hotspot>/auth/oidc/callback`. The browser follows the redirect, so the provider doesn't need to reach the hotspot, which works on a LAN. Many providers only accept `https` redirect URIs other than `localhost`, so in practice OIDC needs HTTPS (#100). The settings page warns when the UI is served over plain HTTP.
- **Logout:** ends the FerroSpot session. If the provider supports it, FerroSpot also offers RP-initiated logout (`end_session_endpoint`).

### Who gets in, with which role

- **Allowed users:** a list of allowed `email` / `preferred_username` / `sub` values, and/or required groups (`groups` claim, name configurable). With no rule set, nobody gets in: anyone with an account at the provider is not enough, which matters for Google and Microsoft.
- **Roles:** a provider group maps to one of decision 33's presets (Viewer, Monitor, Operator, Editor, Admin), e.g. `ferrospot-admins → Admin`, `ferrospot-viewers → Viewer`. Without a mapping a user gets Viewer. The role is read again at every login, so removing someone from a group at the provider takes effect at their next login. Sessions are short (12 h idle) so this happens soon.
- The audit log records OIDC logins with the provider's `sub` and the name shown.

### Never locked out: break-glass

A hotspot often runs without internet (field day, a power cut, the provider down) or with a wrong OIDC setting. So that it can't lock its owner out:

- In `oidc` mode, local login is off, but the **setup code** path still works. FerroSpot prints a one-time **recovery code** to the container log, valid 30 minutes, when it's asked for on the login page ("Can't sign in?"). That code signs in one local admin. Whoever can read the container logs owns the box anyway, so this is the same trust as the first-run setup code.
- Saving a new OIDC configuration first makes a **test login** in a new tab. The mode switch to `oidc` is only allowed after that test login has succeeded with an Admin-mapped user. A wrong issuer, secret or group mapping can't lock you out.

### Configuration

- Set in **Settings → Security → Sign-in**: issuer URL, client ID, client secret (write-only, like every secret), scopes (default `openid profile email groups`), claim names, allowed users and groups, group to role mapping, and the mode. Test login, then save.
- Also available in `ferrospot.toml` under `[auth.oidc]`, for people who manage their config as a file.
- The client secret is stored like other secrets: never returned by the API, never logged, encrypted or excluded in backups (#12).

### Hubs (decision 32)

A hub supports the same OIDC sign-in. That's where most fleet owners will want it: one provider, one login, many radios. Nodes don't need OIDC for the hub to work, because the hub uses its hub link. A node can still have its own OIDC sign-in for local access.

### Constraints

- **Size (NFR-1):** use a small OIDC/JWT implementation over the TLS and HTTP stack FerroSpot already has. Measure the binary growth on armv7 against the budget before choosing a crate; full OAuth frameworks are probably too large.
- **No vendor proxy:** FerroSpot talks only to the provider the user configured. There's no FerroSpot-run broker or cloud login.
- **Clock:** token checks need the right time. The login page says so if the hotspot's clock is off (no NTP yet after boot), instead of failing with an unclear error.

## Out of scope

- **MQTT broker access.** API keys don't grant broker access; Mosquitto has its own accounts and ACLs (#173's docs).
- Per-user permissions inside one node beyond the presets in v0.1.

## Delivery

| Slice | What | Where |
|---|---|---|
| v0.1 | Admin account, setup code, sessions, CSRF, Argon2id, rate limiting, logout; everything requires login except `/health` | #10 |
| Phase 2 | API keys with presets and custom scopes, per-setting config checks, audit log, Security page, gitleaks rule | follow-up issue |
| v0.1 | Anonymous read-only dashboard, on by default, with Settings → Security to turn it off; one deny-by-default route policy table (decision 53) | #228 |
| Phase 2 | OIDC sign-in (`local`, `oidc`, `both`), group to role mapping, recovery code, test login before switching (decision 35); needs HTTPS (#100) | follow-up issue |
| Phase 4 | Hub links, pairing, hub scopes, acting-user audit | #44 and the hub issues |
