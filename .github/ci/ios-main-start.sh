#!/usr/bin/env bash
# The iPhone run of a PR's commit HEAD ended without a pass: start main's suite if main had skipped it for that run (ios-main-after-pr.yml).
#
#   .github/ci/ios-main-start.sh HEAD
#
# ios-main-green.sh --start decides: 0 start it, 3 not needed. Anything else (main's run is still deciding, or not listed yet; GitHub did not
# answer): ask again, for about five minutes, then start it. A second run costs Macs, a missing one would leave main untested.
set -uo pipefail
head=${1:?usage: ios-main-start.sh HEAD}
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
for _ in $(seq 1 20); do
  git fetch -q origin main || true
  rc=0; bash "$here/ios-main-green.sh" --start origin/main "$head" || rc=$?
  case $rc in 0) break ;; 3) exit 0 ;; esac
  sleep 15
done
for _ in 1 2 3 4 5; do
  gh workflow run ios.yml --ref main -f suite_only=true && exit 0
  sleep 15
done
echo "::error::main's iPhone suite could not be started: run ios.yml on main by hand (suite_only)"
exit 1
