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
# A hook runs with GIT_DIR and friends set to this repository. Tests that make their own repositories would then commit, tag and push in this one.
# shellcheck disable=SC2046
unset $(git rev-parse --local-env-vars)
cd "$(git rev-parse --show-toplevel)" || exit 1

base=$(git merge-base HEAD origin/main 2>/dev/null) || { echo "precheck: no origin/main to compare with; fetch first" >&2; exit 1; }
# Committed, staged, edited, new and deleted files (a rename is a deletion and a new file); "present" is those still there.
changed=$({ git diff --name-only --no-renames "$base"; git ls-files --others --exclude-standard; } | sort -u)
present=$(while read -r f; do [ -f "$f" ] && echo "$f"; done <<<"$changed")
go_changed=$(grep -E '\.go$|^go\.(mod|sum)$|^(cmd|internal)/' <<<"$changed")
web_changed=$(grep -E '^web/|^ios/RivoltTests/Fixtures/|^internal/dcfcrates/testdata/' <<<"$changed" | grep -vE '^web/e2e/|^web/[^/]*\.md$')
e2e_changed=$(grep -E '^web/e2e/' <<<"$changed")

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

# A chart changed with its version left as main's fails CI's chart job (ct lint), a whole round later.
chart_bumped() {
  local was; was=$(git show "origin/main:$1/Chart.yaml" 2>/dev/null | grep '^version:')
  [ "$was" != "$(grep '^version:' "$1/Chart.yaml")" ] || { echo "$1 changed and its Chart.yaml is still at main's $was: bump it"; return 1; }
}
for chart in $(grep -oE '^deploy/helm/[^/]+' <<<"$changed" | sort -u); do step "chart version bumped" chart_bumped "$chart"; done

step "rules: fences and modules" go test ./internal/fence ./internal/arch ./internal/entitlements ./internal/privacy
# The contract tests, and every test that reads the web or iOS tree (a change there, with no Go change, can fail one). Picked from the files themselves.
contract_files=$({ ls internal/api/contract*_test.go internal/api/*fixture*_test.go cmd/rivolt/*_test.go; grep -lE '"(\.\./)+(web|ios)/|Join\([^)]*"(web|ios)"' internal/*/*_test.go; } 2>/dev/null | grep -v '_integration_test' | sort -u)
# shellcheck disable=SC2086
contract_names=$(sed -nE 's/^func (Test[A-Za-z0-9_]*)\(.*/\1/p' $contract_files | grep -v '^TestMain$' | paste -sd'|' -)
# shellcheck disable=SC2046
step "rules: contract and fixtures" go test -run "^($contract_names)\$" $(xargs -n1 dirname <<<"$contract_files" | sort -u | sed 's|^|./|')

# The package a changed file belongs to: its own folder, or the nearest one above with Go files (testdata, embedded files).
pkg_dirs() {
  grep -E '^(cmd|internal)/' <<<"$changed" | while read -r f; do
    d=$(dirname "$f")
    while [ "$d" != . ] && [ -z "$(ls "$d"/*.go 2>/dev/null)" ]; do d=$(dirname "$d"); done
    [ "$d" = . ] || echo "./$d"
  done | sort -u
}

if [ -n "$go_changed" ]; then
  go_files=$(grep '\.go$' <<<"$present")
  # shellcheck disable=SC2086
  unformatted() { local f; f=$(gofmt -l $go_files) && [ -z "$f" ] || { echo "$f"; return 1; }; }
  [ -z "$go_files" ] || step "gofmt" unformatted
  step "go vet" go vet ./...
  if command -v golangci-lint >/dev/null; then step "golangci-lint (new lines)" golangci-lint run --new-from-rev="$base" ./...
  else echo "skip  golangci-lint: not installed here, CI runs it"; fi
  dirs=$(pkg_dirs)
  if [ -n "$dirs" ]; then
    # Folders whose only tests need a build tag have nothing to run here; go vet with the tag still compiles them.
    # shellcheck disable=SC2086
    pkgs=$(go list -e -f '{{if or .TestGoFiles .XTestGoFiles}}{{.ImportPath}}{{end}}' $dirs)
    # shellcheck disable=SC2086
    [ -z "$pkgs" ] || step "go test (changed packages)" go test $pkgs
    # shellcheck disable=SC2086
    step "integration tests compile" go vet -tags integration $dirs
  fi
fi

if [ -n "$web_changed$e2e_changed" ]; then
  if [ ! -e web/node_modules ] && [ ! -L web/node_modules ]; then
    step "install web packages" node web/scripts/web-deps.mjs link
  fi
  # everything after this would run against the wrong packages and bury the one line that says so
  node web/scripts/web-deps.mjs check || { echo "FAIL  web packages fit: stopped here"; exit 1; }
  lint_files=$(grep -E '^web/.*\.(ts|tsx|js|mjs)$' <<<"$present" | sed 's|^web/||')
  # shellcheck disable=SC2086
  [ -z "$lint_files" ] || step "lint (changed files)" bash -c 'cd web && npx --no-install eslint --no-warn-ignored "$@"' - $lint_files
fi

# The browser tests have their own tsconfig-free compile inside Playwright: listing them loads every file, which catches a broken import.
[ -z "$e2e_changed" ] || step "browser tests load" bash -c 'cd web && npx --no-install playwright test --list'

# The line of build.yml that runs $1, so the limits here are CI's own.
ci_line() { grep -E "^ *run: node scripts/$1 " .github/workflows/build.yml | sed 's/^ *run: //'; }

if [ -n "$web_changed" ]; then
  step "types" bash -c 'cd web && npx --no-install tsc --noEmit'
  related=$(grep -E '^web/src/.*\.(ts|tsx|md|json|css)$' <<<"$present" | sed 's|^web/||'; grep -E '^(ios/RivoltTests/Fixtures|internal/dcfcrates/testdata)/' <<<"$present" | sed 's|^|../|'; cd web && grep -rlE 'readFileSync|readdirSync|\?raw' src --include='*.test.ts' --include='*.test.tsx')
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
