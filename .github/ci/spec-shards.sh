#!/usr/bin/env bash
# How many machines the two runs of a PR's new and changed browser tests get (build.yml, e2e-slow and e2e-webkit-changed). Setting a machine up
# takes longer than a few spec files take to run, so: one machine, and another for every further so many tests, four at most.
#
#   .github/ci/spec-shards.sh < changed paths (from the repo's root)      prints slow_shards=[..] and webkit_shards=[..]
set -euo pipefail
tests=0
while IFS= read -r f; do
  case $f in web/e2e/*.pw.ts) ;; *) continue ;; esac
  [ -f "$f" ] || continue   # deleted
  # Lines that start a test; a test made in a loop counts once, which the sizes below leave room for.
  tests=$((tests + $(grep -cE '^[[:space:]]*test(\.(only|fixme|fail|slow))?\(' "$f" || true)))
done
shards() { # tests-per-machine
  local n=$(((tests + $1 - 1) / $1)); [ "$n" -ge 1 ] || n=1; [ "$n" -le 4 ] || n=4
  seq -s, 1 "$n" | sed 's/,$//; s/.*/[&]/'
}
echo "slow_shards=$(shards 80)"      # slowed tests take about twice as long
echo "webkit_shards=$(shards 150)"
