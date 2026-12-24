#!/usr/bin/env bash
# Did the full iOS suite pass for the iOS app at SHA? Used by ios-testflight.yml before anything reaches TestFlight.
#
#   .github/ci/ios-main-green.sh SHA
#
# One full run is enough. Either of these passes:
#   1. The merged PR's own full run (label full-ci): the PR head is an ancestor of SHA, and ios/, ios.yml and scripts/ios-ci.sh are
#      byte-identical there and at SHA. So nothing that decides the result has changed since, and main need not run it again first.
#   2. A run on main (a push or a manual run) for a commit with the same ios/ tree. Matching the tree, not the commit: ios.yml only runs for
#      commits that touch it, so the commit an ios-v* tag lands on usually has no run of its own.
# In both, every macOS job of the suite must have run on a Mac and passed: skipped, cancelled or never started is not a pass. The small-phone
# group, ui-tests (plan-small), runs on main only and does not hold a release; screenshots and appstore are not part of the suite.
# When neither passes it fails, naming the main run to look at. A red run turns green by re-running its failed jobs (Actions: Re-run failed
# jobs); then run the TestFlight job again.
#
# Env: GH_REPO (owner/name) and GH_TOKEN for the API. For the tests, files instead of the API: RUNS_JSON (main's runs), PR_RUNS_JSON (PR runs)
# and JOBS_DIR (<run id>.json, a run's jobs).
set -euo pipefail

sha=${1:?usage: ios-main-green.sh SHA}
want=$(git rev-parse "$sha:ios")
suite_paths=(ios .github/workflows/ios.yml scripts/ios-ci.sh)

runs_api() { gh api -X GET "repos/$GH_REPO/actions/workflows/ios.yml/runs" -f per_page=100 "$@"; }
jobs_of() {
  if [ -n "${JOBS_DIR:-}" ]; then cat "$JOBS_DIR/$1.json"; else gh api -X GET "repos/$GH_REPO/actions/runs/$1/jobs" -f per_page=100; fi
}

# Every macOS job of run $1 that a release needs ran on a Mac and passed. A matrix whose `if` was false is one skipped job, so it fails here.
suite_passed() {
  local jobs
  jobs=$(jobs_of "$1") || return 1
  jq -e '
    [.jobs[] | select(any(.labels[]; startswith("ubuntu")) | not)
             | select(.name | IN("screenshots", "appstore", "ui-tests (plan-small)") | not)] as $mac
    | (.total_count == (.jobs | length))
      and any($mac[]; .name == "build-test") and any($mac[]; .name == "unit-tests-ios-26-compat")
      and any($mac[]; .name | startswith("ui-tests ("))
      and all($mac[]; .conclusion == "success" and (.runner_name // "") != "")' >/dev/null <<<"$jobs"
}

# The same content at commit $1 as at SHA, for everything that decides the suite's result.
same_suite() {
  local p a b
  for p in "${suite_paths[@]}"; do
    a=$(git rev-parse -q --verify "$1:$p" 2>/dev/null) && b=$(git rev-parse -q --verify "$sha:$p" 2>/dev/null) && [ "$a" = "$b" ] || return 1
  done
}

if [ -n "${PR_RUNS_JSON:-}" ]; then pr_runs=$(cat "$PR_RUNS_JSON"); else pr_runs=$(runs_api -f event=pull_request -f status=success); fi
while IFS=$'\t' read -r id head url; do
  [ -n "$id" ] || continue
  git merge-base --is-ancestor "$head" "$sha" 2>/dev/null || continue   # merged, and in this app's history
  same_suite "$head" || continue
  suite_passed "$id" || continue
  echo "The full iOS suite passed on the merged PR for this app: $url (commit ${head:0:7})"
  exit 0
done < <(jq -r '.workflow_runs[] | select(.event == "pull_request" and .status == "completed" and .conclusion == "success")
                | [.id, .head_sha, .html_url] | @tsv' <<<"$pr_runs")

if [ -n "${RUNS_JSON:-}" ]; then runs=$(cat "$RUNS_JSON"); else runs=$(runs_api -f branch=main); fi

# Newest first: the first run of a matching tree is the one that counts for a red or a running result, but any green one passes.
red="" running=""
while IFS=$'\t' read -r id head event status conclusion url; do
  [ -n "$id" ] || continue
  case "$event" in push|workflow_dispatch) ;; *) continue ;; esac
  tree=$(git rev-parse -q --verify "$head:ios" 2>/dev/null || true)
  [ "$tree" = "$want" ] || continue
  if suite_passed "$id"; then
    echo "The iOS suite passed on main for this app: $url (commit ${head:0:7})"
    exit 0
  fi
  if [ "$status" != completed ]; then
    [ -n "$running" ] || running="$url"
  elif [ "$conclusion" != cancelled ] && [ "$conclusion" != skipped ]; then
    [ -n "$red" ] || red="$url ($conclusion)"
  fi
done < <(jq -r '.workflow_runs[] | [.id, .head_sha, .event, .status, (.conclusion // "none"), .html_url] | @tsv' <<<"$runs")

if [ -n "$running" ]; then
  echo "The iOS suite on main for this app has not finished: $running. Run this again once it is green." >&2
elif [ -n "$red" ]; then
  echo "The iOS suite on main for this app is red: $red. Fix it, or re-run its failed jobs if they were flaky, then run this again." >&2
else
  echo "No full iOS run tested this app (ios/ tree ${want:0:12} at ${sha:0:7}). Tag a commit whose PR had the full-ci label and a green run, or run ios.yml on main." >&2
fi
exit 1
