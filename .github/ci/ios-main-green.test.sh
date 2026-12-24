#!/usr/bin/env bash
# Tests for ios-main-green.sh, in a scratch repo with canned runs and jobs API answers.
set -uo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
t=$(mktemp -d)   # left for the runner to discard
fail=0
git init -q -b main "$t/r"; cd "$t/r"
git config user.email t@example.com; git config user.name t; git config commit.gpgsign false
save() { git add -A; git commit -qm "$1"; git rev-parse HEAD; }
mkdir -p ios .github/workflows scripts; echo 1 >ios/a; echo w >.github/workflows/ios.yml; echo s >scripts/ios-ci.sh; c1=$(save one)
echo x >web.txt; c2=$(save web)                                  # same ios/ tree as c1
echo 2 >ios/a; c3=$(save two)                                    # new ios/ tree
git checkout -q -b pr; echo 3 >ios/a; p=$(save "the PR's head")
git checkout -q main; echo y >web.txt; save "main moved on" >/dev/null
git merge -q --no-ff -m merge pr; m=$(git rev-parse HEAD)        # what gets tagged
echo z >web.txt; m2=$(save "web only, after the merge")
echo 4 >ios/a; m_ios=$(save "ios/ changed after the merge")
echo 5 >ios/a; save "main's ios/ change" >/dev/null; echo 4 >ios/a; echo q >web.txt; m_rev=$(save "and its revert")
merge_pr() { # branch: a PR from here with one new ios/ file; its head
  git checkout -q -b "$1"; echo 1 >"ios/$1"; save "$1"; git checkout -q main
}
p2=$(merge_pr p2); echo 6 >ios/a; save "main's ios/ change" >/dev/null; git merge -q --no-ff -m merge p2
p3=$(merge_pr p3); echo 7 >ios/a; save "another" >/dev/null; echo 6 >ios/a; save "and its revert" >/dev/null
git merge -q --no-ff -m merge p3; m3=$(git rev-parse HEAD)
git checkout -q -b w "$m"; echo w2 >.github/workflows/ios.yml; m_wf=$(save "ios.yml changed after the merge")
git checkout -q -b s "$m"; echo s2 >scripts/ios-ci.sh; m_sh=$(save "ios-ci.sh changed after the merge")
git checkout -q -b open "$c3"; echo 3 >ios/a; u=$(save "same files, never merged")

mkdir "$t/jobs"
job() { # name conclusion [label] [runner]
  printf '{"name":"%s","conclusion":%s,"labels":["%s"],"runner_name":"%s"}' "$1" "$([ -n "$2" ] && printf '"%s"' "$2" || echo null)" "${3:-xcode-27}" "${4-Mac 1}"
}
jobs() { # run-id jobs...
  local id=$1 n=$(($# - 1)); shift; local IFS=,; printf '{"total_count":%s,"jobs":[%s]}' "$n" "$*" >"$t/jobs/$id.json"
}
unit=$(job unit-tests-ios-26-compat success macos-26) build=$(job build-test success) plan=$(job "ui-tests (plan)" success) rest=$(job "ui-tests (rest)" success)
full() { jobs "$1" "$unit" "$build" "$plan" "$rest" "$(job tools skipped ubuntu-latest "")" "$(job screenshots skipped xcode-27 "")" "$(job appstore skipped xcode-27 "")"; }
for i in 1 4 5 8 9; do full "$i"; done
for i in 2 3 6 7; do jobs "$i" "$unit" "$build" "$plan" "$(job "ui-tests (rest)" failure)"; done

run() { # id sha event status conclusion
  printf '{"id":%s,"head_sha":"%s","event":"%s","status":"%s","conclusion":%s,"html_url":"https://x/runs/%s"}' \
    "$1" "$2" "$3" "$4" "$( [ -n "$5" ] && printf '"%s"' "$5" || echo null)" "$1"
}
case_() { # name sha want-exit want-text runs...   (main's runs and the PRs' runs, split as the API does)
  local name=$1 sha=$2 want=$3 text=$4; shift 4
  local IFS=,; printf '{"workflow_runs":[%s]}' "$*" >"$t/all.json"
  jq '.workflow_runs |= map(select(.event != "pull_request"))' "$t/all.json" >"$t/runs.json"
  jq '.workflow_runs |= map(select(.event == "pull_request"))' "$t/all.json" >"$t/pr.json"
  out=$(MAIN_REF="${on:-main}" RUNS_JSON="$t/runs.json" PR_RUNS_JSON="$t/pr.json" JOBS_DIR="$t/jobs" bash "$here/ios-main-green.sh" "$sha" 2>&1); code=$?
  if [ "$code" = "$want" ] && grep -q -- "$text" <<<"$out"; then echo "ok   $name"; else echo "FAIL $name: exit $code (want $want):"; echo "$out"; fail=1; fi
}
none="No full iOS run"
case_ "green run of the same commit passes" "$c1" 0 "runs/1" "$(run 1 "$c1" push completed success)"
case_ "green run of an earlier commit with the same ios/ tree passes" "$c2" 0 "runs/1" "$(run 1 "$c1" push completed success)"
case_ "a manual run on main counts" "$c1" 0 "runs/4" "$(run 4 "$c1" workflow_dispatch completed success)"
case_ "a run of another ios/ tree does not count" "$c3" 1 "$none" "$(run 1 "$c1" push completed success)"
case_ "a red run fails and is named" "$c3" 1 "runs/2 (failure)" "$(run 2 "$c3" push completed failure)"
case_ "a running run fails and is named" "$c3" 1 "runs/3" "$(run 3 "$c3" push in_progress "")"
case_ "a re-run that went green passes" "$c3" 0 "runs/5" "$(run 6 "$c3" push completed failure)" "$(run 5 "$c3" push completed success)"
case_ "a cancelled run alone is not a pass" "$c3" 1 "$none" "$(run 7 "$c3" push completed cancelled)"

pr() { run "$1" "$2" pull_request completed "${3:-success}"; }
case_ "the merged PR's full run passes at the merge commit" "$m" 0 "merged PR.*runs/8" "$(pr 8 "$p")"
case_ "and at a later commit that changes nothing the suite covers" "$m2" 0 "runs/8" "$(pr 8 "$p")"
case_ "even while main's own run is still going" "$m" 0 "runs/8" "$(pr 8 "$p")" "$(run 3 "$m" push in_progress "")"
case_ "a changed ios/ tree falls back to main" "$m_ios" 1 "$none" "$(pr 8 "$p")"
on=w case_ "a changed ios.yml falls back to main" "$m_wf" 1 "$none" "$(pr 8 "$p")"
on=s case_ "a changed ios-ci.sh falls back to main" "$m_sh" 1 "$none" "$(pr 8 "$p")"
case_ "the fallback passes on main's green run" "$m_ios" 0 "on main.*runs/9" "$(pr 8 "$p")" "$(run 9 "$m_ios" push completed success)"
case_ "an unmerged branch with the same files does not count" "$m" 1 "$none" "$(pr 8 "$u")"
case_ "a red PR run does not count" "$m" 1 "$none" "$(pr 8 "$p" failure)"
on=$c3 case_ "a tag on the PR's head, not merged, does not count" "$p" 1 "$none" "$(pr 8 "$p")"
case_ "a change on main that was reverted falls back to main" "$m_rev" 1 "$none" "$(pr 8 "$m_ios")"
case_ "a tag on the PR's head after its merge does not count" "$p2" 1 "$none" "$(pr 8 "$p2")"
case_ "a change reverted on main before the merge falls back to main" "$m3" 1 "$none" "$(pr 8 "$p3")"
jobs 20 "$unit" "$build" "$(job 'ui-tests (${{ matrix.shard }})' skipped xcode-27 "")"
case_ "a run whose UI groups were skipped does not count" "$m" 1 "$none" "$(pr 20 "$p")"
jobs 21 "$unit" "$(job build-test skipped xcode-27 "")" "$plan" "$rest"
case_ "a skipped build-test does not count" "$m" 1 "$none" "$(pr 21 "$p")"
jobs 22 "$unit" "$build" "$plan" "$(job "ui-tests (rest)" cancelled xcode-27 "")"
case_ "a group that never got a Mac does not count" "$m" 1 "$none" "$(pr 22 "$p")"
jobs 23 "$build" "$plan" "$rest"
case_ "a run without the iOS 26 job does not count" "$m" 1 "$none" "$(pr 23 "$p")"
jobs 25 "$unit" "$plan" "$rest"
case_ "a run without build-test does not count" "$m" 1 "$none" "$(pr 25 "$p")"
jobs 26 "$unit" "$build"
case_ "a run without UI groups does not count" "$m" 1 "$none" "$(pr 26 "$p")"
jobs 27 "$unit" "$build" "$plan" "$(job "ui-tests (rest)" success xcode-27 "")"
case_ "a job with no Mac named does not count" "$m" 1 "$none" "$(pr 27 "$p")"
full 28; jq '.total_count += 1' "$t/jobs/28.json" >"$t/j" && mv "$t/j" "$t/jobs/28.json"
case_ "a jobs answer that is not complete does not count" "$m" 1 "$none" "$(pr 28 "$p")"
jobs 24 "$unit" "$build" "$plan" "$rest" "$(job "ui-tests (plan-small)" failure)"
case_ "a red small-phone group on main does not hold a release" "$c3" 0 "runs/24" "$(run 24 "$c3" push completed failure)"
exit $fail
