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
  */jobs*) cat "$STUB/jobs.json" ;;
  */commits/*) jq -r "$filter" <<<"{\"sha\":\"$(cat "$STUB/branch-sha")\"}" ;;
  *) cat "$STUB/run.json" ;;
esac
STUB
chmod +x "$t/gh"

fails=0
job() { printf '{"id":%s,"conclusion":"%s","runner_name":"%s"}' "$1" "$2" "$3"; }
note() { printf '[{"message":"%s"}]' "$2" > "$t/notes-$1.json"; }
# check NAME ATTEMPT BRANCH_SHA WANT_POSTS JOB...
check() {
  local name=$1 attempt=$2 now=$3 want=$4; shift 4
  : > "$t/posts"
  printf '{"run_attempt":%s,"head_branch":"b","head_sha":"aaaaaaaa"}' "$attempt" > "$t/run.json"
  local IFS=,; printf '{"jobs":[%s]}' "$*" > "$t/jobs.json"; unset IFS
  echo "$now" > "$t/branch-sha"
  local got
  if ! STUB="$t" PATH="$t:$PATH" GH_REPO=o/r bash "$here/ios-restart.sh" 7 >"$t/out" 2>&1; then echo "FAIL $name: exit"; cat "$t/out"; fails=1; return; fi
  got=$(paste -sd' ' "$t/posts")
  if [ "$got" = "$want" ]; then echo "ok   $name"; else echo "FAIL $name: posted '$got', want '$want'"; cat "$t/out"; fails=1; fi
}

dropped='The job was not acquired by Runner of type hosted even after multiple attempts'
note 1 "$dropped"; note 2 "$dropped"; note 3 "The run was canceled by @someone."; note 4 "Process completed with exit code 65."
all=repos/o/r/actions/runs/7/rerun-failed-jobs
check "dropped jobs only: rerun-failed-jobs"      1 aaaaaaaa "$all" "$(job 1 cancelled '')" "$(job 2 cancelled '')" "$(job 9 success mac)"
check "a real failure beside it: only the dropped job" 1 aaaaaaaa repos/o/r/actions/jobs/1/rerun "$(job 4 failure mac)" "$(job 1 cancelled '')"
check "nothing dropped: a failed test stays failed" 1 aaaaaaaa "" "$(job 4 failure mac)"
check "cancelled by a person before a Mac"         1 aaaaaaaa "" "$(job 3 cancelled '')"
check "green run"                                  1 aaaaaaaa "" "$(job 9 success mac)"
check "fourth attempt is the last"                 4 aaaaaaaa "" "$(job 1 cancelled '')"
check "a newer push"                               1 bbbbbbbb "" "$(job 1 cancelled '')"
exit "$fails"
