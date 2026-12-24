# D-Star

FerroSpot runs D-Star through MMDVM-Host's D-Star mode and F4FXL's
**DStarGateway** (decision 79), which links the hotspot to a reflector
module. D-Star is off by default.

## Config

```toml
[dstar]
enabled = true
module = "B"              # A to E: B on 70 cm, C on 2 m, A on 23 cm
startup = "XRF757 C"      # optional: reflector and module to link at start
reconnect = "never"       # never | fixed | 5 | 10 | 15 | 20 | 25 | 30 | 60 | 90 | 120 | 180
language = "english_uk"   # the gateway's voice announcements
# dplus = true            # REF reflectors: see "Registrations" below
# ircddb = { enabled = true, server = "ircv4.openquad.net" }
```

The gateway's callsign is `station.callsign`, which may have at most 7
characters with D-Star on (the module letter is the 8th). A radio links with
URCALL `XRF757CL` (or the reflector's link command) and unlinks with
`       U`, as on any D-Star gateway.

Rendered files: `DStarGateway.cfg` beside the INI files in
`/run/ferrospot/rendered/`, and MMDVM-Host's `[D-Star]` and
`[D-Star Network]` sections (UDP 20011 on the host side, 20010 on the
gateway side, both loopback). The s6 service is `dstargateway`; it idles
without the file.

## Host files

The gateway's own downloader is compiled out (no vendor proxy, decision 12).
Before it starts, the service runs `ferrospot --dstar-hosts`, which writes
`DExtra_Hosts.txt` and `DCS_Hosts.txt` into `/run/ferrospot/dstargateway/hosts/`
from the DVRef snapshot (`/data/hostfiles/reflectors.json`). DVRef's REF, DCS
and XRF listings are paused, so these lists hold the URF reflectors it lists
with D-Star (`XRF<nnn>` for DExtra, `DCS<nnn>` for DCS). For any other
reflector (an XLX, a REF with `dplus`), put a `NAME address` line in a file
of the same name in `/config/dstar-hosts/` (`XLX_Hosts.txt`,
`DExtra_Hosts.txt`, `DCS_Hosts.txt`, `DPlus_Hosts.txt`); those win over
FerroSpot's.

## Link control

The gateway's remote control listens on `127.0.0.1:4242` only (the image's
build binds it there) with a password `init-mqtt-secret` generates in
`/data/secrets/dstar-remote.pass`. FerroSpot's link provider uses it to link,
unlink and read the link state.

`/api/v1/links/dstar` (the #241 contract, `docs/architecture.md`):

- `GET /api/v1/links`: the `dstar` entry is `live` while D-Star is on, with
  `targets.prefixes` (`XRF`, `DCS`, `XLX`, and `REF` with `dplus`), the echo
  test (URCALL `       E`) as `parrot`, and `state.links`: each link's
  `reflector`, `protocol` (`dextra`, `dplus`, `dcs`), `linked` and
  `outgoing`.
- `POST /api/v1/links/dstar` `{"action": "link", "target": "XRF757 C"}`
  (`XRF757C` works too): `LNK` with no automatic reconnect; the gateway drops
  any other link first. `{"action": "unlink"}` unlinks every link it reports.
  Both answer `202` once the gateway acknowledged, `422` for a target that
  isn't a reflector module (or REF without DPlus), `503` when the gateway
  doesn't answer or its password file is missing.

FerroSpot also reads the links every 5 s while D-Star is on, so links made
from a radio show too; they are `dstar_links` in the status snapshot and the
stream's `link` event. Whether a link actually took shows only there: the
gateway acknowledges a reflector its host files don't list and logs a
warning.

## Calls

MMDVM-Host's D-Star messages become calls in the last-heard list and the
stream: `from` is MYCALL with its suffix (`N0CALL/ID51`), `to` is URCALL
(`CQCQCQ`, or a command like `XRF757CL`); a network call to everyone shows
the reflector it came from. With D-Star on, `D-Star` is in the station's
`modes`.

## Program your radio

MMDVM-Host only takes a **DR** (repeater) call whose RPT1 is this hotspot,
byte for byte. In the examples, `·` stands for a space.

- **RPT1 (repeater):** the station callsign padded to 7 characters, then the
  module letter (`[dstar] module`) as the 8th: `NZ0P···B` for NZ0P on
  module B. `NZ0P··B·` (B in place 7) is another repeater to the hotspot.
- **RPT2 (gateway):** the same callsign padded to 7, then `G`: `NZ0P···G`.
- **Duplex:** a simplex hotspot is a repeater entry with DUP+ and offset
  0.000 MHz (or simplex, if the radio allows it in DR mode).

A header the hotspot ignores leaves no call in the last-heard list. MMDVM-Host
logs only one of these lines, and FerroSpot keeps the newest for a notice on
the dashboard's Now card with what the radio sent and what the hotspot
needs (#633):

```
D-Star, received RF header for wrong repeater (NZ0P  B ) from NZ0P
D-Star, non repeater RF header received from NZ0P
```

The first is a wrong RPT1; the second is a plain DV (simplex) call, not DR.
It is `dstar_ignored` in the status snapshot and the stream's `modem` event:
`{"kind": "wrong_repeater" | "not_repeater", "call", "rpt1", "at"}`, with
`rpt1` exactly as received. A repeat of the same header within 2 minutes
only moves `at`, without an event of its own. An RF call from that callsign
that gets through clears it, and so does turning D-Star off. The station's
callsign and module are `station.dstar` (`{"callsign", "module"}`) while
D-Star is on. Both are on air already, so viewers who aren't signed in get
them too.

## Registrations

Nothing below is needed for XRF, DCS or XLX linking.

- **DPlus (REF reflectors):** with `dplus = true` the gateway logs in to the
  D-Star trust's server at `dstargateway.org` with the station callsign, and
  REF reflectors accept only callsigns registered there. Off by default.
- **ircDDB (callsign routing):** off by default; it logs in with the station
  callsign and no password.
- **APRS:** off; the gateway's APRS needs a passcode, and FerroSpot plans its
  own APRS-IS client (#236).
