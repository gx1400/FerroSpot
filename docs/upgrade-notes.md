# Upgrade notes

FerroSpot updates itself, and an update needs no manual steps (NFR-12).
This page lists the few changes where an update can still change how
the hotspot behaves for an existing install. Each note says who is
affected, what changes and how to keep the old behaviour. The newest note
is first.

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
