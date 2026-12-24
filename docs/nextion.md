# Nextion displays

FerroSpot drives a Nextion touch screen through G4KLX **MMDVM-Display**
(decision 28), with the WPSD screens shipped in
[`assets/nextion/wpsd/`](../assets/nextion/wpsd/) (decision 43). How to pick and
flash a screen file is in that directory's README; this page covers wiring,
configuration and which field shows what.

## Wiring and configuration

**On the modem's Nextion header** (MMDVM_HS_Hat, MMDVM_HS_Dual_Hat and
similar): nothing to pass to the container. The defaults fit:

```toml
[display]
type = "nextion"
# port = "modem"          # the modem's Nextion header (default)
# screen_layout = 3       # ON7LDS DIY: what the WPSD screens expect (default)
# brightness = 50         # 0-100 %, during a call
# idle_brightness = 20    # 0-100 %, while idle
# clock = true            # date and time while idle
# utc = false
# fahrenheit = false      # CPU temperature in °F
# sleep_when_idle = 0     # seconds before the screen sleeps; 0 = never
```

MMDVM-Display sends the screen's instructions on `mmdvm-host/display-in`;
MMDVM-Host writes them to the modem unchanged as `MMDVM_SERIAL_DATA` frames,
and the modem firmware passes them to the header at its fixed 9600 baud
(`SERIAL_REPEATER_BAUD`). The screen's replies come back the same way on
`mmdvm-host/display-out`. MMDVM-Host needs no setting for this (verified in the
pinned source: `display-in` is always subscribed). The display's broker
account may publish to `display-in` for this reason; it reaches only the
modem's serial pass-through, not the radio's settings. `speed` is ignored
with `port = "modem"`.

**On its own serial device** (a USB serial adapter): pass the device to the
container (`AddDevice=/dev/ttyUSB0` in the quadlet, `devices:` in compose; the
container's `dialout` group comes from `GroupAdd=keep-groups`), then set
`port = "/dev/ttyUSB0"` and the screen's `speed` (9600 for most screens,
115200 for the WPSD 5" HighSpeed file). Without the device the service idles
and logs `cannot use /dev/ttyUSB0, so the Nextion stays dark`. The modem's own
port is refused.

**Screen layouts.** MMDVM-Display has three (`screen_layout`):

| Layout | Name | Sends |
|---|---|---|
| 0 | G4KLX | the base fields: `t0`-`t3` per page, status codes; frequencies as `438.6000 MHz`, CPU temperature `?` |
| 2 | ON7LDS | layout 0 plus talker alias with colour and font changes |
| 3 | ON7LDS DIY (default) | the fields and status codes ON7LDS's NextionDriver added, as NextionDriver sent them: `interface:address` in `t3`, CPU temperature in `t20`, clock, load and disk free in `t21`-`t23`/`cpuload`, frequencies as `438.600000` in `t30`/`t32`, location in `t31`, caller details, talkgroup names, mode and network indicators, the screen's clock set, sleep |

WPSD ran its screens with MMDVMHost layout 0 plus NextionDriver in front of
the port, and NextionDriver added the extras; MMDVM-Display has no
NextionDriver, so layout 3 is what fills the WPSD screens' idle page.

**Measured on the Pi 5 rig** (NX4832K035 with the WPSD 3.5" file, on the
MMDVM_HS_Dual_Hat's header, 2026-12-19). MMDVM-Display sends `bkcmd=3`, so the
screen answers every instruction (`01` done, `02` invalid component, `1a`
invalid variable); the answers on `mmdvm-host/display-out` were paired with
the instructions on `display-in`, a minute per layout:

| | layout 0 | layout 2 | layout 3 |
|---|---|---|---|
| `t20` CPU temperature | `?` | `?` | `45.2 °C` |
| `t3` address | `10.10.100.130` | `10.10.100.130` | `wlan0:10.10.100.130` (the form in WPSD's test scripts) |
| `t30`/`t32` frequencies | `438.6500 MHz` | `438.6500 MHz` | `438.650000` (the form in WPSD's test scripts) |
| `t0`, `t1`, `t2`, `t31`, page and `dim` | done | done | done |
| screen model in the log | no | no | `Nextion model NX4832K035_011R` |

On the DMR page, 15 minutes of BrandMeister traffic on TG 313136 (TS2, about
20 calls) switched the screen to `page DMR` and back each time; it took `t2`
(`2 N 3160701`: slot, type, caller; the callsign once MMDVM-Host's
`DMRIds.dat` exists, #184), `t3` (`TG313136`), `t5`/`t7` (RSSI and BER, empty
for network calls) and `t0` (`1 Listening`), and answered `1a` to `t8`, `t9`
and `t13`-`t17`: the 3.5" screen shows no talkgroup name or caller details.

**A talkgroup number as the caller (#235).** Now and then the DMR page shows
`2 N 313136`, the talkgroup's number, where the caller belongs. That is what
BrandMeister sends, not MMDVM-Display or layout 3. Captured on the Pi 5 rig on
2026-12-19 (`mmdvm-host/log`, `mmdvm-host/json` and `display-in`, about 20
minutes of TG 313136): 6 of 14 calls came with source ID 313136. MMDVM-Host
logs `received network voice header from 313136 to TG 313136` and publishes
`"src_id":313136,"src_info":"313136"`; MMDVM-Display sends exactly that
(`t2.txt="2 N 313136"`, `t13` `313136`, and `t17` `United States` from the
ID's prefix). The real callers (AI7WB, VA3ZYG) arrived only in the embedded
talker alias, and only part of it (6 of 10 announced characters), so
MMDVM-Host logged it at debug level but never published it as `Text`, which
is the only way a display (layout 2's talker alias) or FerroSpot could show
it. Calls from callers with a DMR ID on the same talkgroup (WO5LFY,
KE7EES and VE3LNU) showed their callsigns as usual. FerroSpot's dashboard
gets the same source ID. Nothing to fix on our side.

So layout 3 is the default. The 3.5" WPSD screen has no `t4`, `t5`, `t21`,
`t22`, `t23`, `cpuload`, `A1`-`A6`, `N0`-`N6` or `S0` on its MMDVM page: those
instructions get `1a`/`02` and change nothing (MMDVM-Display logs each `02`
as `Nextion error response - 0x02`, a few a minute while idle; harmless).

**Files layout 3 reads** (in `/data/hostfiles`, read again when they change; a
missing file leaves its fields empty):

- `DMRIds.dat`: callers' callsign, name and location on the DMR page. It is
  MMDVM-Host's own lookup file; the DMR ID database (#184) writes it.
- `groups.txt`: talkgroup names, BrandMeister's JSON (`{"91": "Worldwide",
  ...}`) or one `91 Worldwide` line each. FerroSpot downloads BrandMeister's
  list once a week while DMR is on with a layout-3 Nextion or a BrandMeister
  network (#219, decision 109,
  `[hostfiles.talkgroups]`, docs/hostfiles.md); MMDVM-Display logs `Read <n>
  talkgroup names`. Only registered talkgroups have a name (TG 313136 has
  none). With `enabled = false` you can put your own file there.

The clock shows the host's local time (#220): the quadlet passes the host's
time zone in (`Timezone=local`) and `compose.example.yaml` mounts the host's
`/etc/localtime` read-only. A quadlet or compose file older than that shows
UTC; download it again (quick start, "To update the quadlet itself"). To show
another zone than the host's, set `TZ` (`Environment=TZ=Europe/Berlin` in the
quadlet's drop-in, `TZ` under `environment:` in compose); `utc = true` shows
UTC. The services' log timestamps stay UTC either way (m17-gateway, which
stamps in the local zone, is started with `TZ=UTC` for this, #694).

## Field map

`t<n>` are the screens' text fields, `S0` the status hook: after each group of
fields MMDVM-Display sets `MMDVM.status.val` and clicks `S0`, and the screen's
own script reacts (the WPSD screens use it for the flag and the country).
Sources: **host** = MMDVM-Host's MQTT JSON (`mmdvm-host/json`); **info** =
FerroSpot's answers to MMDVM-Display's `mmdvm-info/command` requests
(`crates/ferrospot/src/info.rs`, decision 28); **config** = the rendered
`MMDVM-Host.ini`/`DMRGateway.ini` read through info; **file** = a host file;
**display** = MMDVM-Display itself.

### MMDVM (idle) page

| Field | Shows | Source | Layout | Filled? |
|---|---|---|---|---|
| `t0` | callsign/DMR ID | config `[General] Callsign`, `Id` | all | yes |
| `t1` | status: `MMDVM IDLE`, `ERROR`, `LOCKOUT`, `Sending CW Ident` | host `MMDVM.mode`, CW ID | all | yes |
| `t2` | date and time | display (the host's time zone, #220; `TZ` overrides) | all, `clock = true` | yes |
| `t3` | IP address (`eth0:10.10.100.130` with layout 3) | info `Addresses` (default route) | all | yes |
| `t4`, `t5` | callsign, DMR ID | config | 3 | sent; not on the WPSD 3.5" screen |
| `t20` | CPU temperature | info `CPU` (`/sys/class/thermal`) | 3 (0/2 send `?`) | yes |
| `t21` | CPU clock, MHz | info `CPU` (cpufreq) | all | sent; not on the WPSD 3.5" screen |
| `t22`, `cpuload` | load average (1 min), x100 for the bar | info `CPU` (`/proc/loadavg`) | all | sent; not on the WPSD 3.5" screen |
| `t23` | free disk, % | display (`statvfs` of `groups.txt`; `??` while it is missing) | 3 | sent; not on the WPSD 3.5" screen |
| `t30`, `t32` | RX, TX frequency | config `[Modem] RXFrequency`/`TXFrequency` | all (format differs) | yes |
| `t31` | location | config `DMRGateway.ini [Info] Location` | all | yes while DMR is on; `?` without DMRGateway |
| `A1`-`A6` | mode indicators (D-Star, DMR, YSF, P25, NXDN) | config `[<mode>] Enable` | 3 | sent; not on the WPSD 3.5" screen |
| `N0`-`N6` | network indicators | config `[<mode> Network] Enable` + running gateways | 3 | sent; not on the WPSD 3.5" screen |
| `MMDVM.status.val` + `click S0,1` | status code after each group (11 idle, 16 address, 20/21 frequencies, 22 temperature, 24 extras, ...) | display | all | `status.val` is set; the 3.5" screen has no `S0` to click |

### DMR page

| Field | Shows | Source | Layout | Filled? |
|---|---|---|---|---|
| `t0`, `t2` | slot 1 / slot 2: `1 Listening`, or source callsign/ID (and talker alias with layout 2) | host `DMR` start | all | yes |
| `t1`, `t3` | slot 1 / slot 2 destination (`TG313136`) | host `DMR` | all | yes |
| `t4`, `t5` | RSSI per slot | host `DMR` RSSI | all | yes when the modem reports RSSI (the MMDVM_HS hats do) |
| `t6`, `t7` | BER per slot | host `DMR` BER | all | yes |
| `t8`, `t9` | talkgroup name (slot 2, slot 1), or `Private <callsign>` | file `groups.txt` (BrandMeister's list, #219), `DMRIds.dat` | 3 | sent; not on the WPSD 3.5" screen |
| `t13`-`t17`, `t18`-`t22` | caller's details from the ID list, slot 2 / slot 1 (country from the ID without a list) | file `DMRIds.dat` | 3 | sent; not on the WPSD 3.5" screen |
| `t10`, `t11` | slot 1/2 TG name (NextionDriver, per the WPSD field doc) | — | — | nothing sends them (#221) |
| `t200`-`t205` | country and flag | the screen itself (PD0DIB's FLAGCODE from the callsign prefix in `t0`/`t2`) | all | yes |

### YSF page

| Field | Shows | Source | Filled? |
|---|---|---|---|
| `t0` | type and source callsign | host `YSF` | yes |
| `t1` | `DG-ID <n>` | host `YSF` | yes |
| `t2` | `at <origin>` | host `YSF` | yes |
| `t3`, `t4` | RSSI, BER | host `YSF` | yes |

D-Star, P25, NXDN, POCSAG and M17 pages exist on the screens, but FerroSpot
doesn't run those modes yet, so they stay unused.

### Touch buttons

The WPSD screens' buttons send `0x2A` commands. Layout 3 answers the ones that
ask for a page's fields again, the last heard list and the screen's model;
anything else (restart, power off) MMDVM-Display publishes on
`mmdvm-display/nextion-out` "for another program to act on". FerroSpot's ACL
doesn't let the display account publish there and nothing acts on those
buttons: a screen must not be able to restart or power off the hotspot
(#222).

## Follow-ups

- #221: the WPSD 3.5" screen has neither `t8`/`t9` (MMDVM-Display's TG name
  fields) on its DMR page; check `t10`/`t11` (WPSD's field doc) and the 4.3"
  and 5" screens.
- #222: decide whether any screen button should do anything (today none
  does).
