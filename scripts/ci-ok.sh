#!/bin/sh
# The verdict of ci.yml's "CI OK" job, the one required check (#256).
#
# Takes one `job=result` argument per job CI OK waits for, with the result
# GitHub reports (success, failure, cancelled or skipped), and:
#   EVENT  the workflow event (pull_request, merge_group, push, ...)
#   CODE   output `code` of the changes job (scripts/ci-changes.sh)
#   UX     output `ux` of the changes job
# A job passes when it succeeded. A skipped job passes only where its skip is
# the intended one:
#   changes, lint-misc, gitleaks   never; they always run
#   ux                             the event isn't a pull request, or the pull
#                                  request doesn't change the suite's inputs
#                                  (UX=false)
#   every other job                the docs-only fast path (CODE=false)
# Anything else fails, also a result or an output this script doesn't know,
# so a doubt never reads as a pass. Exit 0 pass, 1 fail, 2 usage.
#
# Usage: EVENT=pull_request CODE=true UX=true scripts/ci-ok.sh rust=success ux=skipped ...
set -eu

[ $# -gt 0 ] || {
	echo "Usage: EVENT=<event> CODE=<true|false> UX=<true|false> $0 <job>=<result>..." >&2
	exit 2
}

event=${EVENT:-}
code=${CODE:-}
ux=${UX:-}
echo "event: ${event:-unknown}, code changed: ${code:-unknown}, UX inputs changed: ${ux:-unknown}"

failed=0
for pair in "$@"; do
	case $pair in
	?*=?*) ;;
	*)
		echo "FAIL: not a job=result argument: $pair" >&2
		exit 2
		;;
	esac
	job=${pair%%=*}
	result=${pair#*=}
	verdict=fail
	case $result in
	success) verdict=ok ;;
	skipped)
		case $job in
		changes | lint-misc | gitleaks) ;;
		ux)
			if [ -n "$event" ] && [ "$event" != pull_request ]; then
				verdict="ok (pull requests only)"
			elif [ "$ux" = false ] || [ "$code" = false ]; then
				verdict="ok (its inputs didn't change)"
			fi
			;;
		*)
			[ "$code" != false ] || verdict="ok (docs-only fast path)"
			;;
		esac
		;;
	esac
	echo "$job: $result -> $verdict"
	[ "$verdict" != fail ] || failed=1
done

if [ "$failed" -ne 0 ]; then
	echo "CI OK: failed" >&2
	exit 1
fi
echo "CI OK: passed"
