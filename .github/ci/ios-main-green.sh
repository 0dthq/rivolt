#!/usr/bin/env bash
# Did the full iOS suite pass for the iOS app at SHA? Used by ios-testflight.yml before anything reaches TestFlight.
#
#   .github/ci/ios-main-green.sh SHA                 exit 0: yes
#   .github/ci/ios-main-green.sh --twin SHA          may main's own run for SHA be skipped? (ios.yml, gate) exit 0: yes
#   .github/ci/ios-main-green.sh --start SHA HEAD    the PR run for HEAD ended: must main's run start after all? (ios-main-after-pr.yml) exit 0: yes, 3: no, 2: ask again
#   .github/ci/ios-main-green.sh --text-only SHA     are the changed paths on stdin all App Store text at SHA? (ios.yml, gate, for a PR) exit 0: yes
#
# One full run is enough. Either of these passes:
#   1. The merged PR's own full run (label full-ci): SHA is on main's first-parent line, the PR head is an ancestor of it, ios/, ios.yml, scripts/ios-ci.sh and the UI split
#      (scripts/ios_split.py, ios-times.tsv) are
#      byte-identical in both, and no other commit since touched them. The last part matters because a PR run checks out the PR merged with
#      main, not the head it is listed under: a change on main that was later reverted would have been in the run and not in SHA.
#   2. A run on main (a push or a manual run) for a commit with the same ios/ tree. Matching the tree, not the commit: ios.yml only runs for
#      commits that touch it, so the commit an ios-v* tag lands on usually has no run of its own.
#   3. A manual run (Run workflow) on SHA itself, on any branch: a release built from a release branch. It checked out exactly what is
#      tagged, so here the commit must match, not the tree.
# In all of them, every macOS job of the suite must have run on a Mac and passed: skipped, cancelled or never started is not a pass. In the first, a
# job GitHub skipped, or cancelled before it got a Mac, also passes when the newest "local/<job>" status on the PR head itself is success:
# scripts/ios-ci-local.sh runs the workflow's own steps for that head on a maintainer's Mac and posts it. GitHub lets only accounts that can
# write to the repo post a status, and one posted by a bot or a workflow does not count. A job that started on GitHub and failed, timed out or was
# cancelled still fails here, also when a later try never started, until it passes there. One exception: a UI group our own workflows stopped
# (pr-closed-cancel.yml, when the PR merged) before its first test had started counts as never run; see stopped_by_us.
#
# When none passes it fails, naming the run to look at. A red run turns green by re-running its failed jobs (Actions: Re-run failed
# jobs); then run the TestFlight job again.
#
# Main's run is skipped (--twin) when the merged PR's full run passed, or is going and nothing in it has failed, for the same iPhone files: what 1 asks,
# and every other file main changed since the PR's head is one no iPhone job reads (HARMLESS). A skipped run is never a pass above: only the PR's run
# can give that. While that run is going the answer here is "not finished"; when it ends without a pass, --start has main run the suite.
#
# Env: GH_REPO (owner/name) and GH_TOKEN for the API. For the tests, files instead of the API: RUNS_JSON (main's runs), PR_RUNS_JSON (PR runs),
# SHA_RUNS_JSON (manual runs on SHA; none when RUNS_JSON is set without it)
# and JOBS_DIR (<run id>.json, a run's jobs; status-<sha>.json, a commit's statuses; notes-<job id>.json and log-<job id>.txt, a job's annotations and log); MAIN_REF instead of origin/main.
set -euo pipefail

mode=release
case "${1:-}" in --twin|--start|--text-only) mode=${1#--}; shift ;; esac
sha=${1:?usage: ios-main-green.sh [--twin|--start] SHA [HEAD]}
ended=${2:-}
[ "$mode" != start ] || [ -n "$ended" ] || { echo "--start needs the PR run's head" >&2; exit 1; }
main_ref=${MAIN_REF:-origin/main}
suite_paths=(ios .github/workflows/ios.yml scripts/ios-ci.sh scripts/ios_quiet.py scripts/ios_split.py .github/ci/ios-times.tsv)

# The Markdown under ios/store is text for the App Store page: no iPhone job builds or tests with it, and ios.yml starts no run on main for it.
# That holds while the app, its project and its jobs never say "store/" or name one of those files (the same check as rivolt-infra's merge tool);
# once they do, the texts count like any other file of ios/.
texts='ios/store/.+\.md'
texts_read() { # commit
  local names hits rc=0
  names=$(git ls-tree -r --name-only "$1" -- ios/store) || return 0
  names=$(sed -nE 's|.*/||; s/\./\\./g; /md$/p' <<<"$names" | paste -sd'|' -)
  hits=$(git grep -hE "store/${names:+|$names}" "$1" -- 'ios/*.swift' ios/project.yml scripts/ios-ci.sh .github/workflows/ios.yml) || rc=$?
  [ "$rc" = 1 ] && return 1
  [ "$rc" = 0 ] || return 0
  grep -qvE '^[[:space:]]*(python3 -I ios/store/|- "!ios/store/\*\*/\*\.md"|/// ios/store/review-subscription\.png)' <<<"$hits"
}
# What the iPhone jobs see of ios/ at a commit, as one hash; nothing and an error for a commit that is not there.
app_tree() {
  local list
  list=$(git ls-tree -r --full-tree "$1" -- ios) && [ -n "$list" ] || return 1
  texts_read "$1" || list=$(awk -F'\t' -v t="^$texts\$" '$2 !~ t' <<<"$list")
  git hash-object --stdin <<<"$list"
}
if [ "$mode" = text-only ]; then
  n=0
  while IFS= read -r f; do [[ $f =~ ^$texts$ ]] || exit 1; n=$((n + 1)); done
  [ "$n" -gt 0 ] && git rev-parse -q --verify "$sha^{commit}" >/dev/null && ! texts_read "$sha" || exit 1
  echo "Only App Store text changed: no iPhone job builds or tests with it."
  exit 0
fi
want=$(app_tree "$sha")

# The macOS jobs of ios.yml that a release needs, by the names GitHub shows: one missing or renamed is a red, never a quiet pass
# (ios-main-green.test.sh compares this list with ios.yml).
needed='["build-test","unit-tests-ios-26-compat","ui-tests (data)","ui-tests (trips)","ui-tests (rest)"]'
runs_api() { gh api -X GET "repos/$GH_REPO/actions/workflows/ios.yml/runs" -f per_page=100 "$@"; }
jobs_of() {
  if [ -n "${JOBS_DIR:-}" ]; then cat "$JOBS_DIR/$1.json"; else gh api -X GET "repos/$GH_REPO/actions/runs/$1/jobs" -f per_page=100; fi
}

# Every macOS job of run $1 that a release needs ran on a Mac and passed. A matrix whose `if` was false is one skipped job, so it fails here.
suite_passed() {
  local jobs
  jobs=$(jobs_of "$1") || return 1
  jq -e --argjson needed "$needed" '
    [.jobs[] | select(any(.labels[]; startswith("ubuntu")) | not)
             | select(.name | IN("screenshots", "appstore") | not)] as $mac
    | (.total_count == (.jobs | length))
      and ($needed - [$mac[].name] == [])
      and all($mac[]; .conclusion == "success" and (.runner_name // "") != "")' >/dev/null <<<"$jobs"
}

# Every try of every job, for all of the PR runs listed for head $1 (one being run again too), as one list, oldest first. A list that is not complete is an error.
head_jobs() {
  local id one all="" ids
  ids=$(jq -r --arg h "$1" '.workflow_runs[] | select(.head_sha == $h) | .id' <<<"$pr_runs") || return 1
  for id in $ids; do
    if [ -n "${JOBS_DIR:-}" ]; then one=$(cat "$JOBS_DIR/$id.json"); else one=$(gh api -X GET "repos/$GH_REPO/actions/runs/$id/jobs" -f filter=all -f per_page=100); fi || return 1
    all+=$(jq -c 'if .total_count == (.jobs | length) then .jobs else error("incomplete") end' <<<"$one" 2>/dev/null)$'\n' || return 1
  done
  jq -cs 'add | sort_by(.completed_at // "")' <<<"$all"
}

statuses_of() {
  if [ -n "${JOBS_DIR:-}" ]; then cat "$JOBS_DIR/status-$1.json" 2>/dev/null || echo '[]'; else gh api -X GET "repos/$GH_REPO/commits/$1/statuses" -f per_page=100; fi
}

notes_of() {
  if [ -n "${JOBS_DIR:-}" ]; then cat "$JOBS_DIR/notes-$1.json" 2>/dev/null; else gh api -X GET "repos/$GH_REPO/check-runs/$1/annotations" -f per_page=100; fi
}

# curl, not gh: newer versions of gh refuse to print a log with terminal colours in it. The token is not sent on to where the log is stored.
log_of() {
  if [ -n "${JOBS_DIR:-}" ]; then cat "$JOBS_DIR/log-$1.txt" 2>/dev/null; else
    curl -sSfL --retry 3 --max-time 60 -H @<(printf 'Authorization: Bearer %s' "$GH_TOKEN") "https://api.github.com/repos/$GH_REPO/actions/jobs/$1/logs"; fi
}

# Of the job tries $1, the ids of the UI groups that got a Mac and were cancelled by our own workflows before a test had started. That is:
# GitHub's annotations say the run was canceled by @github-actions[bot] and hold nothing else than what follows from that (a time limit, a
# person's cancel and a failed test's warning each have a text of their own); no step had failed before the one that was cut off; and the log
# goes from the UI step to the cancel without "Writing result bundle at path:", which xcodebuild prints when the tests start. A group stopped
# during its tests can hide failures: scripts/ios-ci.sh reports them only when the whole first pass ends. What cannot be read is left out.
stopped_by_us() {
  local id ids notes log out=""
  ids=$(jq -r '.[] | select(.conclusion == "cancelled" and (.runner_name // "") != "" and (.name | startswith("ui-tests (")))
    | ((.steps // []) | sort_by(.number)) as $s | ([$s[].conclusion] | index("cancelled")) as $cut
    | select($cut != null and all($s[:$cut][]; .conclusion == "success" or .conclusion == "skipped")
        and all($s[$cut + 1:][]; .conclusion != "failure" or (.name | startswith("Test summary")))) | .id' <<<"$1") || return 1
  for id in $ids; do
    notes=$(notes_of "$id") || continue
    jq -e 'type == "array" and length < 100 and any(.[]; .message == "The run was canceled by @github-actions[bot].")
      and all(.[]; .annotation_level == "notice" or .message == "The run was canceled by @github-actions[bot]."
        or .message == "The operation was canceled." or (.message | test("^Process completed with exit code [0-9]+\\.$")))' >/dev/null 2>&1 <<<"$notes" || continue
    log=$(log_of "$id") || continue
    [[ $log == *"Run scripts/ios-ci.sh ui-tests"*"The operation was canceled"* && $log != *"Writing result bundle at path:"* ]] || continue
    out+="$id "
  done
  jq -cn --arg ids "$out" '$ids | split(" ") | map(select(. != "") | tonumber)'
}

# PR run $1 for head $2: each macOS job a release needs passed on GitHub or, when GitHub never ran it, here (see the top). Prints the jobs taken
# from a local pass. No other job of the run may have failed.
pr_suite_passed() {
  local jobs tries statuses stopped
  jobs=$(jobs_of "$1") && tries=$(head_jobs "$2") && statuses=$(statuses_of "$2") && stopped=$(stopped_by_us "$tries") || return 1
  # As files: a long list does not fit in one argument on Linux.
  jq -er --argjson needed "$needed" --argjson stopped "$stopped" --slurpfile t <(printf '%s' "$tries") --slurpfile s <(printf '%s' "$statuses") '
    $t[0] as $tries | $s[0] as $statuses |
    def exempt: .name | IN("screenshots", "appstore");
    # Cancelled with a Mac: it started, and GitHub also calls a job cancelled that hung until its time limit.
    def ran: .conclusion != null and .conclusion != "skipped" and (.conclusion != "cancelled" or ((.runner_name // "") != "" and (.id | IN($stopped[]) | not)));
    def locally: ("local/" + .) as $c
      | ([$statuses[] | select(.context == $c)] | max_by(.id)) as $s | $s.state == "success" and $s.creator.type == "User";
    # The newest try that ran decides; only when none did, the local status.
    def verdict: . as $n | ([$tries[] | select(.name == $n and ran)] | last) as $j
      | if $j == null then (if ($n | locally) then "local" else "none" end)
        elif $j.conclusion == "success" and ($j.runner_name // "") != "" then "github" else "none" end;
    [.jobs[] | select(any(.labels[]; startswith("ubuntu")) | not) | select(exempt | not) | .name] as $mac
    | [$mac[] | {name: ., by: verdict}] as $v
    | if (.total_count == (.jobs | length))
        and ($needed - $mac == [])
        and all($v[]; .by != "none") and all(.jobs[]; exempt or (ran | not) or .conclusion == "success")
      then [$v[] | select(.by == "local") | .name] | join(", ") else empty end' <<<"$jobs"
}

# The suite's files are the same at PR head $1 and at SHA, and no commit outside that PR touched them on the way.
same_suite() {
  local p a b others paths=("${suite_paths[@]}")
  a=$(app_tree "$1" 2>/dev/null) && [ "$a" = "$want" ] || return 1
  for p in "${suite_paths[@]:1}"; do
    a=$(git rev-parse -q --verify "$1:$p" 2>/dev/null) && b=$(git rev-parse -q --verify "$sha:$p" 2>/dev/null) && [ "$a" = "$b" ] || return 1
  done
  texts_read "$sha" || paths+=(':(exclude,glob)ios/store/**/*.md')
  others=$(git rev-list --full-history --no-merges "$1..$sha" -- "${paths[@]}") && [ -z "$others" ]
}

# For --twin and --start only: files no iPhone job builds from, runs or reads. The same folders as in rivolt-infra (ops/merge/ios_carry.py, which
# also says why), less what the app's code names (app_reads below). A file that is not here only costs a second run.
HARMLESS='^((internal|cmd)/.+\.go|internal/db/migrations/[^/]+\.sql|web/src/.+|web/e2e/.+\.ts|web/package-lock\.json|(docs|release-notes)/.+\.md|\.github/workflows/(build|release)\.yml)$'
FOLDERS='(web|internal|cmd|docs|release-notes)'   # the folders of the list, as ios/ would name them
# The paths of those folders that the app's Swift code names at SHA, one a line; a name put together at run time is cut where it starts to vary.
app_reads() {
  local out rc=0
  out=$(git grep -hoE "[\"/)]$FOLDERS/[^\"]*" "$sha" -- 'ios/*.swift') || rc=$?
  [ "$rc" -le 1 ] || return 1
  sed -E 's/^.//; s/\\\(.*//' <<<"$out"
}
# The PR's run was of its head merged with an earlier main. Everything main changed since the head left it, also what it changed back, is on the
# list and under none of the paths the app names.
same_for_iphone() {
  local files reads f r
  files=$(git -c core.quotePath=true diff --name-only --no-renames "$1" "$sha" && git -c core.quotePath=true log --no-merges --no-renames --name-only --format= "$1..$sha") || return 1
  reads=$(app_reads) || return 1
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    if [[ $f =~ ^$texts$ ]]; then texts_read "$sha" && return 1; continue; fi
    [[ $f =~ $HARMLESS ]] || return 1
    while IFS= read -r r; do
      [ -z "$r" ] || [[ $f != "$r"* ]] || return 1
    done <<<"$reads"
  done <<<"$files"
}
# That only holds while the app names those folders' files as paths: 0 when neither its code, its project nor its jobs put one together.
app_reads_only_known() {
  local rc=0
  git grep -qE "append[A-Za-z]*\([^)\"]*\"[./]*$FOLDERS\"" "$sha" -- 'ios/*.swift' || rc=$?
  [ "$rc" = 1 ] || return 1
  rc=0; git grep -qE '\.\./' "$sha" -- ios/project.yml 'ios/*.xcconfig' 'ios/*Package.swift' || rc=$?
  [ "$rc" = 1 ] || return 1
  rc=0; git grep -qE "(^|[^A-Za-z0-9_-])$FOLDERS/" "$sha" -- .github/workflows/ios.yml scripts/ios-ci.sh || rc=$?
  [ "$rc" = 1 ]
}

# Run $1's Mac jobs a release needs, in one word: failed (one of them), passing (all of them there,
# each passed or still to end), skipped (all of them), none (not decided yet), other. Nothing and an error when GitHub does not answer.
mac_state() {
  local jobs
  jobs=$(jobs_of "$1") || return 1
  jq -er --argjson needed "$needed" '
    [.jobs[] | select(any(.labels[]; startswith("ubuntu")) | not)
             | select(.name | IN("screenshots", "appstore") | not)] as $mac
    | if .total_count != (.jobs | length) then "other"
      elif ($mac | length) == 0 then "none"
      elif any($mac[]; .conclusion | IN("failure", "timed_out", "startup_failure")) then "failed"
      elif all($mac[]; .conclusion == "skipped") then "skipped"
      elif all($mac[]; .conclusion == null or .conclusion == "success") and ($needed - [$mac[].name] == []) then "passing"
      else "other" end' <<<"$jobs"
}

if [ -n "${PR_RUNS_JSON:-}" ]; then pr_runs=$(cat "$PR_RUNS_JSON"); else pr_runs=$(runs_api -f event=pull_request); fi
# On main's own line of commits, not just somewhere in its history: a merged PR's head is in the history too, and the run listed under it
# tested more than it holds (the merge with main). No grep -q: under pipefail its early exit can read as a miss.
on_main=0; git rev-list --first-parent "$main_ref" | grep -xF "$(git rev-parse "$sha^{commit}")" >/dev/null && on_main=1
going=""
# A path the app puts together is not in app_reads: then no PR run stands in for main's. --twin runs the suite; --start still asks what else covers it.
known=1
[ "$mode" = release ] || app_reads_only_known || known=0
[ "$mode" != twin ] || [ "$known" = 1 ] || { echo "The app may read files outside ios/ that are not known here: main runs the suite."; exit 1; }
while IFS=$'\t' read -r id head status repo url; do
  [ -n "$id" ] && [ "$on_main" = 1 ] || continue
  git merge-base --is-ancestor "$head" "$sha" 2>/dev/null || continue   # merged, and in this app's history
  same_suite "$head" || continue
  if [ "$mode" != release ]; then   # the newest run that says anything decides: a failure is not excused by an earlier pass
    [ "$repo" = "$GH_REPO" ] || continue   # a fork's run: ios-main-after-pr.yml does not follow those
    [ "$known" = 1 ] && same_for_iphone "$head" || continue
    state=$(mac_state "$id") || { [ "$mode" != start ] || { echo "GitHub did not say how $url went."; exit 2; }; break; }
    [ "$state" != failed ] || break
  fi
  if [ "$status" != completed ]; then
    [ "$mode" != release ] || state=$(mac_state "$id") || state=""
    [ "$state" = passing ] || continue
    [ -n "$going" ] || going="$url"
    [ "$mode" = release ] || break
    continue
  fi
  here=$(pr_suite_passed "$id" "$head") || continue
  [ "$mode" != start ] || { echo "Not needed: the merged PR's run passed: $url"; exit 3; }
  echo "The full iOS suite passed on the merged PR for this app: $url (commit ${head:0:7})"
  [ -z "$here" ] || echo "Not run by GitHub, passed on a maintainer's Mac for that same commit (local/... statuses): $here"
  exit 0
done < <(jq -r '.workflow_runs[] | select(.event == "pull_request")
                | [.id, .head_sha, .status, (.head_repository.full_name // "none"), .html_url] | @tsv' <<<"$pr_runs")

if [ "$mode" = twin ]; then
  if [ -n "$going" ]; then echo "The merged PR's full run is testing the same app: $going. Main runs the suite itself if that one does not pass."; exit 0; fi
  echo "No full run of the merged PR passed or is going for exactly this app: main runs the suite."
  exit 1
fi

if [ -n "${RUNS_JSON:-}" ]; then runs=$(cat "$RUNS_JSON"); else runs=$(runs_api -f branch=main); fi
full=$(git rev-parse "$sha^{commit}")
if [ -n "${SHA_RUNS_JSON:-}" ]; then own=$(cat "$SHA_RUNS_JSON")
elif [ -z "${RUNS_JSON:-}" ]; then own=$(runs_api -f head_sha="$full" -f event=workflow_dispatch)
else own='{"workflow_runs":[]}'; fi
# Kept to manual runs of this very commit whatever the API sent back.
runs=$(jq -s --arg h "$full" '{workflow_runs: (.[0].workflow_runs + [.[1].workflow_runs[] | select(.event == "workflow_dispatch" and .head_sha == $h)])}' \
  <(printf '%s' "$runs") <(printf '%s' "$own"))

if [ "$mode" = start ]; then
  if [ "$on_main" != 1 ] || ! git merge-base --is-ancestor "$ended" "$sha" 2>/dev/null || ! same_suite "$ended"; then
    echo "Not needed: ${ended:0:7} is not merged, or main's app has changed since and has its own run."; exit 3
  fi
  [ -z "$going" ] || { echo "Not needed: another run of the merged PR is going: $going"; exit 3; }
  seen=""
  while IFS=$'\t' read -r id head event status url; do
    [ -n "$id" ] || continue
    case "$event" in push|workflow_dispatch) ;; *) continue ;; esac
    [ "$(app_tree "$head" 2>/dev/null || true)" = "$want" ] || continue
    for p in "${suite_paths[@]:1}"; do   # a run of the same app with other CI files is not a run of this
      [ "$(git rev-parse -q --verify "$head:$p" 2>/dev/null || true)" = "$(git rev-parse "$sha:$p")" ] || continue 2
    done
    state=$(mac_state "$id") || { echo "GitHub did not say how main's run went: $url"; exit 2; }
    case $state in
      skipped) seen=1 ;;
      none) [ "$status" = completed ] || { echo "Main's run has not decided yet whether to skip: $url"; exit 2; } ;;
      *) echo "Not needed: main ran, or is running, the suite itself: $url"; exit 3 ;;
    esac
  done < <(jq -r '.workflow_runs[] | [.id, .head_sha, .event, .status, .html_url] | @tsv' <<<"$runs")
  [ -n "$seen" ] || { echo "No run on main for this app yet."; exit 2; }
  echo "Main skipped the suite for the merged PR's run, and that run did not pass: main runs it now."
  exit 0
fi

# Newest first: the first run of a matching tree is the one that counts for a red or a running result, but any green one passes.
red="" running=""
while IFS=$'\t' read -r id head event status conclusion url; do
  [ -n "$id" ] || continue
  case "$event" in push|workflow_dispatch) ;; *) continue ;; esac
  tree=$(app_tree "$head" 2>/dev/null || true)
  [ "$tree" = "$want" ] || continue
  if suite_passed "$id"; then
    echo "The iOS suite passed on main or on this commit for this app: $url (commit ${head:0:7})"
    exit 0
  fi
  if [ "$status" != completed ]; then
    [ -n "$running" ] || running="$url"
  elif [ "$conclusion" != cancelled ] && [ "$conclusion" != skipped ] && [ "$(mac_state "$id" || echo other)" != skipped ]; then
    [ -n "$red" ] || red="$url ($conclusion)"
  fi
done < <(jq -r '.workflow_runs[] | [.id, .head_sha, .event, .status, (.conclusion // "none"), .html_url] | @tsv' <<<"$runs")

if [ -n "$running" ]; then
  echo "The iOS suite on main for this app has not finished: $running. Run this again once it is green." >&2
elif [ -n "$going" ]; then
  echo "The merged PR's full iOS run for this app has not finished: $going. Run this again once it is green." >&2
elif [ -n "$red" ]; then
  echo "The iOS suite on main for this app is red: $red. Fix it, or re-run its failed jobs if they were flaky, then run this again." >&2
else
  echo "No full iOS run tested this app (ios/ tree ${want:0:12} at ${sha:0:7}). Tag a main commit whose PR had the full-ci label and a green run, or run ios.yml on main or on the tagged commit." >&2
fi
exit 1
