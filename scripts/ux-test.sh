#!/bin/sh
# Run the end-to-end UX suite (web/e2e, issue #95) against a built image.
# Starts six instances of the image on a private network (simulator with busy
# traffic, first start, invalid config, a writable first start for the
# operator journey, a simulator under /ferrospot behind Caddy, #205, and a
# simulator whose station default turns callsign lookup links off, #304), then
# runs Playwright inside the pinned Playwright image, which reaches them only
# over HTTP, like a phone on the Pi's network.
# Usage: scripts/ux-test.sh <image> [playwright test arguments...]
# Env: ENGINE=docker|podman, UX_SIM_SPEED (default 8), UX_SOAK_SECONDS
#      (default: the PR length in web/e2e/budgets.ts).
# Needs web/node_modules (cd web && npm ci). Report: web/playwright-report/.
set -eu

if [ "$#" -lt 1 ]; then
	echo "Usage: $0 <image> [playwright test arguments...]" >&2
	exit 2
fi
image=$1
shift

engine=${ENGINE:-$(command -v docker >/dev/null 2>&1 && echo docker || echo podman)}
# Same tag as scripts/screenshots.sh, pinned by its multi-arch index digest so
# arm64 machines run it natively (emulated timings are meaningless). Must match
# @playwright/test in web/package.json, whose version picks the browser build.
playwright=mcr.microsoft.com/playwright:v1.66.1-noble@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199
# The reverse proxy for the base-path run (#205 part B), by its multi-arch
# index digest.
caddy=docker.io/library/caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
root=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=/dev/null # lib/fsp-auth.sh, checked on its own
. "$root/scripts/lib/fsp-auth.sh"
speed=${UX_SIM_SPEED:-8}
case "$speed" in
	'' | 0* | *[!0-9]*)
		echo "FAIL: UX_SIM_SPEED must be a positive integer (got: $speed)" >&2
		exit 2
		;;
esac
soak=${UX_SOAK_SECONDS:-}
case "$soak" in
	'') ;;
	0* | *[!0-9]*)
		echo "FAIL: UX_SOAK_SECONDS must be a positive integer (got: $soak)" >&2
		exit 2
		;;
esac
[ -d "$root/web/node_modules/@playwright/test" ] || {
	echo "FAIL: run 'npm ci' in web/ first" >&2
	exit 2
}

id=$$
net="fsp-ux-$id"
tmp=$(mktemp -d)
uid=$(id -u)
userns=
case $engine in
*podman*) [ "$uid" -eq 0 ] || userns=--userns=keep-id ;;
esac

# shellcheck disable=SC2329 # invoked by the EXIT trap below
cleanup() {
	for n in sim fresh invalid journey proxied nolookup caddy; do
		"$engine" rm -f "fsp-ux-$n-$id" >/dev/null 2>&1 || true
	done
	"$engine" rm -f "fsp-ux-runner-$id" >/dev/null 2>&1 || true
	"$engine" network rm "$net" >/dev/null 2>&1 || true
	rm -rf "$tmp"
}
trap cleanup EXIT

# Config directories: none, a syntax mistake, an empty writable one, and the
# simulator's with the station's lookup default off (#304).
mkdir -p "$tmp/fresh" "$tmp/invalid" "$tmp/journey" "$tmp/nolookup"
printf '\n[web]\nlookup = "off"\n' | cat "$root/examples/simulator.toml" - >"$tmp/nolookup/simulator.toml"
printf '[station]\ncallsign = "N0CALL"\ndmr_id = 1234567\nduplex = false\n\n[modem\nkind = "null"\n' \
	>"$tmp/invalid/ferrospot.toml"
chmod 755 "$tmp/fresh" "$tmp/invalid" "$tmp/nolookup"
chmod 644 "$tmp/invalid/ferrospot.toml" "$tmp/nolookup/simulator.toml"
# The container user (uid 1000) writes the journey's config.
chmod 777 "$tmp/journey"

"$engine" network create "$net" >/dev/null

# start <name> <config dir> <mode> [extra run options...]
# The runner reaches each instance over the private network, so FerroSpot
# listens beyond loopback; before its admin account exists that needs the
# override (#81, decision 41). The suite creates the accounts (#10).
# Nothing is published on the host, and the network is torn down afterwards.
start() {
	n="fsp-ux-$1-$id"
	dir=$2
	mode=$3
	shift 3
	"$engine" run -d --name "$n" --network "$net" \
		-e FSP_LISTEN=0.0.0.0:8080 -e FSP_ALLOW_UNAUTHENTICATED_NETWORK=1 \
		-e FSP_ALLOWED_HOSTS="$n,127.0.0.1" \
		-v "$dir:/config:$mode" "$@" "$image" >/dev/null
}
start sim "$root/examples" ro \
	-e FSP_SIMULATOR=1 -e FSP_SIM_SPEED="$speed" -e FSP_SIM_SEED=7 \
	-e FSP_CONFIG=/config/simulator.toml
start fresh "$tmp/fresh" ro
start invalid "$tmp/invalid" ro
start journey "$tmp/journey" rw
# Real-time traffic (the image default, a call every ~16 s), not UX_SIM_SPEED:
# its tests need only a few calls, and a second busy simulator would take CPU
# from the perf budgets measured on sim. Seed 7 starts its third call at 36 s
# and in its first hour never leaves N0CALL (no link) as the Now card's last
# caller for more than 35 s; the e2e waits allow 60 s.
start nolookup "$tmp/nolookup" ro \
	-e FSP_SIMULATOR=1 -e FSP_SIM_SPEED=1 -e FSP_SIM_SEED=7 \
	-e FSP_CONFIG=/config/simulator.toml
# The simulator under /ferrospot (#205 part B), reached only through Caddy,
# which it trusts as a proxy (every private range: on this network that is
# Caddy and the runner). Later -e values win over start()'s.
start proxied "$root/examples" ro \
	-e FSP_SIMULATOR=1 -e FSP_SIM_SPEED="$speed" -e FSP_SIM_SEED=7 \
	-e FSP_CONFIG=/config/simulator.toml -e FSP_BASE_PATH=/ferrospot \
	-e FSP_TRUSTED_PROXIES=10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fd00::/8 \
	-e FSP_ALLOWED_HOSTS="fsp-ux-caddy-$id,fsp-ux-proxied-$id,127.0.0.1"
# :8080 passes /ferrospot through (base_path); :8081 strips /edge in front of
# it and says so in X-Forwarded-Prefix, as docs/reverse-proxy.md shows.
mkdir -p "$tmp/caddy"
cat >"$tmp/caddy/Caddyfile" <<CADDY
{
	admin off
	auto_https off
}
:8080 {
	handle /ferrospot* {
		reverse_proxy fsp-ux-proxied-$id:8080
	}
	respond 404
}
:8081 {
	handle_path /edge/* {
		reverse_proxy fsp-ux-proxied-$id:8080 {
			header_up X-Forwarded-Prefix /edge
		}
	}
	respond 404
}
CADDY
chmod 755 "$tmp/caddy"
chmod 644 "$tmp/caddy/Caddyfile"
"$engine" run -d --name "fsp-ux-caddy-$id" --network "$net" \
	-v "$tmp/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" "$caddy" >/dev/null

# Headless (NFR-1): the image has no display stack or browser of its own.
# shellcheck disable=SC2016 # expands inside the container
"$engine" exec "fsp-ux-sim-$id" sh -c '
	for b in Xorg X Xwayland weston cage chromium chromium-browser firefox epiphany; do
		if command -v "$b" >/dev/null 2>&1; then echo "FAIL: image contains $b" >&2; exit 1; fi
	done' || exit 1
echo "ok: image has no display stack or browser"

# First-run setup codes (#10): the suite creates each admin account with the
# code from its log, as a person would, and a random password for this run.
codes=
for n in sim fresh invalid journey proxied nolookup; do
	i=0
	until code=$(fsp_setup_code "$engine" "fsp-ux-$n-$id") && [ -n "$code" ]; do
		i=$((i + 1))
		[ "$i" -lt 60 ] || {
			echo "FAIL: no setup code in the log of $n" >&2
			exit 1
		}
		sleep 1
	done
	codes="$codes -e FSP_UX_$(printf '%s' "$n" | tr '[:lower:]' '[:upper:]')_CODE=$code"
done

status=0
# shellcheck disable=SC2086 # $userns is one option or nothing; $codes is -e options
"$engine" run --rm --name "fsp-ux-runner-$id" --network "$net" --shm-size=1g --init \
	$userns --user "${uid}:$(id -g)" \
	--cap-drop=ALL --security-opt=no-new-privileges:true \
	-e HOME=/tmp -e CI="${CI:-}" -e UX_SOAK_SECONDS="$soak" \
	-e FSP_UX_PASSWORD="$FSP_TEST_PASSWORD" $codes \
	-e FSP_UX_SIM="http://fsp-ux-sim-$id:8080" \
	-e FSP_UX_FRESH="http://fsp-ux-fresh-$id:8080" \
	-e FSP_UX_INVALID="http://fsp-ux-invalid-$id:8080" \
	-e FSP_UX_JOURNEY="http://fsp-ux-journey-$id:8080" \
	-e FSP_UX_PROXIED="http://fsp-ux-caddy-$id:8080/ferrospot" \
	-e FSP_UX_NOLOOKUP="http://fsp-ux-nolookup-$id:8080" \
	-e FSP_UX_PROXIED_EDGE="http://fsp-ux-caddy-$id:8081/edge/ferrospot" \
	-v "$root/web:/work" -w /work \
	"$playwright" node node_modules/@playwright/test/cli.js test "$@" || status=$?

# CI asks no real server for the reflector lists (#741): the journey, the one
# instance without the simulator's config, applies configs that turn the
# download off (web/e2e/journey.e2e.ts), so its updater never made a request.
# The network can't be internal: YSFGateway waits for DNS of its startup
# reflector before it starts.
refl=/data/hostfiles/reflectors-status.json
# shellcheck disable=SC2016 # expands inside the container
case $("$engine" exec "fsp-ux-journey-$id" sh -c 'if [ -e "$1" ]; then cat "$1"; else echo absent; fi' sh "$refl" 2>&1) in
absent) echo "ok: the journey asked no server for the reflector lists" ;;
*)
	echo "FAIL: the journey's reflector updater ran, or $refl can't be checked:" >&2
	"$engine" exec "fsp-ux-journey-$id" cat "$refl" >&2 || true
	status=1
	;;
esac

if [ "$status" -ne 0 ]; then
	for n in sim fresh invalid journey proxied nolookup caddy; do
		echo "--- logs: $n" >&2
		"$engine" logs "fsp-ux-$n-$id" 2>&1 | tail -20 >&2 || true
	done
fi
echo "report: web/playwright-report/index.html"
exit "$status"
