#!/usr/bin/env bash
# Tests scripts/ios-ci.sh ui-tests and ui-summary against a fake xcodebuild and xcrun: what runs again, and what is called a stall.
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 1
work=$(mktemp -d)
mkdir "$work/bin"
cat > "$work/bin/xcodebuild" <<'F'
#!/usr/bin/env bash
case " $* " in *" test-without-building "*) ;; *) exit 0 ;; esac
while [ $# -gt 0 ]; do [ "$1" = -resultBundlePath ] && bundle=$2; shift; done
mkdir -p "$bundle"
case "$bundle" in *ui.xcresult) cat "$FAKE/first.log" 2>/dev/null; exit 65 ;; esac
cat "$FAKE/again.log" 2>/dev/null
exit "$(cat "$FAKE/again.rc" 2>/dev/null || echo 0)"
F
cat > "$work/bin/xcrun" <<'F'
#!/usr/bin/env bash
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

[ "$fail" = 0 ] && echo "ios-ci.sh: all cases pass"
exit "$fail"
