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
| YSF, P25, NXDN, M17, URF, D-Star reflectors; DMR networks | DVRef's registry, through project hosting: `https://hostfiles.nz0p.com/` (built by [dvHostFileGeneration](https://github.com/gx1400/dvHostFileGeneration) from DVRef's API with the project token). Hotspots never call DVRef. Which file the hotspot takes is decision 87: `reflectors.json`, rendered on the hotspot | `reflectors.json` (canonical, `format` 1) and the gateway files `YSFHosts.json`, `P25Hosts.json`, `NXDNHosts.json`, `M17Hosts.txt`; no D-Star file while DVRef's D-Star listings are paused | `reflectors.json` 2.0 MB (256 KB brotli); the four gateway files 723 KB; YSF 1783, P25 538, NXDN 487, M17 182, URF 162, DMR networks 200 | Site rebuilt every 2 h, deployed when a byte changes; clients at most hourly, every 6 h suggested; weak `ETag`, 304 to a conditional GET; `max-age=3600` | CC BY 4.0, credit and "modified" note, no endorsement; DVRef [AUP](https://dvref.com/aup/); the site's rules, see below | Site read 2026-12-20, #431 | The hotspot's own download every 6 hours ([below](#the-reflector-lists-source), #741); the bundled snapshot (`hostfiles-data` branch) until the first one |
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

## A source of your own

The DMR ID database and the talkgroup names can come from a mirror instead
of their upstream: set `url` in `[hostfiles.dmr_ids]` or
`[hostfiles.talkgroups]` to an `https://` or `http://` address of a file in
the same format (#741, decision 121). The reflector lists have the same
setting, `[hostfiles.reflectors]`, [below](#the-reflector-lists-source).

```toml
[hostfiles.dmr_ids]
url = "https://mirror.example.org/user.csv"
allow_local = false   # public addresses only

[hostfiles.talkgroups]
url = "http://192.168.1.10/talkgroups.json"
allow_local = true    # a mirror on your own network
```

**Back to the default:** remove the `url` line, or write the default
address from the [table above](#sources). The default source is never held
to anything below.

**Where a source of your own may be** is set by `allow_local`, next to its
`url`:

| `allow_local` | The download goes to | An address written in the URL |
|---|---|---|
| `false` | Public addresses only | A private, carrier NAT, loopback, link-local, metadata or reserved address is refused when the config is checked, as is `localhost` |
| `true` | Public addresses, and your own network: private addresses (`10.x`, `172.16`-`31.x`, `192.168.x`, `fc00::/7`) and carrier NAT's `100.64.0.0/10`, which overlay networks such as Tailscale use | Only those are accepted. Loopback (the hotspot itself), link-local, cloud metadata and reserved addresses are refused: no mirror lives there |
| not set | Any address, as before this setting existed | Not checked |

A name is judged by what it resolves to, when the download starts and again
at each redirect: the downloader looks the name up itself and connects only
to an address that passed, so a public name that points at a private address
is refused before any request is sent
([security](security.md#entry-points), *Downloads*). The
refusal is a failed download like any other: the last good file stays in
use, and the log says why (`mirror.example.org is a private network
address, and this download doesn't go there`).

**Upgrades (NFR-12).** A config written before this setting has no
`allow_local`, and its sources keep working as they did, also one on your
own network. FerroSpot says so in the log at start and at each apply, once
per such source, naming the key to set (`hostfiles.dmr_ids.allow_local:
isn't set, so this source of your own may be at any address, …`).

A config with no `[hostfiles.dmr_ids]` (or `[hostfiles.talkgroups]`) table
at all, as a new one, gets `allow_local = false` for it: that is the
default, and it is written out the first time the config is saved from the
web UI. Until the Settings page has the switch (a later part of #741), a
config that already has the table without the key keeps "not set" when it
is saved, so add the key by hand in the raw editor.

**`http://`** is allowed, because a mirror on your own network often has no
certificate, but it isn't encrypted: anyone between the hotspot and the
source can change what is downloaded. A source of your own with `http://`
is named in the log at start and at each apply. Use `https://` whenever the
source offers it. The checks on the downloaded file (format, size, how much
it may shrink) are the same for every source.

### The reflector lists' source

`[hostfiles.reflectors]` names where `reflectors.json` comes from (decision
87): the project's site by default, or a
[dvHostFileGeneration](https://github.com/gx1400/dvHostFileGeneration) of
your own, which has one file to serve (decision 122).

```toml
[hostfiles.reflectors]
enabled = true
url = "https://hosts.example.org/reflectors.json"
allow_local = false   # public addresses only; true for your own network
```

**When it is downloaded** (decision 87; the details are decision 133). The
hotspot downloads the file by itself while `enabled = true`, which is the
default, also for a config from before this table existed. `enabled =
false` stops it: the copy on the hotspot stays in use and nothing is asked.

- **Every 6 hours**, at a second of the six hours that is drawn once per
  hotspot and kept in `reflectors-status.json`, so hotspots don't all ask
  at the same time and each keeps its time across restarts.
- **Soon after the start** (10 to 60 seconds) when the copy on the hotspot
  isn't from `url`: the lists that came with the image (also a newer
  image's, seeded over a download), or a copy from another source. The
  same after you change `url`.
- **Never the same `url` more often than once an hour**, whatever asks:
  the schedule, a retry, a restart, an update of the image, or a source
  set to another address and back. This is the site's rule ("at most
  once per hour"), kept for every source.
- **With the validators of the copy in use** (`ETag`, `Last-Modified`)
  when that copy came from the same `url`: an unchanged file costs one
  small answer (304), and only the time of the check is written.
- **A failed download is tried again** after an hour, then two, four and
  six, each delay 20 % longer or shorter at random. When the server names
  a longer wait (`Retry-After` with 429 or 503, up to a day), that wait is
  kept, also across a restart.

The clock of a board without a real-time clock is wrong until its first
time sync. The hourly rule is therefore also kept on a clock that doesn't
jump, and a time in the status file that lies in the future counts as an
hour from the start.

**What a download must pass** (decision 123). The file is fetched from
`url` under the address rule above, also for every redirect, with at most
16 MiB and two minutes for the whole file. Before it replaces the copy in
use it is checked:

- it is JSON with `format` 1, the format this version reads;
- its `source.license` is still `CC-BY-4.0`;
- it lists at least one reflector (YSF, P25, NXDN, M17 or URF);
- it has at most 20,000 entries, all lists together (about 3,400 in 2026):
  the size limit alone doesn't bound the memory it takes to render them
  (decision 132);
- no list has more than 25 % fewer entries than in the last copy accepted
  from the same `url`. The copy that came with the image, and a copy from
  another `url`, are not compared: a mirror of your own may be shorter.
  This counts the entries of `reflectors.json`, as the generator's own
  check does, not the records that reach a gateway file;
- the gateway files can be rendered from it (next section);
- a "not changed" answer (304) counts only when the request carried the
  validators of the copy in use (`ETag`, `Last-Modified`). Otherwise it
  says nothing about that copy and is a failure.

A file that passes is written next to `reflectors.json` and renamed into
place, and the gateway files after it. Anything else (a refused address, a
file that is too big, a timeout, an HTTP error, a failed check, a file that
can't be rendered) leaves `reflectors.json` and the gateway files as they
were: the last good copy stays in use. `/data/hostfiles/reflectors-status.json` keeps where
the copy in use came from, when, its entries per list, and for the last
attempt that failed: when, the kind of failure and a sentence saying why.
That sentence never quotes the downloaded file. The Host files page will
show it (a later part of #741).

The status file also keeps this hotspot's time in the six hours, and what
the schedule needs to stay within the site's rule of one request an hour
across restarts: when and where the
last request went, written **before** the request is sent (a request
whose time can't be written isn't sent), and the time before which the
server asked not to be asked again (`Retry-After` with 429 or 503).

**A newer image.** When an update of the image brings a newer snapshot
than the downloaded copy, `seed-hostfiles` puts it in place at the start.
A download then sees that the files are no longer the ones the status
describes (`GENERATED_AT` differs) and treats them as the image's copy:
it asks for the whole file, without validators, and compares no counts.

**The gateway files** (decisions 87 and 124). The gateways don't read
`reflectors.json`: the hotspot renders their files from it with
`dvhostfiles`, the crate that renders the project's site, pinned to a
commit in `crates/ferrospot/Cargo.toml`, so the files match the gateways in
the same image.

| File | Read by | From | A record needs |
|---|---|---|---|
| `YSFHosts.json` | YSFGateway | `lists.ysf` | a name, a country, the YSF details, a port and an address |
| `P25Hosts.json` | P25Gateway (not in the image yet) | `lists.p25` | a talkgroup number up to 65535 as its designator, a port and an address |
| `NXDNHosts.json` | NXDNGateway (not in the image yet) | `lists.nxdn` | the same |
| `M17Hosts.txt` | m17-gateway | `lists.m17` | a designator of 1 to 3 letters or digits (the line is `M17-<designator> <address> <port>`), a port and an address |
| `ATTRIBUTION.txt` | people | `source` | |
| `GENERATED_AT` | the pickers, `seed-hostfiles` | `generated_at` | |

- **The credit is in every file:** `_attribution`, `_license`, `_modified`
  and `_generated_at` in the JSON files, a comment block in `M17Hosts.txt`,
  from the file's `source`. A file with no credit is refused.
- **What is taken from the file is limited.** Only the members above are
  read, so a member a newer generator adds changes nothing. An address must
  be an IPv4 address in `ipv4` or an IPv6 address in `ipv6`, and a public
  one. An address on your own network (`10.x`, `192.168.x`, …) is kept
  only with `allow_local = true`, for a list of your own that names a
  reflector there: without it, no downloaded list can point a gateway into
  your network (decision 132). A name, the hotspot itself, a link-local,
  metadata or reserved address is always dropped, and with it a record
  that has no other address. Port 0 is dropped. The credit, the licence and acceptable-use
  addresses and the "modified" note must each be one line of at most 300
  characters without control characters, and `generated_at` a UTC time
  (`2026-12-24T12:00:00Z`); otherwise the whole file is refused. Names and
  descriptions go into the JSON files as JSON strings.
- **All or nothing, then file by file.** Everything is rendered in memory
  before `reflectors.json` is replaced. Each file is then written next to
  its destination and renamed into place, `GENERATED_AT` last. If one can't
  be written (a full disk), the download counts as failed with the kind
  `storage`: the files written so far are new, the others still the old
  ones, each of them whole. The status drops the copy's `ETag` and
  `Last-Modified`, so the next download asks for the whole file, even from
  the same `url`, and writes them all again.
- **A list with nothing usable keeps its file.** When the file has no such
  list, or none of its records can be used, that gateway file isn't
  written and the one in use stays.
- No gateway is restarted for a new list. YSFGateway reads its file again
  within the hour (`ReloadTime`), m17-gateway at its next start, and
  FerroSpot's own readers (link control, the pickers) at each request.

`url` and `allow_local` work as in the table above, with one difference:
this table is as new as its key, so no config is from before it, and there
is no "not set". `allow_local` left out is `false`, and a source of your own
is never downloaded from a non-public address unless you write `allow_local
= true`. A config without the table (every config before this version) has
the default source, and loads and saves as before (NFR-12). Back to the
default: remove the `url` line or the table.

## Entries of your own

A reflector that isn't in a downloaded list, or whose listed address is
wrong, goes in the config, not in `/data/hostfiles`: every file there is
replaced when a newer list arrives, and a line added by hand goes with it
(#740, decision 119). `[hostfiles.own]` holds one list per host file, each
an array with one line of that file's own format per element:

```toml
[hostfiles.own]
m17 = [
  "# NAME ADDRESS PORT, as in M17Hosts.txt",
  "M17-SEC 44.6.128.98 17000",
  "M17-ABC m17.example.org 17000",
]
```

**Yours win.** An entry adds to the downloaded list, or replaces its entry
of the same name. The downloaded file is never edited: the merge happens
when the config is applied, so an update of the list can't erase your
entries, and they are backed up and exported with the rest of the config.
Applying a change restarts only the gateway that reads the list, with the
usual wait for a call to end.

**Checks before anything is saved.** Each bad line is reported with its
number (`line 3: the port 0 must be a number from 1 to 65535`), on
`hostfiles.own.<list>`, by `POST /api/v1/config/validate` and by the apply.
Next to that English `message`, each of these errors carries `list_line`
for a page that words the error itself (the Settings page, #740): `kind`
(`shape`, `name`, `address`, `port`, `repeat`, `size`; for the whole list
`too_many` and `more`), the `line` of the list, the `value` as typed, the
`other_line` of a repeat, and a `count` (the most lines a list takes for
`too_many`, how many more lines have errors for `more`).
Blank lines and lines starting with `#` are ignored; a `#` comment may
follow an entry. A list takes at most 200 lines of 200 characters, and a
name may be listed once.

| List | File | A line | Rules | How it reaches the gateway |
|---|---|---|---|---|
| `m17` | `M17Hosts.txt` | `NAME ADDRESS PORT` | Name: an upper-case letter and then 5 or 6 upper-case letters, digits or `-` (6 or 7 characters, like `M17-ABC` or `URF987`): the names m17-gateway can link to with a module, since it exits at start on any other (`inet.ValidateReflector`). Address: IPv4, IPv6 or a hostname. Port: 1-65535 | Written as `M17Hosts-own.txt` next to `m17-gateway.ini` in the in-memory rendered directory, and named there as `[Reflector] OverrideHostFile`, which m17-gateway looks a name up in before `HostFile`. A hostname is passed on as it is: m17-gateway resolves it each time it links, and logs a name that doesn't resolve as a failed link |

M17 link control (`POST /api/v1/links/m17`) and its reflector names
(`GET /api/v1/links`) take the same merged list and work with your own
entries alone when no list has been downloaded yet. The names keep the
downloaded order, one only you have sits where its name sorts, and `own`
beside them (`name`, `address`, `replaces`) says which are yours, for the
picker's *Yours* tag. `own` is signed in only: an anonymous viewer gets
`"own": []` (decision 98). The picker's
detail list (`GET /api/v1/hostfiles/m17-reflectors`) doesn't carry them yet.

**Not yet (later parts of #740):** `YSFHosts.json`, the D-Star host files
(until then, your own files in `/config/dstar-hosts/`, see
[dstar.md](dstar.md)), talkgroup names and DMR IDs; a text box per list in
Settings → Host files. Until the text boxes exist, the list is edited in
`/config/ferrospot.toml` or sent with `PUT /api/v1/config`.

**Moving a hand-added line over.** Take the line out of
`/data/hostfiles/M17Hosts.txt` (or leave it: the next update drops it) and
put it in `m17` as above, then apply. `m17-gateway.ini` gains the
`OverrideHostFile` line and m17-gateway restarts once.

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
