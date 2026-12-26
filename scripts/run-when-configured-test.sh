#!/bin/sh
# Unit tests for rootfs/usr/local/lib/ferrospot/run-when-configured: it idles
# without an INI, waits for the MQTT broker named in the INI, gives up after
# FSP_BROKER_WAIT seconds, waits for a serial modem port that is missing,
# and then starts the program with the INI.
# `bash` (the TCP probe), `sleep` and the program are stubs on PATH; nothing
# connects anywhere. Fold into scripts/shell-tests.sh once #99 lands.
# Usage: scripts/run-when-configured-test.sh
# shellcheck disable=SC2016 # stub bodies are single-quoted on purpose
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
script="$root/rootfs/usr/local/lib/ferrospot/run-when-configured"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
failures=0

fail() {
	failures=$((failures + 1))
	echo "FAIL: $*" >&2
	sed 's/^/    | /' "$work/out" >&2 || true
}

# stubs <broker up after N probes>: fresh stub directory and probe counter.
stubs() {
	rm -rf "${work:?}/bin" "${work:?}/probes"
	mkdir -p "$work/bin"
	: >"$work/probes"
	# The probe: records host and port, succeeds from probe number $1 on.
	cat >"$work/bin/bash" <<-EOF
		#!/bin/sh
		echo "\$3 \$4" >>"$work/probes"
		[ "\$(wc -l <"$work/probes")" -ge $1 ]
	EOF
	printf '#!/bin/sh\necho "sleep $*" >>"%s/sleeps"\n' "$work" >"$work/bin/sleep"
	printf '#!/bin/sh\necho "started $*"\n' >"$work/bin/Prog"
	chmod +x "$work/bin/bash" "$work/bin/sleep" "$work/bin/Prog"
	: >"$work/sleeps"
}

run() {
	rc=0
	PATH="$work/bin:$PATH" sh "$script" "$@" >"$work/out" 2>&1 </dev/null || rc=$?
}

ini() {
	printf '[General]\nCallsign=N0CALL\n\n[MQTT]\n%s\nPort=%s\nAuth=1\n\n[Other]\nHost=wrong\n' \
		"$1" "$2" >"$work/test.ini"
}

# No INI: idle, never probe.
stubs 1
run "$work/missing.ini" Prog
if grep -q 'waiting for' "$work/out" && grep -q '^sleep infinity$' "$work/sleeps" &&
		[ ! -s "$work/probes" ]; then
	:
else
	fail "idles without an INI"
fi

# Broker already up: one probe at Host/Port from [MQTT], then start.
stubs 1
ini Host=127.0.0.1 1883
run "$work/test.ini" Prog -x
if [ "$rc" -eq 0 ] && grep -qx "started -x $work/test.ini" "$work/out" &&
		[ "$(cat "$work/probes")" = "127.0.0.1 1883" ] && [ ! -s "$work/sleeps" ]; then
	:
else
	fail "starts at once when the broker is up"
fi

# Gateways call the key Address.
stubs 1
ini Address=10.0.0.5 1884
run "$work/test.ini" Prog
if [ "$(cat "$work/probes")" = "10.0.0.5 1884" ]; then
	:
else
	fail "reads Address for the gateways"
fi

# Broker up on the fourth probe: waits, then starts.
stubs 4
ini Host=127.0.0.1 1883
run "$work/test.ini" Prog
if [ "$(wc -l <"$work/probes")" -eq 4 ] && [ "$(wc -l <"$work/sleeps")" -eq 3 ] &&
		grep -q '^started' "$work/out"; then
	:
else
	fail "waits for the broker"
fi

# Broker never up: gives up after FSP_BROKER_WAIT s (5 probes a second) and starts anyway.
stubs 1000
ini Host=127.0.0.1 1883
FSP_BROKER_WAIT=2 run "$work/test.ini" Prog
if [ "$(wc -l <"$work/probes")" -eq 10 ] && grep -q 'not reachable after 2 s' "$work/out" &&
		grep -q '^started' "$work/out"; then
	:
else
	fail "gives up and starts anyway"
fi

# FSP_BROKER_WAIT=0, or no [MQTT] section: no wait at all.
stubs 1000
ini Host=127.0.0.1 1883
FSP_BROKER_WAIT=0 run "$work/test.ini" Prog
if [ ! -s "$work/probes" ] && grep -q '^started' "$work/out"; then
	:
else
	fail "FSP_BROKER_WAIT=0 disables the wait"
fi
stubs 1000
printf '[General]\nCallsign=N0CALL\n' >"$work/test.ini"
run "$work/test.ini" Prog
if [ ! -s "$work/probes" ] && grep -q '^started' "$work/out"; then
	:
else
	fail "no [MQTT] section, no wait"
fi

# A port that is not a number is ignored rather than passed to the probe.
stubs 1000
ini Host=127.0.0.1 '1883;x'
run "$work/test.ini" Prog
if [ ! -s "$work/probes" ]; then
	:
else
	fail "ignores a non-numeric port"
fi

# A bad FSP_BROKER_WAIT falls back to the default instead of failing.
stubs 1
ini Host=127.0.0.1 1883
FSP_BROKER_WAIT=abc run "$work/test.ini" Prog
if [ "$rc" -eq 0 ] && grep -q '^started' "$work/out"; then
	:
else
	fail "bad FSP_BROKER_WAIT falls back"
fi

# modem_ini <port> [protocol]: an MMDVM-Host INI with a serial modem and no broker.
modem_ini() {
	printf '[General]\nCallsign=N0CALL\n\n[Modem]\nProtocol=%s\nUARTPort=%s\nUARTSpeed=115200\n' \
		"${2:-uart}" "$1" >"$work/test.ini"
}

# The modem's port exists (a by-id link, followed): no wait, no message.
stubs 1
: >"$work/ttyUSB0"
ln -s "$work/ttyUSB0" "$work/by-id-modem"
modem_ini "$work/by-id-modem"
run "$work/test.ini" Prog
if [ "$rc" -eq 0 ] && grep -q '^started' "$work/out" && [ ! -s "$work/sleeps" ] &&
		! grep -q 'modem port' "$work/out"; then
	:
else
	fail "starts at once when the modem port exists"
fi

# The port is missing: says so once, waits (2 s steps), starts when it appears.
stubs 1
rm -f "$work/ttyUSB0"
# This sleep stub makes the port appear on its third call.
printf '#!/bin/sh\necho "sleep $*" >>"%s/sleeps"\n[ "$(wc -l <"%s/sleeps")" -lt 3 ] || : >"%s/ttyUSB0"\n' \
	"$work" "$work" "$work" >"$work/bin/sleep"
run "$work/test.ini" Prog
if [ "$rc" -eq 0 ] && grep -q '^started' "$work/out" &&
		[ "$(grep -c "modem port $work/by-id-modem doesn't exist" "$work/out")" -eq 1 ] &&
		grep -q 'host-prep' "$work/out" && grep -q 'modem port .* appeared' "$work/out" &&
		[ "$(grep -c '^sleep 2$' "$work/sleeps")" -eq 3 ]; then
	:
else
	fail "waits for a missing modem port"
fi

# A null modem, or an INI without [Modem] (the gateways): no port check.
stubs 1
modem_ini "$work/nowhere" null
run "$work/test.ini" Prog
if grep -q '^started' "$work/out" && [ ! -s "$work/sleeps" ]; then
	:
else
	fail "no port check without a serial modem"
fi

if [ "$failures" -ne 0 ]; then
	echo "$failures run-when-configured check(s) failed" >&2
	exit 1
fi
echo "run-when-configured: all checks passed"
