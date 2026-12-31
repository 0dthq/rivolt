#!/usr/bin/env bash
# Tests scripts/ios-ci.sh ui-tests and ui-summary against a fake xcodebuild and xcrun: what runs again, and what is called a stall.
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 1
work=$(mktemp -d)
mkdir "$work/bin"
cat > "$work/bin/xcodebuild" <<'F'
#!/usr/bin/env bash
case " $* " in *" test-without-building "*) ;; *) exit 0 ;; esac
args="$*"
while [ $# -gt 0 ]; do [ "$1" = -resultBundlePath ] && bundle=$2; shift; done
mkdir -p "$bundle"
case "$bundle" in *ui.xcresult) cat "$FAKE/first.log" 2>/dev/null; [ ! -e "$FAKE/goes-silent" ] || exec sleep 60; [ ! -e "$FAKE/first-passes" ] || exit 0; exit 65 ;; esac
printf '%s\n' "$args" > "$FAKE/again.args"
cat "$FAKE/again.log" 2>/dev/null
[ ! -e "$FAKE/goes-silent-again" ] || exec sleep 60
exit "$(cat "$FAKE/again.rc" 2>/dev/null || echo 0)"
F
cat > "$work/bin/xcrun" <<'F'
#!/usr/bin/env bash
[ "$1" != simctl ] || { echo "$*" >> "$FAKE/simctl.log"; exit 0; }
[ "$1" = xcresulttool ] || exit 0
while [ $# -gt 0 ]; do case "$1" in summary|tests|build-results) what=$1 ;; --path) bundle=$2 ;; esac; shift; done
case "$bundle" in *ui.xcresult) f="$FAKE/first-$what.json" ;; *) f="$FAKE/again-$what.json" ;; esac
cat "$f" 2>/dev/null || echo '{}'
F
chmod +x "$work/bin/xcodebuild" "$work/bin/xcrun"

# case_dir NAME; test_json ID RESULT; summary FILE PASSED FAILED [ID TEXT]
case_dir() { dir="$work/$1"; mkdir -p "$dir/tmp"; }
test_json() { jq -nc --arg id "$1" --arg r "$2" '{testNodes:[{nodeType:"Test Case",nodeIdentifier:$id,result:$r}]}'; }
summary() {
  jq -nc --argjson p "$2" --argjson f "$3" --arg id "${4:-}" --arg t "${5:-}" \
    '{result:(if $f==0 then "Passed" else "Failed" end),totalTestCount:($p+$f),passedTests:$p,failedTests:$f,skippedTests:0,testFailures:(if $id=="" then [] else [{testIdentifierString:$id,failureText:$t}] end)}' > "$dir/$1"
}
run() {
  out=$(export SECONDS="${SECONDS_AT_START:-0}" PATH="$work/bin:$PATH" FAKE="$dir" RUNNER_TEMP="$dir/tmp" GITHUB_OUTPUT="$dir/output" GITHUB_STEP_SUMMARY="$dir/step"
    bash scripts/ios-ci.sh ui-tests UDID -only-testing:RivoltUITests/ATests 2>&1; echo "ui-tests rc=$?"; bash scripts/ios-ci.sh ui-summary data 2>&1; echo "ui-summary rc=$?")
}
fail=0
has() { case "$out" in *"$1"*) ;; *) echo "FAIL $name: no \"$1\" in:"; echo "$out"; fail=1 ;; esac; }
hasnt() { case "$out" in *"$1"*) echo "FAIL $name: \"$1\" in:"; echo "$out"; fail=1 ;; esac; }

name="runner dies before the first test"; case_dir dead
runner="RivoltUITests-Runner (1) encountered an error"
test_json "$runner" Failed > "$dir/first-tests.json"
summary first-summary.json 0 1 "$runner" "The test runner crashed while preparing to run tests: RivoltUITests-Runner at -[XCTWaiter(StallHandling) handleStalledWait:]"
test_json "ATests/testOne()" Passed > "$dir/again-tests.json"
summary again-summary.json 7 0
run
has "ui-tests rc=0"; has "running the shard once more"; has "stalled: $runner"; has "ui-summary rc=0"; hasnt "passed on"
SECONDS_AT_START=1000 run; has "running the shard once more"   # a slow Mac: the runner gave up 17 minutes into the step
[ "$(jq -r .totalTestCount "$dir/tmp/summary.json")" = 7 ] || { echo "FAIL $name: the summary is not the second run's"; fail=1; }

name="a stalled test passes on the fresh simulator"; case_dir stall
test_json "ATests/testOne()" Failed > "$dir/first-tests.json"
summary first-summary.json 6 1 "ATests/testOne()" "Test exceeded execution time allowance of 4 minutes"
echo "/x/ATests.swift:42: error: -[RivoltUITests.ATests testOne] : Failed to get matching snapshot: Timed out while evaluating UI query." > "$dir/first.log"
test_json "ATests/testOne()" Passed > "$dir/again-tests.json"
summary again-summary.json 1 0
run
has "ui-tests rc=0"; has "stalled: ATests/testOne()"; has "ui-summary rc=0"; hasnt "passed on a fresh simulator"
grep -q "Stalled:" "$dir/step" || { echo "FAIL $name: not in the job summary"; fail=1; }

# Run 52988596317: the upload step reads second_try, and without it the only spindump of the stall is dropped with the Mac.
name="a stall that passes on xcodebuild's own retry keeps the result bundle"; case_dir stall-retry
touch "$dir/first-passes"
jq -nc '{testNodes:[{nodeType:"Test Case",nodeIdentifier:"ATests/testOne()",result:"Passed",children:[{nodeType:"Repetition",result:"Failed"},{nodeType:"Repetition",result:"Passed"}]}]}' > "$dir/first-tests.json"
summary first-summary.json 7 0
echo "/x/ATests.swift:42: error: -[RivoltUITests.ATests testOne] : Failed to get matching snapshots: Timed out while evaluating UI query." > "$dir/first.log"
run
has "ui-tests rc=0"; has "stalled: ATests/testOne"; has "ui-summary rc=0"
grep -qx "second_try=true" "$dir/output" 2>/dev/null || { echo "FAIL $name: the bundle is not uploaded"; fail=1; }

name="a plain failure that passes on the fresh simulator stays a flake"; case_dir flake
test_json "ATests/testOne()" Failed > "$dir/first-tests.json"
summary first-summary.json 6 1 "ATests/testOne()" "XCTAssertTrue failed"
test_json "ATests/testOne()" Passed > "$dir/again-tests.json"
summary again-summary.json 1 0
run
has "passed on a fresh simulator: ATests/testOne()"; hasnt "stalled"

stall_line='/x/ATests.swift:42: error: -[RivoltUITests.ATests testOne] : Failed to get matching snapshot: Timed out while evaluating UI query.'
name="a test that failed an assertion and also stalled stays a flake"; case_dir both
test_json "ATests/testOne()" Failed > "$dir/first-tests.json"
summary first-summary.json 6 1 "ATests/testOne()" "XCTAssertTrue failed"
printf '%s\n' '/x/ATests.swift:40: error: -[RivoltUITests.ATests testOne] : XCTAssertTrue failed' "$stall_line" > "$dir/first.log"
test_json "ATests/testOne()" Passed > "$dir/again-tests.json"
summary again-summary.json 1 0
run
has "stalled: ATests/testOne()"; has "passed on a fresh simulator: ATests/testOne()"

name="a stalled test that fails again stays red"; case_dir red
test_json "ATests/testOne()" Failed > "$dir/first-tests.json"
summary first-summary.json 6 1 "ATests/testOne()" "Test exceeded execution time allowance of 4 minutes"
echo "$stall_line" > "$dir/first.log"
test_json "ATests/testOne()" Failed > "$dir/again-tests.json"
summary again-summary.json 0 1 "ATests/testOne()" "XCTAssertTrue failed"
echo 65 > "$dir/again.rc"
run
has "ui-tests rc=65"; hasnt "passed on"

# A frozen xcodebuild (run 52896107477): one test passed, the next started, then nothing.
export IOS_QUIET_START_S=3 IOS_QUIET_S=3 IOS_QUIET_END_S=3 IOS_QUIET_KILL_S=1
name="a run that goes silent is ended, and what had not passed runs on a fresh simulator"; case_dir silent
printf '%s\n' "Test Case '-[RivoltUITests.ATests testOne]' started." "Test Case '-[RivoltUITests.ATests testOne]' failed (3.000 seconds)." \
  "Test Case '-[RivoltUITests.ATests testOne]' started." "Test Case '-[RivoltUITests.ATests testOne]' passed (3.000 seconds)." \
  "Test Case '-[RivoltUITests.ATests testTwo]' started." > "$dir/first.log"
touch "$dir/goes-silent"
test_json "ATests/testTwo()" Passed > "$dir/again-tests.json"
summary again-summary.json 2 0
before=$SECONDS
run
[ $((SECONDS - before)) -lt 40 ] || { echo "FAIL $name: the silent run was not ended"; fail=1; }
has "went silent in ATests/testTwo"; has "ui-tests rc=0"; has "stalled: ATests/testTwo"; has "ui-summary rc=0"; has "passed on a fresh simulator: ATests/testOne"
args=$(cat "$dir/again.args" 2>/dev/null)
case "$args" in *"-skip-testing:RivoltUITests/ATests/testOne"*) ;; *) echo "FAIL $name: the passed test runs again: $args"; fail=1 ;; esac
case "$args" in *"-skip-testing:RivoltUITests/ATests/testTwo"*) echo "FAIL $name: the frozen test is skipped"; fail=1 ;; esac
[ "$(jq -r .totalTestCount "$dir/tmp/summary.json")" = 3 ] || { echo "FAIL $name: the test passed before the silence is not counted"; fail=1; }
grep -q "Stalled:" "$dir/step" || { echo "FAIL $name: not in the job summary"; fail=1; }

name="a silent run whose second try fails stays red"; case_dir silent-red
cp "$work/silent/first.log" "$dir/first.log"; touch "$dir/goes-silent"
summary again-summary.json 1 1 "ATests/testTwo()" "XCTAssertTrue failed"
echo 65 > "$dir/again.rc"
run
has "ui-tests rc=65"; has "stalled: ATests/testTwo"

name="a second silence is red and named"; case_dir silent-twice
cp "$work/silent/first.log" "$dir/first.log"; touch "$dir/goes-silent" "$dir/goes-silent-again"
printf '%s\n' "Test Case '-[RivoltUITests.ATests testThree]' started." > "$dir/again.log"
run
has "ui-tests rc=98"; has "stalled again: ATests/testThree"


name="after the unit tests the app is removed and the simulator kept booted"; case_dir unit
test_json "ATests/testOne()" Passed > "$dir/first-tests.json"
summary first-summary.json 7 0
UNIT=true run
for want in "simctl uninstall UDID dev.rivolt.app" "simctl privacy UDID reset all" "simctl keychain UDID reset"; do
  grep -qx "$want" "$dir/simctl.log" || { echo "FAIL $name: no \"$want\""; fail=1; }
done
! grep -qE "simctl (erase|shutdown)" <(sed -n '1,/keychain/p' "$dir/simctl.log") || { echo "FAIL $name: the simulator is erased first, so the build runs beside a first boot"; fail=1; }

filter=$(sed -n "s/.*jq -e '\(.*\)' <<<\"\$build\".*# compile fault$/\1/p" .github/workflows/ios.yml)
for c in 'failed 2 0' 'succeeded 1 1' 'notRequested 1 1' 'failed 0 1'; do
  read -r status errors want <<<"$c"
  got=0; jq -e "${filter:-null}" <<<"{\"status\":\"$status\",\"errorCount\":$errors}" >/dev/null || got=1
  [ "$got" = "$want" ] || { echo "FAIL compile fault: a $status build with $errors error(s) reads $got, want $want"; fail=1; }
done

[ "$fail" = 0 ] && echo "ios-ci.sh: all cases pass"
exit "$fail"
