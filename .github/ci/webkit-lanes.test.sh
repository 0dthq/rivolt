#!/usr/bin/env bash
# Which WebKit run a pull request gets (build.yml). The new and changed specs run in WebKit on every PR, whatever its labels, and e2e-ok
# waits for them. The full WebKit run is the webkit-ci label's alone: full-ci is for iPhone code (ios.yml).
set -uo pipefail
f="$(cd "$(dirname "${BASH_SOURCE[0]}")/../workflows" && pwd)/build.yml"
fail=0
ok() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi; }
job() { awk -v j="  $1:" '$0 == j {on=1; next} on && /^  [a-z0-9-]+:$/ {exit} on' "$f"; }
cond() { awk '/^    if:/ {print; exit}' <<<"$(job "$1")"; }
# Here-strings, not pipes: under pipefail a grep that leaves early can fail the writer and turn a good workflow red.
changed=$(cond e2e-webkit-changed); full=$(cond e2e-webkit-pr); gate=$(job e2e-ok)
ok "the changed specs run in WebKit on every PR" '[ -n "$changed" ] && ! grep -q label <<<"$changed"'
ok "e2e-ok waits for them" 'grep -q "^    needs:.*e2e-webkit-changed" <<<"$gate"'
ok "the full WebKit run takes the webkit-ci label" 'grep -q "labels.\*.name, .webkit-ci." <<<"$full"'
ok "full-ci starts no WebKit run" '[ -n "$full" ] && ! grep -q full-ci <<<"$full"'
exit $fail
