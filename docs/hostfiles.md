# Host files: upstream sources

The lists a hotspot needs (DMR IDs, talkgroups, reflector hosts) and where
FerroSpot gets each of them. Every source is fetched by the hotspot with the
URL in the config and overridable (NFR-3, FR-10). DMR IDs and talkgroups
come directly from their upstream. Reflector lists are the exception:
hotspots never call DVRef, and get the lists from the project's host-file
site instead (see [reflector lists](#reflector-lists-dvref-through-project-hosting)).
This page is the verified source
table of the host-file updater (#11); a row is only marked verified once
someone has fetched the file, read its format and read the publisher's terms.

## Sources

| List | Upstream | Format | Size (Dec 2026) | Cadence | Terms | Verified | Used by |
|---|---|---|---|---|---|---|---|
| DMR IDs → callsign, first name, city, state, country | `RadioID.net`: `https://radioid.net/static/user.csv` (same file at `https://database.radioid.net/static/user.csv`) | CSV, header `RADIO_ID,CALLSIGN,FIRST_NAME,LAST_NAME,CITY,STATE,COUNTRY`, `\r\n` line ends, ASCII; fields may be quoted (`"La Victoria Aragua"`); `LAST_NAME` is always empty; sorted by ID; no compression offered | 17.2 MB, 320,208 IDs | Regenerated daily from 05:00 UTC; `ETag` and `Last-Modified` on every response, 304 to a conditional GET | [API and Data Use Policy](https://radioid.net/api_use_policy) (18 Nov 2026), see below | 2026-12-19, #184 | FerroSpot's caller names (`dmrids.idx`) and MMDVM-Host's `DMRIds.dat` |
| YSF, P25, NXDN, M17, URF, D-Star reflectors; DMR networks | DVRef's registry, through project hosting: `https://hostfiles.nz0p.com/` (built by [dvHostFileGeneration](https://github.com/gx1400/dvHostFileGeneration) from DVRef's API with the project token). Hotspots never call DVRef. Which file the hotspot takes is decision 87: `reflectors.json`, rendered on the hotspot | `reflectors.json` (canonical, `format` 1) and the gateway files `YSFHosts.json`, `P25Hosts.json`, `NXDNHosts.json`, `M17Hosts.txt`; no D-Star file while DVRef's D-Star listings are paused | `reflectors.json` 2.0 MB (256 KB brotli); the four gateway files 723 KB; YSF 1783, P25 538, NXDN 487, M17 182, URF 162, DMR networks 200 | Site rebuilt every 2 h, deployed when a byte changes; clients at most hourly, every 6 h suggested; weak `ETag`, 304 to a conditional GET; `max-age=3600` | CC BY 4.0, credit and "modified" note, no endorsement; DVRef [AUP](https://dvref.com/aup/); the site's rules, see below | Site read 2026-12-20, #431; the hotspot fetch is #11 | Bundled snapshot (`hostfiles-data` branch) today; the hotspot fetch is #11 |
| BrandMeister talkgroup names | `BrandMeister`'s public API: `https://api.brandmeister.network/v2/talkgroup` (`talkgroup.all` in its [API docs](https://api.brandmeister.network/docs)) | JSON object, talkgroup number → name (`{"91":"World-wide",...}`), UTF-8 with `\u` escapes; a few names end in `\r\n`; registered talkgroups only (no name for TG 313136) | 45 KB, 1852 talkgroups | No `ETag`/`Last-Modified`, `cache-control: no-cache`; `x-ratelimit-limit: 60` | No published terms, see below | 2026-12-19, #219 | MMDVM-Display's `groups.txt` (Nextion layout 3); the web's DMR link control and talkgroup picker (decision 109) |
| DMR talkgroups (TGIF) | Not chosen yet | | | | | No (#11) | |
| DMR network presets | Each network's own pages and APIs (BrandMeister's `api.brandmeister.network/v2/master`, ADN's `adn.systems/api/status`, FreeDMR's host list, ...), read by fs-analyst and listed per entry under `sources`; nothing from QSO One or another app. AmComm's shared password is from Pi-Star's `DMR_Hosts.txt` only | `crates/ferrospot-config/data/dmr-networks.toml` in the repo, checked when loaded (`dmr_presets.rs`) | 8 networks, 143 servers | By hand, re-checked when a network changes its servers; each entry carries its `checked` date | The networks' public facts; Pi-Star's file states no terms (#11) | 2026-12-22, #636 | The DMR network picker (#636 part 2) |
| FCS rooms (number → name) | `FCSRooms.txt` in the pinned YSFClients submodule (`upstream/YSFClients/YSFGateway/`), maintained there from xreflector.net's `FCS_Hosts.txt`; built into the image, not downloaded | Text, `#` comments, then `FCS<5 digits>;<name>;<description>;;;` per line | 3,001 rooms, 99 KB | With each YSFClients bump | GPL-2.0-or-later, as YSFClients (`LICENCE` there) | 2026-12-19, #142 | YSFGateway's `[FCS Network] Rooms` (WiRES-X room names) |

## Reflector lists (DVRef through project hosting)

**Who calls DVRef.** Only project infrastructure: dvHostFileGeneration's
CI, with the project's token, or a self-hoster's own generator. Hotspots
never do, and neither does FerroSpot's CI: the image takes its snapshot from
dvHostFileGeneration's `hostfiles-data` branch on GitHub. The maintainer set
this on #431 (2026-12-20): "DVRef terms say that we need to [provide]
hosting for the project, can't have individual clients all phone to dvref."
It replaces the per-hotspot anonymous fetch of decision 12. The method the
hotspot uses is decision 87 ([research](research/hostfiles-method.md)).

**DVRef's terms on file.**

- AUP, <https://dvref.com/aup/>, as quoted on #431 by Hermes (2026-12-20):
  "You may copy, modify, publish, redistribute, archive, mirror, and build
  upon the data", with credit; it asks for caching rather than repeated
  downloads.
- **Open:** the exact AUP or API-guide
  (<https://dvref.com/docs/api-guide/>) sentence that limits client fan-out,
  with its section and date. DVRef's pages refuse automated fetches (`403`
  on 2026-12-20), so this has to be copied in by someone with a browser.

**The site's rules** (<https://hostfiles.nz0p.com/>, read 2026-12-20):
"Fetch each file at most once per hour" (every 6 hours or daily is fine),
send conditional requests and a `User-Agent` naming the software and
version, "Keep your last good copy and carry on with it if a download
fails"; "There is no uptime guarantee"; clients that ignore the rules "may
be rate-limited or blocked". The URL is in the config, so a self-hosted
generator can replace it.

**Attribution.** The Host files page and every rendered file say "Reflector
data provided by DVRef, https://dvref.com/ (CC BY 4.0), modified", with no
DVRef name or logo as branding and no implied endorsement. The generator
already writes the credit, licence and "modified" note into each file: a
comment block in `M17Hosts.txt`, `_attribution`, `_license` and `_modified`
fields in the JSON files (and `ATTRIBUTION.txt` on the site).

**What the web's reflector pickers read (#603).** The D-Star and M17
pickers get their lists from the hotspot, never from DVRef or the site:
`GET /api/v1/hostfiles/dstar-reflectors` and `/m17-reflectors`
([architecture](architecture.md)). Both are read from the snapshot already
on the hotspot (`reflectors.json`: `lists.urf` and `lists.m17`; for M17, the
names are those in `M17Hosts.txt`), and add a reflector's listed name,
country, description and modules to its name. DVRef's M17 descriptions are
HTML (`<p>More info on <a …>`); the server sends them as plain text, with
the tags dropped, and the web shows them as text. No user counts, online
state or last-heard time are sent: the snapshot has none that mean it
(`last_verified_at` is DVRef's own check date).

## FCS rooms (YSFGateway)

**What for.** YSFGateway adds every room in its FCS rooms file to the list a
WiRES-X radio browses (as numbered entries from 00010 up, with the room's
name and description), so an operator can pick an FCS room by name. Without
the file the list has no FCS rooms; YSFGateway says nothing about a missing
file.

**Source.** The `FCSRooms.txt` that ships with YSFGateway in YSFClients,
at the same pinned commit as the gateway binary, so its format always
matches the reader (decision 55). `container/build-g4klx.sh` installs it as
`/usr/local/share/ysfgateway/FCSRooms.txt`, and fails the image build when
the file is missing or lists fewer than 100 rooms; the image smoke test
checks it is there. The renderer writes that path as `[FCS Network] Rooms`.
Nothing is downloaded: the list comes from upstream with the code, no
FerroSpot server in between (NFR-3), and changes when YSFClients is bumped.
Fetching it from its own source on the hotspot, with the URL in config, is
for the host-file updater (#11) if the list ever needs to change faster than
YSFClients.


**Fetch.** `GET https://radioid.net/static/user.csv` with
`User-Agent: FerroSpot/<version> (+https://github.com/gx1400/FerroSpot; <station callsign>)`,
`Accept-Encoding: identity` and, when the copy on disk came from the same
URL, `If-None-Match` with its saved `ETag` and `If-Modified-Since` with its
`Last-Modified`. Daily at 06:00 UTC plus a delay of up to 15 minutes fixed
per process, as RadioID's
[integration guide](https://radioid.net/data-access-guide) asks; a hotspot
with no copy yet fetches 10 to 60 s after it starts. Failures back off from
10 minutes, doubling up to 6 hours, with `Retry-After` honoured on 429 and
503 (up to a day). At most three redirects, each to an `http(s)` URL.

**Checks before a copy is used.** The first line must name `RADIO_ID` and
`CALLSIGN` (anything else, such as RadioID's "Checking your browser" page,
is refused); at most a tenth of the lines may lack a valid ID (1 to
16,777,215) or callsign (letters, digits, `/`, `-`, at most 12 characters);
no line over 4096 bytes, at most 4 million IDs and 256 MiB; and a new list
from the same URL may have at most 10 % fewer IDs than the last one. A copy
that fails a check is dropped and the last good one stays. Both files are
built next to their destination and renamed into place.

**Terms (summary of the 18 Nov 2026 policy, read 2026-12-19).** Anonymous
downloads still work; a free personal key is "recommended" and
"authentication enforcement will be introduced separately at a future
date". Personal use on your own radios and devices is permitted; RadioID
asks free community software to register as a *Community* integration.
Mirroring, republishing, redistributing or bundling the data, competing
directories and commercial use need written permission. Automated clients
must send an identifying `User-Agent` with a contact URL, keep only what
they need and refresh it from the daily file, and public integrations
credit "Callsign data from RadioID.net" with a link. What FerroSpot does
about it:

- Each hotspot downloads its own copy for its own use; FerroSpot publishes,
  mirrors and bundles nothing. The image ships no DMR ID data, so a new
  hotspot has numeric IDs until its first download (unlike the DVRef
  reflector snapshot, decision 12).
- It keeps only what it shows: callsign, first name, city, state and
  country (`LAST_NAME` is empty upstream anyway), and replaces its copy
  daily.
- The detail sheet of a named caller says "Callsign data from RadioID.net"
  with a link, and `DMRIds.dat` starts with a comment naming the source.
- Open: registering FerroSpot as a Community integration with RadioID is
  for the maintainer (decision 42); a setting for a user's own personal
  key comes when RadioID enforces keys, or earlier with #11.

**What is stored** (`/data/hostfiles`, measured with the 2026-12-19 file):

| File | Size | Contents |
|---|---|---|
| `dmrids.idx` | 14.5 MB | FerroSpot's index: records (callsign, name, city, region), sorted IDs, record offsets, callsign keys, the state/country table (layout in `crates/ferrospot/src/dmrid/index.rs`) |
| `DMRIds.dat` | 6.9 MB | MMDVM-Host's ID file: `# <source>` then `ID<TAB>CALLSIGN<TAB>first name` per line |
| `dmrids.json` | < 1 KB | Source URL, `ETag`, `Last-Modified`, ID count, download and check times |

The CSV itself is never stored: it is parsed while it downloads. A changed
file writes about 21 MB once a day; an unchanged one rewrites only
`dmrids.json`.

## BrandMeister (talkgroup names)

**What for.** Nextion screen layout 3 shows a talkgroup's name next to its
number on the DMR page, read by MMDVM-Display from `groups.txt` (decision 43,
docs/nextion.md). The web shows the same names in the DMR link control
(`GET /api/v1/links`, decision 85) and its talkgroup picker
(`GET /api/v1/hostfiles/dmr-talkgroups`, #603), read from the same file on
the hotspot: the browser never calls `BrandMeister`. So it is fetched while
DMR is on and either `[display]` is a Nextion with `screen_layout = 3` or a
`[[dmr.networks]]` entry is an enabled `BrandMeister` network (decision 109),
and only with `[hostfiles.talkgroups] enabled` (the default). Turned off, a
copy already there is still used, as is a file of your own (JSON, or one
`91 Worldwide` line each).

**Names on calls (#425).** A DMR group call in the status, the stream and
the history carries the talkgroup's name as `to_name`, so every viewer's
Activity can show it without asking for the list. The hotspot reads
`groups.txt` when it starts, when the config is applied and when the file's
time stamp changes (looked at once a minute), and names a call when it
starts. The list is `BrandMeister`'s, so only a slot whose talkgroups reach
`BrandMeister` under their own number is named:

- DMR is on, and at least one enabled network carries the slot's talkgroups
  (`pass_all_tg`, or a `tg_dyn_rewrite` rule on it);
- every network that does is `BrandMeister`;
- no enabled network renumbers the slot's group calls (`tg_rewrite` or
  `type_rewrite` from the slot, `src_rewrite` to it);
- the radio-side talkgroup of a dynamic rule (TG 9 in *Radio and web*) is
  never named: it carries whichever talkgroup was selected last.

Anything else keeps its number alone (a talkgroup on TGIF or DMR+, a slot
two networks share, a talkgroup the list doesn't have, such as TG 313136).
So with `BrandMeister` on one slot and another network on the other, only
the `BrandMeister` slot is named. A `tg_rewrite`, `type_rewrite` or
`src_rewrite` rule on a slot turns naming off for that slot, even one that
maps a talkgroup to itself; a dynamic rule leaves the slot named except
for its radio-side talkgroup. A file of your own is read like a downloaded
one, but names only `BrandMeister` slots: with the download off and a
TGIF-only hotspot, nothing is named.
A call is named only by the message that starts it: calls already listed
are not renamed when the list or the config changes.
The names are held in memory only while a slot qualifies: 24 bytes plus
the name per talkgroup, under 100 KB for the 1,852 names of 2026.

**Fetch.** `GET https://api.brandmeister.network/v2/talkgroup` (the `url`
setting) with the same `User-Agent` as the DMR ID download, `Accept:
application/json`, and `If-None-Match`/`If-Modified-Since` if the server
ever sends validators (it doesn't today, so every download is the whole
45 KB). **Once a week**, at a second of the week drawn at random once per
hotspot and kept in `talkgroups.json`, so hotspots spread evenly over the
week and each keeps its slot across restarts and upgrades; a hotspot with no
copy from this URL fetches 10 to 60 s after it starts (or after the setting
turns on). Failures back off from 10 minutes, doubling up to 6 hours, each
delay ±20 % so hotspots that failed together don't retry together;
`Retry-After` on 429 and 503 wins (up to a day). At most three redirects.

**Checks before a copy is used.** The answer must be a JSON object (at most
4 MiB) of talkgroup numbers (1 to 16,777,215) to names, at most a tenth of
its entries unusable (an error such as `{"message": ...}` is refused), and a
new list from the same URL may have at most half as few names as the last.
Names lose control characters and repeated spaces and are cut at 64
characters. The file is written again in the same JSON shape, sorted by
number, one talkgroup a line, next to `groups.txt` and renamed into place;
MMDVM-Display reads it again when its time stamp changes (no restart).

**Terms (read 2026-12-19).** The endpoint is public and needs no key; the
API docs (`Halligan API` 2.1.0) state no terms of use, licence or request
policy, and the answers carry a rate limit of 60 requests a minute. Pi-Star
fetched the same list from its own mirror; FerroSpot fetches it from
`BrandMeister` directly, as for every source here (no FerroSpot server in
between), keeps only numbers and names, and asks once a week. A hotspot
asks only with DMR on and a layout-3 Nextion or an enabled `BrandMeister`
network (see *What for*); any other never does. RadioID's registration
(decision 42) doesn't cover this source; `BrandMeister` has no registration
for it.

**What is stored** (`/data/hostfiles`):

| File | Size | Contents |
|---|---|---|
| `groups.txt` | about 50 KB | `{"91": "World-wide", ...}`, read by MMDVM-Display |
| `talkgroups.json` | < 1 KB | Source URL, validators, name count, download and check times, the weekly slot |
