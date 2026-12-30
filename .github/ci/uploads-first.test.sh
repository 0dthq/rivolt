#!/usr/bin/env bash
# Tests for uploads-first.sh with a stub gh: each look at the TestFlight runs takes the next line of the script's answers.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
t=$(mktemp -d)
cat > "$t/gh" <<'STUB'
#!/usr/bin/env bash
# gh api PATH --jq F
filter=$4
case "$2" in
  */workflows/*)
    n=$(($(cat "$STUB/n") + 1)); echo "$n" > "$STUB/n"
    line=$(sed -n "${n}p" "$STUB/answers"); [ -n "$line" ] || line=$(tail -1 "$STUB/answers")
    [ "$line" != error ] || exit 1
    echo "${line%% *}" > "$STUB/jobs.json"
    jq -r "$filter" <<<"${line#* }" ;;
  *) jq -r "$filter" "$STUB/jobs.json" ;;
esac
STUB
chmod +x "$t/gh"

fails=0
# check NAME WANT_LOOKS ANSWER...; an answer is "<jobs of the run> <runs>"
check() {
  local name=$1 want=$2; shift 2
  echo 0 > "$t/n"; printf '%s\n' "$@" > "$t/answers"
  if ! STUB="$t" PATH="$t:$PATH" GH_REPO=o/r UPLOADS_FIRST_POLL=0 UPLOADS_FIRST_MAX="${max:-60}" bash "$here/uploads-first.sh" >"$t/out" 2>&1; then echo "FAIL $name: exit"; cat "$t/out"; fails=1; return; fi
  if [ "$(cat "$t/n")" = "$want" ]; then echo "ok   $name"; else echo "FAIL $name: looked $(cat "$t/n") times, want $want"; cat "$t/out"; fails=1; fi
}
runs() { printf '{"workflow_runs":[{"id":1,"status":"%s"}]}' "$1"; }
jobs() { printf '{"jobs":[{"name":"gate","status":"completed"},{"name":"upload","status":"%s"}]}' "$1"; }
nojob='{"jobs":[{"name":"gate","status":"in_progress"}]}'
done_run="$(jobs completed) $(runs completed)"
check "no upload going: no wait" 1 "$done_run"
check "an upload without a Mac: waits until it has one" 3 "$(jobs queued) $(runs queued)" "$(jobs queued) $(runs queued)" "$(jobs in_progress) $(runs in_progress)"
check "its gate still running counts as waiting" 2 "$nojob $(runs in_progress)" "$done_run"
check "a dropped upload ends the wait" 2 "$(jobs queued) $(runs queued)" "$done_run"
check "GitHub not answering: no wait" 1 error
max=0 check "the longest wait is over" 1 "$(jobs queued) $(runs queued)"
exit "$fails"
