#!/usr/bin/env bash
# Waits while a TestFlight upload (ios-testflight.yml) has no Mac yet, so that a pull request's iPhone jobs do not ask for one ahead of it. It only
# orders: it always ends 0, also when GitHub does not answer or the wait has lasted UPLOADS_FIRST_MAX seconds.
#
#   .github/ci/uploads-first.sh      env: GH_REPO (owner/name), GH_TOKEN
set -euo pipefail
end=$(($(date +%s) + ${UPLOADS_FIRST_MAX:-3600}))
while :; do
  ids=$(gh api "repos/$GH_REPO/actions/workflows/ios-testflight.yml/runs?per_page=20" \
    --jq '.workflow_runs[] | select(.status == "queued" or .status == "pending" or .status == "in_progress") | .id') ||
    { echo "::warning::could not list the TestFlight runs: not waiting"; exit 0; }
  waiting=
  for id in $ids; do
    # no upload job yet: its gate job is still running
    state=$(gh api "repos/$GH_REPO/actions/runs/$id/jobs" --jq '[.jobs[] | select(.name == "upload") | .status][0] // "none"') || continue
    case $state in queued | pending | none) waiting=$id ;; esac
  done
  [ -n "$waiting" ] || exit 0
  if [ "$(date +%s)" -ge "$end" ]; then echo "::warning::TestFlight run $waiting still has no Mac: not waiting longer"; exit 0; fi
  echo "TestFlight run $waiting has no Mac yet: waiting"
  sleep "${UPLOADS_FIRST_POLL:-60}"
done
