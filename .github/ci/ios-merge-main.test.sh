#!/usr/bin/env bash
# ios-merge-main.sh on a throwaway repository: an old merge commit gets today's main; a current one is left alone; a conflict fails.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
t=$(mktemp -d)
cd "$t"
g() { git -c user.name=t -c user.email=t@invalid -c commit.gpgsign=false "$@"; }
g init -q -b main . && echo one > a && g add a && g commit -qm one
g switch -qc pr && echo pr > p && g add p && g commit -qm pr
g switch -qc old main && g merge -q --no-ff -m merge pr
g switch -q main && echo two > b && g add b && g commit -qm two
now=$(git rev-parse main)
g switch -q old
out=$(bash "$here/ios-merge-main.sh" "$now")
[ -f b ] && [ -f p ] && [[ $out == *"merged here"* ]] && echo "PASS old merge commit gets today's main"
head=$(git rev-parse HEAD)
out=$(bash "$here/ios-merge-main.sh" "$now")
[ "$(git rev-parse HEAD)" = "$head" ] && [[ $out == *"already has it"* ]] && echo "PASS current one is left alone"
g switch -q main && echo main > p && g add p && g commit -qm clash
now=$(git rev-parse main)
g switch -q old
if bash "$here/ios-merge-main.sh" "$now" >/dev/null 2>&1; then echo "FAIL a conflict passed"; exit 1; fi
echo "PASS a conflict fails"
