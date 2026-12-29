#!/usr/bin/env bash
# The quick check before a push: the failures that most often turn a PR's first CI run red, for the parts this branch changed.
#
#   make precheck            (the pre-push hook of `make hooks` runs it too; skip once with git push --no-verify)
#
# Always: the rule and contract tests (they read the whole tree, so a change anywhere can break them).
# Go changed: gofmt, go vet, golangci-lint on the new lines, and the changed packages' own unit tests.
# web/ changed: types, lint of the changed files, the tests that import them, and the build with its size limits.
# Not here, on purpose: the full unit suites, the database (integration) tests and the browser tests. CI runs those.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)" || exit 1

base=$(git merge-base HEAD origin/main 2>/dev/null) || { echo "precheck: no origin/main to compare with; fetch first" >&2; exit 1; }
# Committed, staged, edited and new files.
changed=$({ git diff --name-only --diff-filter=d "$base"; git ls-files --others --exclude-standard; } | sort -u)
go_changed=$(grep -E '\.go$|^go\.(mod|sum)$' <<<"$changed")
web_changed=$(grep -E '^web/' <<<"$changed" | grep -vE '^web/e2e/|\.md$')
e2e_changed=$(grep -E '^web/e2e/.*\.tsx?$' <<<"$changed")

failed=()
step() {
  local name=$1 t0=$SECONDS out; shift
  if out=$("$@" 2>&1); then
    printf 'ok    %-28s %3ss\n' "$name" $((SECONDS - t0))
  else
    printf 'FAIL  %-28s %3ss\n' "$name" $((SECONDS - t0)); printf '%s\n' "$out" | tail -40; failed+=("$name")
  fi
}

# `//go:embed all:dist` needs a file there when the web app was never built.
[ -n "$(ls internal/web/dist 2>/dev/null)" ] || { mkdir -p internal/web/dist && echo '<!-- placeholder --><p>build with make web</p>' > internal/web/dist/index.html; }

step "rules: fences and modules" go test ./internal/fence ./internal/arch ./internal/entitlements ./internal/privacy
step "rules: routes and contract" go test -run 'TestStarterLint|TestRoutesPerRole|TestAppWritesAreAllowedByTheServer|TestTripFixturesAreTheServersOwnAnswers' ./cmd/rivolt ./internal/api

if [ -n "$go_changed" ]; then
  # shellcheck disable=SC2046
  unformatted() { local f; f=$(gofmt -l $(grep '\.go$' <<<"$go_changed")) && [ -z "$f" ] || { echo "$f"; return 1; }; }
  grep -q '\.go$' <<<"$go_changed" && step "gofmt" unformatted
  step "go vet" go vet ./...
  command -v golangci-lint >/dev/null && step "golangci-lint (new lines)" golangci-lint run --new-from-rev="$base" ./...
  pkgs=$(grep '\.go$' <<<"$go_changed" | xargs -n1 dirname | sort -u | while read -r d; do [ -n "$(ls "$d"/*_test.go 2>/dev/null)" ] && echo "./$d"; done)
  # shellcheck disable=SC2086
  [ -z "$pkgs" ] || step "go test (changed packages)" go test $pkgs
fi

if [ -n "$web_changed$e2e_changed" ]; then
  if [ ! -e web/node_modules ] && [ ! -L web/node_modules ]; then
    step "npm ci" npm --prefix web ci --no-audit --no-fund
  fi
  lint_files=$(grep -E '^web/.*\.(ts|tsx|js|mjs)$' <<<"$changed" | sed 's|^web/||')
  # shellcheck disable=SC2086
  [ -z "$lint_files" ] || step "lint (changed files)" bash -c 'cd web && npx --no-install eslint --no-warn-ignored "$@"' - $lint_files
fi

# The browser tests have their own tsconfig-free compile inside Playwright: listing them loads every file, which catches a broken import.
[ -z "$e2e_changed" ] || step "browser tests load" bash -c 'cd web && npx --no-install playwright test --list'

# The line of build.yml that runs $1, so the limits here are CI's own.
ci_line() { grep -E "^ *run: node scripts/$1 " .github/workflows/build.yml | sed 's/^ *run: //'; }

if [ -n "$web_changed" ]; then
  step "types" bash -c 'cd web && npx --no-install tsc --noEmit'
  related=$(grep -E '^web/src/.*\.(ts|tsx|md|json|css)$' <<<"$changed" | sed 's|^web/||')
  # shellcheck disable=SC2086
  step "web tests (contract, changed)" bash -c 'cd web && npx --no-install vitest related --run src/contract/fixtures.contract.test.ts "$@"' - $related
  step "web build" bash -c 'cd web && npm run build'
  for script in map-bundle-size.mjs bundle-total.mjs check-floor-apis.mjs; do
    cmd=$(ci_line "$script")
    if [ -n "$cmd" ]; then step "${script%.mjs}" bash -c "cd web && $cmd"
    else echo "FAIL  $script: build.yml no longer runs it as 'run: node scripts/$script ...'"; failed+=("$script"); fi
  done
fi

if [ "${#failed[@]}" != 0 ]; then
  printf 'precheck failed (%ss): %s\n' "$SECONDS" "$(IFS=,; echo "${failed[*]}")"
  exit 1
fi
echo "precheck passed (${SECONDS}s)"
