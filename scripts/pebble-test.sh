#!/bin/sh
# Run the ACME tests (#100) against Pebble, Let's Encrypt's test server, and
# a Knot DNS server that accepts RFC 2136 updates signed with a test TSIG
# key. Nothing here talks to the real Let's Encrypt.
#
# usage: scripts/pebble-test.sh [command...]
# Without a command it runs the pebble_ tests; with one (e.g. `cargo llvm-cov
# -p ferrospot --summary-only`) it runs that with the same environment.
# Needs Docker. On Linux (CI) both containers use host networking; elsewhere
# (Docker Desktop) they share a private network and publish their ports.
# Uses ports 5002 (HTTP-01 answers), 5300 (DNS) and 14000 (ACME) on the host.
set -eu
cd "$(dirname "$0")/.."

PEBBLE_IMAGE=ghcr.io/letsencrypt/pebble:2.10.3@sha256:0c81f05db371f436c97fb894bd6d2ab8fc9c8e2ce40f8bef8a8e15941bcd75ef
KNOT_IMAGE=docker.io/cznic/knot:v3.6.3@sha256:6cba878086fbf555ab19cfd3eed4991caf2521373c23fee495e33550e7ffb775
# A fresh TSIG key for this run only.
TSIG_SECRET=$(head -c 32 /dev/urandom | base64 | tr -d '\n')

fixtures="$PWD/crates/ferrospot/tests/acme"
work=$(mktemp -d)
name="fsp-acme-$$"

trap 'docker rm -f "$name-pebble" "$name-knot" >/dev/null 2>&1 || true
	docker network rm "$name" >/dev/null 2>&1 || true
	rm -rf "$work"' EXIT

cp "$fixtures/example.test.zone" "$fixtures/pebble-config.json" "$work/"
sed "s|@TSIG_SECRET@|$TSIG_SECRET|" "$fixtures/knot.conf" >"$work/knot.conf"
chmod 0755 "$work"
chmod 0644 "$work"/*

id=$(docker create "$PEBBLE_IMAGE")
docker cp "$id:/test/certs/pebble.minica.pem" "$work/pebble-ca.pem" >/dev/null
docker rm "$id" >/dev/null

if [ "$(uname -s)" = Linux ]; then
	docker run -d --name "$name-knot" --network host -v "$work:/config:ro" \
		"$KNOT_IMAGE" knotd -c /config/knot.conf >/dev/null
	docker run -d --name "$name-pebble" --network host \
		-e PEBBLE_VA_NOSLEEP=1 -e PEBBLE_WFE_NONCEREJECT=0 -e PEBBLE_AUTHZREUSE=0 \
		-v "$work/pebble-config.json:/config/pebble.json:ro" \
		"$PEBBLE_IMAGE" -config /config/pebble.json -dnsserver 127.0.0.1:5300 >/dev/null
	http01_ip=127.0.0.1
else
	docker network create --subnet 172.30.99.0/24 "$name" >/dev/null
	docker run -d --name "$name-knot" --network "$name" --ip 172.30.99.2 \
		-p 5300:5300/tcp -v "$work:/config:ro" \
		"$KNOT_IMAGE" knotd -c /config/knot.conf >/dev/null
	docker run -d --name "$name-pebble" --network "$name" -p 14000:14000 \
		--add-host host.docker.internal:host-gateway \
		-e PEBBLE_VA_NOSLEEP=1 -e PEBBLE_WFE_NONCEREJECT=0 -e PEBBLE_AUTHZREUSE=0 \
		-v "$work/pebble-config.json:/config/pebble.json:ro" \
		"$PEBBLE_IMAGE" -config /config/pebble.json -dnsserver 172.30.99.2:5300 >/dev/null
	# Pebble reaches this machine's HTTP-01 answers through the gateway.
	http01_ip=$(docker run --rm --network "$name" --add-host host.docker.internal:host-gateway \
		"$KNOT_IMAGE" getent ahostsv4 host.docker.internal | awk 'NR == 1 {print $1}')
	if [ -z "$http01_ip" ]; then
		echo "pebble-test: can't find the Docker host's address" >&2
		exit 1
	fi
fi

for _ in $(seq 1 60); do
	if curl -fsS --cacert "$work/pebble-ca.pem" https://127.0.0.1:14000/dir >/dev/null 2>&1; then
		break
	fi
	sleep 0.5
done
curl -fsS --cacert "$work/pebble-ca.pem" https://127.0.0.1:14000/dir >/dev/null

export FSP_PEBBLE_DIRECTORY=https://127.0.0.1:14000/dir
# Pebble runs on loopback, which directory_url refuses without this opt-in.
export FSP_ACME_ALLOW_PRIVATE_DIRECTORY=1
export FSP_PEBBLE_CA="$work/pebble-ca.pem"
export FSP_PEBBLE_HTTP_PORT=5002
export FSP_TEST_DNS=127.0.0.1:5300
export FSP_TEST_TSIG_SECRET="$TSIG_SECRET"
export FSP_TEST_HTTP01_IP="$http01_ip"

status=0
if [ "$#" -eq 0 ]; then
	set -- cargo test -p ferrospot --locked pebble_ -- --test-threads=1 --nocapture
fi
"$@" || status=$?
if [ "$status" != 0 ]; then
	echo "--- pebble log" >&2
	docker logs "$name-pebble" 2>&1 | tail -50 >&2
	echo "--- knot log" >&2
	docker logs "$name-knot" 2>&1 | tail -30 >&2
fi
exit "$status"
