#!/bin/sh
# Unit tests for the repo's shell scripts: the container helpers in
# rootfs/usr/local/lib/ferrospot/, the mosquitto s6 run script,
# scripts/upstream-refs.sh, scripts/gha-cache-prune.sh (stub gh),
# scripts/ci-changes.sh and
# scripts/screenshots.sh (its argument checks and container-engine handling,
# with stub docker and podman).
#
# Each test runs a copy of the script whose absolute container paths (/data,
# /run/ferrospot, /usr/share/ferrospot, /usr/local/lib/ferrospot) point into
# a temporary sandbox, with external commands (mosquitto_passwd, sleep, git,
# curl, the container engine) replaced by stubs on PATH. Nothing outside the
# sandbox is touched and no container is started.
#
# Usage: scripts/shell-tests.sh   (exit status 1 if any check fails)
# Stub bodies and expected output are single-quoted on purpose: their `$`
# must reach the stub or the file unexpanded.
# shellcheck disable=SC2016
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

checks=0
failures=0
current=""
sb=""
out=""
rc=0

# begin <name>: start a test with a fresh sandbox and stub directory.
begin() {
	current=$1
	sb=$(mktemp -d "$work/sb.XXXXXX")
	mkdir -p "$sb/bin" "$sb/lib" "$sb/data" "$sb/share/hostfiles"
	out="$sb/out"
}

# expect <description> <command...>: one assertion.
expect() {
	desc=$1
	shift
	checks=$((checks + 1))
	if "$@"; then
		:
	else
		failures=$((failures + 1))
		echo "FAIL: $current: $desc" >&2
		if [ -f "$out" ]; then
			sed 's/^/    | /' "$out" >&2
		fi
	fi
}

# run <command...>: run with the stubs first on PATH; output in $out, status in $rc.
run() {
	rc=0
	PATH="$sb/bin:$PATH" "$@" >"$out" 2>&1 </dev/null || rc=$?
}

status_is() { [ "$rc" -eq "$1" ]; }
has() { grep -qF -- "$2" "$1"; }
lacks() { ! grep -qF -- "$2" "$1"; }
# shellcheck disable=SC2012 # sandbox paths are plain; find -perm can't print modes portably
mode_is() { [ "$(ls -ld -- "$1" | cut -c1-10)" = "$2" ]; }
lines_matching() { grep -c -- "$2" "$1" || true; }
count_is() { [ "$(lines_matching "$1" "$2")" -eq "$3" ]; }

# stub <name> <body>: an executable sh stub on the sandbox PATH.
stub() {
	printf '#!/bin/sh\n%s\n' "$2" >"$sb/bin/$1"
	chmod +x "$sb/bin/$1"
}

# sandbox <script>: print the path of a copy that uses the sandbox paths.
sandbox() {
	copy="$sb/$(basename "$1").under-test"
	sed -e 's#^\#!/command/with-contenv sh#\#!/bin/sh#' \
		-e "s#/usr/share/ferrospot/#$sb/share/#g" \
		-e "s#/usr/local/lib/ferrospot/#$sb/lib/#g" \
		-e "s#/data/#$sb/data/#g" \
		-e "s#/run/ferrospot/#$sb/run/#g" \
		-e "s#/proc/net/#$sb/proc/#g" \
		-- "$1" >"$copy"
	chmod +x "$copy"
	# A new absolute path the rewrite misses would escape the sandbox.
	if grep -nE '(^|[ =("'"'"'])/(data|run|usr/share|usr/local)(/|$)' "$copy" >&2; then
		echo "shell-tests: $1 uses a path the sandbox does not rewrite" >&2
		exit 1
	fi
	echo "$copy"
}

# --- seed-hostfiles -----------------------------------------------------

seed() { sandbox "$root/rootfs/usr/local/lib/ferrospot/seed-hostfiles"; }
bundle() {
	printf '%s\n' "$1" >"$sb/share/hostfiles/GENERATED_AT"
	echo '{"reflectors":[]}' >"$sb/share/hostfiles/reflectors.json"
	echo '{"ysf":[]}' >"$sb/share/hostfiles/YSFHosts.json"
	echo 'attribution' >"$sb/share/hostfiles/ATTRIBUTION.txt"
}

begin "seed-hostfiles: no bundled snapshot"
s=$(seed)
run "$s"
expect "exits 0" status_is 0
expect "says so" has "$out" "no snapshot bundled"
expect "creates nothing" [ ! -e "$sb/data/hostfiles" ]

begin "seed-hostfiles: fresh /data"
s=$(seed)
bundle 2026-03-01T00:00:00Z
run "$s"
expect "exits 0" status_is 0
expect "reports install" has "$out" "installed bundled snapshot 2026-03-01T00:00:00Z"
for f in GENERATED_AT reflectors.json; do
	expect "copies $f" cmp -s "$sb/share/hostfiles/$f" "$sb/data/hostfiles/$f"
done
expect "files stay writable (0644)" mode_is "$sb/data/hostfiles/YSFHosts.json" "-rw-r--r--"
expect "skips files not bundled" [ ! -e "$sb/data/hostfiles/P25Hosts.json" ]
expect "leaves no temp files" [ -z "$(find "$sb/data/hostfiles" -name '.*' -type f)" ]

begin "seed-hostfiles: older /data is replaced"
s=$(seed)
bundle 2026-03-01T00:00:00Z
mkdir -p "$sb/data/hostfiles"
echo 2025-01-01T00:00:00Z >"$sb/data/hostfiles/GENERATED_AT"
echo old >"$sb/data/hostfiles/reflectors.json"
run "$s"
expect "exits 0" status_is 0
expect "names the old snapshot" has "$out" "(was 2025-01-01T00:00:00Z)"
expect "replaces the file" has "$sb/data/hostfiles/reflectors.json" "reflectors"

begin "seed-hostfiles: newer or equal /data is kept"
s=$(seed)
bundle 2026-03-01T00:00:00Z
mkdir -p "$sb/data/hostfiles"
echo 2026-06-01T00:00:00.5Z >"$sb/data/hostfiles/GENERATED_AT"
echo newer >"$sb/data/hostfiles/reflectors.json"
run "$s"
expect "exits 0" status_is 0
expect "keeps /data" has "$out" "keeping /data"
expect "file untouched" has "$sb/data/hostfiles/reflectors.json" "newer"
echo 2026-03-01T00:00:00Z >"$sb/data/hostfiles/GENERATED_AT"
run "$s"
expect "equal timestamp keeps /data" has "$out" "keeping /data"

begin "seed-hostfiles: fractional seconds"
s=$(seed)
bundle 2026-03-01T00:00:00.123Z
run "$s"
expect "accepts digits after the point" has "$out" "installed bundled snapshot"
begin "seed-hostfiles: bad fractional seconds"
s=$(seed)
bundle 2026-03-01T00:00:00.Z
run "$s"
expect "rejects an empty fraction" has "$out" "not a UTC timestamp"
bundle 2026-03-01T00:00:00.1aZ
run "$s"
expect "rejects a non-digit fraction" has "$out" "not a UTC timestamp"

begin "seed-hostfiles: invalid bundled timestamp"
s=$(seed)
bundle 'yesterday; rm -rf /'
run "$s"
expect "exits 0 (a failing oneshot stops the container)" status_is 0
expect "warns" has "$out" "not a UTC timestamp; not seeding"
expect "seeds nothing" [ ! -e "$sb/data/hostfiles" ]

begin "seed-hostfiles: invalid /data timestamp is re-seeded"
s=$(seed)
bundle 2026-03-01T00:00:00Z
mkdir -p "$sb/data/hostfiles"
echo 'garbage' >"$sb/data/hostfiles/GENERATED_AT"
run "$s"
expect "exits 0" status_is 0
expect "says it re-seeds" has "$out" "ignoring invalid /data GENERATED_AT"
expect "installs" has "$sb/data/hostfiles/GENERATED_AT" "2026-03-01T00:00:00Z"

begin "seed-hostfiles: symlinked /data GENERATED_AT is ignored"
s=$(seed)
bundle 2026-03-01T00:00:00Z
mkdir -p "$sb/data/hostfiles"
echo 2099-01-01T00:00:00Z >"$sb/elsewhere"
ln -s "$sb/elsewhere" "$sb/data/hostfiles/GENERATED_AT"
run "$s"
expect "installs the bundle" has "$out" "installed bundled snapshot 2026-03-01T00:00:00Z"
expect "does not write through the link" has "$sb/elsewhere" "2099"

begin "seed-hostfiles: refuses a symlinked /data/hostfiles"
s=$(seed)
bundle 2026-03-01T00:00:00Z
mkdir "$sb/target"
ln -s "$sb/target" "$sb/data/hostfiles"
run "$s"
expect "exits 1" status_is 1
expect "says why" has "$out" "refusing symlink"
expect "writes nothing through the link" [ -z "$(ls -A "$sb/target")" ]

begin "seed-hostfiles: refuses a non-directory /data/hostfiles"
s=$(seed)
bundle 2026-03-01T00:00:00Z
echo file >"$sb/data/hostfiles"
run "$s"
expect "exits 1" status_is 1
expect "says why" has "$out" "is not a directory"

begin "seed-hostfiles: skips symlinks in the bundle"
s=$(seed)
bundle 2026-03-01T00:00:00Z
echo secret >"$sb/secret"
ln -s "$sb/secret" "$sb/share/hostfiles/NXDNHosts.json"
run "$s"
expect "exits 0" status_is 0
expect "does not copy the link target" [ ! -e "$sb/data/hostfiles/NXDNHosts.json" ]

begin "seed-hostfiles: symlinked bundled GENERATED_AT"
s=$(seed)
echo 2026-03-01T00:00:00Z >"$sb/ts"
ln -s "$sb/ts" "$sb/share/hostfiles/GENERATED_AT"
run "$s"
expect "treated as no snapshot" has "$out" "no snapshot bundled"

# --- init-mqtt-secret ---------------------------------------------------

secret_init() { sandbox "$root/rootfs/usr/local/lib/ferrospot/init-mqtt-secret"; }

begin "init-mqtt-secret: generates a secret"
s=$(secret_init)
run "$s"
f="$sb/data/secrets/mqtt-internal.pass"
expect "exits 0" status_is 0
expect "32 bytes" [ "$(wc -c <"$f" | tr -d ' ')" -eq 32 ]
expect "alphanumeric only" [ -z "$(LC_ALL=C tr -d 'A-Za-z0-9' <"$f")" ]
expect "mode 0600" mode_is "$f" "-rw-------"
d="$sb/data/secrets/mqtt-display.pass"
expect "display secret: 32 bytes" [ "$(wc -c <"$d" | tr -d ' ')" -eq 32 ]
expect "display secret: mode 0600" mode_is "$d" "-rw-------"
expect "display secret differs" [ "$(cat "$d")" != "$(cat "$f")" ]
r="$sb/data/secrets/dstar-remote.pass"
expect "D-Star remote secret: 32 bytes" [ "$(wc -c <"$r" | tr -d ' ')" -eq 32 ]
expect "D-Star remote secret: mode 0600" mode_is "$r" "-rw-------"
m="$sb/data/secrets/mqtt-m17.pass"
expect "m17 secret: 32 bytes" [ "$(wc -c <"$m" | tr -d ' ')" -eq 32 ]
expect "m17 secret: mode 0600" mode_is "$m" "-rw-------"
expect "m17 secret differs" [ "$(cat "$m")" != "$(cat "$f")" ] && [ "$(cat "$m")" != "$(cat "$d")" ]
expect "leaves no temp file" [ "$(find "$sb/data/secrets" -type f | wc -l | tr -d ' ')" -eq 4 ]

begin "init-mqtt-secret: keeps an existing secret"
s=$(secret_init)
mkdir -p "$sb/data/secrets"
printf 'keepme' >"$sb/data/secrets/mqtt-internal.pass"
printf 'keepme-too' >"$sb/data/secrets/mqtt-display.pass"
run "$s"
expect "exits 0" status_is 0
expect "unchanged" [ "$(cat "$sb/data/secrets/mqtt-internal.pass")" = keepme ]
expect "display secret unchanged" [ "$(cat "$sb/data/secrets/mqtt-display.pass")" = keepme-too ]

begin "init-mqtt-secret: adds the display secret to an older /data"
s=$(secret_init)
mkdir -p "$sb/data/secrets"
printf 'keepme' >"$sb/data/secrets/mqtt-internal.pass"
run "$s"
expect "exits 0" status_is 0
expect "internal secret unchanged" [ "$(cat "$sb/data/secrets/mqtt-internal.pass")" = keepme ]
expect "display secret created" [ "$(wc -c <"$sb/data/secrets/mqtt-display.pass" | tr -d ' ')" -eq 32 ]

begin "init-mqtt-secret: replaces an empty secret"
s=$(secret_init)
mkdir -p "$sb/data/secrets"
: >"$sb/data/secrets/mqtt-internal.pass"
run "$s"
expect "exits 0" status_is 0
expect "now 32 bytes" [ "$(wc -c <"$sb/data/secrets/mqtt-internal.pass" | tr -d ' ')" -eq 32 ]

# --- /data not writable (rootless Podman ownership, #188) ----------------

# Root can write anywhere, so these checks only mean something as a normal user.
if [ "$(id -u)" -ne 0 ]; then
	for script in init-mqtt-secret seed-hostfiles; do
		for mode in 0500 0000; do
			begin "$script: /data mode $mode"
			s=$(sandbox "$root/rootfs/usr/local/lib/ferrospot/$script")
			bundle 2026-03-01T00:00:00Z
			chmod "$mode" "$sb/data"
			run "$s"
			chmod 0700 "$sb/data"
			expect "exits 1" status_is 1
			expect "names the cause" has "$out" "$script: /data is missing or not writable by uid $(id -u)"
			expect "gives the fix" has "$out" "podman unshare chown -R $(id -u):$(id -g) config data backup"
			expect "no mkdir error" lacks "$out" "cannot create directory"
			expect "writes nothing" [ -z "$(ls -A "$sb/data")" ]
		done
	done
	begin "init-mqtt-secret: /data missing"
	s=$(secret_init)
	rmdir "$sb/data"
	run "$s"
	expect "exits 1" status_is 1
	expect "names the cause" has "$out" "/data is missing or not writable"
else
	echo "shell-tests: running as root, skipping the unwritable /data checks" >&2
fi

# --- deploy/ferrospot.container -----------------------------------------

# The quadlet is the recommended install: keep it as hardened as
# compose.example.yaml, loopback by default, and restarted by systemd.
begin "quadlet: same hardening as compose.example.yaml"
q="$root/deploy/ferrospot.container"
for line in 'ReadOnly=true' 'NoNewPrivileges=true' 'DropCapability=ALL' \
	'PidsLimit=256' 'Network=host' 'GroupAdd=keep-groups' \
	'Tmpfs=/run:rw,exec,nosuid,nodev,size=64m,U' \
	'Tmpfs=/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777' \
	'AddDevice=/dev/ttyAMA0:/dev/ttyAMA0' 'Environment=S6_READ_ONLY_ROOT=1' \
	'Environment=FSP_LISTEN=127.0.0.1:8080' 'Restart=always' \
	'WantedBy=default.target'; do
	expect "has $line" grep -qxF -- "$line" "$q"
done
for vol in config data backup; do
	expect "mounts /$vol" grep -qxF -- "Volume=%h/ferrospot/$vol:/$vol" "$q"
done
expect "LAN override stays commented out" \
	[ -z "$(grep -E '^Environment=FSP_(ALLOW_UNAUTHENTICATED_NETWORK|ALLOWED_HOSTS)' "$q" || true)" ]
expect "no privileged mode" lacks "$q" "privileged"
expect "compose has the same image" has "$root/compose.example.yaml" \
	"image: $(sed -n 's/^Image=//p' "$q")"
# The host's time zone for a display's clock (#220), in both, and an image
# whose /etc/localtime is a plain file for compose's mount to land on.
expect "quadlet passes the host's time zone" grep -qxF -- 'Timezone=local' "$q"
expect "compose mounts the host's localtime" \
	grep -qxF -- '      - /etc/localtime:/etc/localtime:ro' "$root/compose.example.yaml"
expect "image's /etc/localtime is a plain file" \
	grep -qF -- 'cp /usr/share/zoneinfo/Etc/UTC /etc/localtime' "$root/Dockerfile"
# Automatic updates with rollback (#190): the label, a health check that runs
# the image's own binary without a shell, and a start held until healthy.
expect "quadlet turns auto-update on" grep -qxF -- 'AutoUpdate=registry' "$q"
expect "quadlet's health check runs ferrospot --health-check" grep -qxF -- \
	'HealthCmd=["/usr/local/bin/ferrospot", "--health-check"]' "$q"
expect "the image installs ferrospot where the health check runs it" \
	grep -qF -- '"/out/usr/local/bin/$b"' "$root/Dockerfile"
expect "quadlet's start waits for healthy" grep -qxF -- 'Notify=healthy' "$q"

# --- run-when-configured ------------------------------------------------

begin "run-when-configured: waits without an INI"
s=$(sandbox "$root/rootfs/usr/local/lib/ferrospot/run-when-configured")
stub sleep 'echo "sleep-stub $*"'
stub Prog 'echo "prog-stub $*"'
run "$s" "$sb/data/rendered/Prog.ini" Prog --flag
expect "exits 0" status_is 0
expect "says it waits" has "$out" "Prog: waiting for $sb/data/rendered/Prog.ini"

begin "run-when-configured: names the INI, not a wrapper"
s=$(sandbox "$root/rootfs/usr/local/lib/ferrospot/run-when-configured")
stub sleep 'echo "sleep-stub $*"'
run "$s" "$sb/data/rendered/YSFGateway.ini" /some/wrapper YSFGateway
expect "says YSFGateway waits" has "$out" "YSFGateway: waiting for $sb/data/rendered/YSFGateway.ini (not configured yet)"
expect "not the wrapper" lacks "$out" "wrapper"
expect "idles with sleep infinity" has "$out" "sleep-stub infinity"
expect "does not start the program" lacks "$out" "prog-stub"

begin "run-when-configured: starts with the INI, through backoff-wait"
s=$(sandbox "$root/rootfs/usr/local/lib/ferrospot/run-when-configured")
cp "$root/rootfs/usr/local/lib/ferrospot/backoff-wait" "$sb/lib/"
stub sleep 'echo "sleep-stub $*"'
stub Prog 'echo "prog-stub $*"'
mkdir -p "$sb/data/rendered" "$sb/svc"
: >"$sb/data/rendered/Prog.ini"
rc=0
(cd "$sb/svc" && PATH="$sb/bin:$PATH" FSP_LIB_DIR="$sb/lib" "$s" "$sb/data/rendered/Prog.ini" Prog --flag) >"$out" 2>&1 || rc=$?
expect "exits 0" status_is 0
expect "passes args then the INI" has "$out" "prog-stub --flag $sb/data/rendered/Prog.ini"
expect "does not sleep" lacks "$out" "sleep-stub"
# A back-off recorded by backoff-finish is waited out first (#742).
stub date 'echo 1000'
echo "3 8 1006" >"$sb/svc/backoff"
rc=0
(cd "$sb/svc" && PATH="$sb/bin:$PATH" FSP_LIB_DIR="$sb/lib" "$s" "$sb/data/rendered/Prog.ini" Prog) >"$out" 2>&1 || rc=$?
expect "waits the back-off out" has "$out" "Prog: stopped 3 times in a row; trying again in 6 s"
expect "sleeps the rest" has "$out" "sleep-stub 6"
expect "then starts it" has "$out" "prog-stub $sb/data/rendered/Prog.ini"

begin "dstargateway-log: after render-config, which needs /run/ferrospot empty (#634)"
d6="$root/rootfs/etc/s6-overlay/s6-rc.d/dstargateway-log"
expect "depends on render-config" test -f "$d6/dependencies.d/render-config"
expect "consumes dstargateway" has "$d6/consumer-for" dstargateway

begin "run-when-configured: service run scripts use it"
for svc in dmrgateway mmdvm-host ysfgateway; do
	expect "$svc run script" has "$root/rootfs/etc/s6-overlay/s6-rc.d/$svc/run" \
		'/usr/local/lib/ferrospot/run-when-configured "${FSP_RENDERED_DIR:-/run/ferrospot/rendered}/'
done

# --- mmdvm-display run script --------------------------------------------

display_run() {
	stub sleep 'echo "sleep-stub $*"'
	printf '#!/bin/sh\necho "rwc-stub $*"\n' >"$sb/lib/run-when-configured"
	chmod +x "$sb/lib/run-when-configured"
	mkdir -p "$sb/run/rendered"
	sandbox "$root/rootfs/etc/s6-overlay/s6-rc.d/mmdvm-display/run"
}

begin "mmdvm-display run script: no display idles in run-when-configured"
s=$(display_run)
run env -u FSP_RENDERED_DIR -u FSP_I2C_DEVICE "$s"
expect "exits 0" status_is 0
expect "hands the INI to run-when-configured" has "$out" "rwc-stub $sb/run/rendered/MMDVM-Display.ini MMDVM-Display"

begin "mmdvm-display run script: an OLED without its device idles"
s=$(display_run)
printf '[General]\nDisplay=OLED\n' >"$sb/run/rendered/MMDVM-Display.ini"
run env -u FSP_RENDERED_DIR FSP_I2C_DEVICE="$sb/no-such-i2c" "$s"
expect "exits 0" status_is 0
expect "says why" has "$out" "cannot use $sb/no-such-i2c, so the OLED stays dark"
expect "sleeps instead of crash-looping" has "$out" "sleep-stub infinity"
expect "does not start it" lacks "$out" "rwc-stub"

begin "mmdvm-display run script: an OLED with its device starts"
s=$(display_run)
printf '[General]\nDisplay=OLED\n' >"$sb/run/rendered/MMDVM-Display.ini"
: >"$sb/i2c"
run env -u FSP_RENDERED_DIR FSP_I2C_DEVICE="$sb/i2c" "$s"
expect "exits 0" status_is 0
expect "starts it" has "$out" "rwc-stub $sb/run/rendered/MMDVM-Display.ini MMDVM-Display"

begin "mmdvm-display run script: a Nextion on the modem's header starts"
s=$(display_run)
printf '[General]\nDisplay=Nextion\n\n[MQTT]\nPort=1883\n\n[Nextion]\nPort=modem\nSpeed=9600\n' >"$sb/run/rendered/MMDVM-Display.ini"
run env -u FSP_RENDERED_DIR -u FSP_I2C_DEVICE "$s"
expect "exits 0" status_is 0
expect "starts it" has "$out" "rwc-stub $sb/run/rendered/MMDVM-Display.ini MMDVM-Display"
expect "does not sleep" lacks "$out" "sleep-stub"

begin "mmdvm-display run script: a Nextion without its serial device idles"
s=$(display_run)
printf '[General]\nDisplay=Nextion\n\n[MQTT]\nPort=1883\n\n[Nextion]\nPort=%s\n' "$sb/no-such-tty" >"$sb/run/rendered/MMDVM-Display.ini"
run env -u FSP_RENDERED_DIR -u FSP_I2C_DEVICE "$s"
expect "exits 0" status_is 0
expect "says why" has "$out" "cannot use $sb/no-such-tty, so the Nextion stays dark"
expect "sleeps instead of crash-looping" has "$out" "sleep-stub infinity"
expect "does not start it" lacks "$out" "rwc-stub"

begin "mmdvm-display run script: a Nextion with its serial device starts"
s=$(display_run)
: >"$sb/tty"
printf '[General]\nDisplay=Nextion\n\n[MQTT]\nPort=1883\n\n[Nextion]\nPort=%s\n' "$sb/tty" >"$sb/run/rendered/MMDVM-Display.ini"
run env -u FSP_RENDERED_DIR -u FSP_I2C_DEVICE "$s"
expect "exits 0" status_is 0
expect "starts it" has "$out" "rwc-stub $sb/run/rendered/MMDVM-Display.ini MMDVM-Display"

# --- m17-gateway run script ---------------------------------------------

m17_run() {
	stub sleep 'echo "sleep-stub $*"'
	printf '#!/bin/sh\necho "rwc-stub $*"\necho "rwc-tz ${TZ-unset}"\n' >"$sb/lib/run-when-configured"
	chmod +x "$sb/lib/run-when-configured"
	mkdir -p "$sb/run/rendered" "$sb/dev/snd"
	: >"$sb/dev/spidev0.0"
	: >"$sb/dev/gpiochip0"
	sandbox "$root/rootfs/etc/s6-overlay/s6-rc.d/m17-gateway/run"
}

# m17_ini <spi device>: a rendered m17-gateway.ini using that SPI device.
m17_ini() {
	printf '[MQTT]\nHost=127.0.0.1\nPort=1883\n\n[Modem]\nType=sx1255\nSPIDevice=%s\nGPIOChip=gpiochip0\n' "$1" \
		>"$sb/run/rendered/m17-gateway.ini"
}

begin "m17-gateway run script: no M17 idles in run-when-configured"
s=$(m17_run)
run env -u FSP_RENDERED_DIR FSP_DEV_DIR="$sb/dev" "$s"
expect "exits 0" status_is 0
expect "hands the INI to run-when-configured" has "$out" "rwc-stub $sb/run/rendered/m17-gateway.ini m17-gateway -config"

begin "m17-gateway run script: the radio with its devices starts"
s=$(m17_run)
m17_ini "$sb/dev/spidev0.0"
run env -u FSP_RENDERED_DIR FSP_DEV_DIR="$sb/dev" TZ=America/Chicago "$s"
expect "exits 0" status_is 0
expect "starts it" has "$out" "rwc-stub $sb/run/rendered/m17-gateway.ini m17-gateway -config"
expect "does not sleep" lacks "$out" "sleep-stub"
# The container may have the host's zone (#220); the log stays UTC (#694).
expect "logs in UTC whatever the host's zone" has "$out" "rwc-tz UTC"

for missing in spi gpio snd; do
	begin "m17-gateway run script: without its $missing device it idles"
	s=$(m17_run)
	m17_ini "$sb/dev/spidev0.0"
	want="cannot use"
	case $missing in
	spi) m17_ini "$sb/dev/no-such-spidev" ;;
	gpio) rm -f "$sb/dev/gpiochip0" ;;
	snd)
		rmdir "$sb/dev/snd"
		want="no $sb/dev/snd"
		;;
	esac
	run env -u FSP_RENDERED_DIR FSP_DEV_DIR="$sb/dev" "$s"
	expect "exits 0" status_is 0
	expect "says why" has "$out" "$want"
	expect "sleeps instead of crash-looping" has "$out" "sleep-stub infinity"
	expect "does not start it" lacks "$out" "rwc-stub"
done

# An unlisted reflector (#742): m17-gateway would exit at once and s6 restart
# it every 2 s. m17_linked <name> [override file]: the INI linked to <name>,
# with $sb/hosts as its host file.
m17_linked() {
	m17_ini "$sb/dev/spidev0.0"
	printf '\n[Reflector]\nName=%s\nModule=C\nHostFile=%s\n' "$1" "$sb/hosts" \
		>>"$sb/run/rendered/m17-gateway.ini"
	if [ -n "${2:-}" ]; then
		printf 'OverrideHostFile=%s\n' "$2" >>"$sb/run/rendered/m17-gateway.ini"
	fi
	printf '# M17-SEC 192.0.2.9 17000\nM17-TWO 192.0.2.8\nM17-M17 192.0.2.10 17000\n' >"$sb/hosts"
}
# In the service directory, where the run script keeps reflector-wait.
m17_go() {
	mkdir -p "$sb/svc"
	rc=0
	(cd "$sb/svc" && PATH="$sb/bin:$PATH" env -u FSP_RENDERED_DIR FSP_DEV_DIR="$sb/dev" "$s") >"$out" 2>&1 </dev/null || rc=$?
}

begin "m17-gateway run script: a listed reflector starts"
s=$(m17_run)
m17_linked M17-M17
m17_go
expect "exits 0" status_is 0
expect "starts it" has "$out" "rwc-stub $sb/run/rendered/m17-gateway.ini m17-gateway -config"
expect "says nothing" lacks "$out" "isn't in"
expect "does not sleep" lacks "$out" "sleep-stub"

begin "m17-gateway run script: an unlisted reflector waits, not restarts"
s=$(m17_run)
m17_linked M17-SEC
# The third look finds it, as after a list refresh.
stub sleep 'echo "sleep-stub $* marker=$(cat reflector-wait)"
n=$(dirname "$0")/naps
echo x >>"$n"
[ "$(wc -l <"$n")" -lt 2 ] || echo "M17-SEC 192.0.2.9 17000" >>"$(dirname "$0")/../hosts"'
# A stale marker from an earlier wait is replaced.
mkdir -p "$sb/svc"
echo M17-OLD >"$sb/svc/reflector-wait"
m17_go
expect "exits 0" status_is 0
expect "names the reflector while it waits" count_is "$out" "marker=M17-SEC$" 2
expect "clears it before starting" [ ! -e "$sb/svc/reflector-wait" ]
expect "says why once" count_is "$out" "reflector M17-SEC isn't in the M17 reflector list $sb/hosts, so M17 stays off" 1
expect "a comment or a short line doesn't list it" [ "$(wc -l <"$sb/bin/naps")" -eq 2 ]
expect "looks every minute" count_is "$out" "sleep-stub 60" 2
expect "says when it starts" has "$out" "reflector M17-SEC is in the list now; starting"
expect "then starts it" has "$out" "rwc-stub $sb/run/rendered/m17-gateway.ini m17-gateway -config"

begin "m17-gateway run script: a failed wait exits instead of spinning"
s=$(m17_run)
m17_linked M17-SEC
stub sleep 'echo "sleep-stub $*"; exit 1'
m17_go
expect "exits 1" status_is 1
expect "says why once" count_is "$out" "isn't in the M17 reflector list" 1
expect "one wait" count_is "$out" "sleep-stub 60" 1
expect "does not start it" lacks "$out" "rwc-stub"

begin "m17-gateway run script: your own list counts (OverrideHostFile)"
s=$(m17_run)
m17_linked M17-OWN "$sb/own-hosts"
printf 'M17-OWN	198.51.100.7 17000\n' >"$sb/own-hosts"
m17_go
expect "starts it" has "$out" "rwc-stub $sb/run/rendered/m17-gateway.ini m17-gateway -config"
expect "says nothing" lacks "$out" "isn't in"

begin "m17-gateway run script: RF only (no reflector) isn't checked"
s=$(m17_run)
m17_linked ""
rm -f "$sb/hosts"
m17_go
expect "starts it" has "$out" "rwc-stub $sb/run/rendered/m17-gateway.ini m17-gateway -config"
expect "does not sleep" lacks "$out" "sleep-stub"

# --- wait-for-dns -------------------------------------------------------

# dns <failures>: stubs for a resolver that fails <failures> lookups, then
# answers. Each lookup is logged with the state file's contents at the time.
dns() {
	printf '%s\n' "$1" >"$sb/bin/fail-left"
	stub timeout '[ "$1" = 10 ] || exit 9
shift
exec "$@"'
	stub getent 'd=$(dirname "$0")
echo "getent $* state=$(cat "$d/../state" 2>/dev/null || echo none)" >>"$d/getent.log"
n=$(cat "$d/fail-left")
[ "$n" -eq 0 ] && exit 0
echo $((n - 1)) >"$d/fail-left"
exit 2'
	stub sleep 'echo "sleep-stub $*"'
	stub Prog 'echo "prog-stub $*"'
	sandbox "$root/rootfs/usr/local/lib/ferrospot/wait-for-dns"
}
# ysf_ini <fcs-enable>: a YSFGateway INI with the FCS network on or off.
ysf_ini() {
	printf '[YSF Network]\nEnable=1\n\n[FCS Network]\nEnable=%s\nPort=42001\n' "$1" >"$sb/YSF.ini"
}
glog() { echo "$sb/bin/getent.log"; }

begin "wait-for-dns: FCS off needs no lookup"
s=$(dns 5)
ysf_ini 0
run "$s" "$sb/state" Prog --flag "$sb/YSF.ini"
expect "exits 0" status_is 0
expect "execs the program with args and INI" has "$out" "prog-stub --flag $sb/YSF.ini"
expect "looks nothing up" [ ! -e "$(glog)" ]
expect "does not wait" lacks "$out" "waiting"
expect "no state file" [ ! -e "$sb/state" ]

begin "wait-for-dns: DNS already up"
s=$(dns 0)
ysf_ini 1
echo stale >"$sb/state"
run "$s" "$sb/state" Prog "$sb/YSF.ini"
expect "exits 0" status_is 0
expect "looks up FCS999 once" count_is "$(glog)" "getent ahosts fcs999.xreflector.net" 1
expect "execs the program" has "$out" "prog-stub $sb/YSF.ini"
expect "does not wait" lacks "$out" "waiting"
expect "does not sleep" lacks "$out" "sleep-stub"
expect "removes a stale state file" [ ! -e "$sb/state" ]

begin "wait-for-dns: waits for DNS, then starts"
s=$(dns 3)
ysf_ini 1
run "$s" "$sb/state" Prog "$sb/YSF.ini"
expect "exits 0" status_is 0
expect "says what it waits for" has "$out" "Prog: waiting for DNS: fcs999.xreflector.net"
expect "says it once" count_is "$out" "waiting for DNS" 1
expect "backs off 1 s" has "$out" "sleep-stub 1"
expect "then 2 s" has "$out" "sleep-stub 2"
expect "two pauses" count_is "$out" "sleep-stub" 2
expect "four lookups" count_is "$(glog)" "getent" 4
expect "state file names the host while waiting" count_is "$(glog)" "state=fcs999.xreflector.net" 3
expect "says when DNS is ready" has "$out" "Prog: DNS ready: fcs999.xreflector.net resolves after 3 s"
expect "then execs the program" has "$out" "prog-stub $sb/YSF.ini"
expect "removes the state file" [ ! -e "$sb/state" ]

begin "wait-for-dns: backoff is capped and the log reminds"
s=$(dns 12)
ysf_ini 1
run "$s" "$sb/state" Prog "$sb/YSF.ini"
expect "exits 0" status_is 0
expect "never sleeps more than 60 s" lacks "$out" "sleep-stub 64"
expect "sleeps 60 s five times" count_is "$out" "sleep-stub 60$" 5
expect "reminds after 5 minutes" has "$out" "Prog: still waiting for DNS: fcs999.xreflector.net (303 s)"
expect "reminds once in 6 minutes" count_is "$out" "still waiting" 1
expect "starts at the end" has "$out" "prog-stub"

begin "wait-for-dns: a stop from s6 ends the wait"
s=$(dns 99)
ysf_ini 1
# The first pause gets the TERM s6-svc sends to the run script.
stub sleep 'kill -TERM "$PPID"
exec /bin/sleep 5'
run "$s" "$sb/state" Prog "$sb/YSF.ini"
expect "exits 143" status_is 143
expect "removes the state file" [ ! -e "$sb/state" ]
expect "does not start the program" lacks "$out" "prog-stub"

begin "ysfgateway run script: waits for DNS, clears a stale state file"
s=$(sandbox "$root/rootfs/etc/s6-overlay/s6-rc.d/ysfgateway/run")
printf '#!/bin/sh\necho "rwc-stub $*"\n' >"$sb/lib/run-when-configured"
chmod +x "$sb/lib/run-when-configured"
mkdir "$sb/svc"
echo stale >"$sb/svc/dns-wait"
rc=0
(cd "$sb/svc" && env -u FSP_RENDERED_DIR "$s") >"$out" 2>&1 || rc=$?
expect "exits 0" status_is 0
expect "chains wait-for-dns with the state file" has "$out" \
	"rwc-stub $sb/run/rendered/YSFGateway.ini $sb/lib/wait-for-dns $sb/svc/dns-wait YSFGateway"
expect "removes the stale state file" [ ! -e "$sb/svc/dns-wait" ]

# --- backoff-finish and backoff-wait (#742) -------------------------------

# finish <exit code> <signal>: run backoff-finish in $sb/svc at Unix time
# $sb/bin/now.
finish() {
	rc=0
	(cd "$sb/svc" && PATH="$sb/bin:$PATH" "$root/rootfs/usr/local/lib/ferrospot/backoff-finish" "$@") >"$out" 2>&1 || rc=$?
}
at() {
	echo "$1" >"$sb/bin/now"
}
backoff_is() { [ "$(cat "$sb/svc/backoff")" = "$1" ]; }
backoff_sb() {
	mkdir -p "$sb/svc"
	stub date 'cat "$(dirname "$0")/now"'
	at 1000
}

begin "backoff-finish: a program that keeps exiting backs off, doubling to 5 min"
backoff_sb
finish 1 0
expect "exits 0" status_is 0
expect "first wait 2 s" backoff_is "1 2 1002"
expect "says it" has "$out" "svc: stopped (exit status 1); starting again in 2 s"
# Each exit comes a moment after the last wait ended, as m17-gateway's
# "reflector not found" does.
t=1002
for want in "2 4" "3 8" "4 16" "5 32" "6 64" "7 128" "8 256" "9 300" "10 300"; do
	t=$((t + 1))
	at "$t"
	finish 1 0
	d=${want#* }
	expect "then ${want% *} exits: $d s" backoff_is "$want $((t + d))"
	t=$((t + d))
done
expect "one line per exit" count_is "$out" "starting again" 1

begin "backoff-finish: a crash by signal backs off too"
backoff_sb
finish 256 11
expect "records it" backoff_is "1 2 1002"
expect "names the signal" has "$out" "killed by signal 11"

begin "backoff-finish: a minute of running starts from 2 s again"
backoff_sb
echo "6 64 1000" >"$sb/svc/backoff"
at 1059
finish 1 0
expect "59 s isn't enough" backoff_is "7 128 1187"
echo "6 64 1000" >"$sb/svc/backoff"
at 1060
finish 1 0
expect "60 s resets it" backoff_is "1 2 1062"

begin "backoff-finish: a stop or restart from s6 clears it"
for how in "256 15" "256 9" "143 0" "130 0" "129 0"; do
	backoff_sb
	echo "6 64 1000" >"$sb/svc/backoff"
	echo M17-SEC >"$sb/svc/reflector-wait"
	# shellcheck disable=SC2086 # two words on purpose
	finish $how
	expect "$how: exits 0" status_is 0
	expect "$how: no back-off" [ ! -e "$sb/svc/backoff" ]
	expect "$how: no reflector wait" [ ! -e "$sb/svc/reflector-wait" ]
	expect "$how: says nothing" [ ! -s "$out" ]
done

begin "backoff-finish: a damaged state file starts afresh"
backoff_sb
echo "x 64 y" >"$sb/svc/backoff"
finish 1 0
expect "first wait again" backoff_is "1 2 1002"

begin "backoff-wait: nothing recorded starts at once"
mkdir -p "$sb/svc"
stub sleep 'echo "sleep-stub $*"'
stub Prog 'echo "prog-stub $*"'
bw() {
	rc=0
	(cd "$sb/svc" && PATH="$sb/bin:$PATH" "$root/rootfs/usr/local/lib/ferrospot/backoff-wait" Prog Prog -x) >"$out" 2>&1 || rc=$?
}
bw
expect "starts it" has "$out" "prog-stub -x"
expect "does not sleep" lacks "$out" "sleep-stub"
stub date 'echo 2000'
echo "4 16 1990" >"$sb/svc/backoff"
bw
expect "a back-off that's over starts at once" lacks "$out" "sleep-stub"
echo "9 300 999999" >"$sb/svc/backoff"
bw
expect "never waits more than 5 min" has "$out" "sleep-stub 300"
echo "9 300 x" >"$sb/svc/backoff"
bw
expect "a damaged file doesn't wait" lacks "$out" "sleep-stub"

begin "backoff-wait: a stop from s6 ends the wait"
mkdir -p "$sb/svc"
stub date 'echo 1000'
stub sleep 'kill -TERM "$PPID"
exec /bin/sleep 5'
stub Prog 'echo "prog-stub $*"'
echo "5 32 1032" >"$sb/svc/backoff"
rc=0
(cd "$sb/svc" && PATH="$sb/bin:$PATH" "$root/rootfs/usr/local/lib/ferrospot/backoff-wait" Prog Prog) >"$out" 2>&1 || rc=$?
expect "exits 143" status_is 143
expect "does not start the program" lacks "$out" "prog-stub"

begin "finish scripts: every radio service backs off"
for svc in dmrgateway dstargateway ysfgateway mmdvm-host mmdvm-display m17-gateway; do
	f="$root/rootfs/etc/s6-overlay/s6-rc.d/$svc/finish"
	expect "$svc has a finish script" [ -x "$f" ]
	expect "$svc uses backoff-finish" has "$f" 'exec /usr/local/lib/ferrospot/backoff-finish "$@"'
done

# --- mosquitto run script -----------------------------------------------

mosq() {
	stub mosquitto_passwd 'printf "%s\n" "$*" >"$(dirname "$0")/passwd-args"
[ "$1" = -U ] || exit 9
sed "s/:.*/:\$7\$hashed/" "$2" >"$2.h" && mv "$2.h" "$2"'
	stub sleep 'echo "sleep-stub $*"'
	# The run directory is in memory in the container (render-config).
	stub stat '[ "$*" = "-f -c %T '"$sb"'/run/." ] || exit 9
echo tmpfs'
	# The broker stub says whether it got s6's notification pipe (fd 3).
	printf '#!/bin/sh\necho "mosquitto-stub $*"\nif (true >&3) 2>/dev/null; then echo "mosquitto-stub has fd 3"; fi\n' >"$sb/lib/mosquitto"
	printf '#!/bin/sh\necho "ready-stub $*" >"$(dirname "$0")/ready-args"\n' >"$sb/lib/mosquitto-ready"
	chmod +x "$sb/lib/mosquitto" "$sb/lib/mosquitto-ready"
	mkdir -p "$sb/svc"
	sandbox "$root/rootfs/etc/s6-overlay/s6-rc.d/mosquitto/run"
}
conf() { echo "$sb/run/mosquitto/mosquitto.conf"; }
# run_svc <command...>: like run, from the service directory, with s6's
# notification pipe on fd 3 as the file $sb/ready.
run_svc() {
	rc=0
	: >"$sb/ready"
	(cd "$sb/svc" && PATH="$sb/bin:$PATH" "$@" 3>"$sb/ready") >"$out" 2>&1 </dev/null || rc=$?
}
# ready_lines <n>: the script itself wrote <n> readiness newlines.
ready_lines() { [ "$(wc -l <"$sb/ready")" -eq "$1" ]; }
# The background helper may still be writing its stub file: wait a moment.
helper_called() {
	i=0
	until [ -s "$sb/lib/ready-args" ] || [ "$i" -ge 50 ]; do
		i=$((i + 1))
		command sleep 0.1
	done
	has "$sb/lib/ready-args" "$1"
}

begin "mosquitto: defaults"
s=$(mosq)
run env -u FSP_MQTT_BIND -u FSP_MQTT_PORT -u FSP_MQTT_ALLOW_ANONYMOUS \
	-u FSP_MQTT_ACL_FILE -u FSP_MQTT_PASSWORD_FILE "$s"
c=$(conf)
expect "exits 0" status_is 0
expect "execs the broker with the config" has "$out" "mosquitto-stub -c $c"
expect "loopback listener" has "$c" "listener 1883 127.0.0.1"
expect "one listener" count_is "$c" '^listener' 1
expect "anonymous allowed" has "$c" "allow_anonymous true"
expect "packet size capped" has "$c" "max_packet_size 65536"
expect "creates the internal secret" [ -s "$sb/data/secrets/mqtt-internal.pass" ]
pw=$(cat "$sb/data/secrets/mqtt-internal.pass")
expect "internal user hashed" has "$sb/run/mosquitto/passwd" 'fsp-internal:$7$hashed'
expect "no plaintext secret in passwd" lacks "$sb/run/mosquitto/passwd" "$pw"
expect "no secret in mosquitto_passwd argv" lacks "$sb/bin/passwd-args" "$pw"
expect "no plaintext file left" [ ! -e "$sb/run/mosquitto/internal.pw" ]
expect "default ACL is read-only" has "$sb/run/mosquitto/acl" "pattern read #"
expect "internal user appended" has "$sb/run/mosquitto/acl" "user fsp-internal"
expect "internal user reads the broker's log" has "$sb/run/mosquitto/acl" 'topic read $SYS/broker/log/#'
expect "broker log also to \$SYS (#28)" has "$c" "log_dest topic"
expect "broker log still to stdout" has "$c" "log_dest stdout"
expect "files are private" mode_is "$sb/run/mosquitto/passwd" "-rw-------"
expect "no display account without its secret" lacks "$sb/run/mosquitto/passwd" "fsp-display"

begin "mosquitto: display account reads and publishes only its own topics"
s=$(mosq)
mkdir -p "$sb/data/secrets"
printf 'display-secret' >"$sb/data/secrets/mqtt-display.pass"
printf 'fsp-display:$7$evil\n' >"$sb/users"
run env FSP_MQTT_PASSWORD_FILE="$sb/users" "$s"
a="$sb/run/mosquitto/acl"
expect "exits 0" status_is 0
expect "display user hashed" has "$sb/run/mosquitto/passwd" 'fsp-display:$7$hashed'
expect "drops the user's display entry" lacks "$sb/run/mosquitto/passwd" 'evil'
expect "one display entry" count_is "$sb/run/mosquitto/passwd" '^fsp-display:' 1
expect "no plaintext display secret" lacks "$sb/run/mosquitto/passwd" "display-secret"
expect "display user in the ACL" has "$a" "user fsp-display"
expect "reads MMDVM-Host's events" has "$a" "topic read mmdvm-host/json"
expect "writes its own status" has "$a" "topic write mmdvm-display/json"
expect "asks for info" has "$a" "topic write mmdvm-info/command"
display_acl=$(sed -n '/^user fsp-display$/,/^user /p' "$a" | grep '^topic')
expect "never readwrite" [ "$(printf '%s\n' "$display_acl" | grep -c readwrite)" -eq 0 ]
expect "no wildcards" [ "$(printf '%s\n' "$display_acl" | grep -c -e '#' -e '+')" -eq 0 ]
expect "one command topic, info's" [ "$(printf '%s\n' "$display_acl" | grep -c -e '/command$')" -eq 1 ]
expect "writes the Nextion pass-through" has "$a" "topic write mmdvm-host/display-in"
expect "reads the screen's replies" has "$a" "topic read mmdvm-host/display-out"
expect "control topics: info's and the pass-through only" [ "$(printf '%s\n' "$display_acl" | grep -c -e '^topic write mmdvm-host/' -e '^topic write dmr-gateway/' -e '^topic write ysf-gateway/')" -eq 1 ]

begin "mosquitto: m17-gateway's account publishes only its own topics"
s=$(mosq)
mkdir -p "$sb/data/secrets"
printf 'm17-secret' >"$sb/data/secrets/mqtt-m17.pass"
printf 'fsp-m17:$7$evil\n' >"$sb/users"
run env FSP_MQTT_PASSWORD_FILE="$sb/users" "$s"
a="$sb/run/mosquitto/acl"
expect "exits 0" status_is 0
expect "m17 user hashed" has "$sb/run/mosquitto/passwd" 'fsp-m17:$7$hashed'
expect "drops the user's m17 entry" lacks "$sb/run/mosquitto/passwd" 'evil'
expect "one m17 entry" count_is "$sb/run/mosquitto/passwd" '^fsp-m17:' 1
expect "no plaintext m17 secret" lacks "$sb/run/mosquitto/passwd" "m17-secret"
m17_acl=$(sed -n '/^user fsp-m17$/,/^user /p' "$a" | grep '^topic')
expect "writes its own topics" [ "$m17_acl" = "topic write m17-gateway/#" ]

begin "mosquitto: reuses an existing secret"
s=$(mosq)
mkdir -p "$sb/data/secrets"
printf 'existing-secret' >"$sb/data/secrets/mqtt-internal.pass"
run "$s"
expect "exits 0" status_is 0
expect "keeps it" [ "$(cat "$sb/data/secrets/mqtt-internal.pass")" = existing-secret ]

for bad in abc 0 65536 99999 -1 '1 2'; do
	begin "mosquitto: rejects FSP_MQTT_PORT='$bad'"
	s=$(mosq)
	run env FSP_MQTT_PORT="$bad" "$s"
	expect "exits 1" status_is 1
	expect "names the variable" has "$out" "FSP_MQTT_PORT"
	expect "no broker started" lacks "$out" "mosquitto-stub"
done

begin "mosquitto: empty values mean the defaults"
s=$(mosq)
run env FSP_MQTT_PORT= FSP_MQTT_BIND= FSP_MQTT_ALLOW_ANONYMOUS= "$s"
expect "exits 0" status_is 0
expect "default listener" has "$(conf)" "listener 1883 127.0.0.1"
expect "loopback default: anonymous read" has "$(conf)" "allow_anonymous true"

begin "mosquitto: empty FSP_MQTT_ALLOW_ANONYMOUS on a LAN address means a login"
s=$(mosq)
run env FSP_MQTT_BIND=192.168.1.5 FSP_MQTT_ALLOW_ANONYMOUS= "$s"
expect "exits 0" status_is 0
expect "anonymous off" has "$(conf)" "allow_anonymous false"

for bad in '1.2.3.4;rm' 'a b' '$(id)' 'host/x'; do
	begin "mosquitto: rejects FSP_MQTT_BIND='$bad'"
	s=$(mosq)
	run env FSP_MQTT_BIND="$bad" "$s"
	expect "exits 1" status_is 1
	expect "names the variable" has "$out" "FSP_MQTT_BIND must be"
done

begin "mosquitto: rejects FSP_MQTT_ALLOW_ANONYMOUS=yes"
s=$(mosq)
run env FSP_MQTT_ALLOW_ANONYMOUS=yes "$s"
expect "exits 1" status_is 1
expect "says why" has "$out" "must be true or false"

begin "mosquitto: external broker mode idles"
s=$(mosq)
mkdir -p "$sb/run/rendered"
echo external >"$sb/run/rendered/mqtt-mode"
run "$s"
expect "exits 0" status_is 0
expect "says disabled" has "$out" "disabled, services use an external broker"
expect "sleeps" has "$out" "sleep-stub infinity"
expect "writes no config" [ ! -e "$(conf)" ]

begin "mosquitto: run directory on disk idles"
s=$(mosq)
stub stat 'echo ext2/ext3'
run "$s"
expect "exits 0" status_is 0
expect "says why" has "$out" "the run directory is not in memory"
expect "sleeps" has "$out" "sleep-stub infinity"
expect "writes no config" [ ! -e "$(conf)" ]
expect "writes no password hashes" [ ! -e "$sb/run/mosquitto/passwd" ]

begin "mosquitto: LAN address adds a second listener and requires a login (#594)"
s=$(mosq)
run env -u FSP_MQTT_ALLOW_ANONYMOUS -u FSP_MQTT_PASSWORD_FILE FSP_MQTT_BIND=192.168.1.5 FSP_MQTT_PORT=1884 "$s"
c=$(conf)
expect "exits 0" status_is 0
expect "anonymous off by default" has "$c" "allow_anonymous false"
expect "no anonymous warning" lacks "$out" "without a login"
expect "says how to add users" has "$out" "login required, but no FSP_MQTT_PASSWORD_FILE is set"
expect "logs the effective setting" has "$out" "anonymous=false"
expect "loopback listener" has "$c" "listener 1884 127.0.0.1"
expect "LAN listener" has "$c" "listener 1884 192.168.1.5"
expect "two listeners" count_is "$c" '^listener' 2

begin "mosquitto: LAN address with FSP_MQTT_ALLOW_ANONYMOUS=true (the override) warns"
s=$(mosq)
run env FSP_MQTT_BIND=192.168.1.5 FSP_MQTT_ALLOW_ANONYMOUS=true "$s"
c=$(conf)
expect "exits 0" status_is 0
expect "anonymous on" has "$c" "allow_anonymous true"
expect "warns about anonymous access" has "$out" "warning: listening on '192.168.1.5' without a login"
expect "says how to undo it" has "$out" "Remove FSP_MQTT_ALLOW_ANONYMOUS=true"
expect "no missing-users notice" lacks "$out" "no FSP_MQTT_PASSWORD_FILE"

begin "mosquitto: LAN address with users needs no notice"
s=$(mosq)
printf 'alice:$7$x\n' >"$sb/users"
run env -u FSP_MQTT_ALLOW_ANONYMOUS FSP_MQTT_BIND=192.168.1.5 FSP_MQTT_PASSWORD_FILE="$sb/users" "$s"
expect "exits 0" status_is 0
expect "anonymous off by default" has "$(conf)" "allow_anonymous false"
expect "quiet" lacks "$out" "FSP_MQTT_PASSWORD_FILE is set"
expect "no warning" lacks "$out" "warning"

for bind in 0.0.0.0 :: hotspot.lan; do
	begin "mosquitto: FSP_MQTT_BIND=$bind requires a login by default"
	s=$(mosq)
	run env -u FSP_MQTT_ALLOW_ANONYMOUS FSP_MQTT_BIND="$bind" "$s"
	expect "exits 0" status_is 0
	expect "anonymous off" has "$(conf)" "allow_anonymous false"
	expect "no anonymous warning" lacks "$out" "without a login"
done

for bind in 127.0.0.1 ::1 localhost; do
	begin "mosquitto: loopback FSP_MQTT_BIND=$bind keeps anonymous read"
	s=$(mosq)
	run env -u FSP_MQTT_ALLOW_ANONYMOUS -u FSP_MQTT_PASSWORD_FILE FSP_MQTT_BIND="$bind" "$s"
	expect "exits 0" status_is 0
	expect "anonymous on" has "$(conf)" "allow_anonymous true"
	expect "no warning" lacks "$out" "warning"
	expect "no missing-users notice" lacks "$out" "FSP_MQTT_PASSWORD_FILE is set"
done

begin "mosquitto: loopback with FSP_MQTT_ALLOW_ANONYMOUS=false requires a login"
s=$(mosq)
run env -u FSP_MQTT_BIND FSP_MQTT_ALLOW_ANONYMOUS=false "$s"
expect "exits 0" status_is 0
expect "anonymous off" has "$(conf)" "allow_anonymous false"
expect "no LAN notice" lacks "$out" "FSP_MQTT_PASSWORD_FILE is set"

begin "mosquitto: wildcard address, logins required"
s=$(mosq)
printf 'alice:$7$x\n' >"$sb/users"
run env FSP_MQTT_BIND=0.0.0.0 FSP_MQTT_ALLOW_ANONYMOUS=false FSP_MQTT_PASSWORD_FILE="$sb/users" "$s"
c=$(conf)
expect "exits 0" status_is 0
expect "no warning" lacks "$out" "warning"
expect "one wildcard listener" has "$c" "listener 1883 0.0.0.0"
expect "one listener" count_is "$c" '^listener' 1
expect "anonymous off" has "$c" "allow_anonymous false"
expect "keeps user entries" has "$sb/run/mosquitto/passwd" 'alice:$7$x'

begin "mosquitto: user file can't replace the internal account"
s=$(mosq)
printf 'fsp-internal:$7$evil\nbob:$7$y\n' >"$sb/users"
run env FSP_MQTT_PASSWORD_FILE="$sb/users" "$s"
expect "exits 0" status_is 0
expect "drops the user's internal entry" lacks "$sb/run/mosquitto/passwd" 'evil'
expect "one internal entry" count_is "$sb/run/mosquitto/passwd" '^fsp-internal:' 1
expect "keeps bob" has "$sb/run/mosquitto/passwd" 'bob:$7$y'

begin "mosquitto: password file with only the internal account"
s=$(mosq)
printf 'fsp-internal:$7$evil\n' >"$sb/users"
run env FSP_MQTT_PASSWORD_FILE="$sb/users" "$s"
expect "exits 0 (grep finding nothing is fine)" status_is 0
expect "one internal entry" count_is "$sb/run/mosquitto/passwd" '^fsp-internal:' 1

begin "mosquitto: unreadable user files"
s=$(mosq)
run env FSP_MQTT_PASSWORD_FILE="$sb/missing" "$s"
expect "password file: exits 1" status_is 1
expect "password file: says why" has "$out" "cannot read FSP_MQTT_PASSWORD_FILE"
run env FSP_MQTT_ACL_FILE="$sb/missing" "$s"
expect "ACL file: exits 1" status_is 1
expect "ACL file: says why" has "$out" "cannot read FSP_MQTT_ACL_FILE"

begin "mosquitto: custom ACL keeps the internal account"
s=$(mosq)
printf 'user alice\ntopic read mmdvm/#\n' >"$sb/acl"
run env FSP_MQTT_ACL_FILE="$sb/acl" "$s"
expect "exits 0" status_is 0
expect "uses the custom ACL" has "$sb/run/mosquitto/acl" "topic read mmdvm/#"
expect "drops the default ACL" lacks "$sb/run/mosquitto/acl" "pattern read #"
expect "appends internal access last" [ "$(tail -n 1 "$sb/run/mosquitto/acl")" = "topic readwrite #" ]
expect "reports the ACL" has "$out" "acl=$sb/acl"

# Readiness (#477): one newline on fd 3, from the helper once the broker
# listens, or from the script itself on every other way out.
begin "mosquitto: readiness is left to the helper on a normal start"
s=$(mosq)
run_svc env FSP_MQTT_PORT=1884 "$s"
expect "exits 0" status_is 0
expect "starts the helper with the port" helper_called "ready-stub 1884"
expect "the script reports nothing itself" ready_lines 0
expect "execs the broker" has "$out" "mosquitto-stub -c"
expect "the broker doesn't hold the pipe" lacks "$out" "mosquitto-stub has fd 3"

begin "mosquitto: a start after the broker exited reports ready at once"
s=$(mosq)
mkdir -p "$sb/svc/supervise"
printf 'tally' >"$sb/svc/supervise/death_tally"
run_svc "$s"
expect "exits 0" status_is 0
expect "reports ready once" ready_lines 1
expect "starts no helper" [ ! -e "$sb/lib/ready-args" ]
expect "still execs the broker" has "$out" "mosquitto-stub -c"
expect "the broker doesn't hold the pipe" lacks "$out" "mosquitto-stub has fd 3"

begin "mosquitto: an empty death tally (first start) waits for the port"
s=$(mosq)
mkdir -p "$sb/svc/supervise"
: >"$sb/svc/supervise/death_tally"
run_svc "$s"
expect "exits 0" status_is 0
expect "starts the helper" helper_called "ready-stub 1883"
expect "the script reports nothing itself" ready_lines 0

begin "mosquitto: an error still reports ready (fail-safe)"
s=$(mosq)
run_svc env FSP_MQTT_PORT=abc "$s"
expect "exits 1" status_is 1
expect "reports ready once" ready_lines 1
expect "starts no helper" [ ! -e "$sb/lib/ready-args" ]

begin "mosquitto: a failing command still reports ready (fail-safe)"
s=$(mosq)
stub mosquitto_passwd 'exit 3'
run_svc "$s"
expect "exits non-zero" [ "$rc" -ne 0 ]
expect "reports ready once" ready_lines 1
expect "no broker started" lacks "$out" "mosquitto-stub"

begin "mosquitto: external broker mode reports ready"
s=$(mosq)
mkdir -p "$sb/run/rendered"
echo external >"$sb/run/rendered/mqtt-mode"
run_svc "$s"
expect "exits 0" status_is 0
expect "reports ready once" ready_lines 1
expect "sleeps" has "$out" "sleep-stub infinity"

begin "mosquitto: run directory on disk reports ready"
s=$(mosq)
stub stat 'echo ext2/ext3'
run_svc "$s"
expect "exits 0" status_is 0
expect "reports ready once" ready_lines 1
expect "sleeps" has "$out" "sleep-stub infinity"

# --- mosquitto-ready ----------------------------------------------------

# listen_on <file> <hex port> [state]: a /proc/net/tcp-style table with one
# socket on that port (state 0A is LISTEN).
listen_on() {
	mkdir -p "$sb/proc"
	{
		echo '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode'
		echo "   0: 0100007F:$2 00000000:0000 ${3:-0A} 00000000:00000000 00:00000000 00000000  1000        0 4242 1"
	} >"$sb/proc/$1"
}
mready() {
	# Each sleep is one poll; the stub counts them.
	stub sleep 'echo x >>"$(dirname "$0")/polls"'
	sandbox "$root/rootfs/usr/local/lib/ferrospot/mosquitto-ready"
}
polls() { if [ -f "$sb/bin/polls" ]; then wc -l <"$sb/bin/polls"; else echo 0; fi; }
run_ready() {
	rc=0
	: >"$sb/ready"
	(PATH="$sb/bin:$PATH" "$@" 3>"$sb/ready") >"$out" 2>&1 </dev/null || rc=$?
}

begin "mosquitto-ready: port already listening"
h=$(mready)
listen_on tcp 075B
run_ready "$h" 1883
expect "exits 0" status_is 0
expect "reports ready once" ready_lines 1
expect "no warning" lacks "$out" "warning"
expect "doesn't poll" [ "$(polls)" -eq 0 ]

begin "mosquitto-ready: waits until the port listens (IPv6 table)"
h=$(mready)
listen_on tcp 0000
stub sleep 'p="$(dirname "$0")/polls"
echo x >>"$p"
if [ "$(wc -l <"$p")" -ge 3 ]; then
	printf "  sl local\n   0: 00000000000000000000000000000000:0753 00000000000000000000000000000000:0000 0A x\n" >"$(dirname "$0")/../proc/tcp6"
fi'
run_ready "$h" 1875
expect "exits 0" status_is 0
expect "reports ready once" ready_lines 1
expect "no warning" lacks "$out" "warning"
expect "polled three times" [ "$(polls)" -eq 3 ]

begin "mosquitto-ready: port never listens, ready after the timeout (fail-safe)"
h=$(mready)
listen_on tcp 075B 01
run_ready "$h" 1883 2
expect "exits 0" status_is 0
expect "reports ready once" ready_lines 1
expect "one warning" count_is "$out" "warning: not listening on port 1883 after 2 s" 1
expect "checks five times a second (10 checks, 9 pauses)" [ "$(polls)" -eq 9 ]

begin "mosquitto-ready: default timeout is 10 s"
h=$(mready)
listen_on tcp 1F90
run_ready "$h" 1883
expect "exits 0" status_is 0
expect "reports ready once" ready_lines 1
expect "names the timeout" has "$out" "after 10 s"
expect "50 checks, 49 pauses" [ "$(polls)" -eq 49 ]

begin "mosquitto-ready: no socket tables at all"
h=$(mready)
run_ready "$h" 1883 1
expect "exits 0" status_is 0
expect "reports ready once" ready_lines 1
expect "warns" has "$out" "reporting ready anyway"

begin "mosquitto-ready: s6 already closed the pipe"
h=$(mready)
listen_on tcp 075B
rc=0
(PATH="$sb/bin:$PATH" "$h" 1883 3>&-) >"$out" 2>&1 </dev/null || rc=$?
expect "exits 0" status_is 0
expect "says nothing" [ ! -s "$out" ]

# --- scripts/gha-cache-prune.sh -----------------------------------------

prune() {
	# gh stub: `cache list` prints $CACHES, `pr view <n>` answers OPEN for the
	# PRs in $OPEN_PRS, `cache delete` logs the id.
	stub gh 'case "$1 $2" in
"cache list") printf "%s\n" "$CACHES" ;;
"pr view") echo "$3" >> "$PR_LOG"; case " $OPEN_PRS " in *" $3 "*) echo OPEN ;; *) echo MERGED ;; esac ;;
"cache delete") echo "$3" >> "$DEL_LOG" ;;
*) exit 9 ;;
esac'
	echo "$root/scripts/gha-cache-prune.sh"
}

caches='1 refs/heads/main 100
2 refs/pull/7/merge 1048576
3 refs/pull/8/merge 50
4 refs/pull/7/merge 1048576
5 refs/tags/v1 10'

begin "gha-cache-prune: deletes caches of closed PRs only"
s=$(prune)
run env CACHES="$caches" OPEN_PRS="8" PR_LOG="$sb/prs" DEL_LOG="$sb/del" "$s" gx1400/FerroSpot
expect "exits 0" status_is 0
expect "deleted the closed PR's two caches" [ "$(tr '\n' ' ' < "$sb/del")" = "2 4 " ]
expect "asks about each PR once" [ "$(tr '\n' ' ' < "$sb/prs")" = "7 8 " ]
expect "summary" has "$out" "closed-PR caches: 2 (2 MiB); kept: 3"

begin "gha-cache-prune: dry run deletes nothing"
s=$(prune)
run env CACHES="$caches" OPEN_PRS="" PR_LOG="$sb/prs" DEL_LOG="$sb/del" "$s" gx1400/FerroSpot --dry-run
expect "exits 0" status_is 0
expect "no delete" [ ! -e "$sb/del" ]
expect "lists what it would delete" has "$out" "would delete cache 3 (refs/pull/8/merge, 50 bytes)"

begin "gha-cache-prune: odd PR ref"
s=$(prune)
run env CACHES="9 refs/pull/x1/merge 5" OPEN_PRS="" PR_LOG="$sb/prs" DEL_LOG="$sb/del" "$s" gx1400/FerroSpot
expect "exits 1" status_is 1
expect "says why" has "$out" "unexpected ref 'refs/pull/x1/merge'"

begin "gha-cache-prune: usage"
s=$(prune)
run "$s" gx1400/FerroSpot --force
expect "exits 2" status_is 2

# --- scripts/ci-changes.sh ----------------------------------------------

changes() {
	begin "ci-changes: $1"
	rc=0
	printf '%s' "$2" | sh "$root/scripts/ci-changes.sh" >"$out" 2>&1 || rc=$?
}

changes "docs only" 'docs/ux.md
README.md
img/screenshots/a.png
web/README.md
'
expect "exits 0" status_is 0
expect "no code" has "$out" "code=false"
expect "no UX" has "$out" "ux=false"

changes "a web change" 'docs/ux.md
web/src/App.tsx
'
expect "code" has "$out" "code=true"
expect "UX" has "$out" "ux=true"

changes "a script change" 'scripts/smoke-test.sh'
expect "code (no trailing newline)" has "$out" "code=true"
expect "no UX" has "$out" "ux=false"

changes "the Dockerfile" 'Dockerfile
'
expect "code" has "$out" "code=true"
expect "UX" has "$out" "ux=true"

changes "a workflow" '.github/workflows/resources.yml
'
expect "code" has "$out" "code=true"
expect "no UX" has "$out" "ux=false"

changes "nothing to compare" ''
expect "exits 0" status_is 0
expect "runs everything" has "$out" "code=true"
expect "with UX" has "$out" "ux=true"

# --- scripts/upstream-refs.sh -------------------------------------------

sha1=0123456789abcdef0123456789abcdef01234567
sha2=89abcdef0123456789ABCDEF0123456789abcdef

refs() {
	# git stub: `git submodule status` prints $GIT_STATUS, `git rev-parse
	# HEAD` $GIT_HEAD and `git rev-parse --abbrev-ref HEAD` $GIT_BRANCH.
	stub git 'case "$*" in
"submodule status") printf "%s" "$GIT_STATUS" ;;
"rev-parse HEAD") printf "%s\\n" "${GIT_HEAD-0123456789abcdef0123456789abcdef01234567}" ;;
"rev-parse --abbrev-ref HEAD") printf "%s\\n" "${GIT_BRANCH-main}" ;;
*) exit 9 ;;
esac'
	echo "$root/scripts/upstream-refs.sh"
}

begin "upstream-refs: prints build args for every prefix"
s=$(refs)
status=$(
	printf ' %s upstream/MMDVMHost (heads/master)\n' "$sha1"
	printf '+%s upstream/DMRGateway\n' "$sha2"
	printf -- '-%s upstream/YSFClients\n' "$sha1"
	printf 'U%s upstream/p25_gw\n' "$sha2"
	printf ' %s upstream/MMDVM-Display (heads/master)\n' "$sha2"
)
# Outside CI: no GITHUB_REF_NAME, so the branch comes from git.
run env -u GITHUB_REF_NAME GIT_STATUS="$status" "$s"
expect "exits 0" status_is 0
expect "MMDVMHOST" has "$out" "MMDVMHOST_REF=$sha1"
expect "DMRGATEWAY ('+' prefix)" has "$out" "DMRGATEWAY_REF=$sha2"
expect "YSFCLIENTS ('-' prefix)" has "$out" "YSFCLIENTS_REF=$sha1"
expect "P25_GW ('U' prefix)" has "$out" "P25_GW_REF=$sha2"
expect "MMDVM_DISPLAY ('-' becomes '_')" has "$out" "MMDVM_DISPLAY_REF=$sha2"
expect "five refs" count_is "$out" '_REF=' 5
expect "upgrade epoch is an ISO week" grep -Eq '^UPGRADE_EPOCH=[0-9]{4}-W[0-9]{2}$' "$out"
expect "FerroSpot's commit" has "$out" "FERROSPOT_COMMIT=0123456789abcdef0123456789abcdef01234567"
expect "the branch outside CI" has "$out" "FERROSPOT_REFNAME=main"
expect "the build time" grep -Eq '^FERROSPOT_BUILD_DATE=[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z$' "$out"
first=$(head -n 1 "$out")
delim=${first#build_args<<}
expect "heredoc header" [ "$first" != "$delim" ]
expect "random delimiter" [ "${#delim}" -gt 20 ]
expect "closing delimiter" [ "$(tail -n 1 "$out")" = "$delim" ]

begin "upstream-refs: upgrade epoch override"
s=$(refs)
run env GIT_STATUS=" $sha1 upstream/MMDVMHost" FSP_UPGRADE_EPOCH=2026-W51 "$s"
expect "exits 0" status_is 0
expect "uses the override" has "$out" "UPGRADE_EPOCH=2026-W51"

begin "upstream-refs: G4KLX build args"
s=$(refs)
run env GIT_STATUS=" $sha1 upstream/MMDVMHost" G4KLX_FROM=prebuilt G4KLX_INPUTS=0123abcd "$s"
expect "exits 0" status_is 0
expect "G4KLX_FROM" has "$out" "G4KLX_FROM=prebuilt"
expect "G4KLX_INPUTS" has "$out" "G4KLX_INPUTS=0123abcd"

begin "upstream-refs: no G4KLX build args unless asked"
s=$(refs)
run env GIT_STATUS=" $sha1 upstream/MMDVMHost" "$s"
expect "no G4KLX_FROM" lacks "$out" "G4KLX_FROM="

begin "upstream-refs: invalid G4KLX_FROM"
s=$(refs)
run env GIT_STATUS=" $sha1 upstream/MMDVMHost" G4KLX_FROM=elsewhere G4KLX_INPUTS=00 "$s"
expect "exits 1" status_is 1
expect "says why" has "$out" "invalid G4KLX_FROM 'elsewhere'"

begin "upstream-refs: invalid G4KLX_INPUTS"
s=$(refs)
run env GIT_STATUS=" $sha1 upstream/MMDVMHost" G4KLX_FROM=source G4KLX_INPUTS='00
X=1' "$s"
expect "exits 1" status_is 1

begin "upstream-refs: invalid upgrade epoch"
s=$(refs)
run env GIT_STATUS=" $sha1 upstream/MMDVMHost" FSP_UPGRADE_EPOCH='2026-W51
EVIL=1' "$s"
expect "exits 1" status_is 1
expect "says why" has "$out" "invalid upgrade epoch"

begin "upstream-refs: FerroSpot's ref name and commit"
s=$(refs)
run env GIT_STATUS=" $sha1 upstream/MMDVMHost" GITHUB_REF_NAME=v0.2.0 "$s"
expect "CI's ref name wins" has "$out" "FERROSPOT_REFNAME=v0.2.0"
run env GIT_STATUS=" $sha1 upstream/MMDVMHost" GITHUB_REF_NAME='a b$(id)' "$s"
expect "a strange ref name is unknown" has "$out" "FERROSPOT_REFNAME=unknown"
run env GIT_STATUS=" $sha1 upstream/MMDVMHost" GIT_HEAD=deadbeef "$s"
expect "exits 1 on a bad HEAD" status_is 1
expect "says why" has "$out" "invalid HEAD commit 'deadbeef'"

begin "upstream-refs: no submodules"
s=$(refs)
run env GIT_STATUS="" "$s"
expect "exits 1" status_is 1
expect "says why" has "$out" "no git submodules found"

begin "upstream-refs: invalid SHA"
s=$(refs)
run env GIT_STATUS=" deadbeef upstream/MMDVMHost" "$s"
expect "exits 1" status_is 1
expect "says why" has "$out" "invalid submodule SHA 'deadbeef'"

begin "upstream-refs: name that is not a valid variable"
s=$(refs)
run env GIT_STATUS=" $sha1 upstream/bad.name" "$s"
expect "exits 1" status_is 1
expect "says why" has "$out" "invalid submodule name 'BAD.NAME'"
run env GIT_STATUS=" $sha1 upstream/x\$(id)" "$s"
expect "rejects shell syntax" status_is 1

begin "upstream-refs: matches the real submodules"
if git -C "$root" submodule status >/dev/null 2>&1 && [ -n "$(git -C "$root" submodule status)" ]; then
	(cd "$root" && scripts/upstream-refs.sh) >"$out" 2>&1 && rc=0 || rc=$?
	expect "exits 0" status_is 0
	expect "MMDVMHost ref" has "$out" "MMDVMHOST_REF="
fi

# --- scripts/screenshots.sh ---------------------------------------------
# Stub `docker` and `podman` log one line per call to $sb/bin/engine.log:
# "<engine> [arg]..." (newlines in an argument turned into spaces). The
# Playwright run (`run --rm`) fails with status 3 when STUB_FAIL_CAPTURE is set;
# `logs` prints a setup code line, as FerroSpot does on first start (#10).

shots() {
	mkdir -p "$sb/repo/scripts/lib" "$sb/repo/examples" "$sb/tmp"
	cp -- "$root/scripts/screenshots.sh" "$sb/repo/scripts/"
	cp -- "$root/scripts/lib/fsp-auth.sh" "$sb/repo/scripts/lib/"
	cp -- "$root/examples/simulator.toml" "$sb/repo/examples/"
	for e in docker podman; do
		stub "$e" 'log="$(dirname "$0")/engine.log"
printf "%s" "$(basename "$0")" >>"$log"
for a in "$@"; do printf " [%s]" "$(printf "%s" "$a" | tr "\n" " ")" >>"$log"; done
echo >>"$log"
case "$1 $2" in "run --rm") [ -z "${STUB_FAIL_CAPTURE:-}" ] || exit 3 ;; esac
[ "$1" != logs ] || echo "WARN ferrospot::auth::code: Setup code: 7Q4K-M2XD (valid 30 minutes)"
exit 0'
	done
	echo "$sb/repo/scripts/screenshots.sh"
}
# shots_run <env assignments...> <script> <args...>: run with a private TMPDIR
# and none of the caller's settings.
shots_run() {
	run env -u ENGINE -u MQTT_PORT -u FSP_SIM_SEED -u STUB_FAIL_CAPTURE TMPDIR="$sb/tmp" "$@"
}
log_line() { grep -F -- "$1" "$sb/bin/engine.log" || true; }
tmp_empty() { [ -z "$(ls -A "$sb/tmp")" ]; }
no_log() { [ ! -s "$sb/bin/engine.log" ]; }
# matches <value> <glob>: the value matches the glob (unquoted on purpose).
# shellcheck disable=SC2254
matches() { case $1 in $2) return 0 ;; esac; return 1; }
lacks_any() {
	v=$1
	shift
	for p in "$@"; do
		case $v in *"$p"*) return 1 ;; esac
	done
}

begin "screenshots: needs an image"
s=$(shots)
shots_run ENGINE=docker "$s"
expect "exits 2" status_is 2
expect "prints usage" has "$out" "Usage:"
expect "runs nothing" no_log

for bad in abc 0 080 0123 65536 70000 12a '1 2' '-5'; do
	begin "screenshots: rejects port '$bad'"
	s=$(shots)
	shots_run ENGINE=docker "$s" img:tag "$bad"
	expect "exits 2" status_is 2
	expect "says why" has "$out" "port must be"
	expect "runs nothing" no_log
done

for bad in x 0 65536 '08'; do
	begin "screenshots: rejects MQTT_PORT '$bad'"
	s=$(shots)
	shots_run ENGINE=docker MQTT_PORT="$bad" "$s" img:tag
	expect "exits 2" status_is 2
	expect "says why" has "$out" "MQTT_PORT must be"
	expect "runs nothing" no_log
done

for p in 1 65535; do
	begin "screenshots: accepts port $p"
	s=$(shots)
	shots_run ENGINE=docker "$s" img:tag "$p"
	expect "exits 0" status_is 0
	expect "listens on it" has "$sb/bin/engine.log" "[FSP_LISTEN=127.0.0.1:$p]"
done

begin "screenshots: docker run, own network namespace"
s=$(shots)
shots_run ENGINE=docker MQTT_PORT=18831 "$s" ferrospot:test 18181
start=$(log_line '[run] [-d]')
capture=$(log_line '[run] [--rm]')
name=$(printf '%s\n' "$start" | sed -n 's/.*\[--name\] \[\([^]]*\)\].*/\1/p')
expect "exits 0" status_is 0
expect "uses docker" matches "$start" 'docker *'
expect "container name fsp-shots-<pid>" matches "$name" 'fsp-shots-[0-9]*'
expect "FerroSpot: no host network, nothing published" lacks_any "$start" --network '[-p]' --publish '[-P]'
expect "FerroSpot: port, MQTT port, simulator, speed, seed 7, image" matches "$start" \
	'*\[FSP_LISTEN=127.0.0.1:18181\]*\[FSP_MQTT_PORT=18831\]*\[FSP_SIMULATOR=1\]*\[FSP_SIM_SPEED=4\]*\[FSP_SIM_SEED=7\]*\[ferrospot:test\]*'
expect "Playwright joins FerroSpot's network" matches "$capture" "*\\[--network\\] \\[container:$name\\]*"
expect "Playwright: nothing published, no host network, no userns" lacks_any "$capture" '[-p]' --publish '[host]' --userns
expect "Playwright: calling user, no capabilities" matches "$capture" \
	"*\\[--user\\] \\[$(id -u):$(id -g)\\]*\\[--cap-drop=ALL\\]*\\[--security-opt=no-new-privileges:true\\]*"
expect "Playwright image pinned by digest" has "$sb/bin/engine.log" \
	'[mcr.microsoft.com/playwright:v1.66.0-noble@sha256:53d5d5e3cd8179ce4918b00797931f5bc2c4ea4963349bef423e6d43628308e9]'
expect "port, setup code and page list passed as arguments" matches "$capture" '*\[_\] \[18181\] \[7Q4K-M2XD\] \[dashboard\] \[/\] \[activity\] \[/activity\] \[about\] \[/about\] \[system\] \[/system\] \[logs\] \[/system/logs\] \[settings-station\] \[/settings/station\] \[settings-networks\] \[/settings/networks\] \[settings-security\] \[/settings/security\]'
expect "reads the setup code from FerroSpot's log" has "$sb/bin/engine.log" "docker [logs] [$name]"
expect "Playwright CLI version, hash and viewports unchanged" matches "$capture" \
	'*playwright-core-1.66.0.tgz*56302d9afa08d04e6835879ab3b978b153726ebd90d1f5baed82d019d5d0818bc6e185760e2bed48345a2a756e26e45886a13a941b3f31babb0741442eea528c*--viewport-size=1280,800*--device="Pixel 7"*'
expect "API and simulator waits run inside Playwright" matches "$capture" '*/api/v1/health*/api/v1/status*'
expect "removes its container" has "$sb/bin/engine.log" "docker [rm] [-f] [$name]"
expect "exactly four engine calls (start, logs, capture, remove)" count_is "$sb/bin/engine.log" '' 4
expect "removes the temp config" tmp_empty
expect "writes CAPTURED.md" has "$sb/repo/img/screenshots/CAPTURED.md" "from image \`ferrospot:test\`"

begin "screenshots: FSP_SIM_SEED and MQTT_PORT overrides"
s=$(shots)
shots_run ENGINE=docker FSP_SIM_SEED=42 MQTT_PORT=19999 "$s" img:tag
expect "exits 0" status_is 0
expect "passes the seed" has "$sb/bin/engine.log" "[FSP_SIM_SEED=42]"
expect "passes the MQTT port" has "$sb/bin/engine.log" "[FSP_MQTT_PORT=19999]"

begin "screenshots: podman"
s=$(shots)
shots_run ENGINE=podman "$s" img:tag
capture=$(log_line '[run] [--rm]')
expect "exits 0" status_is 0
expect "uses podman" matches "$capture" 'podman *'
if [ "$(id -u)" -eq 0 ]; then
	expect "as root: no keep-id" lacks_any "$capture" --userns
else
	expect "rootless: Playwright keeps the user id" matches "$capture" '*\[--userns=keep-id\]*'
fi
expect "Playwright joins FerroSpot's network" matches "$capture" '*\[--network\] \[container:fsp-shots-*'
expect "FerroSpot not on the host network" lacks_any "$(log_line '[run] [-d]')" --network

# Default engine: a PATH with the script's tools but no real engine, so the
# choice is tested the same on hosts with Docker or Podman installed.
shots_path() {
	mkdir -p "$sb/path"
	for t in sh env cat cp chmod date dirname basename git id mkdir mktemp rm tr sed tail od sleep; do
		p=$(command -v "$t" 2>/dev/null) || continue
		case $p in /*) ln -sf "$p" "$sb/path/$t" ;; esac
	done
	for e in "$@"; do
		printf '#!/bin/sh\nexec "%s" "$@"\n' "$sb/bin/$e" >"$sb/path/$e"
		chmod +x "$sb/path/$e"
	done
}

begin "screenshots: default engine is docker when present"
s=$(shots)
shots_path docker podman
run env -u ENGINE TMPDIR="$sb/tmp" PATH="$sb/path" sh "$s" img:tag
expect "exits 0" status_is 0
expect "starts with docker" matches "$(log_line '[run] [-d]')" 'docker *'

begin "screenshots: default engine is podman without docker"
s=$(shots)
shots_path podman
run env -u ENGINE TMPDIR="$sb/tmp" PATH="$sb/path" sh "$s" img:tag
expect "exits 0" status_is 0
expect "starts with podman" matches "$(log_line '[run] [-d]')" 'podman *'

begin "screenshots: capture failure cleans up"
s=$(shots)
shots_run ENGINE=docker STUB_FAIL_CAPTURE=1 "$s" img:tag
expect "keeps the exit status" status_is 3
expect "removes its container" has "$sb/bin/engine.log" "[rm] [-f] [fsp-shots-"
expect "removes the temp config" tmp_empty
expect "writes no CAPTURED.md" [ ! -e "$sb/repo/img/screenshots/CAPTURED.md" ]

echo "shell-tests: $((checks - failures))/$checks checks passed"
[ "$failures" -eq 0 ]
