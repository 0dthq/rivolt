#!/usr/bin/env bash
# Tests for ios-restart.sh with a stub gh.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
t=$(mktemp -d)
cat > "$t/gh" <<'STUB'
#!/usr/bin/env bash
# gh api [-X POST] PATH [--jq F]
method=GET; [ "$2" = -X ] && { method=$3; shift 2; }
path=$2; filter=.; [ "${3:-}" = --jq ] && filter=$4
if [ "$method" = POST ]; then echo "$path" >> "$STUB/posts"; exit 0; fi
case "$path" in
  */annotations*) id=${path%/annotations*}; jq -r "$filter" "$STUB/notes-${id##*/}.json" ;;
  */statuses*) cat "$STUB/statuses.json" ;;
  */workflows/*) jq -r "$filter" "$STUB/runs.json" ;;
  */jobs*) cat "$STUB/jobs.json" ;;
  */commits/*) jq -r "$filter" <<<"{\"sha\":\"$(cat "$STUB/branch-sha")\"}" ;;
  *) cat "$STUB/run.json" ;;
esac
STUB
chmod +x "$t/gh"

fails=0
job() { printf '{"id":%s,"name":"%s","conclusion":"%s","runner_name":"%s","run_attempt":%s}' "$1" "$2" "$3" "$4" "${5:-1}"; }
note() { printf '[{"message":"%s"}]' "$2" > "$t/notes-$1.json"; }
# check NAME WANT_POSTS JOB...; the run is set by the variables below.
check() {
  local name=$1 want=$2; shift 2
  : > "$t/posts"
  printf '{"path":"%s","run_attempt":%s,"event":"%s","head_branch":"b","head_sha":"aaaaaaaa","run_number":5,"conclusion":"%s"}' \
    "${path:-.github/workflows/ios.yml}" "${attempt:-1}" "${event:-pull_request}" "${conclusion:-failure}" > "$t/run.json"
  local IFS=,; printf '{"jobs":[%s]}' "$*" > "$t/jobs.json"; unset IFS
  echo "${now:-aaaaaaaa}" > "$t/branch-sha"
  printf '{"workflow_runs":[{"run_number":%s}]}' "${latest:-5}" > "$t/runs.json"
  echo "${statuses:-[]}" > "$t/statuses.json"
  local got
  if ! STUB="$t" PATH="$t:$PATH" GH_REPO=o/r bash "$here/ios-restart.sh" 7 >"$t/out" 2>&1; then echo "FAIL $name: exit"; cat "$t/out"; fails=1; return; fi
  got=$(paste -sd' ' "$t/posts")
  if [ "$got" = "$want" ]; then echo "ok   $name"; else echo "FAIL $name: posted '$got', want '$want'"; cat "$t/out"; fails=1; fi
}

dropped='The job was not acquired by Runner of type hosted even after multiple attempts'
note 1 "$dropped"; note 2 "$dropped"; note 3 "The run was canceled by @someone."; note 4 "Process completed with exit code 65."
echo '[]' > "$t/notes-11.json"
all=repos/o/r/actions/runs/7/rerun-failed-jobs
one=repos/o/r/actions/jobs
d1=$(job 1 plan cancelled '') d2=$(job 2 data cancelled '') red=$(job 4 rest failure mac) ok=$(job 9 compat success mac)
check "dropped jobs only: rerun-failed-jobs" "$all" "$d1" "$d2" "$ok"
check "a real failure beside it: only the dropped job" "$one/1/rerun" "$red" "$d1"
check "a later attempt's copy has no annotations: the first try's count" "$one/11/rerun" "$red" "$d1" "$(job 11 plan cancelled '' 2)"
check "a dropped job that has since passed" "" "$d1" "$(job 11 plan success mac 2)"
check "nothing dropped: a failed test stays failed" "" "$red"
check "cancelled by a person before a Mac" "" "$(job 3 plan cancelled '')"
conclusion=cancelled check "a cancelled run stays cancelled, dropped job or not" "" "$d1"
check "green run" "" "$ok"
attempt=4 check "fourth attempt is the last" "" "$d1"
now=bbbbbbbb check "a newer push to the PR" "" "$d1"
event=push now=bbbbbbbb check "main moved on without a new iOS run" "$all" "$d1"
event=push latest=6 check "main has a newer iOS run" "" "$d1"
local_ok='[{"id":1,"context":"local/plan","state":"success","creator":{"type":"User"}}]'
statuses=$local_ok check "passed on a maintainer's Mac: not run again" "" "$d1"
statuses=$local_ok check "the other dropped job still comes back, alone" "$one/2/rerun" "$d1" "$d2"
tf=.github/workflows/ios-testflight.yml
path=$tf event=push conclusion=cancelled check "a dropped upload, which ends the run as cancelled" "$all" "$d1"
path=$tf event=push conclusion=cancelled check "an upload a person cancelled" "" "$(job 3 upload cancelled '')"
path=$tf event=push conclusion=cancelled check "dropped once, then cancelled by a person" "" "$(job 1 upload cancelled '')" "$(job 3 upload cancelled '' 2)"
path=$tf event=push conclusion=cancelled latest=6 check "a newer upload exists" "" "$d1"
path=$tf event=push check "a failed upload stays failed" "" "$red"
exit "$fails"
