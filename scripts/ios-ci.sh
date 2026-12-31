#!/usr/bin/env bash
# Steps of .github/workflows/ios.yml that are too long to read inline. Run from the repository root, in a job (RUNNER_TEMP set).
#
#   scripts/ios-ci.sh resolve SCHEME                 Swift packages, three tries
#   scripts/ios-ci.sh ui-tests UDID [SELECT...]      the ui-tests shard (--shard NAME: the classes scripts/ios_split.py gives it): build, test, then the failed tests once more on a fresh simulator
#   scripts/ios-ci.sh ui-summary SHARD               counts, failures and flakes of the run above (log, step summary, summary.json)
#
# Why the second run (Nov 27 to Dec 11, 2026: 19 of 48 iOS runs red, almost all UI shards): a test that hangs is killed at its 4-minute
# allowance and xcodebuild's own retry (-retry-tests-on-failure) runs it again on the same simulator, where it hangs again; and a test runner
# that "crashed while preparing to run tests" or "timed out waiting for AX loaded notification" fails the whole shard before any test ran. The same tests
# pass in other runs. So the shard's failed tests (at most MAX_AGAIN of them; more is a real break) or, when no test ran at all, the whole
# shard, run once more on the same simulator erased and booted again, and that run decides. A test rescued this way is named as a flake.
# A test run that goes silent is ended by scripts/ios_quiet.py; the test it stood in and every test not yet run go on the erased simulator.
# It costs up to 6 minutes, and the rerun only what is left: inside the step's 65 unless the Mac is the slowest seen, which then ends red.
# A simulator stall (STALL below: seen Dec 30 with the app's main thread idle) is named as a stall, so it can be counted apart from flaky tests.
set -uo pipefail

MAX_AGAIN=5
# Failure texts of a UI query or a runner that got no answer: usually the simulator standing still (a hung app can read the same).
STALL='evaluating UI query|crashed while preparing to run tests|waiting for AX loaded'
# A whole-shard rerun only when the first try died early. A runner that never starts ends about 5 minutes after the build (8 to 11 minutes on
# these Macs), and the tests then take up to about 38 of the step's 65.
WHOLE_AGAIN_BEFORE_S=1200

tmp=${RUNNER_TEMP:?RUNNER_TEMP is not set}
first="$tmp/ui.xcresult"
again="$tmp/ui-again.xcresult"

resolve() {
  # MapLibre is a binary download from a GitHub release: on Dec 1 every iOS job failed on it for an hour (HTTP 618). Same derived data as the
  # build that follows, so it finds the packages in place.
  local scheme=$1 i
  for i in 1 2 3; do
    xcodebuild -resolvePackageDependencies -project ios/Rivolt.xcodeproj -scheme "$scheme" -derivedDataPath "$tmp/dd" -quiet && return 0
    echo "package resolution failed (try $i of 3)"
    [ "$i" = 3 ] || sleep 30
  done
  return 1
}

# Boots UDID and waits until it is fully up (bootstatus -b boots it when it is not).
boot() { xcrun simctl bootstatus "$1" -b >/dev/null; }

# The test run prints a line when each suite and test starts and ends, with its time, the failures and their reasons: not the whole log, and not
# -quiet, which left a run cut off by the step's time limit with no test's name. "Writing result bundle at path:" must stay: without it
# .github/ci/ios-main-green.sh takes a cancelled group for one that never started its tests. Unbuffered, so a cut-off run keeps its last lines.
# The lines are also kept in $LOG for the summary: a test cut off by its allowance has only that in the result bundle, the reason only here.
# Returns xcodebuild's own status.
test_run() {
  NSUnbufferedIO=YES python3 -I scripts/ios_quiet.py "${LOG:-$tmp/ui}.froze" xcodebuild test-without-building "$@" 2>&1 |
    { grep --line-buffered -E -e '^(Test [Ss]uite|Test [Cc]ase|Testing |Restarting after|Failing tests)|^Writing result bundle at path:|error:|exceeded execution time|^\*\* TEST' -e $'^\t' || true; } | tee "${LOG:-/dev/null}"
  return "${PIPESTATUS[0]}"
}

ui_tests() {
  local udid=$1; shift
  # After the unit tests in the same job (ios.yml's build-test) the UI tests start with nothing of theirs left: the app goes, with its data and
  # app group containers, and so do the permissions and the keychain, which outlives an app. Not an erase: an erased simulator boots for the
  # first time beside the build, which then took 7 minutes with nothing to compile (runs 52920695249 and 52938066599).
  if [ "${UNIT:-}" = true ]; then
    boot "$udid" || return 1
    xcrun simctl uninstall "$udid" dev.rivolt.app || return 1
    xcrun simctl privacy "$udid" reset all || return 1
    xcrun simctl keychain "$udid" reset || return 1
  fi
  if [ "${1:-}" = --shard ]; then
    local shard_select
    shard_select=$(python3 -I scripts/ios_split.py select "$2") || return 1
    # shellcheck disable=SC2086  # one word per argument: class names have no spaces
    set -- $shard_select
  fi
  local common=(-project ios/Rivolt.xcodeproj -scheme RivoltUITests -destination "id=$udid" -derivedDataPath "$tmp/dd"
    CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM=)
  local run=(-test-timeouts-enabled YES -default-test-execution-time-allowance 240 -maximum-test-execution-time-allowance 240
    -retry-tests-on-failure -test-iterations 2)

  # The log says nothing between here and the first test (the build is -quiet): each line below names what a phase took.
  local t=$SECONDS
  resolve RivoltUITests || return 1
  echo "phase: packages $((SECONDS - t)) s"; t=$SECONDS
  # Start the boot now so it runs beside the build; the tests then start on a device that is up, not one xcodebuild boots under them.
  # Not before the packages: beside a first boot, resolving them took 5 to 6 minutes instead of half a minute (run 52815213025, Dec 30).
  # In the background: simctl boot waits for the device, and a first boot on a GitHub runner took 5 minutes in front of the build (Dec 11).
  xcrun simctl boot "$udid" >/dev/null 2>&1 &
  xcodebuild build-for-testing "${common[@]}" -quiet || return 1
  echo "phase: build $((SECONDS - t)) s"; t=$SECONDS
  boot "$udid" || return 1
  echo "phase: simulator not up after the build for $((SECONDS - t)) s"

  local rc=0
  rm -rf "$first" "$again" "$tmp/first.log" "$tmp/again.log" "$tmp/first.log.froze" "$tmp/again.log.froze" "$tmp/froze.txt"
  LOG="$tmp/first.log" test_run "${common[@]}" "${run[@]}" -resultBundlePath "$first" "$@" || rc=$?
  [ "$rc" = 0 ] && return 0
  if [ -e "$tmp/first.log.froze" ]; then
    after_silence "$udid" "${common[@]}" "${run[@]}" -resultBundlePath "$again" "$@"
    return
  fi

  local failed ran n
  failed=$(xcrun xcresulttool get test-results tests --path "$first" --compact 2>/dev/null \
    | jq -r '.. | objects | select(.nodeType? == "Test Case" and .result? == "Failed") | .nodeIdentifier // empty' | grep / | sort -u)
  # Tests that really ran. A runner that died before the first one is itself listed as a failed "test", with no class in its name.
  ran=$(xcrun xcresulttool get test-results tests --path "$first" --compact 2>/dev/null \
    | jq -r '.. | objects | select(.nodeType? == "Test Case") | .nodeIdentifier // empty' | grep -c /)
  n=$(grep -c . <<<"$failed")
  local select=()
  if [ "$n" -ge 1 ] && [ "$n" -le "$MAX_AGAIN" ]; then
    while read -r id; do select+=("-only-testing:RivoltUITests/${id%()}"); done <<<"$failed"
    echo "::warning::$n UI test(s) failed; running them once more on a fresh simulator: $(paste -sd, - <<<"$failed")"
  elif [ "$ran" = 0 ] && [ "$SECONDS" -lt "$WHOLE_AGAIN_BEFORE_S" ]; then
    select=("$@")
    echo "::warning::no UI test ran (the test runner died before the first one); running the shard once more on a fresh simulator"
  else
    echo "$n UI test(s) failed of $ran; not running them again (more than $MAX_AGAIN, or the shard died too late to start over)"
    return "$rc"
  fi
  : > "$tmp/again.txt"
  [ "$n" = 0 ] || printf '%s\n' "$failed" > "$tmp/again.txt"   # empty: the whole shard again, its summary replaces the first
  xcrun simctl shutdown "$udid" 2>/dev/null || true
  xcrun simctl erase "$udid" || return "$rc"
  boot "$udid" || return "$rc"
  LOG="$tmp/again.log" test_run "${common[@]}" "${run[@]}" -resultBundlePath "$again" "${select[@]}"
}

# From a run's log: "passed|failed|skipped|started Class/test" for every test case line.
cases() {
  sed -nE "s/^Test [Cc]ase '-\[RivoltUITests\.([A-Za-z0-9_]+) ([A-Za-z0-9_]+)\]' (started|passed|failed|skipped).*/\3 \1\/\2/p" "$1" 2>/dev/null
}
# Tests that ended well (passed, or skipped), and those that failed and never passed.
ended_well() { cases "$1" | awk '$1 == "passed" || $1 == "skipped" {print $2}' | sort -u; }
only_failed() { comm -23 <(cases "$1" | awk '$1 == "failed" {print $2}' | sort -u) <(ended_well "$1"); }
# Failed once and passed on xcodebuild's own retry.
retried_in() { comm -12 <(cases "$1" | awk '$1 == "failed" {print $2}' | sort -u) <(ended_well "$1"); }
# The test that was running when the log stops.
standing() { cases "$1" | awk '$1 == "started" {t = $2; next} $2 == t {t = ""} END {if (t != "") print t}'; }

# The first run went silent: everything that has not passed runs once more on the erased simulator.
after_silence() {
  local udid=$1; shift
  local stood skip=() id
  stood=$(standing "$tmp/first.log")
  echo "${stood:-the test runner (no test running)}" > "$tmp/froze.txt"
  if [ "$(only_failed "$tmp/first.log" | grep -c .)" -gt "$MAX_AGAIN" ]; then
    echo "more than $MAX_AGAIN UI tests had failed before the run went silent; not running again"; return 98
  fi
  while read -r id; do [ -z "$id" ] || skip+=("-skip-testing:RivoltUITests/$id"); done <<<"$(ended_well "$tmp/first.log")"
  echo "::warning::the UI test run went silent in $(cat "$tmp/froze.txt"); running it and the tests not yet run on a fresh simulator"
  xcrun simctl shutdown "$udid" 2>/dev/null || true
  xcrun simctl erase "$udid" || return 98
  boot "$udid" || return 98
  LOG="$tmp/again.log" test_run "$@" ${skip[@]+"${skip[@]}"}
}

# "Class/test() reason" for every assertion or XCTest error line in the logs.
error_lines() {
  cat "$@" 2>/dev/null | sed -nE 's/.*error: -\[RivoltUITests\.([A-Za-z0-9_]+) ([A-Za-z0-9_]+)\] : /\1\/\2() /p'
}
# The tests with an error that is not a stall.
other_errors() { error_lines "$@" | grep -vE "$STALL" | cut -d' ' -f1 | sort -u; }

# The tests, or the runner, that a stall failed, one per line: from the bundle $1 and the run's log $2.
stalled() {
  error_lines "$2" | grep -E "$STALL" | cut -d' ' -f1
  xcrun xcresulttool get test-results summary --path "$1" --compact 2>/dev/null \
    | jq -r --arg re "$STALL" '.testFailures[]? | select(.failureText | test($re)) | .testIdentifierString // .testName' || true
}

# The summary of one bundle into $2 (JSON), printed with its failures and any runner-level problem. Fails when the bundle cannot be read.
report() {
  local bundle=$1 out=$2
  if ! xcrun xcresulttool get test-results summary --path "$bundle" --compact > "$out" 2>/dev/null; then
    echo "the result bundle $(basename "$bundle") could not be read (xcodebuild died before finishing it?)"; ls -la "$bundle" 2>/dev/null || true
    rm -f "$out"; return 1
  fi
  jq '{result, totalTestCount, passedTests, failedTests, skippedTests}' "$out"
  jq -r '.testFailures[]? | "FAILED \(.testIdentifierString // .testName): \(.failureText)"' "$out"
  # Anything not Passed or Skipped in the test tree.
  xcrun xcresulttool get test-results tests --path "$bundle" --compact \
    | jq -r '.. | objects | select(.nodeType? == "Test Case" and (.result? != "Passed") and (.result? != "Skipped")) | "case \(.result // "no result"): \(.nodeIdentifier // .name)"' || true
  # Build and runner-level problems (crash, launch failure, timeout) that belong to no single test.
  xcrun xcresulttool get build-results --path "$bundle" --compact \
    | jq -r '(.errors[]?, (.warnings[]? | select(.message | test("crash|timed out|Timed out|failed to launch|Failed to launch|Lost connection")))) | "runner: \(.message)"' || true
}

# Tests that failed a first repetition and passed the retry (-retry-tests-on-failure), one per line.
retried() {
  xcrun xcresulttool get test-results tests --path "$1" --compact 2>/dev/null \
    | jq -r '.. | objects | select(.nodeType? == "Test Case" and .result? == "Passed" and ([.. | objects | select(.nodeType? == "Repetition" and .result? == "Failed")] | length) > 0) | .nodeIdentifier // .name' || true
}

# After a silent run the first bundle may be cut short: its count comes from the log, the rest from the second run's bundle.
silent_summary() {
  local shard=$1 s2="$tmp/summary-again.json" sum="$tmp/summary.json" froze early
  froze=$(cat "$tmp/froze.txt")
  echo "second_try=true" >> "${GITHUB_OUTPUT:-/dev/null}"
  {
    echo "### iOS UI tests ($shard)"; echo
    echo "Stalled: the test run printed nothing and was ended; this test and those not yet run went on a fresh simulator:"
    echo "- $froze"
  } >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
  echo "stalled: $froze"
  local second=""
  if [ -e "$tmp/again.log.froze" ]; then
    second=$(standing "$tmp/again.log")
    echo "stalled again: ${second:-the test runner (no test running)}"
    echo "- again, on the fresh simulator: ${second:-the test runner (no test running)}" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
  fi
  report "$again" "$s2" || exit 1
  early=$(ended_well "$tmp/first.log" | grep -c .)
  jq --argjson n "$early" '.passedTests += $n | .totalTestCount += $n' "$s2" > "$sum"
  if [ "$(jq -r .totalTestCount "$sum")" -lt 1 ]; then echo "no UI tests ran"; exit 1; fi
  # Failed before the silence and passed now: flaky like any other.
  local rescued
  rescued=$({ comm -12 <(only_failed "$tmp/first.log") <(ended_well "$tmp/again.log"); retried_in "$tmp/first.log"; retried_in "$tmp/again.log"; } | sort -u | grep -vxF "$froze")
  [ -z "$rescued" ] || echo "passed on a fresh simulator: $(paste -sd, - <<<"$rescued")"
  {
    jq -r '"\(.passedTests) passed, \(.failedTests) failed, \(.skippedTests) skipped (\(.totalTestCount) total)"' "$sum"
    if [ -n "$rescued" ]; then echo; echo "Failed, then passed on a fresh simulator (flaky):"; sed 's/^/- /' <<<"$rescued"; fi
  } >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
}

ui_summary() {
  local shard=$1 s1="$tmp/summary-first.json" s2="$tmp/summary-again.json" sum="$tmp/summary.json"
  local have1=0 have2=0
  rm -f "$sum" "$tmp/rescued.txt" "$tmp/stalled.txt"
  if [ -e "$tmp/froze.txt" ]; then
    echo "the first run went silent in: $(cat "$tmp/froze.txt")"
    silent_summary "$shard"
    return
  fi
  report "$first" "$s1" && have1=1
  if [ -e "$again" ]; then
    echo "-- once more, on a fresh simulator:"
    report "$again" "$s2" && have2=1
  fi
  if [ "$have1" = 1 ] && [ "$have2" = 1 ] && [ -s "$tmp/again.txt" ]; then
    # The second run had only the first run's failures: they replace those, the rest of the first run stands.
    jq -s '.[0] + {passedTests: (.[0].passedTests + .[1].passedTests), failedTests: .[1].failedTests, result: .[1].result}' "$s1" "$s2" > "$sum"
    xcrun xcresulttool get test-results tests --path "$again" --compact \
      | jq -r '.. | objects | select(.nodeType? == "Test Case" and .result? == "Passed") | .nodeIdentifier // .name' > "$tmp/rescued.txt" || true
  elif [ "$have2" = 1 ]; then
    cp "$s2" "$sum"   # the whole shard ran again
  elif [ "$have1" = 1 ]; then
    cp "$s1" "$sum"
  else
    exit 1
  fi
  local total
  total=$(jq -r '.totalTestCount' "$sum")
  if [ "${total:-0}" -lt 1 ]; then echo "no UI tests ran"; exit 1; fi
  # Flakes: a pass for the job, named here and in the job summary so the flaky list can be counted run by run.
  { retried "$first"; [ -e "$again" ] && retried "$again"; } | sort -u > "$tmp/retried.txt"
  # A stall is counted as one whether the second run passed or not. Its later pass is a flake only if the test also failed some other way.
  { stalled "$first" "$tmp/first.log"; [ -e "$again" ] && stalled "$again" "$tmp/again.log"; } | sort -u > "$tmp/stalled.txt"
  grep -vxF -f <(other_errors "$tmp/first.log" "$tmp/again.log") "$tmp/stalled.txt" > "$tmp/stall-only.txt" || true
  local list
  for list in retried rescued; do
    if [ -s "$tmp/$list.txt" ] && [ -s "$tmp/stall-only.txt" ]; then
      grep -vxF -f <(sed 's/()$//; p; s/$/()/' "$tmp/stall-only.txt") "$tmp/$list.txt" > "$tmp/$list.kept" || true
      mv -f "$tmp/$list.kept" "$tmp/$list.txt"
    fi
  done
  if [ -s "$tmp/stalled.txt" ]; then echo "stalled: $(paste -sd, "$tmp/stalled.txt")"; fi
  if [ -s "$tmp/retried.txt" ]; then echo "passed on retry: $(paste -sd, "$tmp/retried.txt")"; fi
  if [ -s "$tmp/rescued.txt" ]; then echo "passed on a fresh simulator: $(paste -sd, "$tmp/rescued.txt")"; fi
  # A green job with a second try or a stall keeps its result bundles too: they are all there is of the first try (ios.yml uploads them).
  # A stall that passed on retry is in stalled.txt only: it was cut from retried.txt above.
  if [ -e "$again" ] || [ -s "$tmp/retried.txt" ] || [ -s "$tmp/stalled.txt" ]; then echo "second_try=true" >> "${GITHUB_OUTPUT:-/dev/null}"; fi
  {
    echo "### iOS UI tests ($shard)"
    jq -r '"\(.passedTests) passed, \(.failedTests) failed, \(.skippedTests) skipped (\(.totalTestCount) total)"' "$sum"
    if [ -s "$tmp/stalled.txt" ]; then echo; echo "Stalled: the UI query or the test runner got no answer (usually the simulator; the spindump in the result bundle shows whether the app's main thread was busy):"; sed 's/^/- /' "$tmp/stalled.txt"; fi
    if [ -s "$tmp/retried.txt" ]; then echo; echo "Passed on retry (flaky):"; sed 's/^/- /' "$tmp/retried.txt"; fi
    if [ -s "$tmp/rescued.txt" ]; then echo; echo "Failed, then passed on a fresh simulator (flaky):"; sed 's/^/- /' "$tmp/rescued.txt"; fi
  } >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
}

cmd=${1:-}; shift || true
case "$cmd" in
  resolve) resolve "$@" ;;
  ui-tests) ui_tests "$@" ;;
  ui-summary) ui_summary "$@" ;;
  *) sed -n '2,7p' "$0" >&2; exit 2 ;;
esac
