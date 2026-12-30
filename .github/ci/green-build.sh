#!/usr/bin/env bash
# green-build.sh <sha> <own-run-id>: build.yml's tag-validate asks whether the tagged commit has a successful build.yml run: a push to
# main or release/**, or a manual run on main. Exit 0: yes. Exit 1: no. Exit 2: GitHub's answer was incomplete or unreadable, so unknown.
# GitHub's run list filtered by status has answered without a run that had been green for minutes (v1.5.50-rc.2, three attempts in a row), so the
# runs are listed by head_sha alone and judged here. The run asking is itself a run of this commit: an answer without it is incomplete.
# Any answer without a green run is asked again after each pause in PAUSES (seconds).
# Env: GH_REPO, GH_TOKEN. Tests set RUNS_DIR: answer N is read from $RUNS_DIR/N.json (the last one repeats).
set -u
sha=${1:?sha}; own=${2:?own run id}
read -r -a pauses <<<"${PAUSES-15 30 45 60}"

answer() {
  if [ -n "${RUNS_DIR:-}" ]; then
    local n=$1; while [ "$n" -gt 1 ] && [ ! -f "$RUNS_DIR/$n.json" ]; do n=$((n - 1)); done; cat "$RUNS_DIR/$n.json"
  else gh api -X GET "repos/$GH_REPO/actions/workflows/build.yml/runs" -f head_sha="$sha" -f per_page=100; fi
}

complete=0
for try in $(seq 1 $((${#pauses[@]} + 1))); do
  [ "$try" = 1 ] || sleep "${pauses[$((try - 2))]}"
  verdict=$(answer "$try" | jq -er --arg own "$own" '.workflow_runs |
    if any(.conclusion == "success" and ((.event == "push" and (.head_branch == "main" or (.head_branch | startswith("release/"))))
        or (.event == "workflow_dispatch" and .head_branch == "main"))) then "green"
    elif any(.id == ($own | tonumber)) then "none"
    else "incomplete" end') || verdict=unreadable
  echo "try $try: $verdict"
  case $verdict in
    green) echo "OK: $sha has a successful build run."; exit 0 ;;
    none) complete=1 ;;
  esac
done
if [ "$complete" = 1 ]; then
  echo "::error::$sha has no successful main (push or manual) or release/** build. Tag a commit that's already been built (and ideally soaked on preview)."
  exit 1
fi
echo "::error::GitHub's answer was incomplete: it never listed this run ($own) among the runs of $sha, so nothing is known about its builds."
exit 2
