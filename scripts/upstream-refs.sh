#!/bin/sh
# Print the image build args as a GitHub Actions output: the pinned upstream
# submodule commits and the week of the runtime `apt-get upgrade` (#255):
#   build_args<<EOF_<random>
#   MMDVMHOST_REF=<sha>
#   ...
#   UPGRADE_EPOCH=<ISO year>-W<ISO week>
#   EOF_<random>
# UPGRADE_EPOCH is part of the upgrade step's cache key, so the build cache
# reuses that layer for a week at most. FSP_UPGRADE_EPOCH overrides it (tests).
# Run from the repo root.
set -euf

status=$(git submodule status)
if [ -z "$status" ]; then
	echo "upstream-refs.sh: no git submodules found" >&2
	exit 1
fi

if [ -r /dev/urandom ]; then
	delim="EOF_$(od -An -tx1 -N16 /dev/urandom | tr -d ' \t\n')"
else
	delim="EOF_$$_$(date +%s)"
fi

out=""
while IFS= read -r line; do
	[ -n "$line" ] || continue
	# git submodule status prefixes each line with ' ', '-', '+', or 'U'.
	trimmed=${line#[-+U ]}
	# shellcheck disable=SC2086 # split "<sha> <path> [describe]" into $1 $2
	set -- $trimmed
	sha=${1:-}
	path=${2:-}
	if ! printf '%s\n' "$sha" | grep -Eq '^[0-9a-fA-F]{40}$'; then
		echo "upstream-refs.sh: invalid submodule SHA '$sha' in line '$line'" >&2
		exit 1
	fi
	# MMDVM-Display -> MMDVM_DISPLAY_REF (a build arg can't contain '-').
	name=$(basename -- "$path" | tr '[:lower:]-' '[:upper:]_')
	if ! printf '%s\n' "$name" | grep -Eq '^[A-Z0-9_]+$'; then
		echo "upstream-refs.sh: invalid submodule name '$name' from '$path'" >&2
		exit 1
	fi
	out="${out}${name}_REF=${sha}
"
done <<EOF
$status
EOF

epoch=${FSP_UPGRADE_EPOCH:-$(date -u +%G-W%V)}
case "$epoch" in
[0-9][0-9][0-9][0-9]-W[0-9][0-9]) ;;
*)
	echo "upstream-refs.sh: invalid upgrade epoch '$epoch'" >&2
	exit 1
	;;
esac

printf 'build_args<<%s\n' "$delim"
printf '%s' "$out"
printf 'UPGRADE_EPOCH=%s\n' "$epoch"
printf '%s\n' "$delim"
