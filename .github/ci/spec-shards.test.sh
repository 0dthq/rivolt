#!/usr/bin/env bash
# Tests for spec-shards.sh, and that build.yml takes both jobs' machines from it.
set -uo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
f="$here/../workflows/build.yml"
t=$(mktemp -d)   # left for the runner to discard
mkdir -p "$t/web/e2e"
fail=0
spec() { for _ in $(seq 1 "$2"); do echo 'test("x", async () => {});'; done >"$t/web/e2e/$1.pw.ts"; }
spec one 1; spec eighty 80; spec more 81; spec huge 900
case_() { # name want-slow want-webkit paths...
  local name=$1 want="slow_shards=$2 webkit_shards=$3" got; shift 3
  got=$(cd "$t" && printf '%s\n' "$@" | bash "$here/spec-shards.sh" | tr '\n' ' ')
  if [ "$got" = "$want " ]; then echo "ok   $name"; else echo "FAIL $name: got $got, want $want"; fail=1; fi
}
case_ "no spec: one machine" "[1]" "[1]" web/src/a.ts
case_ "a deleted spec counts nothing" "[1]" "[1]" web/e2e/gone.pw.ts
case_ "one test" "[1]" "[1]" web/e2e/one.pw.ts
case_ "80 tests still fit one" "[1]" "[1]" web/e2e/eighty.pw.ts
case_ "81 slowed tests take two" "[1,2]" "[1]" web/e2e/more.pw.ts
case_ "files add up" "[1,2,3]" "[1,2]" web/e2e/eighty.pw.ts web/e2e/more.pw.ts
case_ "four at most" "[1,2,3,4]" "[1,2,3,4]" web/e2e/huge.pw.ts
job() { awk -v j="  $1:" '$0 == j {on=1; next} on && /^  [a-z0-9-]+:$/ {exit} on' "$f"; }
for j in e2e-slow:slow_shards e2e-webkit-changed:webkit_shards; do
  body=$(job "${j%:*}")
  if grep -q "shard: \${{ fromJSON(needs.changes.outputs.${j#*:} || '\[1\]') }}" <<<"$body" && grep -q -- '--shard="$SHARD/$SHARDS"' <<<"$body" \
    && grep -q 'SHARDS: ${{ strategy.job-total }}' <<<"$body" && grep -q "${j#*:}: \${{ steps.f.outputs.${j#*:} }}" <<<"$(job changes)"
  then echo "ok   ${j%:*} takes its machines from the count"; else echo "FAIL ${j%:*} does not take its machines from the count"; fail=1; fi
done
exit $fail
