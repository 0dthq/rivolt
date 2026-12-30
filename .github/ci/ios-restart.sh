#!/usr/bin/env bash
# Re-run the jobs of an ios.yml or ios-testflight.yml run that GitHub dropped without ever giving them a Mac ("The job was not acquired by Runner of type hosted").
# Used by ios-restart.yml when a run ends. A job that ran and failed, or was cancelled by a person or a newer push, is never re-run here.
#
#   .github/ci/ios-restart.sh RUN_ID      env: GH_REPO (owner/name), GH_TOKEN
set -euo pipefail

run_id=${1:?usage: ios-restart.sh RUN_ID}
MAX_ATTEMPTS=4

run=$(gh api "repos/$GH_REPO/actions/runs/$run_id")
attempt=$(jq -r '.run_attempt' <<<"$run")
event=$(jq -r '.event' <<<"$run")
branch=$(jq -r '.head_branch' <<<"$run")
head=$(jq -r '.head_sha' <<<"$run")
number=$(jq -r '.run_number' <<<"$run")
upload=0
case "$(jq -r '.path // ""' <<<"$run")" in */ios-testflight.yml*) upload=1 ;; esac

# A run a person or a newer push cancelled stays cancelled. A run with a dropped job and no cancel ends as a failure. A TestFlight run has one Mac
# job, and its dropped job ends as cancelled: whatever the run says, there the last try's own note decides.
if [ "$upload" = 0 ] && [ "$(jq -r '.conclusion // ""' <<<"$run")" = cancelled ]; then echo "run $run_id was cancelled: not re-run"; exit 0; fi

# Every try of every job: a new attempt lists the jobs it did not re-run again, under new ids and without their annotations.
jobs=$(gh api "repos/$GH_REPO/actions/runs/$run_id/jobs?filter=all&per_page=100")
statuses=$(gh api "repos/$GH_REPO/commits/$head/statuses?per_page=100")
dropped=() other=0
while IFS=$'\t' read -r id runner ids name; do
  [ -n "$id" ] || continue
  # Passed on a maintainer's Mac for this commit: running it again here would hold the TestFlight check and could turn it red.
  if jq -e --arg c "local/$name" '[.[] | select(.context == $c)] | max_by(.id) | .state == "success" and .creator.type == "User"' \
    <<<"$statuses" >/dev/null; then echo "$name passed on a maintainer's Mac: left alone"; other=$((other + 1)); continue; fi
  lost=0
  if [ "$runner" = - ]; then
    [ "$upload" = 0 ] || ids=$id
    for try in ${ids//,/ }; do
      notes=$(gh api "repos/$GH_REPO/check-runs/$try/annotations?per_page=50" --jq '.[].message')
      case "$notes" in *"was not acquired by Runner"*) lost=1 ;; esac
    done
  fi
  if [ "$lost" = 1 ]; then dropped+=("$id"); else other=$((other + 1)); fi
done < <(jq -r '.jobs | group_by(.name)[] | (max_by([.run_attempt, .id])) as $last
  | select($last.conclusion == "failure" or $last.conclusion == "cancelled")
  | [$last.id, (if ($last.runner_name // "") == "" then "-" else "mac" end),
     ([.[] | select((.runner_name // "") == "") | .id | tostring] | join(",") | if . == "" then "-" else . end), $last.name] | @tsv' <<<"$jobs")

if [ "${#dropped[@]}" = 0 ]; then echo "no job of run $run_id was dropped for want of a Mac"; exit 0; fi
if [ "$attempt" -ge "$MAX_ATTEMPTS" ]; then
  echo "::warning::${#dropped[@]} job(s) got no Mac, and this was attempt $attempt of $MAX_ATTEMPTS: not re-run again"
  exit 0
fi
# An upload goes first: an ios run's jobs are not asked for while one is waiting for its Mac.
[ "$upload" = 1 ] || bash "$(dirname "$0")/uploads-first.sh"
# A newer push has its own run. On a PR, also when the branch is gone. On main, only a newer iOS run counts: other commits do not repeat it.
if [ "$upload" = 1 ]; then
  newer=$(gh api "repos/$GH_REPO/actions/workflows/ios-testflight.yml/runs?event=$event&per_page=30" \
    --jq "[.workflow_runs[] | select(.run_number > $number)] | length")
  if [ "$newer" != 0 ]; then echo "a newer TestFlight run exists: not re-run"; exit 0; fi
elif [ "$event" = pull_request ]; then
  now=$(gh api "repos/$GH_REPO/commits/$branch" --jq .sha 2>/dev/null || true)
  if [ "$now" != "$head" ]; then echo "$branch has moved on from ${head:0:7}: not re-run"; exit 0; fi
else
  newer=$(gh api "repos/$GH_REPO/actions/workflows/ios.yml/runs?branch=$branch&event=$event&per_page=30" \
    --jq "[.workflow_runs[] | select(.run_number > $number)] | length")
  if [ "$newer" != 0 ]; then echo "a newer iOS run of $branch exists: not re-run"; exit 0; fi
fi

if [ "$other" = 0 ]; then
  gh api -X POST "repos/$GH_REPO/actions/runs/$run_id/rerun-failed-jobs" >/dev/null
  echo "re-ran the ${#dropped[@]} job(s) of run $run_id that got no Mac (attempt $((attempt + 1)))"
else
  # rerun-failed-jobs would also repeat a job that really failed: only the dropped one, the next when its attempt ends.
  gh api -X POST "repos/$GH_REPO/actions/jobs/${dropped[0]}/rerun" >/dev/null
  echo "re-ran job ${dropped[0]} of run $run_id, which got no Mac (${#dropped[@]} such, $other other failed job(s) left alone)"
fi
