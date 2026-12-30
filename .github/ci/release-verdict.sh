#!/usr/bin/env bash
# release-verdict.sh: what release.yml would do for one dispatch, without tagging anything (report-only, release-gitops PR 2). It repeats the
# checks ship-release.sh / ship-rc.sh make before they push a tag, from the runner: tag shape, tag not yet taken, a green main build at the
# SHA, no contract (destructive) migration in a final, the version's notes (only an older tree is refused for them), and for a final the gated rc (same commit, qa/rc-gate success, preview values on the
# rc image) or a real no_rc_reason. Not checked here: the running preview images and the open-charge/Rivian after-checks (they need the
# cluster; the scripts and, later, the Rollouts analysis do them). Always exits 0 unless it cannot run; the verdict is in the output and
# in the step summary and in the step outputs tag, sha, refused (release.yml's tag job reads them).
# Inputs (env): VERSION (vX.Y.Z), RC (rc number to cut, empty = final), GATED_RC (final: the rc number qa gated), SHA (empty = origin/main),
# NO_RC_REASON, GH_REPO, INFRA_DIR (checkout of rivolt-infra with ops/release/releasectl.py and the two preview values files), GH_TOKEN.
set -uo pipefail
VERSION=${VERSION:-}; RC=${RC:-}; GATED_RC=${GATED_RC:-}; SHA=${SHA:-}; NO_RC_REASON=${NO_RC_REASON:-}
REPO=${GH_REPO:?GH_REPO}; INFRA_DIR=${INFRA_DIR:?INFRA_DIR}
CTL="$INFRA_DIR/ops/release/releasectl.py"
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
problems=(); notes=()
refuse() { problems+=("$1"); }
note() { notes+=("$1"); }

finish() {
  local out
  if [ ${#problems[@]} -eq 0 ]; then out="WOULD TAG ${TAG:-?} at ${FULL:0:7}"; else out="WOULD REFUSE ${TAG:-$VERSION}"; fi
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    # What release.yml's tag job acts on: the verdict itself never tags.
    { echo "tag=${TAG:-}"; echo "sha=${FULL:-}"; [ ${#problems[@]} -eq 0 ] && echo "refused=false" || echo "refused=true"; } >> "$GITHUB_OUTPUT"
  fi
  {
    echo "### release verdict (nothing is tagged here)"
    echo "**$out**"
    for p in ${problems[@]+"${problems[@]}"}; do echo "- refuse: $p"; done
    for n in ${notes[@]+"${notes[@]}"}; do echo "- note: $n"; done
  } | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
  exit 0
}

if [ "$(bash "$here/tag-kind.sh" "$VERSION" 2>/dev/null)" != final ]; then refuse "version '$VERSION' is not vX.Y.Z"; finish; fi
if [ -n "$RC" ]; then
  [[ $RC =~ ^[1-9][0-9]*$ ]] || { refuse "rc '$RC' is not a positive number"; finish; }
  TAG="$VERSION-rc.$RC"
else TAG=$VERSION; fi
# A final is cut only on request (final=true): the workflow's default is the release candidate. It takes the gated rc or a no_rc_reason, never both.
if [ -z "$RC" ] && [ "${FINAL_BY_WORKFLOW:-}" != true ]; then refuse "a final tag needs final=true (or give rc=N for a release candidate)"; fi
if [ -n "$RC" ] && [ "${FINAL_BY_WORKFLOW:-}" = true ]; then refuse "rc=$RC and final=true together: a release is one or the other"; fi
if [ -n "$GATED_RC" ] && [ -n "$NO_RC_REASON" ]; then refuse "gated_rc and no_rc_reason together: a final promotes the gated rc or is a logged bypass, not both"; fi
if git rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then refuse "tag $TAG already exists (v* tags are immutable)"; fi

FULL=$(git rev-parse -q --verify "${SHA:-origin/main}^{commit}") || { refuse "sha '${SHA:-origin/main}' is not a commit"; finish; }
note "target $TAG at ${FULL:0:7}"

# Notes. A commit that has release-notes.sh is never refused for them: the release puts them together, and what is missing is named here. A
# commit without it (an older release/** branch) is checked and published by its own build.yml and release-notes.yml, which want
# release-notes/$VERSION.md: refused here, before the tag exists and cannot be deleted (v* tags are immutable). An rc is never refused.
if git cat-file -e "$FULL:.github/ci/release-notes.sh" 2>/dev/null; then
  notes_err=$(mktemp)
  bash "$here/release-notes.sh" "$VERSION" "$FULL" >/dev/null 2>"$notes_err" || refuse "could not put the notes of $VERSION together"
  while read -r line; do [ -z "$line" ] || note "$line"; done <"$notes_err"
else
  notes_text=$(git cat-file blob "$FULL:release-notes/$VERSION.md" 2>/dev/null | tr -d '[:space:]') || notes_text=""
  if [ -z "$notes_text" ]; then
    missing="release-notes/$VERSION.md missing or empty in ${FULL:0:7}, which publishes its notes the old way"
    if [ -z "$RC" ]; then refuse "$missing: echo '- Fixes and improvements.' > release-notes/$VERSION.md, merge, and tag that commit"; else note "$missing"; fi
  fi
fi

# Same rule as build.yml's tag-validate: a successful main (push or manual) or release/** push build at this exact SHA.
count=$(gh run list --repo "$REPO" --workflow build.yml --commit "$FULL" --status success --limit 20 --json headBranch,event \
  --jq '[.[] | select((.event == "push" and (.headBranch == "main" or (.headBranch | startswith("release/")))) or (.event == "workflow_dispatch" and .headBranch == "main"))] | length') \
  || { refuse "could not list the builds of ${FULL:0:7}"; count=0; }
[ "${count:-0}" -ge 1 ] || refuse "${FULL:0:7} has no successful main or release/** build"

# The nightly runs every browser test on main with Chromium; a PR's merge may have let a test changed only on main pass unrun. A red one must have
# been looked at before main is tagged: name that run (nightly_looked). Not asked for a commit off main whose fork point is already in a v* tag
# (a hotfix from a release): a branch cut from untagged main carries main's untagged code and is asked.
ask=1
if git rev-parse -q --verify origin/main >/dev/null && ! git merge-base --is-ancestor "$FULL" origin/main; then
  fork=$(git merge-base "$FULL" origin/main) && [ -n "$(git tag --list 'v[0-9]*' --contains "$fork")" ] && ask=""
fi
if [ -n "$ask" ]; then
  night=""; red=""; running=""
  runs=$(gh run list --repo "$REPO" --workflow e2e-nightly.yml --branch main --limit 10 --json databaseId,status) || runs=""
  # an answer that is not the list asked for is not a list of runs
  list=$(jq -r '.[] | "\(.databaseId) \(.status)"' <<<"$runs" 2>/dev/null) || list=""
  # newest first. Only the Monday calendar run (its timings job is skipped) says nothing; a run still going is not a result.
  while read -r id status; do
    [ -n "$id" ] || break
    jobs=$(gh run view "$id" --repo "$REPO" --json jobs) || break
    jq -e '[.jobs[] | select(.name == "timings" and .conclusion == "skipped")] | length > 0' <<<"$jobs" >/dev/null 2>&1 && continue
    night=$id
    if [ "$status" != completed ]; then running=1
    else
      # the report job is what fails a run in which a spec ran in no shard
      red=$(jq -r '[.jobs[] | select(.name | startswith("e2e (all chromium"))] as $c |
        [ (if ($c | length) == 0 then "no Chromium job ran" else empty end),
          ($c[] | select(.conclusion != "success") | .name + " " + (.conclusion // "none")),
          (if any(.jobs[]; .name == "report" and .conclusion == "success") then empty else "report job not successful" end) ] | if length == 0 then "passed" else join(", ") end' <<<"$jobs" 2>/dev/null) || red=""
    fi
    break
  done <<<"$list"
  if [ -z "$night" ]; then refuse "no nightly Chromium run could be read: GitHub's list of e2e-nightly.yml runs on main, or a run's jobs, was missing or not understood"
  elif [ -n "$running" ]; then refuse "nightly Chromium run $night has not finished: dispatch again when it has (nightly_looked does not clear a run with no result)"
  elif [ "$red" = passed ]; then note "nightly Chromium run $night passed"
  elif [ -z "$red" ]; then refuse "the jobs of nightly Chromium run $night could not be read: GitHub's answer was empty or not understood"
  elif [ "${NIGHTLY_LOOKED:-}" = "$night" ]; then note "nightly Chromium run $night is not green ($red); named as looked at"
  else refuse "nightly Chromium run $night is not green ($red): read it, then dispatch again with nightly_looked=$night"
  fi
fi

# Migrations this release adds since the previous final (lib.sh destructive_precheck): a contract marker is break-glass.
prev=$(git describe --tags --abbrev=0 --match 'v[0-9]*' --exclude '*-*' "$FULL^" 2>/dev/null)
if [ -z "$prev" ]; then refuse "no previous final tag before ${FULL:0:7}: cannot list its migrations"
else
  newm=$(git diff --name-only --diff-filter=A "$prev" "$FULL" -- internal/db/migrations | sed 's|.*/||')
  note "migrations since $prev: ${newm:-none}"
  for f in $newm; do
    if git show "$FULL:internal/db/migrations/$f" | grep -q '^[[:space:]]*--[[:space:]]*contract:'; then
      if [ -z "$RC" ]; then refuse "$f has a contract marker: a destructive migration is not an automated release (break-glass, BACKUP=1, quiet DB)"
      else note "$f has a contract marker: its final is break-glass"; fi
    fi
  done
fi

# A final promotes the rc qa gated, at the same commit (releasectl rc_gate_problem), or is a bypass with a real reason.
if [ -z "$RC" ]; then
  if [ -z "$GATED_RC" ]; then
    if [ -z "$NO_RC_REASON" ]; then refuse "name the gated rc (gated_rc) or give a no_rc_reason"
    elif ! why=$(python3 -I "$CTL" no-rc-check "$NO_RC_REASON" 2>&1); then refuse "$why"
    else
      note "no gated rc, reason accepted: '$NO_RC_REASON'. The real run runs in the release-bypass environment (main only, no reviewer) and writes the rc-bypass.log line first"
      # final-gate.sh (tag-validate) never reads rc-bypass.log when the commit is a release candidate's: it then needs that rc's qa/rc-gate
      # success and preview on the rc image. Say so here, so this verdict cannot say WOULD TAG for a tag tag-validate refuses.
      # The rc tags are listed the way final-gate.sh lists them (origin's, not this clone's; RC_TAG_REFS stands in for tests): an annotated tag
      # lists twice, the object and its peeled commit (^{}), which wins.
      # A checkout with no origin (a test fixture) has only its own tags to read.
      lister=(git ls-remote --tags origin "refs/tags/$VERSION-rc.*"); git remote get-url origin >/dev/null 2>&1 || lister=(git show-ref --tags -d)
      if ! refs=${RC_TAG_REFS-$("${lister[@]}" 2>/dev/null)}; then refuse "could not list the release candidate tags (final-gate.sh would refuse too)"; finish; fi
      match=$(awk '{ r=$2; sub("^refs/tags/", "", r); peeled = (r ~ /\^\{\}$/); sub(/\^\{\}$/, "", r); if (peeled || !(r in c)) c[r]=$1 } END { for (r in c) print r, c[r] }' <<<"$refs" |
        awk -v s="$FULL" '$2 == s { print $1 }' | grep -E "^${VERSION//./\\.}-rc\.[1-9][0-9]*$" | sort -t. -k4 -n | tail -1 || true)
      if [ -n "$match" ]; then
        st=$(gh api "repos/$REPO/commits/$FULL/status" --jq '[.statuses[] | select(.context == "qa/rc-gate")][0].state // "none"' 2>/dev/null) || st="unreadable"
        if [ "$st" != success ]; then refuse "${FULL:0:7} is $match's commit, so the bypass is not consulted (final-gate.sh): qa/rc-gate on it is '$st', not success. Gate the rc (gated_rc), or tag a commit that is no rc's"; fi
        for f in rivolt-preview rivolt-admin-preview; do
          got=$(python3 -I "$CTL" get-tag "$INFRA_DIR/apps/platform/$f/values.yaml" 2>/dev/null) || got=""
          [ "$got" = "${match#v}" ] || refuse "$f runs '${got:-?}', not ${match#v}: final-gate.sh needs preview on the rc whose commit this is, spelled exactly"
        done
      fi
    fi
  else
    [[ $GATED_RC =~ ^[1-9][0-9]*$ ]] || { refuse "gated_rc '$GATED_RC' is not a positive number"; finish; }
    RCTAG="$VERSION-rc.$GATED_RC"
    rcsha=$(git rev-parse -q --verify "refs/tags/$RCTAG^{commit}" 2>/dev/null) || rcsha=""
    t1=$(python3 -I "$CTL" get-tag "$INFRA_DIR/apps/platform/rivolt-preview/values.yaml" 2>/dev/null) || t1=""
    t2=$(python3 -I "$CTL" get-tag "$INFRA_DIR/apps/platform/rivolt-admin-preview/values.yaml" 2>/dev/null) || t2=""
    if ! why=$(python3 -I "$CTL" rc-gate-check "$VERSION" "$RCTAG" "$rcsha" "$FULL" ${t1:+"$t1"} ${t2:+"$t2"} 2>&1); then refuse "$why"
    else note "rc gate: $VERSION = $RCTAG at ${FULL:0:7}; preview values are on the rc image"; fi
    if [ -n "$rcsha" ]; then
      st=$(gh api "repos/$REPO/commits/$rcsha/status" --jq '[.statuses[] | select(.context == "qa/rc-gate")][0].state // "none"' 2>/dev/null) || st="unreadable"
      [ "$st" = success ] || refuse "qa/rc-gate on $RCTAG (${rcsha:0:7}) is '$st', not success"
    fi
    note "not checked here: the images the preview pods run (cluster)"
  fi
fi
finish
