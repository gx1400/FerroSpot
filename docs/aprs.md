# APRS-IS

FerroSpot has its own APRS-IS client (#236, decision 110): one connection from `ferrospot` to an APRS-IS server you choose. The G4KLX gateways' APRS output (DMRGateway's and YSFGateway's `[APRS]`, DStarGateway's `[APRS]`) is always rendered off, so packets leave by this one path, with FerroSpot's own device ID.

APRS-IS is public, and sites such as aprs.fi keep what it carries. Everything below is **off by default**.

The work comes in three parts:

| Part | What | State |
|---|---|---|
| 1 | The client: login, server filter, keepalive, reconnect, and the `[aprs]` section that starts it | this page |
| 2 | The station beacon, and the passcode as a write-only secret | planned |
| 3 | Relaying DMR and YSF positions, per mode, with per-station rate limits and a privacy note | planned |

Until part 2 lands the client logs in **receive-only** (`pass -1`) and sends nothing but its login line and keepalive comments. Any packet handed to it is dropped.

## Config

```toml
[aprs]
enabled = true
server = "rotate.aprs2.net"   # the default: the Tier 2 pool
port = 14580                  # the default: the filter port
tls = false                   # only for a server that offers TLS on that port
filter = ""                   # e.g. "r/38.6/-90.2/50"
```

- `server`: any APRS-IS server, host name or IP address without a port. FerroSpot connects to it directly, never through a proxy or a FerroSpot server (NFR-3).
- `tls`: TLS checked against the system's CA certificates. The public pool's port 14580 is plain TCP, so leave it off there.
- `filter`: the server filter sent at login (what the server sends back to you), printable ASCII, at most 256 bytes. Empty sends no filter.

The login uses `[station] callsign`. `[aprs]` isn't on a settings page yet: edit it in the TOML editor. An apply takes effect at once and restarts no service: the client drops its connection and logs in again with the new settings, or stops when `enabled` goes off.

## How the connection works

- **Login:** `user <CALL> pass <passcode> vers FerroSpot <version> filter <filter>` (without ` filter ...` when the filter is empty). FerroSpot waits up to 30 s for the server's `# logresp` line and logs it.
- **Keepalive:** APRS-IS servers send a comment line about every 20 s. With nothing from the server for 90 s the connection counts as dead and is opened again. FerroSpot sends a `# keepalive` comment after 4 minutes without sending anything.
- **Reconnect:** after a lost connection FerroSpot waits 5 s, then twice as long after each failure, up to 5 minutes. A connection that lasted a minute starts again at 5 s.
- **Lines:** lines from the server are at most 510 bytes; a longer line drops the connection. A packet FerroSpot sends may hold no control characters, so it can never add a line of its own.
- **Logs:** connects, logins and lost connections are logged. The login line holds the passcode and is never logged.

## Device ID

APRS packets name the software that made them in the destination field (the "tocall"). FerroSpot's own prefix `APFSP?` is requested at [aprsorg/aprs-deviceid#469](https://github.com/aprsorg/aprs-deviceid/issues/469) (`APFSP1` hotspot, `APFSP2` hub). Until it is allocated, development uses **`APZFSP`**. The `APZ` range is for experiments: on 2026-12-21 `tocalls.yaml` (commit `57c2a0b3`) listed `APZ18`, `APZ186`, `APZ19`, `APZ247`, `APZG??`, `APZMAJ`, `APZMDR`, `APZTKP` and `APZWKR`, and no entry for `APZFSP` apart from the generic `APZ*` "Experimental" one. When `APFSP?` is allocated, the value in `aprs_is.rs` and this page change in one PR.

## Testing

The tests talk to a fake APRS-IS server on loopback (`crates/ferrospot/src/aprs_is/tests.rs`): login line, receive-only drop, keepalive, the idle watchdog, backoff, too-long lines, TLS with a test CA, and following its settings on and off. CI never reaches the real network. A render test checks that the generated DMRGateway, YSFGateway and DStarGateway configs keep their APRS output off with `[aprs]` on.

A check against a real server is a manual step: a private aprsc instance, or the public pool with the receive-only login.
