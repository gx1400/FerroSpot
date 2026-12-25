#!/bin/sh
# Smoke-test a built image: starts it, checks the API answers, services run
# under s6 as non-root, and stops it cleanly.
# Usage: scripts/smoke-test.sh <image> [port]
# Env: ENGINE=docker|podman (default: docker if present, else podman)
#      FSP_RUN_OPTS: extra `run` options, e.g. the floor board's limits:
#      "--memory 256m --memory-swap 256m --cpus 1 --pids-limit 256"
set -eu

image=$1
port=${2:-18080}
engine=${ENGINE:-$(command -v docker >/dev/null 2>&1 && echo docker || echo podman)}
name="fsp-smoke-$$"
# shellcheck source=/dev/null # lib/fsp-auth.sh, checked on its own
. "$(dirname "$0")/lib/fsp-auth.sh"
jar=$(mktemp)
api="http://127.0.0.1:${port}"

# s6-overlay needs /run owned by the container user; the engines spell that
# differently and each refuses the other's option.
case $engine in
*podman*) run_owner=U ;;
*) run_owner=uid=1000,gid=1000 ;;
esac

run_c() {
	# shellcheck disable=SC2086 # FSP_RUN_OPTS holds several options
	"$engine" run ${FSP_RUN_OPTS:-} "$@"
}

cleanup() {
	"$engine" rm -f "$name" >/dev/null 2>&1 || true
	rm -f "$jar"
}
trap cleanup EXIT

fail() {
	echo "FAIL: $*" >&2
	"$engine" logs "$name" 2>&1 | tail -40 >&2 || true
	# Who runs what, who owns the broker's files, and any AppArmor confinement.
	# shellcheck disable=SC2016 # variables expand inside the container's sh
	"$engine" exec "$name" sh -c '
		id
		ls -lan /run/ferrospot /run/ferrospot/mosquitto
		for p in /proc/[0-9]*; do
			printf "%s uid=%s apparmor=%s %s\n" "${p#/proc/}" \
				"$(awk "/^Uid:/ { print \$2 }" "$p/status")" \
				"$(cat "$p/attr/current" 2>/dev/null)" "$(tr "\0" " " <"$p/cmdline")"
		done' >&2 2>&1 || true
	exit 1
}

# Host networking, as in production, on non-default ports so a broker or API
# already running on the test machine can't collide with the container's.
# Hardened like compose.example.yaml: read-only root, no capabilities.
run_c -d --name "$name" --network host \
	--cap-drop=ALL \
	--security-opt=no-new-privileges:true \
	--read-only \
	-e S6_READ_ONLY_ROOT=1 \
	--tmpfs "/run:rw,exec,nosuid,nodev,size=64m,${run_owner}" \
	--tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777 \
	-e FSP_LISTEN="127.0.0.1:${port}" -e FSP_MQTT_PORT="${MQTT_PORT:-18830}" \
	"$image" >/dev/null

i=0
until curl -fsS "http://127.0.0.1:${port}/api/v1/health" >/dev/null 2>&1; do
	i=$((i + 1))
	[ "$i" -lt 30 ] || fail "API did not answer on port ${port}"
	sleep 1
done
echo "ok: API health"

# Login (#10): signed out, only health and sign-in answer; the first visitor
# creates the admin with the setup code from the log.
code=$(curl -s -o /dev/null -w '%{http_code}' "${api}/api/v1/status")
[ "$code" = 401 ] || fail "GET /api/v1/status without a session: HTTP ${code}, expected 401"
csrf=$(fsp_sign_in "$engine" "$name" "$api" "$jar") || fail "first-run admin setup"
[ -n "$csrf" ] || fail "no CSRF token after setup"
"$engine" exec "$name" stat -c %a /data/secrets/accounts.json | grep -qx 600 ||
	fail "account file is not mode 600"
echo "ok: login required; admin created with the setup code"

code=$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: rebind.example:80' "http://127.0.0.1:${port}/api/v1/config")
[ "$code" = 403 ] || fail "foreign Host header not rejected (HTTP ${code})"
echo "ok: foreign Host header rejected"

curl -fsS "http://127.0.0.1:${port}/" | grep -q '<div id="root">' || fail "web UI not served"
echo "ok: web UI"

uid=$("$engine" exec "$name" id -u)
[ "$uid" != "0" ] || fail "container runs as root"
echo "ok: non-root (uid ${uid})"

# s6-overlay-suexec must keep its setuid bit; nothing else may have one.
suid=$("$engine" exec "$name" sh -c 'find / -xdev -perm /6000 2>/dev/null || true')
extra=$(printf '%s\n' "$suid" | grep -v '/s6-overlay-suexec$' || true)
[ -z "$extra" ] || fail "unexpected SUID/SGID entries in runtime image: ${extra}"
[ -n "$suid" ] || fail "s6-overlay-suexec lost its setuid bit"
echo "ok: no SUID/SGID entries besides s6-overlay-suexec"

sleep 3 # let a crash-looping service show itself
for svc in mosquitto ferrospot mmdvm-host dmrgateway ysfgateway mmdvm-display m17-gateway; do
	st=$("$engine" exec "$name" /command/s6-svstat -o up,updownfor "/run/service/${svc}") ||
		fail "no status for ${svc}"
	# shellcheck disable=SC2086 # split "up updownfor" into $1 $2
	set -- $st
	[ "$1" = true ] && [ "$2" -ge 2 ] || fail "service ${svc} not stable (up=$1, ${2}s)"
done
echo "ok: s6 services up and stable"

# The services after mosquitto start once it listens (#477).
"$engine" exec "$name" /command/s6-svstat -o ready /run/service/mosquitto | grep -qx true ||
	fail "mosquitto never reported ready to s6"
echo "ok: the broker reports ready to s6"

# The API reads the same supervisor state (#115). No config yet: the broker
# runs, the radio programs idle until one is saved.
services=$(curl -fsS -b "$jar" "${api}/api/v1/services") || fail "GET /api/v1/services"
for pair in mosquitto:running mmdvm-host:waiting_for_config dmrgateway:waiting_for_config \
	ysfgateway:waiting_for_config mmdvm-display:waiting_for_config m17-gateway:waiting_for_config; do
	printf '%s' "$services" | grep -q "\"name\":\"${pair%%:*}\",\"state\":\"${pair#*:}\"" ||
		fail "API reports ${pair%%:*} not ${pair#*:}: ${services}"
done
echo "ok: API reports the services' run state"

for bin in MMDVM-Host DMRGateway YSFGateway MMDVM-Display dstargateway m17-gateway ferrospot ferrospot-sim mosquitto_passwd \
	/usr/local/lib/ferrospot/mosquitto; do
	"$engine" exec "$name" sh -c "command -v ${bin}" >/dev/null || fail "missing ${bin}"
done
echo "ok: binaries present"

# YSFGateway's FCS room list (#142), where the rendered INI points.
"$engine" exec "$name" sh -c 'grep -q "^FCS[0-9]\{5\};" /usr/local/share/ysfgateway/FCSRooms.txt' ||
	fail "missing FCS rooms file /usr/local/share/ysfgateway/FCSRooms.txt"
echo "ok: FCS rooms file present"

# DStarGateway's voice announcements (decision 79), and no libcurl: its
# host-file download is a stub, so the library must not be needed.
"$engine" exec "$name" sh -c 'test -s /usr/local/share/dstargateway.d/en_GB.ambe && test -s /usr/local/share/dstargateway.d/en_GB.indx' ||
	fail "missing DStarGateway voice files in /usr/local/share/dstargateway.d"
"$engine" exec "$name" sh -c 'ls /usr/lib/*/libcurl* 2>/dev/null' | grep -q . &&
	fail "the image ships libcurl, which nothing should need"
echo "ok: DStarGateway data present, no libcurl"
# m17-gateway's voice clips (decision 51): it won't start without AudioDir.
"$engine" exec "$name" sh -c 'test -s /usr/local/share/m17-gateway/audio/speak.index' ||
	fail "missing m17-gateway audio /usr/local/share/m17-gateway/audio"
echo "ok: m17-gateway audio present"
# The notice that m17-gateway is built from changed source (Apache-2.0
# §4(b)): its licence and every FerroSpot patch applied to it.
"$engine" exec "$name" sh -c 'test -s /usr/share/doc/m17-gateway/LICENSE &&
	ls /usr/share/doc/m17-gateway/patches/*.patch >/dev/null' ||
	fail "missing m17-gateway licence or patch notice in /usr/share/doc/m17-gateway"
echo "ok: m17-gateway licence and patches present"

ENGINE=$engine sh "$(dirname "$0")/mqtt-acl-test.sh" "$name" "${MQTT_PORT:-18830}" ||
	fail "MQTT ACL checks"

wait_api() {
	i=0
	until curl -fsS "http://127.0.0.1:${port}/api/v1/health" >/dev/null 2>&1; do
		i=$((i + 1))
		[ "$i" -lt 30 ] || fail "API did not answer after $1"
		sleep 1
	done
}

# Older versions kept rendered INI files, with passwords, in /data. An upgrade
# must delete them, and only them. The same restart checks that with an external
# broker the embedded one never starts: its directory is created at its start.
# No download of the reflector lists either: CI asks no real server (#741).
external='[mqtt]
mode = "external"
host = "127.0.0.1"
port = 9
[hostfiles.reflectors]
enabled = false'
{
	"$engine" exec "$name" cat /usr/share/ferrospot/examples/ferrospot.toml
	echo "$external"
} | curl -fsS -b "$jar" -H "X-CSRF-Token: ${csrf}" -X PUT -H 'Content-Type: application/toml' \
	--data-binary @- "${api}/api/v1/config" >/dev/null ||
	fail "config with an external broker not applied"
"$engine" exec "$name" sh -c 'mkdir -p /data/rendered && cd /data/rendered &&
	echo Password=x >DMRGateway.ini && echo mine >notes.txt'
# The radio's id (#181) is made on the first start and kept in /data.
radio_id=$("$engine" exec "$name" cat /data/radio-id) || fail "no radio id in /data"
"$engine" exec "$name" stat -c %a /data/radio-id | grep -qx 600 || fail "radio id file is not mode 600"
"$engine" restart -t 20 "$name" >/dev/null || fail "container did not restart"
wait_api "a restart"
# Sessions live in memory; the admin account in /data survives the restart.
"$engine" logs "$name" 2>&1 | grep -c 'Setup code:' | grep -qx 1 ||
	fail "a setup code was printed again although the admin exists"
csrf=$(fsp_sign_in "$engine" "$name" "$api" "$jar") || fail "sign-in after a restart"
echo "ok: the admin account survives a restart"
[ "$("$engine" exec "$name" cat /data/radio-id)" = "$radio_id" ] || fail "the radio id changed in a restart"
curl -fsS -b "$jar" "${api}/api/v1/status" | grep -q "\"radio_id\":\"${radio_id}\"" ||
	fail "the status does not carry the radio id"
echo "ok: the radio id survives a restart"
"$engine" exec "$name" test ! -e /data/rendered/DMRGateway.ini ||
	fail "old rendered INI file still in /data/rendered"
"$engine" exec "$name" test -e /data/rendered/notes.txt || fail "deleted a file it did not write"
echo "ok: old rendered files removed from /data"
"$engine" exec "$name" test -f /run/ferrospot/rendered/MMDVM-Host.ini || fail "nothing rendered"
"$engine" exec "$name" test ! -e /run/ferrospot/mosquitto ||
	fail "embedded broker started although the config uses an external one"
echo "ok: embedded broker stays off with an external one"

"$engine" stop -t 20 "$name" >/dev/null || fail "container did not stop cleanly"
echo "ok: clean stop"

# Compose files written before the read-only root existed must still start.
"$engine" rm -f "$name" >/dev/null 2>&1 || true
run_c -d --name "$name" --network host \
	--cap-drop=ALL --security-opt=no-new-privileges:true \
	-e FSP_LISTEN="127.0.0.1:${port}" -e FSP_MQTT_PORT="${MQTT_PORT:-18830}" \
	"$image" >/dev/null
i=0
until curl -fsS "http://127.0.0.1:${port}/api/v1/health" >/dev/null 2>&1; do
	i=$((i + 1))
	[ "$i" -lt 30 ] || fail "API did not answer without the read-only options"
	sleep 1
done
echo "ok: starts without the read-only and tmpfs options"
"$engine" stop -t 20 "$name" >/dev/null || fail "container did not stop cleanly"

# A non-loopback FSP_LISTEN without the override: the server refuses it once
# (exit 78) and its finish script keeps it down instead of restarting it every
# second, while the broker and the radio services keep running.
"$engine" rm -f "$name" >/dev/null 2>&1 || true
run_c -d --name "$name" --network host \
	--cap-drop=ALL --security-opt=no-new-privileges:true \
	-e FSP_LISTEN="0.0.0.0:${port}" -e FSP_MQTT_PORT="${MQTT_PORT:-18830}" \
	-e FSP_CONFIG=/usr/share/ferrospot/examples/simulator.toml \
	"$image" >/dev/null
i=0
until "$engine" logs "$name" 2>&1 | grep -q 'staying down until'; do
	i=$((i + 1))
	[ "$i" -lt 30 ] || fail "ferrospot did not stay down on a refused FSP_LISTEN"
	sleep 1
done
sleep 5 # s6 restarts a service after 1 s: give a restart loop time to show
logs=$("$engine" logs "$name" 2>&1)
n=$(printf '%s\n' "$logs" | grep -c 'refusing to listen on 0.0.0.0' || true)
[ "$n" = 1 ] || fail "refusal logged ${n} times, expected once"
n=$(printf '%s\n' "$logs" | grep -c 'staying down until' || true)
[ "$n" = 1 ] || fail "stay-down message logged ${n} times, expected once"
st=$("$engine" exec "$name" /command/s6-svstat -o up,exitcode /run/service/ferrospot) ||
	fail "no status for ferrospot"
[ "$st" = "false 78" ] || fail "ferrospot not down with exit code 78 (${st})"
for svc in mosquitto mmdvm-host dmrgateway ysfgateway; do
	st=$("$engine" exec "$name" /command/s6-svstat -o up,updownfor "/run/service/${svc}") ||
		fail "no status for ${svc}"
	# shellcheck disable=SC2086 # split "up updownfor" into $1 $2
	set -- $st
	[ "$1" = true ] && [ "$2" -ge 5 ] || fail "service ${svc} not stable (up=$1, ${2}s)"
done
! curl -fsS "http://127.0.0.1:${port}/api/v1/health" >/dev/null 2>&1 ||
	fail "API answers on a refused FSP_LISTEN"
# render-config runs with the same environment and must still render.
"$engine" exec "$name" test -f /run/ferrospot/rendered/MMDVM-Host.ini ||
	fail "nothing rendered with a refused FSP_LISTEN"
echo "ok: refused FSP_LISTEN logged once, server stays down, radio services run"
"$engine" stop -t 20 "$name" >/dev/null || fail "container did not stop cleanly"

# Simulator: null-modem config + FSP_SIMULATOR=1. Simulated calls must reach
# the live status API through the embedded broker and the feed. Apart from a
# tmpfs on /run/ferrospot, as older compose files have, it has no hardening
# options.
"$engine" rm -f "$name" >/dev/null 2>&1 || true
run_c -d --name "$name" --network host --tmpfs /run/ferrospot:mode=1777 \
	-e FSP_LISTEN="127.0.0.1:${port}" -e FSP_MQTT_PORT="${MQTT_PORT:-18830}" \
	-e FSP_SIMULATOR=1 -e FSP_CONFIG=/usr/share/ferrospot/examples/simulator.toml \
	"$image" >/dev/null
wait_calls() {
	wait_api "a start"
	fsp_sign_in "$engine" "$name" "$api" "$jar" >/dev/null || fail "sign-in"
	i=0
	until curl -fsS -b "$jar" "${api}/api/v1/status" 2>/dev/null |
		grep -q '"last_heard":\[{'; do
		i=$((i + 1))
		[ "$i" -lt 45 ] || fail "no simulated calls in /api/v1/status after 45 s"
		sleep 1
	done
}
wait_calls
echo "ok: simulated traffic reaches the live status feed"

# The rendered INI files hold passwords: in memory, private, and rebuilt when a
# restart empties the tmpfs.
check_private() {
	for path in rendered:700 rendered/MMDVM-Host.ini:600 mosquitto:700 mosquitto/passwd:600; do
		mode=$("$engine" exec "$name" stat -c %a "/run/ferrospot/${path%:*}") ||
			fail "/run/ferrospot/${path%:*} is missing"
		[ "$mode" = "${path#*:}" ] || fail "/run/ferrospot/${path%:*} has mode ${mode}"
	done
	fs=$("$engine" exec "$name" stat -f -c %T /run/ferrospot/rendered)
	[ "$fs" = tmpfs ] || fail "rendered files are on ${fs}, expected tmpfs"
	"$engine" exec "$name" test ! -e /data/rendered || fail "/data/rendered exists"
}
check_private
"$engine" exec "$name" touch /run/ferrospot/rendered/sentinel
"$engine" restart -t 20 "$name" >/dev/null || fail "simulator container did not restart"
wait_calls
check_private
"$engine" exec "$name" test ! -e /run/ferrospot/rendered/sentinel || fail "the tmpfs survived a restart"
echo "ok: rendered files stay in memory, and the services recover after a restart"
# With a config the feed connects at once: on neither start may it have
# tried before the broker listened (#477). The log holds both starts.
! "$engine" logs "$name" 2>&1 | grep -q 'broker connection error' ||
	fail "a service connected before the broker listened (#477)"
echo "ok: no refused broker connection on either start"

"$engine" stop -t 20 "$name" >/dev/null || fail "simulator container did not stop cleanly"

# Updating the image must not need new container options: without a tmpfs,
# everything works from the container's /dev/shm.
"$engine" rm -f "$name" >/dev/null 2>&1 || true
run_c -d --name "$name" --network host \
	-e FSP_LISTEN="127.0.0.1:${port}" -e FSP_MQTT_PORT="${MQTT_PORT:-18830}" \
	-e FSP_SIMULATOR=1 -e FSP_CONFIG=/usr/share/ferrospot/examples/simulator.toml \
	"$image" >/dev/null
for start in first second; do
	wait_calls
	check_private
	dirs=$("$engine" exec "$name" sh -c 'ls -d /dev/shm/ferrospot.*' | wc -l)
	[ "$dirs" -eq 1 ] || fail "${dirs} directories in /dev/shm after the ${start} start"
	[ "$start" = second ] || "$engine" restart -t 20 "$name" >/dev/null ||
		fail "container without a tmpfs did not restart"
done
echo "ok: works without a tmpfs, also after a restart"

# With no memory at all, nothing with a password is written. The API stays up.
"$engine" rm -f "$name" >/dev/null 2>&1 || true
run_c -d --name "$name" --network host --ipc none \
	-e FSP_LISTEN="127.0.0.1:${port}" -e FSP_MQTT_PORT="${MQTT_PORT:-18830}" \
	-e FSP_CONFIG=/usr/share/ferrospot/examples/simulator.toml "$image" >/dev/null
wait_api "a start without memory for secrets"
"$engine" logs "$name" 2>&1 | grep -q 'not writing passwords to disk' ||
	fail "no error about the missing memory"
for path in rendered mosquitto; do
	"$engine" exec "$name" test ! -e "/run/ferrospot/${path}" || fail "wrote ${path} to disk"
done
echo "ok: refuses to write passwords to disk"
"$engine" stop -t 20 "$name" >/dev/null || fail "container without memory did not stop cleanly"
# --- MQTT over TLS (#82) under the read-only root ---
# An external broker with `tls = true` makes the feed start its TLS tunnel,
# whose socket lives in a fresh directory under /tmp (a noexec tmpfs here).
# Nothing listens on the broker's ports, so the tunnel reports refused
# connections; the server must keep running without a panic.
"$engine" rm -f "$name" >/dev/null 2>&1 || true
tls_dir=$(mktemp -d)
trap 'cleanup; rm -rf "$tls_dir"' EXIT
cat "$(dirname "$0")/../examples/simulator.toml" - >"$tls_dir/ferrospot.toml" <<'EOF'

[mqtt]
mode = "external"
host = "127.0.0.1"
port = 18998
tls = true
tls_port = 18999
EOF
chmod 0755 "$tls_dir"
chmod 0644 "$tls_dir/ferrospot.toml"
run_c -d --name "$name" --network host \
	--cap-drop=ALL \
	--security-opt=no-new-privileges:true \
	--read-only \
	-e S6_READ_ONLY_ROOT=1 \
	--tmpfs "/run:rw,exec,nosuid,nodev,size=64m,${run_owner}" \
	--tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777 \
	-v "$tls_dir:/smoke-tls:ro" -e FSP_CONFIG=/smoke-tls/ferrospot.toml \
	-e FSP_LISTEN="127.0.0.1:${port}" -e FSP_MQTT_PORT="${MQTT_PORT:-18830}" \
	"$image" >/dev/null
i=0
until curl -fsS "http://127.0.0.1:${port}/api/v1/health" >/dev/null 2>&1; do
	i=$((i + 1))
	[ "$i" -lt 30 ] || fail "TLS feed: API did not answer on port ${port}"
	sleep 1
done
i=0
until "$engine" logs "$name" 2>&1 | grep -q 'feed: broker connection error'; do
	i=$((i + 1))
	[ "$i" -lt 30 ] || fail "TLS feed: no broker connection attempt after 30 s"
	sleep 1
done
# shellcheck disable=SC2016 # expands inside the container's sh
"$engine" exec "$name" sh -c 'for d in /tmp/fsp-mqtt-*; do test -d "$d" && test -S "$d/mqtt" && exit 0; done; exit 1' ||
	fail "TLS feed: no tunnel socket under /tmp"
echo "ok: TLS tunnel socket created under the read-only root"
sleep 3 # a few reconnect attempts
! "$engine" logs "$name" 2>&1 | grep -q 'panicked' || fail "TLS feed: panic in the logs"
curl -fsS "http://127.0.0.1:${port}/api/v1/health" >/dev/null || fail "TLS feed: API stopped answering"
st=$("$engine" exec "$name" /command/s6-svstat -o up,updownfor /run/service/ferrospot) ||
	fail "TLS feed: no status for ferrospot"
# shellcheck disable=SC2086 # split "up updownfor" into $1 $2
set -- $st
[ "$1" = true ] && [ "$2" -ge 3 ] || fail "TLS feed: ferrospot not stable (up=$1, ${2}s)"
echo "ok: server keeps running with an unreachable TLS broker"
"$engine" stop -t 20 "$name" >/dev/null || fail "TLS container did not stop cleanly"
# --- end MQTT over TLS ---

echo "SMOKE TEST PASSED"
