#!/usr/bin/env bash
# ios-merge-main.sh SHA: make the checked-out PR merge commit contain this main commit, and say which main is tested.
set -euo pipefail
main=${1:?usage: ios-merge-main.sh SHA}
git cat-file -e "$main^{commit}" 2>/dev/null || git fetch -q origin "$main"
if git merge-base --is-ancestor "$main" HEAD; then echo "testing with main $main (GitHub's merge commit already has it)"; exit 0; fi
git -c user.name=ci -c user.email=ci@invalid -c commit.gpgsign=false merge -q --no-edit "$main" ||
  { echo "::error::main $main does not merge into this PR: merge main into the branch"; exit 1; }
echo "testing with main $main (merged here: GitHub's merge commit was older)"
