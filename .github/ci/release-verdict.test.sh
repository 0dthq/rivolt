#!/usr/bin/env bash
# Tests for release-verdict.sh's final-gate mirror: a bypass final at a release candidate's commit is judged the way tag-validate (final-gate.sh)
# judges it, never WOULD TAG for a tag that gate refuses. git, gh and releasectl are stubbed in a temp dir.
set -uo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
t=$(mktemp -d)   # left for the runner to discard
fail=0
check() { # name want-substring got
  if grep -qF -- "$2" <<<"$3"; then echo "ok   $1"; else echo "FAIL $1: wanted '$2' in:"; echo "$3"; fail=1; fi
}
mkdir -p "$t/bin" "$t/infra/ops/release" "$t/infra/apps/platform/rivolt-preview" "$t/infra/apps/platform/rivolt-admin-preview" "$t/repo"
cat >"$t/bin/gh" <<'GH'
#!/usr/bin/env bash
case "$1 $2" in
  "run view") c=${NIGHTLY_CHROMIUM:-success}; [ "$3" = 78 ] && { echo "${NIGHTLY_JOBS_78-}"; exit 0; }
      echo "{\"jobs\":[{\"name\":\"timings\",\"conclusion\":\"success\"},{\"name\":\"e2e (all chromium 1/3)\",\"conclusion\":\"$c\"},{\"name\":\"e2e (all webkit 1/2)\",\"conclusion\":\"failure\"},{\"name\":\"report\",\"conclusion\":\"${NIGHTLY_REPORT:-success}\"}]}";;
  "run list") case "$*" in
      *e2e-nightly.yml*) d='[{"databaseId":77,"status":"completed","createdAt":"2026-01-02T00:00:00Z"}]'; echo "${NIGHTLY_RUNS-$d}";;
      *) echo 1;;
    esac;;
  *) echo "${RC_GATE_STATE:-none}";;
esac
GH
cat >"$t/infra/ops/release/releasectl.py" <<'PY'
import sys
if sys.argv[1] == "get-tag":
    print(open(sys.argv[2]).read().strip())
PY
chmod +x "$t/bin/gh"
cd "$t/repo" && git init -q -b main && git config user.email t@t && git config user.name t && git config commit.gpgsign false
mkdir release-notes && echo x >a && git add . && git commit -qm base && git tag v0.9.0
echo v1 >release-notes/v1.0.0.md && git add . && git commit -qm "notes"
rc_sha=$(git rev-parse HEAD)
git tag -a v1.0.0-rc.1 -m rc
echo y >a && git add . && git commit -qm "later"
other_sha=$(git rev-parse HEAD)
run() { # sha rc-gate-state preview-tag
  echo "$3" >"$t/infra/apps/platform/rivolt-preview/values.yaml"; echo "$3" >"$t/infra/apps/platform/rivolt-admin-preview/values.yaml"
  PATH="$t/bin:$PATH" RC_TAG_REFS="$(git show-ref --tags -d)" RC_GATE_STATE=$2 VERSION=v1.0.0 SHA=$1 FINAL_BY_WORKFLOW=true NO_RC_REASON="hotfix with a long enough reason" GH_REPO=x/y INFRA_DIR="$t/infra" \
    bash "$here/release-verdict.sh" 2>&1
}
check "bypass at an rc commit, gate not success: refused" "WOULD REFUSE" "$(run "$rc_sha" none 1.0.0-rc.1)"
check "  and says why" "bypass is not consulted" "$(run "$rc_sha" failure 1.0.0-rc.1)"
check "bypass at an rc commit, gate success, preview on the rc: would tag" "WOULD TAG" "$(run "$rc_sha" success 1.0.0-rc.1)"
check "bypass at an rc commit, gate success, preview elsewhere: refused" "not 1.0.0-rc.1" "$(run "$rc_sha" success v0.9.0)"
check "  a values tag spelled v1.0.0-rc.1 is refused, as final-gate compares exactly" "not 1.0.0-rc.1" "$(run "$rc_sha" success v1.0.0-rc.1)"
check "bypass at a commit that is no rc's: would tag, as before" "WOULD TAG" "$(run "$other_sha" none v0.9.0)"
rc() { VERSION=$1 RC=$2 SHA=$rc_sha PATH="$t/bin:$PATH" GH_REPO=x/y INFRA_DIR="$t/infra" bash "$here/release-verdict.sh" 2>&1; }
check "an rc without notes: cut all the same" "WOULD TAG v1.1.0-rc.1" "$(rc v1.1.0 1)"
check "an rc with its notes file: would tag" "WOULD TAG v1.0.0-rc.2" "$(rc v1.0.0 2)"
check "nightly Chromium green: said, would tag" "nightly Chromium run 77 passed" "$(rc v1.0.0 2)"
check "nightly Chromium red: refused" "WOULD REFUSE v1.0.0-rc.2" "$(NIGHTLY_CHROMIUM=failure rc v1.0.0 2)"
check "  and says which run and job, and how to go on" "nightly_looked=77" "$(NIGHTLY_CHROMIUM=failure rc v1.0.0 2)"
check "  a cancelled shard is not green" "WOULD REFUSE" "$(NIGHTLY_CHROMIUM=cancelled rc v1.0.0 2)"
check "nightly red and someone looked at that run: would tag" "WOULD TAG v1.0.0-rc.2" "$(NIGHTLY_CHROMIUM=failure NIGHTLY_LOOKED=77 rc v1.0.0 2)"
check "  naming another run does not count" "WOULD REFUSE" "$(NIGHTLY_CHROMIUM=failure NIGHTLY_LOOKED=76 rc v1.0.0 2)"
check "no nightly run to read: refused" "no nightly Chromium run could be read" "$(NIGHTLY_RUNS='[]' rc v1.0.0 2)"
two='[{"databaseId":78,"status":"completed"},{"databaseId":77,"status":"completed"}]'
check "a newer calendar run is passed over" "nightly Chromium run 77 passed" "$(NIGHTLY_RUNS=$two NIGHTLY_JOBS_78='{"jobs":[{"name":"timings","conclusion":"skipped"},{"name":"e2e at noon (1/3)","conclusion":"failure"}]}' rc v1.0.0 2)"
check "a newer nightly whose timings failed is red, though its calendar jobs ran" "nightly_looked=78" "$(NIGHTLY_RUNS=$two NIGHTLY_JOBS_78='{"jobs":[{"name":"timings","conclusion":"failure"},{"name":"e2e at noon (1/3)","conclusion":"success"}]}' rc v1.0.0 2)"
check "a newer nightly still going is not passed over, and naming it does not clear it" "has not finished" "$(NIGHTLY_RUNS='[{"databaseId":78,"status":"in_progress"},{"databaseId":77,"status":"completed"}]' NIGHTLY_JOBS_78='{"jobs":[{"name":"timings","conclusion":"success"},{"name":"e2e (all chromium 1/3)","conclusion":"failure"}]}' NIGHTLY_LOOKED=78 rc v1.0.0 2)"
check "an empty answer for the run's jobs is not a pass" "WOULD REFUSE" "$(NIGHTLY_RUNS=$two NIGHTLY_JOBS_78= rc v1.0.0 2)"
check "green shards but the report job failed (a spec ran in no shard): refused" "report job not successful" "$(NIGHTLY_REPORT=failure rc v1.0.0 2)"
odd="$(NIGHTLY_RUNS=1 rc v1.0.0 2)"
check "an answer that is not a list of runs: refused in a sentence" "GitHub's list of e2e-nightly.yml runs" "$odd"
odd_jobs="$(NIGHTLY_RUNS=$two NIGHTLY_JOBS_78=oops rc v1.0.0 2)"
check "jobs that are not understood: refused, naming the run" "the jobs of nightly Chromium run 78 could not be read" "$odd_jobs"
grep -q "jq:" <<<"$odd$odd_jobs" && { echo "FAIL a raw jq error reaches the output"; fail=1; } || echo "ok   no raw jq error"
git update-ref refs/remotes/origin/main "$rc_sha^"
check "a branch from a tagged release (not on main): the nightly says nothing about it" "WOULD TAG" "$(NIGHTLY_CHROMIUM=failure rc v1.0.0 2)"
git checkout -q -b untagged "$other_sha" && echo z >a && git commit -qam "main, untagged" && git update-ref refs/remotes/origin/main HEAD
git checkout -q -b cut && echo w >a && git commit -qam "on a release branch cut from untagged main"
cut_sha=$(git rev-parse HEAD)
check "a branch cut from untagged main: asked" "WOULD REFUSE" "$(rc_sha=$cut_sha NIGHTLY_CHROMIUM=failure rc v1.0.0 2)"
exit $fail
