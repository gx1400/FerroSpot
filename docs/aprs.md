# APRS-IS

FerroSpot has its own APRS-IS client (#236, decision 110): one connection from `ferrospot` to an APRS-IS server you choose. The G4KLX gateways' APRS output (DMRGateway's and YSFGateway's `[APRS]`, DStarGateway's `[APRS]`) is always rendered off, so packets leave by this one path, with FerroSpot's own device ID.

APRS-IS is public, and sites such as aprs.fi keep what it carries. Everything below is **off by default**.

The work comes in three parts:

| Part | What | State |
|---|---|---|
| 1 | The client: login, server filter, keepalive, reconnect, and the `[aprs]` section that starts it | this page |
| 2a | The passcode as a write-only secret, and nothing sent after a login the server didn't verify | this page |
| 2b | The station beacon | this page |
| 2c | Settings › APRS | planned |
| 3 | Relaying DMR and YSF positions, per mode, with per-station rate limits and a privacy note | planned |

Without a passcode the client logs in **receive-only** (`pass -1`) and sends nothing but its login line and keepalive comments. Any packet handed to it is dropped. The same holds when the server answers that it did not verify the login.

## Config

```toml
[aprs]
enabled = true
server = "rotate.aprs2.net"   # the default: the Tier 2 pool
port = 14580                  # the default: the filter port
tls = false                   # only for a server that offers TLS on that port
filter = ""                   # e.g. "r/38.6/-90.2/50"
passcode = "12345"            # for [station] callsign; unset: receive-only

[aprs.beacon]
enabled = true                # off by default
ssid = ""                     # "10" sends as N0CALL-10
```

- `server`: any APRS-IS server, host name or IP address without a port. FerroSpot connects to it directly, never through a proxy or a FerroSpot server (NFR-3).
- `tls`: TLS checked against the system's CA certificates. The public pool's port 14580 is plain TCP, so leave it off there.
- `filter`: the server filter sent at login (what the server sends back to you), printable ASCII, at most 256 bytes. Empty sends no filter.

- `passcode`: the APRS-IS passcode that goes with `[station] callsign`, a number from 0 to 32767. FerroSpot stores what you enter and doesn't work it out for you. It is a secret (decision 36): the API, the TOML editor, exports and the preview's diff show `********` in its place, it is in no rendered INI file and in no log line.

The login uses `[station] callsign`. `[aprs]` isn't on a settings page yet: edit it in the TOML editor. An apply takes effect at once and restarts no service: the client drops its connection and logs in again with the new settings, or stops when `enabled` goes off.

## The station beacon

With `[aprs.beacon] enabled` the hotspot announces itself: one APRS position packet after each verified login, then one every 30 minutes.

```
N0CALL>APZFSP,TCPIP*:!3836.25N\09012.50W&438.800MHz +500 DMR CC1 YSF
```

- **From:** `[station] callsign`, or the callsign with `-ssid` when `ssid` is set (1 or 2 upper-case letters or digits, 9 characters at most in all).
- **Position:** `[station]` latitude and longitude, with the gateway symbol (`\&`). A GPS fix (`[gps] use_location`) is not used yet: the beacon is for a hotspot that stays put.
- **Privacy:** `[gps] location_precision` applies to the beacon too. `exact` sends hundredths of a minute (about 20 m). `grid6` (the default) and `grid4` send the centre of the locator square with the last three digits of the minutes, or all of the minutes, left blank (APRS position ambiguity: `383 .  N`, `38  .  N`), so the packet holds no more than the locator does. With `grid4` the longitude shown is the square's middle degree, and the station can be up to a degree either side of it. `off` and the beacon don't go together: the config is refused until one of them changes.
- **Comment:** the frequency radios listen on (`tx_frequency_hz`, to the kHz), then the offset to transmit on in units of 10 kHz (`+500` is 5 MHz up; left out on a simplex hotspot, or when it isn't a whole number of 10 kHz under 10 MHz), then each mode that is on: `DMR CC<colour code>`, `YSF`, `D-Star`, `M17`. FerroSpot has no DG-ID setting of its own, so YSF carries none.
- **Rate:** never more than one beacon in 30 minutes, the APRS-IS minimum for a fixed station. The time of the last beacon outlives reconnects and config applies, so a flapping connection or a run of applies sends nothing extra. A restart of `ferrospot` sends one at its first verified login.
- **Needs:** `[aprs] enabled`, a `passcode`, and a `[station]` position. A config with the beacon on and one of them missing is refused, naming what is missing.
- **Unverified login:** when the server's reply doesn't say `verified` (a wrong passcode), FerroSpot logs a warning and sends no beacon and no packet for that connection.

## How the connection works

- **Login:** `user <CALL> pass <passcode> vers FerroSpot <version> filter <filter>` (without ` filter ...` when the filter is empty). FerroSpot waits up to 30 s for the server's `# logresp` line and logs it.
- **Keepalive:** APRS-IS servers send a comment line about every 20 s. With nothing from the server for 90 s the connection counts as dead and is opened again. FerroSpot sends a `# keepalive` comment after 4 minutes without sending anything.
- **Reconnect:** after a lost connection FerroSpot waits 5 s, then twice as long after each failure, up to 5 minutes. A connection that lasted a minute starts again at 5 s.
- **Lines:** lines from the server are at most 510 bytes; a longer line drops the connection. A packet FerroSpot sends may hold no control characters, so it can never add a line of its own.
- **Logs:** connects, logins, lost connections and each beacon sent are logged. The login line holds the passcode and is never logged, and neither is the beacon's text (it holds the position). The server's login reply is logged with control characters replaced by `?` and cut at 120 characters, so a server can't write escape sequences into the log.

## Device ID

APRS packets name the software that made them in the destination field (the "tocall"). FerroSpot's own prefix `APFSP?` is requested at [aprsorg/aprs-deviceid#469](https://github.com/aprsorg/aprs-deviceid/issues/469) (`APFSP1` hotspot, `APFSP2` hub). Until it is allocated, development uses **`APZFSP`**. The `APZ` range is for experiments: on 2026-12-21 `tocalls.yaml` (commit `57c2a0b3`) listed `APZ18`, `APZ186`, `APZ19`, `APZ247`, `APZG??`, `APZMAJ`, `APZMDR`, `APZTKP` and `APZWKR`, and no entry for `APZFSP` apart from the generic `APZ*` "Experimental" one. When `APFSP?` is allocated, the value in `aprs_is.rs` and this page change in one PR.

## Testing

The tests talk to a fake APRS-IS server on loopback (`crates/ferrospot/src/aprs_is/tests.rs`): login line, receive-only drop, keepalive, the idle watchdog, backoff, too-long lines, TLS with a test CA, following its settings on and off, the beacon after a verified login and again after the interval, no earlier beacon after a reconnect or an apply, and nothing sent after an unverified login. CI never reaches the real network. A render test checks that the generated DMRGateway, YSFGateway and DStarGateway configs keep their APRS output off with `[aprs]` on.

A check against a real server is a manual step: a private aprsc instance, or the public pool with the receive-only login.
