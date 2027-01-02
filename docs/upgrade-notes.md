# Upgrade notes

FerroSpot updates itself, and an update needs no manual steps (NFR-12).
This page lists the few changes where an update can still change how
the hotspot behaves for an existing install. Each note says who is
affected, what changes and how to keep the old behaviour. The newest note
is first.

## v0.1: at most 4 live streams for each signed-out address (#565)

**Who is affected:** installs with the anonymous view on (the default) whose
visitors come through a reverse proxy that isn't in `[web] trusted_proxies`.
Without a proxy, only an address with more than 4 open dashboards that
aren't signed in notices it. IPv6 addresses count by their /64, and a home
network is normally one /64: all the screens that reach the hotspot over IPv6
without signing in share the same 4 streams, while over IPv4 each has its own
4. Signing in lifts the limit.

**What changes:** visitors who aren't signed in share 24 of the 32 live
streams, and one address holds at most 4 of them, so a single visitor can't
keep you from the live view. Behind a proxy that isn't trusted, every visitor
has the proxy's address, so only 4 of them get live data at once. Signed-in
users aren't limited by this.

**To give each visitor behind your proxy their own 4:** add the proxy to
`[web] trusted_proxies` ([reverse proxy](reverse-proxy.md)).

## Since #841: `startup` is now `default_link`

**Who is affected:** installs whose config sets `[ysf] startup` or
`[dstar] startup`, and scripts that write those keys.

**What changes:** the setting is called `default_link` now. The hotspot
reads the old name as the new one, so it still links to the same
reflector, and Settings shows it as before. Updating doesn't
change `/config/ferrospot.toml`: it keeps the old name until you save
your settings from the web (any save, such as Settings, the GPS or
security settings, or *Keep after restart* on a link). That save writes
`default_link`, keeping the value and your comments. A config sent with
the old name (a script, or a Settings page opened before the update) is
saved under the new name too. Write `default_link` in new edits.

**Going back to an older image:** if the update is rolled back
automatically because the new image doesn't pass its health check
(decision 94), nothing is needed: the file still has the old name until
you save. After a save, an image from before the update doesn't know
`default_link` and refuses the config (the *unknown field* entry in the
[quick start](quick-start.md)): rename it back to `startup` by hand
before you go back.

## v0.1: the MQTT broker requires a login beyond loopback (#594)

**Who is affected:** only installs that set `FSP_MQTT_BIND` to an
address other than `127.0.0.1`, `::1` or `localhost` (a LAN address,
`0.0.0.0`, `::` or a host name) and don't set `FSP_MQTT_ALLOW_ANONYMOUS`.
The default bind is loopback, so most installs see no change.

**What changes:** a broker listening beyond loopback now refuses clients
that don't log in. Before this, `FSP_MQTT_ALLOW_ANONYMOUS` defaulted to
`true` everywhere, so anyone who could reach the port could read the
hotspot's traffic and logs (SR-9 in the [security model](security.md)).
The hotspot's own services always log in, so the dashboard, the radio and
the gateways keep working. Readers on your network that don't log in,
such as a home-automation system or a `mosquitto_sub` on another machine,
are refused. The broker's log says so at start:
`listening on '<address>' with a login required, but no
FSP_MQTT_PASSWORD_FILE is set`.

**To give those readers a login** (recommended):

1. Make a password file in `mosquitto_passwd` format, for example in the
   container:
   `podman exec -it ferrospot mosquitto_passwd -c /data/mosquitto.passwd alice`
   (`-c` creates the file; leave it out to add more users).
2. Point the broker at it: `FSP_MQTT_PASSWORD_FILE=/data/mosquitto.passwd`
   in your drop-in or compose file, and restart the container.
3. Give each reader its user name and password. With the default ACL they
   can read every service topic and publish nothing.

The names `fsp-internal`, `fsp-display` and `fsp-m17` are the hotspot's
own and are dropped from your file.

**To keep the old behaviour** (anonymous read from the network): set
`FSP_MQTT_ALLOW_ANONYMOUS=true`. The broker then logs a warning at every
start that it's listening without a login.
