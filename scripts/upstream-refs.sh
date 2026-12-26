#!/bin/sh
# Print the image build args as a GitHub Actions output: the pinned upstream
# submodule commits, FerroSpot's own commit, ref name and build time, and the
# week of the runtime `apt-get upgrade` (#255):
#   build_args<<EOF_<random>
#   MMDVMHOST_REF=<sha>
#   ...
#   FERROSPOT_COMMIT=<sha>
#   FERROSPOT_REFNAME=<branch or tag>
#   FERROSPOT_BUILD_DATE=<UTC, RFC 3339>
#   FERROSPOT_VERSION=<SemVer, below>
#   UPGRADE_EPOCH=<ISO year>-W<ISO week>
#   EOF_<random>
# UPGRADE_EPOCH is part of the upgrade step's cache key, so the build cache
# reuses that layer for a week at most. FSP_UPGRADE_EPOCH overrides it (tests).
# With G4KLX_FROM (prebuilt|source) and G4KLX_INPUTS (the artifact's input
# hash) set, as `scripts/g4klx-pin.sh select` prints them, those two are
# passed on as build args too (#255).
# FERROSPOT_VERSION (#420, decision 86) comes from the tag or `git describe`
# and the workspace Cargo.toml, never by hand:
#   - in a run started by a tag (GITHUB_REF_TYPE=tag), from that tag, which
#     must be vX.Y.Z or vX.Y.Z-rc.N and name Cargo.toml's version, or the
#     build stops. Not from describe: a release shares its last candidate's
#     commit, and describe would pick either tag.
#   - elsewhere on a tag vX.Y.Z or vX.Y.Z-rc.N: X.Y.Z or X.Y.Z-rc.N, checked
#     the same way.
#   - elsewhere: <Cargo version>-dev.<N>+g<short commit>, N = commits since
#     the last v tag, or since the root commit while there is none.
#   - in a shallow clone, which can't count them: <Cargo version>-dev+g<short>.
#     The image workflow checks out the full history (fetch-depth: 0).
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

# FerroSpot's own commit and ref, and the build time, for the About page
# (#259): the image sets them as FSP_BUILD_* (Dockerfile, runtime stage).
head=$(git rev-parse HEAD)
if ! printf '%s\n' "$head" | grep -Eq '^[0-9a-fA-F]{40}$'; then
	echo "upstream-refs.sh: invalid HEAD commit '$head'" >&2
	exit 1
fi
# GITHUB_REF_NAME in CI: main, v0.2.0, or 123/merge for a pull request.
refname=${GITHUB_REF_NAME:-$(git rev-parse --abbrev-ref HEAD)}
if ! printf '%s\n' "$refname" | grep -Eq '^[A-Za-z0-9._/-]{1,100}$'; then
	refname=unknown
fi
# The version (#420): see the top of this file.
cargo=$(sed -n '/^\[workspace\.package\]/,/^\[/s/^version = "\(.*\)"$/\1/p' "$(dirname -- "$0")/../Cargo.toml" | head -n 1)
if ! printf '%s\n' "$cargo" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
	echo "upstream-refs.sh: no X.Y.Z version in Cargo.toml's [workspace.package]: '$cargo'" >&2
	exit 1
fi
short=$(printf '%s' "$head" | cut -c1-7 | tr 'A-F' 'a-f')
# A release or candidate tag's version: vX.Y.Z or vX.Y.Z-rc.N, and the same
# X.Y.Z as Cargo.toml, or the build stops.
tag_version() {
	if ! printf '%s\n' "$1" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?$'; then
		echo "upstream-refs.sh: tag '$1' is not vX.Y.Z or vX.Y.Z-rc.N" >&2
		exit 1
	fi
	version=${1#v}
	if [ "${version%%-*}" != "$cargo" ]; then
		echo "upstream-refs.sh: tag '$1' doesn't match Cargo.toml's version $cargo" >&2
		exit 1
	fi
}
if [ "${GITHUB_REF_TYPE-}" = tag ]; then
	# A run started by a tag reports that tag. git describe can't be asked:
	# a release is tagged on its last candidate's commit, and with two tags
	# on one commit it picks one by tag type and date (#430 review).
	tag_version "${GITHUB_REF_NAME-}"
elif [ "$(git rev-parse --is-shallow-repository)" = true ]; then
	version="${cargo}-dev+g${short}"
elif described=$(git describe --tags --long --match 'v[0-9]*' HEAD 2>/dev/null); then
	# <tag>-<commits since>-g<sha>; the tag itself may contain '-' (rc).
	rest=${described%-g*}
	since=${rest##*-}
	tag=${rest%-*}
	if [ "$since" = 0 ]; then
		tag_version "$tag"
	else
		version="${cargo}-dev.${since}+g${short}"
	fi
else
	version="${cargo}-dev.$(git rev-list --count HEAD)+g${short}"
fi
if ! printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?(\+[0-9A-Za-z.]+)?$'; then
	echo "upstream-refs.sh: invalid version '$version'" >&2
	exit 1
fi

out="${out}FERROSPOT_COMMIT=${head}
FERROSPOT_REFNAME=${refname}
FERROSPOT_BUILD_DATE=$(date -u +%Y-%m-%dT%H:%M:%SZ)
FERROSPOT_VERSION=${version}
"

printf 'build_args<<%s\n' "$delim"
printf '%s' "$out"
printf 'UPGRADE_EPOCH=%s\n' "$epoch"
if [ -n "${G4KLX_FROM:-}" ]; then
	case "$G4KLX_FROM" in
	prebuilt | source) ;;
	*)
		echo "upstream-refs.sh: invalid G4KLX_FROM '$G4KLX_FROM'" >&2
		exit 1
		;;
	esac
	case "${G4KLX_INPUTS:-}" in
	'' | *[!0-9a-f]*)
		echo "upstream-refs.sh: invalid G4KLX_INPUTS '${G4KLX_INPUTS:-}'" >&2
		exit 1
		;;
	esac
	printf 'G4KLX_FROM=%s\nG4KLX_INPUTS=%s\n' "$G4KLX_FROM" "$G4KLX_INPUTS"
fi
printf '%s\n' "$delim"
