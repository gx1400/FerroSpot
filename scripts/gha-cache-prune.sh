#!/bin/sh
# Delete the GitHub Actions caches of pull requests that are no longer open
# (#255). A PR's caches are scoped to refs/pull/<n>/merge, so nothing else can
# read them once it is merged or closed; they only count against the repo's
# 10 GB cache limit until GitHub evicts them.
# Usage: scripts/gha-cache-prune.sh <owner/repo> [--dry-run]
# Needs gh with GH_TOKEN (actions: write, pull-requests: read).
set -eu

repo=${1:-}
dry=${2:-}
if [ -z "$repo" ] || { [ -n "$dry" ] && [ "$dry" != --dry-run ]; }; then
	echo "usage: gha-cache-prune.sh <owner/repo> [--dry-run]" >&2
	exit 2
fi

list=$(gh cache list -R "$repo" --limit 1000 --json id,ref,sizeInBytes \
	--jq '.[] | "\(.id) \(.ref) \(.sizeInBytes)"')

deleted=0
kept=0
bytes=0
open_prs=" "
closed_prs=" "
while read -r id ref size; do
	[ -n "${id:-}" ] || continue
	case "$ref" in
	refs/pull/*/merge) ;;
	*)
		kept=$((kept + 1))
		continue
		;;
	esac
	n=${ref#refs/pull/}
	n=${n%/merge}
	case "$n" in
	'' | *[!0-9]*)
		echo "gha-cache-prune.sh: unexpected ref '$ref'" >&2
		exit 1
		;;
	esac
	case "$open_prs" in *" $n "*)
		kept=$((kept + 1))
		continue
		;;
	esac
	case "$closed_prs" in *" $n "*) ;; *)
		state=$(gh pr view "$n" -R "$repo" --json state --jq .state)
		if [ "$state" = OPEN ]; then
			open_prs="$open_prs$n "
			kept=$((kept + 1))
			continue
		fi
		closed_prs="$closed_prs$n "
		;;
	esac
	if [ "$dry" = --dry-run ]; then
		echo "would delete cache $id ($ref, $size bytes)"
	else
		gh cache delete "$id" -R "$repo"
		echo "deleted cache $id ($ref, $size bytes)"
	fi
	deleted=$((deleted + 1))
	bytes=$((bytes + size))
done <<EOF
$list
EOF

echo "closed-PR caches: $deleted ($((bytes / 1048576)) MiB); kept: $kept"
