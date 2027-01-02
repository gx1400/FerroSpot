# Security model

What FerroSpot protects, from whom, and the security requirements (SR-1 to
SR-20) that issues, PRs and reviews cite. `SECURITY.md` has the user-facing
rules and how to report a vulnerability; [authentication](auth.md) and
[reverse proxies](reverse-proxy.md) have the details of logins and proxies.
NFR-15 points here.

The model was written from a read of `main` on 2026-12-21 (first audit,
decisions 100 to 102). It is kept up to date by the security owner (fs-analyst,
for the maintainer) and checked on every PR.

## What is protected

| Asset | Where it lives | Why it matters |
|---|---|---|
| What the station transmits: frequency, IDs, modes, CW ID, links | `/config/ferrospot.toml`, MMDVM-Host's remote commands on MQTT, the link control API | Licence obligations: a wrong value goes on the air under the owner's callsign |
| The admin account and its sessions | `/data/secrets/accounts.json` (Argon2id), sessions in memory | Full control of everything above |
| Network secrets: DMR master passwords, the BrandMeister API key (a token for the whole SelfCare account, decision 116), external MQTT credentials, later ACME tokens (#100) | `/config/ferrospot.toml` (0600), rendered INI files in memory | Reuse against the networks |
| API keys (#183; the store is built, nothing accepts a key yet) | `/data/secrets/api-keys.json` holds each key's HMAC-SHA256, never the key; the pepper is `/data/secrets/api-keys.pepper`. Both 0600 | Whatever the key's scopes allow, up to full control. Someone who reads both files still can't use a key: the secret is 256 random bits |
| TLS private keys | the user's key file, or `/data/tls/self-signed/key.pem` | Impersonating the hotspot |
| The MQTT bus | embedded Mosquitto, loopback by default | It is a control plane (`<service>/command`, `display-in`) and carries the services' logs |
| Personal data | callsign, DMR ID and position in the config; the GPS fix; callers' callsigns, IDs and names in the feed and the RadioID index | The owner's exact position is the sensitive part; callers' data is already on the air |
| The `ferrospot` process staying up | one process for the API, the feed and the CW ID timer (decision 92) | A crash loop takes away the dashboard and the 10-minute CW ID timer. A crash during the timer's hold-off (#485) leaves DMR, YSF and D-Star disabled in MMDVM-Host until `ferrospot` is back: its start lets them in again |
| The image the hotspot runs | `ghcr.io/gx1400/ferrospot:main` with auto-update (decision 94) | Everything above |

## Who might attack, and from where

| Actor | Starts with | Wants |
|---|---|---|
| A1 LAN visitor: guest Wi-Fi, another device, a browser tab on the LAN | reach to the HTTP or HTTPS port; the anonymous view (on by default) | to sign in, change settings, read the config, or just break it |
| A2 A web page in the owner's browser: cross-site requests, DNS rebinding | the owner's browser and session | to ride the session |
| A3 A compromised or misused screen or API key (FerroScreen, #183, #244) | a screen key with the Screen preset: reads with logs, link and mode control, service restarts (a paired screen is an operator's seat, FerroScreen #4); or any other key | more than its scope: settings, secrets, accounts, keys; to keep the hotspot off its links or its services restarting; to crash the server |
| A4 A remote station or network peer | text that reaches the feed and the UI: callsigns, talker alias, reflector replies | to crash a parser or inject markup |
| A5 A malicious or broken download (host files, RadioID, BrandMeister, the update check) or a backup to import (#493 to #501) | the file's contents | to crash the server, write outside its folder, point gateways elsewhere |
| A6 Another local user or container on the host (host networking) | loopback | to read the bus or pass as "local" |
| A7 A malicious contributor, a compromised dependency, registry or CI | a PR, a crate, a tag | code on every auto-updating hotspot |

Not modelled: someone with a shell as the host user, or with the SD card in
hand. They own the hotspot; the controls for that are [host preparation](host-prep.md)
and physical care.

## Entry points

| Entry point | Main threats | Controls | Open |
|---|---|---|---|
| HTTP API and web UI | password guessing (A1); cross-site requests and rebinding (A2); reading config and logs; holding streams | deny-by-default route table (decision 53); session and CSRF token for every change (decisions 33, 37); `Origin`, `Sec-Fetch-Site` and `Host` checks (decision 17); no listening beyond loopback before an admin exists (decision 41); sign-in limits (decision 37); stream limits for clients without a session (decision 146) | plain HTTP shows the password and cookie on the wire (`SECURITY.md`); no audit log before #183 |
| HTTPS listener (decision 24) | as above; key theft | handshake cap and timeout; the key is never logged, returned or exported | ACME and DNS tokens (#100) are reviewed when they land |
| Behind a reverse proxy | forged forwarded headers; a proxy on the same host makes everyone "loopback" | forwarded headers count only from `trusted_proxies`, failing closed (decision 68); the host's addresses go to a loopback request only when it carries no `Forwarded`, `X-Forwarded-For` or `Via` header and isn't for `public_url`'s host (decision 145) | #525; a same-host proxy that sends no forwarded header at all still looks like the kiosk, so [reverse-proxy.md](reverse-proxy.md#security-notes) says to send one |
| MQTT (embedded broker) | publishing commands; reading logs and traffic | loopback by default; only the internal account publishes; the display account is held to its topics (decisions 6, 11, 28) | beyond loopback a login is required unless anonymous read is turned back on (SR-9, #594); with an external broker the ACL is the user's (#173) |
| Serial and Nextion screen | a screen sending commands | screen bytes travel only on the display account's topics; no touch command acts today | #222 must treat a touch command as an unauthenticated input |
| Text from the air and from networks (A4) | a parser panic stops the server (`panic = "abort"`, decision 20); markup in the UI | the web UI never sets HTML from data; log lines are masked and stripped of control characters | #566; SR-10 (decision 102) |
| BrandMeister's keyed API (decision 116) | a leaked or misused key reaching the whole SelfCare account; the key sent elsewhere | `api_key` is `writeOnly` (SR-7), visible ASCII only (checked with DMR on or off); the `Authorization` header is marked sensitive, so no log line at any level holds it; sent only to `dmr.brandmeister_api` over HTTPS (or loopback), checked in `fetch::call` before connecting, never on a redirect, kept by a placeholder only while that URL is unchanged; only the allowlisted `bm_api::Action` calls, for this device's own ID, can be built (`removeContext` and `devicepassword` can't); the key check runs at most once a minute, so saves can't be used to try keys quickly | the key's account-wide reach is BrandMeister's; the allowlist limits what this hotspot does with it |
| Downloads (A5) | a tampered, huge or endless file | HTTPS by default, size and time limits, few redirects; INI values refuse control characters (NFR-4); the update check only reports. The downloader has a public-only address policy for sources an operator sets (#741): it resolves the host itself, refuses loopback, private, link-local, cloud metadata, carrier NAT and reserved addresses (also as the IPv4 address inside a mapped, NAT64 or 6to4 IPv6 one), connects only to an address that passed, and checks each redirect the same way (`ferrospot_config::outbound`, `dmrid/fetch.rs`). A source the operator sets for the DMR IDs or the talkgroup names has `allow_local` next to its `url` (decision 121): `false` is public-only, `true` adds private and carrier NAT addresses only (never loopback, link-local, metadata or reserved ones), and an address written in the URL is refused at validation by the same classifier. A config from before the key has none and keeps any address (NFR-12), named in the log at each start and apply; a new config has `false`. The reflector lists' source (`[hostfiles.reflectors]`, decision 122) has the same key and the same validation with no "not set": left out is `false`, so a source of the operator's own is never open to every address. Its download (`reflectors.rs`, decision 123; built, not started yet, #11) goes through the same downloader with that policy, takes at most 16 MiB and two minutes, and replaces the copy in use only after the format check (`format`, licence, at least one reflector, at most 20,000 entries so that rendering stays within a measured amount of memory (decisions 124 and 138), no list more than 25 % shorter than the last copy from the same source); a refused download leaves the last good copy and records a reason that never quotes the file. A 304 counts only when validators were sent, and the time of a request is written to the status file before the request is sent, with the server's `Retry-After`. It runs by itself (`reflectors/schedule.rs`, decision 133) every 6 hours while `enabled` (the default), and with those two it never asks the same URL more often than hourly, retries and restarts included. The gateway files are rendered from it before anything is replaced (`reflectors/render.rs`, decision 124): only the members the renderers use are read; an address must parse as a public IP address, or with `allow_local = true` one on the operator's own network, so no name, loopback, link-local, metadata or reserved address and no text with a line break reaches a gateway, and without the opt-in no downloaded list points a gateway into the operator's network (decision 138); the credit and licence texts must be one line without control characters; the JSON files are written by a serialiser and `M17Hosts.txt` from checked parts only; a file that can't be rendered is refused whole. `http://` for such a source is allowed and named in the log | renderers and parsers are covered by SR-10 and SR-12 |
| Link tests (#786, `links/m17_probe.rs`) | a signed-in caller (A1 with a password, A3 with link control) using the test to reach machines only the hotspot can, to flood a host, or to knock the running link off by connecting the same callsign again | `POST /api/v1/links/m17/test` sends one M17 `CONN` (then `DISC`) with the station's callsign, from a UDP socket of its own, after the Host files input checks. The address is resolved once and only an address that passed is sent to, never the name again. Each address is held to #741's classifier through the probe's `Reach`, which has no "any": public only, or with `[links] allow_local = true` (decision 134, default off) private and carrier NAT addresses too. Loopback, link-local, metadata and reserved addresses are refused either way, and so is any address of this machine's own, found by trying to bind to it. The reflector m17-gateway is linked to is never sent to (`linked`), by name, port and every address it resolves to; while that link's address can't be known (M17Hosts.txt unreadable, a linked name in neither list, or a `link` message naming no reflector), nothing is sent anywhere (`link_unknown`). One test per 5 s per account (the owner, before an account exists), at most 5 s each. Every test is logged as `ferrospot::audit` with the account, address, port, module and result | the test's `CONN` reaches a public reflector under the owner's callsign: the rig test plan on the PR, and Derek's go before merge |
| Backup imports (#493 to #501, in progress) | zip bombs, path tricks, secrets in the report | the upload is checked from the zip's directory before anything is inflated: size, entry count, per-file and total size, expansion ratio, names, links, encryption, nested archives; each file is then inflated in memory, never past its listed size, and checked against its listed size and checksum; nothing is written to disk; exactly one adapter must recognise the backup from the file names inside it (`import/archive.rs`, `import/adapter.rs`, #497) | the preview and the confirmation: SR-13 is an acceptance line of #498 and #501 |
| Container and s6 | escape, more rights than needed | non-root, read-only root, all capabilities dropped, `no-new-privileges`, tmpfs for rendered secrets; the optional SX1255 HAT bind (#751) mounts the host's `/proc/device-tree` read-only at `/run/device-tree`, which shows the whole device tree (the Pi's serial number, model, kernel command line in `chosen/bootargs`), all world-readable on the host; FerroSpot reads only the five `hat/` files, and the parent is bound because a board without an EEPROM has no `hat/` and a missing bind source stops the container | `GroupAdd=keep-groups` passes all the host user's groups: use the dedicated account from host preparation |
| Image and updates (A7) | a bad image on every hotspot | pinned bases and actions, cargo-deny, npm audit, gitleaks, an image scan, provenance attestation, review and CI before merge; every published digest is signed with the project key and by the workflow's identity, and a hotspot with the signing policy installed refuses an image without the key's signature (decision 126, [the image signing key](#the-image-signing-key)) | the policy is an install-time step, so a hotspot without it verifies nothing; a signature says who built the image, not that it is good; every hotspot still follows `:main` until the release channel exists (#568); `main protection` requires no approvals and has no path rule, so a write account whose token has the *workflows* permission (today `gx1400-hermes`) could merge a workflow change that reads the signing key, and only the agents' run policy and the merge runner's held-path list stop it ([what the key is worth](#the-image-signing-key)) |

## Security requirements

Cite these IDs in issues, PR descriptions and reviews. "Gap" names the issue
that closes it.

| ID | Requirement | Basis | State |
|---|---|---|---|
| SR-1 | Every API route has a row saying who may call it; a route without a row needs a session. | FR-13, decision 53 | Met |
| SR-2 | What an anonymous viewer receives is an allowlist: a new field is for signed-in users until it is listed. The host's IP addresses (`addresses`, #972) aren't listed: besides signed-in users only the hotspot's own kiosk gets them (a loopback request with no forwarded header, not for `public_url`'s host), decided on the server per request (decision 145). | decisions 53, 67, 98, 145 | Gap: #567 |
| SR-3 | Every change needs a session and its CSRF token; cross-site browser requests are refused; the UI can't be framed. | decisions 17, 33, 37 | Met |
| SR-4 | Requests for a host name the hotspot doesn't know are refused. | decision 17, #22 | Met |
| SR-5 | Sign-in limits hold whatever the timing of requests, and password hashing can't be queued without bound. The per-account lockout stays for v0.1 (decision 101). | decision 37, NFR-1 | Met (#564): attempts are counted before the hash; one hash at a time, at most 32 hashing or waiting, held until the hash ends |
| SR-6 | Session IDs are 256 random bits, kept only as a hash; the cookie is `HttpOnly`, `SameSite=Strict` and `Secure` over HTTPS; sessions expire when idle and absolutely. | decision 37 | Met. Changing the password ends the account's sessions (#701, decision 118). "Sign out everywhere" by itself comes with #183 and #204 |
| SR-7 | Stored secrets are write-only in the API, never in logs or exports, 0600 at rest, and rendered files stay in memory. | NFR-4, decisions 16, 36, 64, 82 | Met |
| SR-8 | Forwarded headers count only from configured proxies, and "local" never means "came through a proxy". | decision 68 | Partly: #525 |
| SR-9 | The MQTT bus is loopback-only by default, only the internal account publishes commands, and reading it from the network without a login is an explicit, visible choice. | NFR-9, decisions 6, 11, 108 | Partly: beyond loopback a login is required unless `FSP_MQTT_ALLOW_ANONYMOUS=true` is set (#594), which logs a warning; the System health warning for it is #579 |
| SR-10 | Text from outside (requests, MQTT payloads, downloads, gpsd, imports) can't stop the server: no slicing or indexing without a bounds check, and every parser of such text has an arbitrary-input test. | decisions 20, 102, NFR-13 | Gap: #566. Partly met: the backup zip reader and unpacker have an arbitrary-input test (`tests/import_archive.rs`, #497); the other parsers haven't been checked against this line yet |
| SR-11 | What a client without a session can hold is bounded: body sizes, streams, waiting requests, connections. | NFR-1, decision 22 | Bodies met. Streams met (#565, decision 146). Connections and slow requests not checked yet |
| SR-12 | Downloads use HTTPS by default with size, time and redirect limits; nothing in a downloaded file becomes a command, a path or markup. | FR-10, NFR-3, NFR-4 | Met for the fetcher, with the address policy of decision 121 for the DMR ID and talkgroup sources (a config from before it keeps any address until `allow_local` is set) and of decision 122 for the reflector source, whose download has the limits and the format check of decision 123, renders the gateway files under the limits of decisions 124 and 138 and runs on the schedule of decision 133 (at most hourly per URL); the other renderers to be checked |
| SR-13 | An imported backup is unpacked in memory with limits on size, entry count and expansion ratio, writes no path taken from the archive, treats every password in it as a secret (masked in the report and the preview), and applies nothing before a signed-in user confirms. | FR-12a | Partly built: the limits, the refused entries and unpacking in memory with no file written (`import/archive.rs`, `import/adapter.rs`, `tests/import_archive.rs`, #497). Not built: masking and confirming (#498, #501) |
| SR-14 | The container runs as non-root with a read-only root, no capabilities and only the devices it needs. | NFR-2, decision 1 | Met |
| SR-15 | Dependencies and build inputs are pinned and scanned, and the image a hotspot runs is verified and promoted on purpose. | NFR-6, decisions 47, 94 | Pinning, scanning and signing met (verifying is the host's install-time step, host prep *Signed images*); promoting: #568 |
| SR-16 | Anything that changes what transmits needs a session (later a ⚠ scope), is validated on the server and is recorded; station ID doesn't depend on the web UI being open. | FR-19, FR-20, decisions 40, 92, 97 | Mostly met: no audit log before #183; a crash loop stops the CW ID timer (see SR-10) |
| SR-17 | Viewers get the owner's position only as precisely as `[gps] location_precision` allows (default the 6-character locator), and showing it exactly is the owner's explicit choice; signed-in users get all of it. Metrics and logs carry no callers' callsigns or IDs beyond what the dashboard shows. | decisions 61, 67 | Met |
| SR-18 | One-time codes (the setup code, later recovery and screen pairing) never reach a log or stream that someone with fewer rights can read. | decision 37 | Met for the setup code. Acceptance line of #204 and #244 |
| SR-19 | A screen key does what the Screen preset lists and nothing else: it never creates accounts or keys, never reads or changes a secret, never changes a setting (RF settings included), never downloads or restores a backup, never flashes firmware and never holds a ⚠ scope. It is issued when an admin approves a pairing, it always expires (a renewal can't change its scopes or source limit), it can be revoked at once, and what it does is audited under the screen's name. A key paired from the same box (the pairing request came from loopback) only works from loopback source addresses by default; for a remote screen, a source address limit is offered when the admin approves it. | decision 33, FerroScreen #4 | Open: #244 (needs #183) |
| SR-20 | A capture from real hardware is committed only after `ferrospot-sim scrub`, and the guard test enforces it: every callsign in a committed capture is a pseudonym, public reference data or on the consent list next to the fixtures, every station DMR ID is in `99999xx`, and every address is a documentation one. The scrub's mapping and the raw capture are never committed, attached or pasted. | FR-17, #147, #721 | Met for MQTT captures ([methodology](methodology.md#scrubbing-a-capture)); serial captures and audio come from consenting operators only until #25 designs a scrub for them |

## The image signing key

`image.yml` signs every digest it publishes (each platform image and the
index) twice, after the scan and before any tag moves (decision 126):

- **With the project key,** a cosign key pair (ECDSA P-256). The private
  half and its password are the secrets `COSIGN_PRIVATE_KEY` and
  `COSIGN_PASSWORD` of the Actions environment `image-signing`, created by
  the maintainer. Only the publish job names that environment, and the
  environment's deployment rule (below) refuses any ref but `main` and `v*`
  tags, so a workflow on any other branch gets no value for them.
  The public half is `deploy/signing/cosign.pub`, and
  `deploy/signing/policy.json` carries the same key for Podman on the
  hotspot ([host prep, *Signed images*](host-prep.md#signed-images)).
  `scripts/test-image-scripts.sh` fails if the two differ.
- **Keyless,** with the workflow run's own identity, recorded in sigstore's
  public log. Podman's policy can't match that identity (it is a URI, and
  `policy.json` accepts an email only), so the hotspot checks the key; the
  keyless signature is the record of which workflow, at which ref, built a
  digest, and the publish job checks it with `cosign verify`.

The publish job then pulls every digest with Podman under the shipped policy
files and tags only if all of them are accepted. Anyone can check the
published tag by hand with
`cosign verify --key deploy/signing/cosign.pub ghcr.io/gx1400/ferrospot:main`
([host prep](host-prep.md#signed-images)). The build provenance attestation
is kept in GitHub's attestation store, not in the registry, and is checked
with
`gh attestation verify oci://ghcr.io/gx1400/ferrospot:<tag> -R gx1400/FerroSpot`:
in the registry it would be a sigstore bundle on the index, and cosign 2.6
then checks only bundles and no longer sees the signatures (decision 141).
`scripts/test-image-signing.sh` (job *Image signing test*) runs the same
scripts on every pull request that touches them, against a local registry
with a throwaway key, and shows an unsigned image and one signed with
another key refused. cosign stays on 2.x: Podman can't read the bundle
format cosign 3 writes.

**What the key is worth.** Whoever holds the private key and its password,
and can push to the package, can publish an image that hotspots with the
policy accept. A workflow change that reads the secret is the way to it.
Three settings narrow it, and the workflow files can't enforce any of them;
one path stays open, held by agent policy rather than by GitHub:

- **`main` takes changes only through a merged PR** (the ruleset *main
  protection*). That ruleset requires no approvals and has no rule on file
  paths, so GitHub accepts the merge of a PR that changes
  `.github/workflows/` from any account with write access whose token has
  the *workflows* permission, once `CI OK` is green. On `main`, the changed
  workflow then gets the environment's secrets. Today that is the
  maintainer and `gx1400-hermes`, the account the agents author PRs with.
  What keeps `gx1400-hermes` from merging such a PR is the agents' run
  policy (card runs refuse merges) and the merge runner's held-path list
  (it skips PRs that touch `.github/workflows/`), not a repository setting.
  The merge runner's own token has no *workflows* permission, so GitHub
  refuses its merge of such a PR. Optional, for the maintainer: give
  `gx1400-hermes` a token without the *workflows* permission. GitHub would
  then refuse that account's pushes and merges that change workflow files,
  and the cost is that agents can no longer author or update workflow PRs
  (the maintainer pushes those changes).
- **The environment `image-signing` deploys only from `main` and from tags
  matching `v*`** (*Deployment branches and tags*), and the two secrets live
  there, not among the repository's secrets, which every branch can read.
- **Only the maintainer can create, move or delete a `v*` tag** (a tag
  ruleset on `refs/tags/v*` with *Restrict creations, updates and
  deletions*, bypass: repository admin). Without it, anyone who can push
  could tag any commit and run the publish job with the secrets.

A required reviewer on the environment would stop every `main` build until
someone approves it, and hotspots follow `:main`, so it isn't used.
Signatures made with the key are also written to the public log, so a
signature nobody expected can be found there.

**Setting it up** (maintainer only, once, before the first signed build):

1. *Settings → Environments → New environment* `image-signing`.
   *Deployment branches and tags*: *Selected branches and tags*, add the
   branch rule `main` and the tag rule `v*`. No required reviewers.
2. Make the pair on your own machine with `cosign generate-key-pair`
   (it writes `cosign.key` and `cosign.pub`). Not
   `cosign generate-key-pair github://…`: that writes repository secrets
   only, and the private half never exists anywhere else, so it can't be
   moved into the environment. In the environment, add the secrets
   `COSIGN_PRIVATE_KEY` (the whole `cosign.key` file) and `COSIGN_PASSWORD`,
   then delete `cosign.key` or keep it offline. The new `cosign.pub` goes
   into the repo as in step 2 of *Changing the key* below.
3. Delete any repository secrets `COSIGN_PRIVATE_KEY`, `COSIGN_PASSWORD`
   and `COSIGN_PUBLIC_KEY` (*Settings → Secrets and variables → Actions*),
   so no branch can read them any more.
4. *Settings → Rules → Rulesets → New tag ruleset*: target `refs/tags/v*`
   (pattern `v*`), *Restrict creations*, *Restrict updates*, *Restrict
   deletions*, bypass list: *Repository admin*. Enforcement: active.
5. Check: `gh api repos/gx1400/FerroSpot/environments/image-signing` shows
   `deployment_branch_policy` with `custom_branch_policies: true`, and
   `gh api repos/gx1400/FerroSpot/environments/image-signing/deployment-branch-policies`
   lists `main` (branch) and `v*` (tag).

If the environment doesn't exist when the publish job first runs, GitHub
creates it with no rules, so step 1 comes before the merge that adds
signing.

**Changing the key** (planned, or because it may have leaked; maintainer
only):

1. Make a new pair (`cosign generate-key-pair`) and replace the two secrets.
2. In one PR, replace `deploy/signing/cosign.pub` and the `keyData` in
   `policy.json` (`base64 -w0 deploy/signing/cosign.pub`), and add an
   [upgrade note](upgrade-notes.md): every hotspot with the policy must
   download the new `policy.json` by hand. Until it does, it refuses the
   newer images and stays on the one it has, so a rotation fails closed.
   This is the one manual step the design accepts (NFR-12): a hotspot that
   followed a key change by itself would trust whoever changed it.
3. After a leak, also check the log for signatures since the suspected date
   and name the images hotspots should not run.

## How findings are tracked

Decision 100. Hardening, crash and denial-of-service findings go in a public
issue, written without step-by-step exploit detail, with the SR it breaks. A
finding that gives access without signing in, discloses a stored secret or
changes what the station transmits gets no public issue: it goes to the
maintainer, who opens a private advisory (see `SECURITY.md`), and the public
issue follows the fix.

## What a review checks

A "no" or "not sure" on a PR that touches the area is a requested change
citing the SR.

1. A new route has a row in the route table, and `Viewer` or `Public` is justified in the PR. (SR-1)
2. A new field in a status, stream, links, about or GPS answer is meant for anonymous viewers, or is kept from them. (SR-2)
3. A new handler that changes something sits behind the session and CSRF layer, with tests for the anonymous and the no-token case. (SR-3)
4. A new setting that holds a secret is `writeOnly` in the schema, masked in logs, and absent from exports and diagnostics. (SR-7)
5. New parsing of outside text slices or indexes only after a check, and has an arbitrary-input test. (SR-10)
6. Anything new that a signed-out client can hold or queue is bounded, with a test at the bound. (SR-5, SR-11)
7. A new use of the client address or of "local" goes through the proxy resolver. (SR-8)
8. A new MQTT topic or account says who may publish, and the ACL test covers it. (SR-9)
9. A new download or outbound call uses HTTPS by default, has limits, takes its URL from config and uses no vendor proxy. (SR-12, NFR-3)
10. A new one-time code, token or key never reaches a log, the stream or an error message. (SR-18)
11. A new route or scope that a screen key can use is in the Screen preset on purpose, and the PR says why a person standing at the screen should have it. (SR-19)

PRs that change what transmits keep their own rule: a written rig test plan
and the maintainer's go before merge.

## Audits

- Dependencies: CI runs cargo-deny and npm audit, and the image rebuild picks up
  Debian fixes. The first audit found no advisories in the Rust and npm
  lockfiles (2026-12-21).
- Main is audited at each milestone or after about 50 merged PRs, whichever
  comes first, starting from what the last audit didn't check and from the
  areas added since (next: ACME tokens #100, the BrandMeister key #508, API
  keys #183, backup imports).

FerroScreen gets a model of its own in its repository (FerroScreen #36); its
screen key, pairing, helper proxy and kiosk rules go into its issues and
FerroSpot #244. Since the maintainer's decision on FerroScreen #4
(2026-12-22) a paired screen is an operator's seat: whoever can touch it can
link, unlink, switch modes and restart services, and that is accepted. Host
restart, power-off, system updates and Wi-Fi are not FerroSpot API calls: the
container has no such rights (SR-14), and FerroScreen's helper does them on
its own box. The team decided #617 as option A: FerroSpot has no host API.
Option B would need the maintainer's own go.
