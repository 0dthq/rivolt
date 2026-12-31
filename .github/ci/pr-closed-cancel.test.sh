#!/usr/bin/env bash
# The cancel step of pr-closed-cancel.yml, taken from the workflow and run against a stand-in gh. A PR closed and reopened within seconds (a retarget,
# a re-triggered check run) has its new runs in flight while this job starts: they must not be cancelled.
set -uo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
t=$(mktemp -d); trap 'rm -rf -- "${t:?}"' EXIT
awk '/^        run: \|$/{on=1; next} on' "$root/.github/workflows/pr-closed-cancel.yml" | sed 's/^          //' >"$t/step.sh"
grep -q '/cancel"' "$t/step.sh" || { echo "FAIL: the cancel step was not found in the workflow"; exit 1; }
cat >"$t/gh" <<'STUB'
#!/usr/bin/env bash
# api repos/R/pulls/N --jq F | api -X GET repos/R/actions/runs -f ... -f status=S --jq F | api -X POST repos/R/actions/runs/ID/cancel
[ "$1" = api ] || exit 1
jq_f=; status=; method=GET; path=
shift
while [ $# -gt 0 ]; do
  case $1 in
    -X) method=$2; shift 2 ;;
    -f) case $2 in status=*) status=${2#status=} ;; esac; shift 2 ;;
    --jq) jq_f=$2; shift 2 ;;
    *) path=$1; shift ;;
  esac
done
case "$method $path" in
  "GET "*/pulls/*) [ -n "${PR_STATE:-}" ] || exit 1; printf '{"state":"%s"}' "$PR_STATE" | jq -r "$jq_f" ;;
  "GET "*/actions/runs) jq -c --arg s "$status" '{workflow_runs: map(select(.status == $s))}' "$RUNS" | jq -r "$jq_f" ;;
  "POST "*/cancel) p=${path%/cancel}; echo "${p##*/}" >>"$CANCELLED" ;;
  *) exit 1 ;;
esac
STUB
chmod +x "$t/gh"
run_json() { # id created_at [workflow path] [head sha] [status]
  printf '{"id":%s,"created_at":"%s","path":".github/workflows/%s","head_sha":"%s","status":"%s","pull_requests":[{"number":7}]}' "$1" "$2" "${3:-build.yml}" "${4:-aaa}" "${5:-in_progress}"
}
# closed at 07:06:13; run 1 and 2 were there before, run 3 came with the reopen a second later
printf '[%s,%s,%s,%s]' "$(run_json 1 2026-12-31T07:00:00Z)" "$(run_json 2 2026-12-31T07:06:13Z ios.yml aaa queued)" \
  "$(run_json 3 2026-12-31T07:06:14Z)" "$(run_json 4 2026-12-31T07:00:00Z ios.yml kept)" >"$t/runs.json"
fails=0
check() { # name, PR state now ('' = the read fails), expected exit, expected cancelled ids
  : >"$t/cancelled"
  out=$(PATH="$t:$PATH" PR_STATE=$2 RUNS="$t/runs.json" CANCELLED="$t/cancelled" GH_TOKEN=x REPO=o/r BRANCH=b PR=7 SELF=99 KEEP_IOS_SHA=kept \
    CLOSED_AT=2026-12-31T07:06:13Z bash "$t/step.sh" 2>&1); rc=$?
  got=$(sort -n "$t/cancelled" | paste -sd' ' -)
  if { [ "$3" = 0 ] && [ $rc = 0 ] || { [ "$3" != 0 ] && [ $rc != 0 ]; }; } && [ "$got" = "$4" ]; then echo "ok   $1"
  else echo "FAIL $1: exit $rc, cancelled '$got' (want '$4')"; printf '%s\n' "$out" | sed 's/^/     /'; fails=$((fails + 1)); fi
}
check "a closed PR: the runs from before the close go, the one made after it and the kept iPhone run stay" closed 0 "1 2"
check "the PR is open again: nothing is cancelled" open 0 ""
check "the PR's state cannot be read: nothing is cancelled and the job is red" "" 1 ""
[ $fails = 0 ] || { echo "$fails failed"; exit 1; }
