#!/usr/bin/env bash
# Tests for ios-main-green.sh, in a scratch repo with canned runs and jobs API answers.
set -uo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
t=$(mktemp -d)   # left for the runner to discard
fail=0
git init -q -b main "$t/r"; cd "$t/r"
git config user.email t@example.com; git config user.name t; git config commit.gpgsign false
save() { git add -A; git commit -qm "$1"; git rev-parse HEAD; }
mkdir -p ios .github/workflows .github/ci scripts; echo 1 >ios/a; echo w >.github/workflows/ios.yml; echo s >scripts/ios-ci.sh; echo q >scripts/ios_quiet.py; echo p >scripts/ios_split.py; echo t >.github/ci/ios-times.tsv
echo '"web/src/content" "web/src/map/testdata/a.ts"' >ios/Reads.swift   # what the app reads outside ios/
c1=$(save one)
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
git checkout -q -b q "$m"; echo q2 >scripts/ios_quiet.py; m_quiet=$(save "ios_quiet.py changed after the merge")
git checkout -q -b t2 "$m"; echo t2 >.github/ci/ios-times.tsv; m_times=$(save "the UI split changed after the merge")
git checkout -q -b open "$c3"; echo 3 >ios/a; u=$(save "same files, never merged")

mkdir "$t/jobs"
job() { # name conclusion [label] [runner]
  printf '{"name":"%s","conclusion":%s,"labels":["%s"],"runner_name":"%s"}' "$1" "$([ -n "$2" ] && printf '"%s"' "$2" || echo null)" "${3:-xcode-27}" "${4-Mac 1}"
}
jobs() { # run-id jobs...
  local id=$1 n=$(($# - 1)); shift; local IFS=,; printf '{"total_count":%s,"jobs":[%s]}' "$n" "$*" >"$t/jobs/$id.json"
}
unit=$(job unit-tests-ios-26-compat success macos-26) build=$(job build-test success) data=$(job "ui-tests (data)" success) trips=$(job "ui-tests (trips)" success) rest=$(job "ui-tests (rest)" success)
full() { jobs "$1" "$unit" "$build" "$data" "$trips" "$rest" "$(job tools skipped ubuntu-latest "")" "$(job screenshots skipped xcode-27 "")" "$(job appstore skipped xcode-27 "")"; }
for i in 1 4 5 8 9; do full "$i"; done
for i in 2 3 6 7; do jobs "$i" "$unit" "$build" "$data" "$trips" "$(job "ui-tests (rest)" failure)"; done

run() { # id sha event status conclusion
  printf '{"id":%s,"head_sha":"%s","event":"%s","status":"%s","conclusion":%s,"html_url":"https://x/runs/%s","head_repository":{"full_name":"%s"}}' \
    "$1" "$2" "$3" "$4" "$( [ -n "$5" ] && printf '"%s"' "$5" || echo null)" "$1" "${repo:-o/r}"
}
case_() { # name sha want-exit want-text runs...   (main's runs and the PRs' runs, split as the API does)
  local name=$1 sha=$2 want=$3 text=$4; shift 4
  local IFS=,; printf '{"workflow_runs":[%s]}' "$*" >"$t/all.json"
  jq '.workflow_runs |= map(select(.event != "pull_request"))' "$t/all.json" >"$t/runs.json"
  jq '.workflow_runs |= map(select(.event == "pull_request"))' "$t/all.json" >"$t/pr.json"
  out=$(GH_REPO=o/r MAIN_REF="${on:-main}" RUNS_JSON="$t/runs.json" PR_RUNS_JSON="$t/pr.json" JOBS_DIR="$t/jobs" bash "$here/ios-main-green.sh" ${mode:-} "$sha" ${ended:-} 2>&1); code=$?
  if [ "$code" = "$want" ] && grep -q -- "$text" <<<"$out"; then echo "ok   $name"; else echo "FAIL $name: exit $code (want $want):"; echo "$out"; fail=1; fi
}
none="No full iOS run"
own_() { # name sha want-exit want-text runs...   (manual runs listed under one commit, on any branch; main has none)
  local name=$1 sha=$2 want=$3 text=$4; shift 4
  local IFS=,; echo '{"workflow_runs":[]}' >"$t/none.json"; printf '{"workflow_runs":[%s]}' "$*" >"$t/own.json"
  out=$(MAIN_REF=main RUNS_JSON="$t/none.json" PR_RUNS_JSON="$t/none.json" SHA_RUNS_JSON="$t/own.json" JOBS_DIR="$t/jobs" bash "$here/ios-main-green.sh" "$sha" 2>&1); code=$?
  if [ "$code" = "$want" ] && grep -q -- "$text" <<<"$out"; then echo "ok   $name"; else echo "FAIL $name: exit $code (want $want):"; echo "$out"; fail=1; fi
}
own_ "a manual run on the tagged commit itself, on a release branch, passes" "$u" 0 "runs/4" "$(run 4 "$u" workflow_dispatch completed success)"
own_ "a manual run on another commit with the same ios/ tree does not count" "$p" 1 "$none" "$(run 4 "$u" workflow_dispatch completed success)"
own_ "a PR or push run listed under the commit does not count this way" "$u" 1 "$none" "$(run 4 "$u" pull_request completed success)" "$(run 5 "$u" push completed success)"
own_ "a red manual run on the commit fails and is named" "$u" 1 "runs/2 (failure)" "$(run 2 "$u" workflow_dispatch completed failure)"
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
git checkout -q -b txt "$m"; mkdir -p ios/store; echo text >ios/store/listing.md; m_text=$(save "only an App Store text changed after the merge")
git checkout -q -b pic "$m"; mkdir -p ios/store; echo png >ios/store/shot.png; m_pic=$(save "another file of the store folder changed after the merge")
git checkout -q -b rd "$m_text"; echo 'let t = "listing.md"' >ios/Texts.swift; m_read=$(save "the app reads a text")
echo more >ios/store/listing.md; m_read2=$(save "and the read text changed")
git checkout -q main
on=txt case_ "a changed App Store text keeps the run" "$m_text" 0 "runs/8" "$(pr 8 "$p")"
on=pic case_ "another file under ios/store falls back to main" "$m_pic" 1 "$none" "$(pr 8 "$p")"
on=rd case_ "a changed text the app reads falls back to main" "$m_read2" 1 "$none" "$(run 9 "$m_read" push completed success)"
on=rd case_ "and main's run of the same text passes" "$m_read2" 0 "runs/9" "$(run 9 "$m_read2" push completed success)"
case_ "a changed ios/ tree falls back to main" "$m_ios" 1 "$none" "$(pr 8 "$p")"
on=w case_ "a changed ios.yml falls back to main" "$m_wf" 1 "$none" "$(pr 8 "$p")"
on=s case_ "a changed ios-ci.sh falls back to main" "$m_sh" 1 "$none" "$(pr 8 "$p")"
on=q case_ "a changed ios_quiet.py falls back to main" "$m_quiet" 1 "$none" "$(pr 8 "$p")"
on=t2 case_ "a changed UI split falls back to main" "$m_times" 1 "$none" "$(pr 8 "$p")"
case_ "the fallback passes on main's green run" "$m_ios" 0 "on main.*runs/9" "$(pr 8 "$p")" "$(run 9 "$m_ios" push completed success)"
case_ "an unmerged branch with the same files does not count" "$m" 1 "$none" "$(pr 8 "$u")"
jobs 10 "$unit" "$build" "$data" "$trips" "$rest" "$(job tools failure ubuntu-latest)"
case_ "a red PR run does not count" "$m" 1 "$none" "$(pr 10 "$p" failure)"
on=$c3 case_ "a tag on the PR's head, not merged, does not count" "$p" 1 "$none" "$(pr 8 "$p")"
case_ "a change on main that was reverted falls back to main" "$m_rev" 1 "$none" "$(pr 8 "$m_ios")"
case_ "a tag on the PR's head after its merge does not count" "$p2" 1 "$none" "$(pr 8 "$p2")"
case_ "a change reverted on main before the merge falls back to main" "$m3" 1 "$none" "$(pr 8 "$p3")"
jobs 20 "$unit" "$build" "$(job 'ui-tests (${{ matrix.shard }})' skipped xcode-27 "")"
case_ "a run whose UI groups were skipped does not count" "$m" 1 "$none" "$(pr 20 "$p")"
jobs 21 "$unit" "$(job build-test skipped xcode-27 "")" "$data" "$trips" "$rest"
case_ "a skipped build-test does not count" "$m" 1 "$none" "$(pr 21 "$p")"
jobs 22 "$unit" "$build" "$data" "$trips" "$(job "ui-tests (rest)" cancelled xcode-27 "")"
case_ "a group that never got a Mac does not count" "$m" 1 "$none" "$(pr 22 "$p")"
jobs 23 "$build" "$data" "$trips" "$rest"
case_ "a run without the iOS 26 job does not count" "$m" 1 "$none" "$(pr 23 "$p")"
jobs 25 "$unit" "$data" "$trips" "$rest"
case_ "a run without build-test does not count" "$m" 1 "$none" "$(pr 25 "$p")"
jobs 26 "$unit" "$build"
case_ "a run without UI groups does not count" "$m" 1 "$none" "$(pr 26 "$p")"
jobs 27 "$unit" "$build" "$data" "$trips" "$(job "ui-tests (rest)" success xcode-27 "")"
case_ "a job with no Mac named does not count" "$m" 1 "$none" "$(pr 27 "$p")"
full 28; jq '.total_count += 1' "$t/jobs/28.json" >"$t/j" && mv "$t/j" "$t/jobs/28.json"
case_ "a jobs answer that is not complete does not count" "$m" 1 "$none" "$(pr 28 "$p")"
# Every job by name: one that is missing or renamed never passes, on main or on a PR.
jobs 34 "$unit" "$build" "$data" "$rest"
case_ "a run without one UI group does not count" "$m" 1 "$none" "$(pr 34 "$p")"
case_ "nor on main" "$c3" 1 "runs/34" "$(run 34 "$c3" push completed success)"
jobs 35 "$unit" "$build" "$data" "$rest" "$(job "ui-tests (journeys)" success)"
case_ "a renamed UI group does not count" "$m" 1 "$none" "$(pr 35 "$p")"
case_ "nor on main" "$c3" 1 "runs/35" "$(run 35 "$c3" push completed success)"
# The names the gate asks for are the macOS jobs of ios.yml: a job added, removed or renamed there must change the gate with it.
if command -v yq >/dev/null; then
  have=$(yq -o=json '.jobs' "$here/../workflows/ios.yml" | jq -c '[to_entries[]
    | select((.value["runs-on"] | startswith("ubuntu") | not) and (.key | IN("screenshots", "appstore") | not))
    | .key as $k | .value as $j | ($j.strategy.matrix.include // [null])[] as $m
    | ($j.name // $k) | sub("\\$\\{\\{ matrix\\.shard \\}\\}"; $m.shard // "")] | sort')
  want=$(sed -n "s/^needed='\(.*\)'$/\1/p" "$here/ios-main-green.sh" | jq -c 'sort')
  if [ "$have" = "$want" ]; then echo "ok   the gate asks for exactly the macOS jobs of ios.yml"
  else echo "FAIL the gate's jobs $want, ios.yml has $have"; fail=1; fi
fi

# Local passes: local/<job> statuses on the PR's head, for a job GitHub never ran. Run 22: rest was cancelled, the others passed.
st() { # id job state [creator type]
  printf '{"id":%s,"context":"local/%s","state":"%s","creator":{"type":"%s"}}' "$1" "$2" "$3" "${4:-User}"
}
statuses() { local sha=$1 IFS=,; shift; printf '[%s]' "$*" >"$t/jobs/status-$sha.json"; }
R="ui-tests (rest)"
statuses "$p" "$(st 2 "$R" success)" "$(st 1 "$R" pending)"
case_ "a local pass on the head counts for a cancelled job" "$m" 0 "maintainer.*: ui-tests (rest)$" "$(pr 22 "$p" cancelled)"
case_ "but not for a skipped build-test it does not name" "$m" 1 "$none" "$(pr 21 "$p" cancelled)"
statuses "$p" "$(st 2 build-test success)"
case_ "a local pass counts for a skipped job" "$m" 0 "maintainer.*: build-test$" "$(pr 21 "$p" cancelled)"
for s in pending failure error; do
  statuses "$p" "$(st 1 "$R" success)" "$(st 2 "$R" $s)"
  case_ "a local pass followed by $s does not count" "$m" 1 "$none" "$(pr 22 "$p" cancelled)"
done
statuses "$p" "$(st 1 "$R" success Bot)"
case_ "a status posted by a workflow does not count" "$m" 1 "$none" "$(pr 22 "$p" cancelled)"
statuses "$p"; statuses "$m" "$(st 1 "$R" success)"
case_ "a local pass on another commit does not count" "$m" 1 "$none" "$(pr 22 "$p" cancelled)"
statuses "$p" "$(st 1 "$R" success)" "$(st 2 'ui-tests (${{ matrix.shard }})' success)"
jobs 30 "$unit" "$build" "$data" "$trips" "$(job "$R" failure)"
case_ "a local pass does not override a job that failed on GitHub" "$m" 1 "$none" "$(pr 30 "$p" failure)"
case_ "nor one that failed in the head's other run" "$m" 1 "$none" "$(pr 22 "$p" cancelled)" "$(pr 30 "$p" failure)"
jobs 31 "$unit" "$build" "$data" "$trips" "$(job "$R" timed_out)"
case_ "nor one that timed out on GitHub" "$m" 1 "$none" "$(pr 31 "$p" failure)"
case_ "nor one that failed in a run that is being run again" "$m" 1 "$none" "$(pr 22 "$p" cancelled)" "$(run 30 "$p" pull_request in_progress "")"
jobs 32 "$unit" "$build" "$data" "$trips" "$(job "$R" cancelled)"
case_ "nor one that was cancelled on a Mac (its time limit)" "$m" 1 "$none" "$(pr 32 "$p" cancelled)"

# Run 33: rest (job 330) was cancelled on a Mac. cut: its steps' conclusions; notes: its annotations.
cut() {
  jobs 33 "$unit" "$build" "$data" "$trips" "$(job "$R" cancelled | jq -c --arg s "$*" '. + {id: 330, steps: [$s | split(" ") | to_entries[]
    | {number: .key, conclusion: .value, name: (["Set up job", "Generate the Xcode project", "UI tests", "Test summary (fail if no tests ran)", "Upload the result bundle"][.key])}]}')"
}
notes() { printf '%s\n' "$@" | jq -R '{annotation_level: "failure", message: .}' | jq -s . >"$t/jobs/notes-330.json"; }
log() { printf '%s\n' "$@" >"$t/jobs/log-330.txt"; }
ui="##[group]Run scripts/ios-ci.sh ui-tests UDID" end="##[error]The operation was canceled." began="Writing result bundle at path:"
log "$ui" "compiling" "$end"
us="The run was canceled by @github-actions[bot]." op="The operation was canceled." ex="Process completed with exit code 1."
cut success success cancelled failure skipped; notes "$us" "$ex" "$op"
case_ "a local pass counts for a UI group our own cleanup stopped before its tests" "$m" 0 "maintainer.*: ui-tests (rest)$" "$(pr 33 "$p" cancelled)"
case_ "but not when another run of the head failed it" "$m" 1 "$none" "$(pr 33 "$p" cancelled)" "$(pr 30 "$p" failure)"
statuses "$p" "$(st 1 "$R" success)" "$(st 2 "$R" pending)"
case_ "nor without a newest local pass" "$m" 1 "$none" "$(pr 33 "$p" cancelled)"
statuses "$p" "$(st 1 "$R" success)"
refused() { case_ "$1" "$m" 1 "$none" "$(pr 33 "$p" cancelled)"; }
notes "The run was canceled by @someone." "$ex" "$op"; refused "a job a person cancelled stays refused"
notes "The job has exceeded the maximum execution time of 65m0s"; refused "so does one that hit its time limit"
notes "$us" "$op" "The job has exceeded the maximum execution time of 65m0s"; refused "also when our cleanup came too"
notes "$us" "$op" "1 UI test(s) failed; running them once more on a fresh simulator: A/b"; refused "so does one with a failed test's warning"
notes "$ex" "$op"; refused "so does one that does not say who cancelled"
printf '{"message":"Not Found"}' >"$t/jobs/notes-330.json"; refused "so does one whose annotations are not a list"
mv "$t/jobs/notes-330.json" "$t/gone"; refused "so does one whose annotations cannot be read"
notes "$us" "$ex" "$op"
log "$ui" "$began" "$end"; refused "so does one whose tests had started"
log "$ui" "compiling"; refused "so does one whose log is cut short at the end"
log "compiling" "$end"; refused "so does one whose log does not show the UI step"
mv "$t/jobs/log-330.txt" "$t/gone2"; refused "so does one whose log cannot be read"
log "$ui" "compiling" "$end"
cut success failure cancelled failure skipped; refused "so does one with a step that failed before the cancel"
cut success success failure failure cancelled; refused "so does one whose tests had failed"
cut success success cancelled skipped failure; refused "so does one where another step failed after it"
jobs 33 "$unit" "$build" "$data" "$trips" "$(job "$R" cancelled | jq -c '. + {id: 330}')"; refused "so does one whose steps are not known"
cut success success cancelled failure skipped; jq '.jobs[1].name = "ui-tests (rest)" | .jobs[3].name = "build-test"' "$t/jobs/33.json" >"$t/j" && mv "$t/j" "$t/jobs/33.json"
statuses "$p" "$(st 1 build-test success)"; refused "a build-test stopped the same way stays refused"
cut success success cancelled failure skipped; statuses "$p" "$(st 1 "$R" success)"
case_ "and the same UI group still counts after all that" "$m" 0 "maintainer.*: ui-tests (rest)$" "$(pr 33 "$p" cancelled)"
case_ "a run that has not finished does not count" "$m" 1 "merged PR's full iOS run for this app has not finished: .*runs/8" "$(run 8 "$p" pull_request in_progress "")"
case_ "a job that failed and then passed on GitHub counts" "$m" 0 "runs/8" "$(pr 30 "$p" failure)" "$(pr 8 "$p")"
case_ "no local pass helps on main's own run" "$m" 1 "$none" "$(run 22 "$m" push completed cancelled)"
# The line this script looks for in a log must get through the UI test run's filter (test_run in scripts/ios-ci.sh).
mkdir "$t/stub"
printf '#!/bin/sh\nprintf "CompileSwift noise\\nWriting result bundle at path:\\nTesting failed:\\n\\tthe reason\\n"\nexit 65\n' >"$t/stub/xcodebuild"
chmod +x "$t/stub/xcodebuild"
kept=$(cd "$here/../.." && PATH="$t/stub:$PATH" tmp="$t" bash -c 'set -uo pipefail
'"$(sed -n '/^test_run()/,/^}/p' scripts/ios-ci.sh)"'
test_run; echo "rc=$?"')
want=$'Writing result bundle at path:\nTesting failed:\n\tthe reason\nrc=65'
if [ "$kept" = "$want" ]; then echo "ok   the test run keeps the line a cancelled group is read by, the reasons and xcodebuild's status"
else echo "FAIL the UI test run's filter: $kept"; fail=1; fi

# Main's own run (--twin): skipped only while the merged PR's full run is going or once it passed, for the same iPhone files.
cancelled() { jobs "$1" "$(job unit-tests-ios-26-compat skipped macos-26 "")" "$(job build-test skipped xcode-27 "")" "$(job 'ui-tests (${{ matrix.shard }})' skipped xcode-27 "")"; }
statuses "$p"
jobs 40 "$unit" "$build" "$data" "$trips" "$(job "ui-tests (rest)" "")"; jobs 41 "$unit" "$build" "$data" "$trips" "$(job "ui-tests (rest)" "")" "$(job "ui-tests (data)" failure)"; cancelled 42; jobs 43 "$(job gate "" ubuntu-latest)"
going() { run "$1" "$2" pull_request in_progress ""; }
skip="testing the same app\|passed on the merged PR" main="main runs the suite"
git checkout -q main; git checkout -q -b q "$m"; mkdir -p web/src/content web/src/map/testdata deploy docs internal
git checkout -q -b q0; echo q >ios/q; q=$(save "PR q"); git checkout -q q
grow() { # file: main gets it after PR q left, then q is merged; the merge
  git checkout -q -B g "$m"; mkdir -p "$(dirname "$1")"; echo new >"$1"; save "main: $1" >/dev/null; git merge -q --no-ff -m merge "$q"; git rev-parse HEAD
}
twin() { mode=--twin on=${3:-g} case_ "main: $1" "$2" "${@:4}"; }
g=$(grow internal/a.go)
twin "skips for a PR run that passed" "$g" g 0 "$skip" "$(pr 8 "$q")"
twin "skips for one that is going with nothing failed" "$g" g 0 "$skip" "$(going 40 "$q")"
twin "runs when a job of it has failed already" "$g" g 1 "$main" "$(going 41 "$q")"
twin "runs when it failed" "$g" g 1 "$main" "$(pr 30 "$q" failure)"
twin "runs when it was cancelled or never got a Mac" "$g" g 1 "$main" "$(pr 22 "$q" cancelled)"
twin "runs when the PR had no full run" "$g" g 1 "$main" "$(pr 42 "$q")"
jobs 44 "$unit" "$build" "$data"
twin "runs while not every job of the PR run is listed" "$g" g 1 "$main" "$(going 44 "$q")"
twin "runs when the PR's jobs are not listed yet" "$g" g 1 "$main" "$(going 43 "$q")"
twin "runs when there is no PR run" "$g" g 1 "$main"
twin "runs for a PR that is not merged" "$g" g 1 "$main" "$(pr 8 "$u")"
for f in web/src/a.tsx web/src/b.css web/e2e/a.spec.ts web/package-lock.json docs/a.md internal/db/migrations/1_a.sql .github/workflows/build.yml; do
  g=$(grow $f); twin "skips although main changed $f" "$g" g 0 "$skip" "$(pr 8 "$q")"
done
for f in web/src/content/terms.ts web/src/map/testdata/a.ts web/package.json web/public/a.json scripts/new.sh deploy/a.yaml .github/workflows/new.yml internal/a.json ios/other; do
  g=$(grow $f); twin "runs because main changed $f" "$g" g 1 "$main" "$(pr 8 "$q")"
done

# A main run whose Mac jobs were skipped is no pass and no red one.
g=$(grow internal/a.go); on=g
case_ "a skipped main run is not a pass" "$g" 1 "$none" "$(run 42 "$g" push completed success)"
case_ "nor while the PR's run is going: not finished" "$g" 1 "has not finished: .*runs/40" "$(run 42 "$g" push completed success)" "$(going 40 "$q")"
case_ "nor when that failed" "$g" 1 "$none" "$(run 42 "$g" push completed success)" "$(pr 30 "$q" failure)"
case_ "main's run started after that counts" "$g" 0 "on main.*runs/9" "$(run 9 "$g" workflow_dispatch completed success)" "$(run 42 "$g" push completed success)" "$(pr 30 "$q" failure)"

# The PR's run ended (--start): main's run starts when it was skipped for it and nothing else covers this app.
start() { mode=--start ended=${E:-$q} case_ "after the PR's run: $1" "${T:-$g}" "${@:2}"; }
skipped=$(run 42 "$g" push completed success)
start "main's run cannot be read: ask again" 2 "did not say" "$(run 999 "$g" push completed success)" "$(pr 30 "$q" failure)"
start "failed, main was skipped: start" 0 "main runs it now" "$skipped" "$(pr 30 "$q" failure)"
start "cancelled, main was skipped: start" 0 "main runs it now" "$skipped" "$(pr 22 "$q" cancelled)"
start "it passed: no" 3 "Not needed" "$skipped" "$(pr 8 "$q")"
start "a newer run of it is going: no" 3 "Not needed" "$skipped" "$(going 40 "$q")" "$(pr 30 "$q" failure)"
start "main ran the suite itself: no" 3 "Not needed" "$(run 2 "$g" push completed failure)" "$(pr 30 "$q" failure)"
start "main was started already: no" 3 "Not needed" "$(run 40 "$g" workflow_dispatch in_progress "")" "$skipped" "$(pr 30 "$q" failure)"
start "main has not decided: ask again" 2 "not decided" "$(run 43 "$g" push in_progress "")" "$(pr 30 "$q" failure)"
start "main's run is not listed: ask again" 2 "No run on main" "$(pr 30 "$q" failure)"
git checkout -q -B gt "$g"; mkdir -p ios/store; echo text >ios/store/listing.md; gt=$(save "an App Store text landed after the merge")
on=gt T=$gt start "a store text after the merge, main ran the suite itself: no" 3 "Not needed" "$(run 2 "$g" push completed failure)" "$(pr 30 "$q" failure)"
text_only() { # name, commit, want, paths...
  local name=$1 c=$2 want=$3 got; shift 3
  printf '%s\n' "$@" | MAIN_REF=main bash "$here/ios-main-green.sh" --text-only "$c" >/dev/null 2>&1; got=$?
  [ "$got" = "$want" ] || { echo "FAIL --text-only $name: exit $got, want $want"; fail=1; }
}
text_only "a store text alone" "$gt" 0 ios/store/listing.md
text_only "a store text and code" "$gt" 1 ios/store/listing.md ios/a
text_only "another file of the store folder" "$gt" 1 ios/store/shot.png
text_only "no changed file at all" "$gt" 1 ""
text_only "a text the app reads" "$m_read" 1 ios/store/listing.md
text_only "a commit that is not there" 0000000000000000000000000000000000000000 1 ios/store/listing.md
git checkout -q g
E=$u start "a PR that is not merged: no" 3 "Not needed" "$skipped" "$(pr 30 "$u" failure)"

git checkout -q -B y0 "$g"; echo wy >.github/workflows/ios.yml; y=$(save "PR y: only ios.yml"); git checkout -q -B yy "$g"; git merge -q --no-ff -m merge "$y"; ym=$(git rev-parse HEAD)
on=yy E=$y T=$ym start "an older main run of the same app with another ios.yml does not cover it: start" 0 "main runs it now" "$(run 42 "$ym" push completed success)" "$(run 2 "$g" push completed failure)" "$(pr 30 "$y" failure)"
# Two heads of PR q with the same iPhone files; the newest that says anything decides.
git checkout -q -B h2 "$q"; mkdir -p web/src; echo n >web/src/n.tsx; h=$(save "PR q, second head"); git checkout -q -B hh "$m"; git merge -q --no-ff -m merge "$h"; hm=$(git rev-parse HEAD)
twin "runs when the newest head failed, whatever an earlier one says" "$hm" hh 1 "$main" "$(pr 30 "$h" failure)" "$(pr 8 "$q")"
twin "skips when only an earlier head failed" "$hm" hh 0 "$skip" "$(pr 8 "$h")" "$(pr 30 "$q" failure)"
twin "skips for an earlier head's run when the newest had none" "$hm" hh 0 "$skip" "$(pr 42 "$h")" "$(pr 8 "$q")"
on=hh E=$h T=$hm start "the newest head failed after the merge, an earlier one passed: start" 0 "main runs it now" "$(run 42 "$hm" push completed success)" "$(pr 30 "$h" failure)" "$(pr 8 "$q")"
git checkout -q -B h3 "$q"; mkdir -p web/src/content; echo n >web/src/content/n.ts; h3=$(save "PR q, a head with other words"); git checkout -q -B h3m "$m"; git merge -q --no-ff -m merge "$h3"; h3m=$(git rev-parse HEAD)
on=h3m E=$h3 T=$h3m start "an earlier head passed with other files the app reads: start" 0 "main runs it now" "$(run 42 "$h3m" push completed success)" "$(pr 22 "$h3" cancelled)" "$(pr 8 "$q")"
twin "runs for a fork's run, which nobody follows up" "$g" g 1 "$main" "$(repo=someone/r going 40 "$q")"
git checkout -q -B rv "$m"; mkdir -p web/src/content; echo a >web/src/content/t.ts; save c >/dev/null; git rm -q web/src/content/t.ts; save r >/dev/null; git merge -q --no-ff -m merge "$q"; r2=$(git rev-parse HEAD)
twin "runs when main changed a file the app reads and changed it back" "$r2" rv 1 "$main" "$(pr 8 "$q")"
reads() { # Swift line: PR z adds it, main has changed a web file; the merge
  git checkout -q -B z "$m"; mkdir -p ios/T; echo "$1" >ios/T/New.swift; z=$(save "PR z"); git checkout -q -B zz "$m"; mkdir -p web/src; echo c >web/src/new.ts; save "main: web" >/dev/null
  git merge -q --no-ff -m merge "$z"; zm=$(git rev-parse HEAD)
}
for l in 'root.appendingPathComponent("web/src/new.ts")' '"../../web/src/new.ts"' '"\(root)/web/src/new.ts"' 'root.appending(path: "web").appending(path: "src")' '"\(root)/web/src/\(name).ts"'; do
  reads "$l"; twin "runs when the app names $l" "$zm" zz 1 "$main" "$(pr 8 "$z")"
done
for l in 'root.appendingPathComponent("web/src/map/testdata/a.json")' '"../../web/src/content"' 'kind: "web"' '"https://example.org/docs"' '"\(root)/internal/a.go"' '"../web/src/map/wayLook.json"' 'root.appendingPathComponent("web/src/icons/set")'; do
  reads "$l"; twin "skips when the app names $l" "$zm" zz 0 "$skip" "$(pr 8 "$z")"
done

reads 'root.appending(path: "web")'; ran=$(run 2 "$zm" push completed failure) left=$(run 42 "$zm" push completed success)
on=zz E=$z T=$zm start "a path the app puts together, main skipped: start" 0 "main runs it now" "$left" "$(pr 8 "$z")"
on=zz E=$z T=$zm start "a path the app puts together, main ran the suite itself: no" 3 "Not needed" "$ran" "$(pr 30 "$z" failure)"
on=zz E=$u T=$zm start "a path the app puts together, a PR that is not merged: no" 3 "Not needed" "$left" "$(pr 30 "$u" failure)"

# ios-main-start.sh, with a canned answer per try and stubs for git, gh and sleep.
mkdir "$t/s" "$t/bin"; cp "$here/ios-main-start.sh" "$t/s/"
printf '#!/bin/sh\nn=$(($(cat "%s/n") + 1)); echo $n >"%s/n"; set -- $ANSWERS; [ $n -le $# ] || n=$#; eval "exit \${$n}"\n' "$t" "$t" >"$t/s/ios-main-green.sh"
for c in git sleep; do printf '#!/bin/sh\n' >"$t/bin/$c"; done
printf '#!/bin/sh\necho "$*" >>"%s/gh"; [ "$(grep -c . "%s/gh")" -gt "${GH_FAILS:-0}" ]\n' "$t" "$t" >"$t/bin/gh"; chmod +x "$t"/bin/*
starts() { # name answers gh-fails want-exit want-tries want-starts
  echo 0 >"$t/n"; : >"$t/gh"
  ANSWERS=$2 GH_FAILS=$3 PATH="$t/bin:$PATH" bash -e "$t/s/ios-main-start.sh" abc >/dev/null 2>&1; code=$?
  got="$code $(cat "$t/n") $(grep -c "^workflow run ios.yml --ref main -f suite_only=true$" "$t/gh")"
  if [ "$got" = "$4 $5 $6" ]; then echo "ok   start: $1"; else echo "FAIL start: $1: got $got, want $4 $5 $6"; fail=1; fi
}
starts "yes at once" "0" 0 0 1 1
starts "not needed" "3" 0 0 1 0
starts "asks again, then yes" "2 2 0" 0 0 3 1
starts "asks again, then not needed" "2 1 3" 0 0 3 0
starts "no answer for long: starts it" "2" 0 0 20 1
starts "GitHub refuses the first two starts" "0" 2 0 1 3
starts "and says so when it never can" "0" 9 1 1 5

git checkout -q g; echo more >ios/more; later=$(save "ios/ changed again")
T=$later start "main's app changed since: no" 3 "Not needed" "$skipped" "$(pr 30 "$q" failure)"
exit $fail
