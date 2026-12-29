#!/usr/bin/env bash
# Re-run the jobs of an ios.yml run that GitHub dropped without ever giving them a Mac ("The job was not acquired by Runner of type hosted").
# Used by ios-restart.yml when a run ends. A job that ran and failed, or was cancelled by a person or a newer push, is never re-run here.
#
#   .github/ci/ios-restart.sh RUN_ID      env: GH_REPO (owner/name), GH_TOKEN
set -euo pipefail

run_id=${1:?usage: ios-restart.sh RUN_ID}
MAX_ATTEMPTS=4

run=$(gh api "repos/$GH_REPO/actions/runs/$run_id")
attempt=$(jq -r '.run_attempt' <<<"$run")
branch=$(jq -r '.head_branch' <<<"$run")
head=$(jq -r '.head_sha' <<<"$run")

jobs=$(gh api "repos/$GH_REPO/actions/runs/$run_id/jobs?filter=latest&per_page=100")
dropped=() other=0
while IFS=$'\t' read -r id runner; do
  [ -n "$id" ] || continue
  if [ "$runner" = - ] && gh api "repos/$GH_REPO/check-runs/$id/annotations?per_page=50" \
    --jq '.[].message' | grep -F 'was not acquired by Runner' >/dev/null; then
    dropped+=("$id")
  else
    other=$((other + 1))
  fi
done < <(jq -r '.jobs[] | select(.conclusion == "failure" or .conclusion == "cancelled")
  | [.id, (if (.runner_name // "") == "" then "-" else "mac" end)] | @tsv' <<<"$jobs")

if [ "${#dropped[@]}" = 0 ]; then echo "no job of run $run_id was dropped for want of a Mac"; exit 0; fi
if [ "$attempt" -ge "$MAX_ATTEMPTS" ]; then
  echo "::warning::${#dropped[@]} job(s) got no Mac, and this was attempt $attempt of $MAX_ATTEMPTS: not re-run again"
  exit 0
fi
# A newer push has its own run.
now=$(gh api "repos/$GH_REPO/commits/$branch" --jq .sha 2>/dev/null || true)
if [ "$now" != "$head" ]; then echo "$branch has moved on from ${head:0:7}: not re-run"; exit 0; fi

if [ "$other" = 0 ]; then
  gh api -X POST "repos/$GH_REPO/actions/runs/$run_id/rerun-failed-jobs" >/dev/null
  echo "re-ran the ${#dropped[@]} job(s) of run $run_id that got no Mac (attempt $((attempt + 1)))"
else
  # rerun-failed-jobs would also repeat a job that really failed: only the dropped one, the next when its attempt ends.
  gh api -X POST "repos/$GH_REPO/actions/jobs/${dropped[0]}/rerun" >/dev/null
  echo "re-ran job ${dropped[0]} of run $run_id, which got no Mac (${#dropped[@]} such, $other that failed otherwise are left alone)"
fi
