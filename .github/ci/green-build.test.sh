#!/usr/bin/env bash
# green-build.test.sh: the decision of green-build.sh over recorded answers of GitHub's run list.
set -u
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd); tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT; fail=0

run() { printf '{"id":%s,"event":"%s","head_branch":"%s","status":"%s","conclusion":%s}' "$1" "$2" "$3" "$4" "$5"; }
list() { local IFS=,; printf '{"total_count":%s,"workflow_runs":[%s]}' "$#" "$*"; }
main_green=$(run 52775577043 push main completed '"success"')
own=$(run 52778351545 push v1.5.50-rc.2 in_progress null)
main_failed=$(run 1 push main completed '"failure"')
main_running=$(run 2 push main in_progress null)
rel_green=$(run 3 push release/1.5.50 completed '"success"')
manual_green=$(run 4 workflow_dispatch main completed '"success"')
pr_green=$(run 5 pull_request some-branch completed '"success"')
tag_green=$(run 6 push v1.5.50-rc.1 completed '"success"')

# t <name> <want exit> <want text> <answer>...
t() {
  local name=$1 want=$2 text=$3 dir="$tmp/$1" n=0 a out got; shift 3; mkdir -p "$dir"
  for a in "$@"; do n=$((n + 1)); printf '%s' "$a" > "$dir/$n.json"; done
  out=$(RUNS_DIR=$dir PAUSES="0 0" bash "$here/green-build.sh" abc 52778351545 2>&1); got=$?
  if [ "$got" = "$want" ] && grep -qF -- "$text" <<<"$out"; then echo "PASS $name"; else echo "FAIL $name: exit $got (want $want)"; echo "$out"; fail=1; fi
}

t complete 0 "try 1: green" "$(list "$own" "$main_green")"
t release-branch 0 "try 1: green" "$(list "$own" "$rel_green")"
t manual-on-main 0 "try 1: green" "$(list "$own" "$manual_green")"
t empty 2 "answer was incomplete" "$(list)"
t only-the-tag-run 1 "no successful main" "$(list "$own")"
t only-failed-runs 1 "no successful main" "$(list "$own" "$main_failed" "$main_running")"
t failed-without-own 2 "answer was incomplete" "$(list "$main_failed")"
t green-elsewhere-is-not-a-build 1 "no successful main" "$(list "$own" "$pr_green" "$tag_green")"
t empty-then-complete 0 "try 2: green" "$(list)" "$(list "$own" "$main_green")"
t partial-then-complete 0 "try 3: green" "$(list)" "$(list "$own")" "$(list "$own" "$main_green")"
t unreadable 2 "answer was incomplete" "not json"
exit $fail
