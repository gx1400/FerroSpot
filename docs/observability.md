# Observability: Prometheus metrics

FerroSpot can serve [Prometheus](https://prometheus.io/) metrics at
`GET /metrics` (#299 part A1, decision 61): the server process, the
supervised services, the modem, calls and airtime per mode, the network
links, the live stream, HTTP requests, sign-in failures and the downloaded
host files. A Prometheus server, Grafana Alloy, Fluent Bit or any other
scraper that reads the [text exposition
format](https://prometheus.io/docs/instrumenting/exposition_formats/) can
collect them. Grafana dashboards built on these names follow in #305.

## Turning it on

The endpoint is **off by default** and answers `404` until you turn it on:

```toml
[metrics]
enabled = true
# Addresses that may scrape without signing in (IP addresses or ranges).
allow = ["127.0.0.1", "192.168.1.10"]
```

Change it in `ferrospot.toml` (or through `PUT /api/v1/config`). It applies
at once, with no service restart.

**Who may read it.** `/metrics` is never open to anonymous visitors, even
with the anonymous dashboard on (`[auth] anonymous_view`, decision 53). A
request needs one of:

- a signed-in session (the browser's cookie), or
- a source address in `[metrics] allow`: an IP address (`127.0.0.1`,
  `fd00::5`) or a range (`192.168.1.0/24`), at most 32 entries. Behind a
  reverse proxy every client has the proxy's address, so allow the proxy
  only if the proxy itself restricts who reaches `/metrics`, unless the
  proxy is in `[web] trusted_proxies`: then the forwarded client's address
  is checked ([reverse proxies](reverse-proxy.md)).

Anything else gets `401`. With the endpoint off, an allowed address gets
`404` and anyone else `401`. Once API keys exist (#183), a key with the
`metrics:read` scope will work too; the allowlist stays for scrapers that
can't send a header. The route has its own row in the route policy table
(`auth::policy::ROUTES`, `Access::Scrape`; [auth](auth.md#anonymous-read-only-view)).

**Plain HTTP and HTTPS.** `/metrics` is served on both listeners. With
`[web.tls] redirect_http = true`, plain HTTP answers `308` to the HTTPS
address like every other page except the health check, so scrape over
HTTPS: point the scraper at the HTTPS port and give it the certificate's
name for verification (`tls_config.server_name`, Alloy's `tls_config {
server_name = ... }`). The metrics hold no secrets, but a signed-in
scraper's cookie must not travel in clear text, which is why `/metrics`
gets no exemption from the redirect.

## Privacy and cardinality

Labels are fixed sets (`mode`, `source`, `service`, `route`, `reason`,
`file`, `state`, `code`) or the name of a DMR network you configured. No
metric carries a callsign, a DMR ID, a caller's talkgroup, a reflector
picked over the air, a request path or an IP address. A whole scrape is
about 200 lines (some 12 KiB) on a hotspot with two modes.

## Metrics

Generated list for tooling: [`docs/metrics.txt`](metrics.txt) (one `name
type labels` line per family; `UPDATE_GOLDEN=1 cargo test` regenerates it,
and a test fails when it falls behind the code). Dashboards and alert rules
in this repo (#305) are checked against it.

| Metric | Type | Labels | Meaning |
|---|---|---|---|
| `ferrospot_build_info` | gauge | `version`, `revision`, `arch` | Always 1; the build. `version` is the one the API reports (`0.1.0-dev.42+gfbe8c29`, decision 86) |
| `process_cpu_seconds_total` | counter | | CPU time of the ferrospot server (user + system) |
| `process_resident_memory_bytes` | gauge | | Its resident memory (`VmRSS`) |
| `process_open_fds` | gauge | | Its open file descriptors |
| `process_start_time_seconds` | gauge | | When it started (Unix time) |
| `ferrospot_uptime_seconds` | gauge | | How long it has been running |
| `ferrospot_service_up` | gauge | `service` | 1 while the s6 service's process runs (`mosquitto`, `mmdvm-host`, `dmrgateway`, `ysfgateway`, `mmdvm-display`) |
| `ferrospot_service_state` | gauge | `service`, `state` | 1 for the current state, as the Services card shows it: `running`, `starting`, `waiting_for_config`, `off`, `waiting_for_network`, `backing_off`, `waiting_for_reflector`, `restarting`, `stopping`, `stopped`, `unknown` |
| `ferrospot_service_state_seconds` | gauge | `service` | Seconds since it last went up or down |
| `ferrospot_service_restarts_total` | counter | `service` | New processes seen, looked at every 5 s from the first scrape on (a crash loop faster than that counts less) |
| `ferrospot_service_last_exit_code` | gauge | `service` | Exit code of the last exit; 128 + N when signal N ended it (143 = SIGTERM) |
| `ferrospot_feed_connected` | gauge | | 1 while the server is connected to the MQTT broker |
| `ferrospot_feed_connects_total` | counter | | Broker connections made (more than one: it reconnected) |
| `ferrospot_feed_messages_total` | counter | `service` | Status messages from `mmdvm-host`, `dmr-gateway`, `ysf-gateway` |
| `ferrospot_modem_connected` | gauge | | 1 while MMDVM-Host has the modem open without a problem |
| `ferrospot_modem_mode` | gauge | `mode` | 1 for MMDVM-Host's mode: `idle`, `lockout`, `error`, `DMR`, `YSF`, `D-Star`, `P25`, `NXDN`, `POCSAG`, `FM`, `M17` |
| `ferrospot_modem_transmitting` | gauge | | 1 while the hotspot transmits: a network call on air, or an RF call in duplex |
| `ferrospot_modem_receiving` | gauge | | 1 while an RF call is on air |
| `ferrospot_mode_enabled` | gauge | `mode` | 1 for modes switched on in the config |
| `ferrospot_mode_fault` | gauge | `mode` | 1 when an enabled mode can't work (modem closed or failed, mode unsupported, MMDVM-Host in error) |
| `ferrospot_calls_total` | counter | `mode`, `source` | Calls started; `source` is `rf` or `net` |
| `ferrospot_call_ends_total` | counter | `mode`, `source`, `reason` | Calls ended: `end`, `lost`, `timeout` (watchdog), `rejected`, `superseded` |
| `ferrospot_call_seconds_total` | counter | `mode`, `source` | Airtime of the ended calls, as MMDVM-Host measured it |
| `ferrospot_calls_active` | gauge | `mode`, `source` | Calls on air now |
| `ferrospot_last_call_end_timestamp_seconds` | gauge | `mode`, `source` | When the last call ended (last heard) |
| `ferrospot_last_call_ber_percent` | gauge | `mode`, `source` | Bit error rate of the last call, where reported |
| `ferrospot_last_call_rssi_dbm` | gauge | `mode` | Average RSSI of the last RF call, where the modem reports it |
| `ferrospot_dmr_network_logged_in` | gauge | `network` | 1 while DMRGateway is logged in to the configured network (e.g. `BrandMeister`) |
| `ferrospot_dmr_network_logins_total` | counter | `network` | Logins; an increase after the first is a reconnect |
| `ferrospot_dmr_network_failures_total` | counter | `network` | Logins refused or lost |
| `ferrospot_ysf_linked` | gauge | | 1 while YSFGateway is linked to a reflector |
| `ferrospot_ysf_links_total` | counter | | Links and relinks made |
| `ferrospot_ysf_link_failures_total` | counter | | Links that failed |
| `ferrospot_stream_events_total` | counter | | Events published on the live stream (`rate()` = events/s) |
| `ferrospot_sse_clients` | gauge | | Live stream clients now |
| `ferrospot_sse_clients_max` | gauge | | The limit (32) |
| `ferrospot_sse_rejected_total` | counter | | Clients turned away at a limit: the total, the viewers' share or one address's (decision 146) |
| `ferrospot_sse_dropped_events_total` | counter | | Events slow clients missed (they got a fresh snapshot instead) |
| `ferrospot_http_requests_total` | counter | `route`, `code` | Requests by route class (`health`, `auth`, `config`, `status`, `stream`, `metrics`, `api_other`, `web`) and status class (`2xx` ...) |
| `ferrospot_http_request_duration_seconds` | histogram | `route` | Time to the response headers (buckets 5 ms to 10 s) |
| `ferrospot_login_failures_total` | counter | `reason` | Failed sign-ins: `password`, `setup_code`, `rate_limited` (counts only, no names or addresses) |
| `ferrospot_hostfile_updated_timestamp_seconds` | gauge | `file` | When the copy in use was downloaded (`dmr_ids`, `talkgroups`) |
| `ferrospot_hostfile_checked_timestamp_seconds` | gauge | `file` | When the upstream last confirmed or replaced it |
| `ferrospot_hostfile_entries` | gauge | `file` | Entries in the copy in use |
| `ferrospot_hostfile_fetches_total` | counter | `file`, `result` | Download attempts: `updated`, `not_modified`, `failed` |
| `ferrospot_hostfile_last_fetch_success` | gauge | `file` | 1 when the last attempt worked, 0 when it failed |

Not yet exported: the modem firmware version (its description string names
the firmware author's callsign, so it needs parsing into a version first),
the M17 gateway (#275), and per-reflector YSF labels.

## Example scrape configs

Prometheus, scraping from an allowed address:

```yaml
scrape_configs:
  - job_name: ferrospot
    scrape_interval: 30s
    static_configs:
      - targets: ["hotspot.lan:8080"]
```

Over HTTPS (with `redirect_http`, or when only HTTPS is reachable):

```yaml
  - job_name: ferrospot
    scheme: https
    tls_config:
      server_name: hotspot.example.org   # a name on the certificate
    static_configs:
      - targets: ["192.168.1.50:443"]
```

Grafana Alloy on the hotspot itself (`allow = ["127.0.0.1"]`), as on the
maintainer's Pi 5 test bed:

```alloy
prometheus.scrape "ferrospot" {
  targets         = [{"__address__" = "127.0.0.1:443", "__scheme__" = "https"}]
  scrape_interval = "30s"
  tls_config {
    server_name = "hotspot.example.org"
  }
  forward_to = [prometheus.remote_write.default.receiver]
}
```

## Example alerts

```yaml
groups:
  - name: ferrospot
    rules:
      - alert: FerroSpotDown
        expr: up{job="ferrospot"} == 0
        for: 10m
      - alert: FerroSpotModemLost
        expr: ferrospot_modem_connected == 0
        for: 5m
      - alert: FerroSpotModeFault
        expr: ferrospot_mode_fault == 1
        for: 5m
      - alert: FerroSpotBrandMeisterNotLoggedIn
        expr: ferrospot_dmr_network_logged_in{network=~"BM|BrandMeister"} == 0
        for: 10m
      - alert: FerroSpotServiceFlapping
        expr: increase(ferrospot_service_restarts_total[15m]) > 3
      - alert: FerroSpotDmrIdsStale
        expr: time() - ferrospot_hostfile_checked_timestamp_seconds{file="dmr_ids"} > 3 * 86400
      - alert: FerroSpotLoginFailures
        expr: increase(ferrospot_login_failures_total{reason="password"}[1h]) > 20
```

## Cost

Measured on the floor-board class (NFR-1): see the PR for #299 part A1 and
[`resource-budgets.toml`](resource-budgets.toml). Counting happens as events
arrive (an atomic add or a short lock); a scrape reads five 35-byte s6
status files, three small `/proc/self` files and the snapshot, and writes
about 12 KiB of text. Nothing runs while nobody scrapes, apart from the
counters; the restart sampler starts with the first scrape and stops when
the metrics are turned off.
