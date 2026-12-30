#!/usr/bin/env bash
# Tests for announce-release.sh and live-version.sh, with stub gh and curl: what gets posted, and what never does.
set -uo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd); t=$(mktemp -d); fail=0
ck() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: got '$2' want '$3'"; fail=1; fi; }
mkdir "$t/bin"
cat >"$t/bin/gh" <<'STUB'
#!/usr/bin/env bash
if [ "$1" = api ]; then cat "$STATE/at-tag.yml"; exit 0; fi
case "$2" in
  view) jq -n --arg b "$(cat "$STATE/body")" --argjson a "$([ -e "$STATE/claim" ] && echo '[{"name":"discord-posted.txt"}]' || echo '[]')" '{body:$b,isDraft:false,isPrerelease:false,assets:$a}' ;;
  upload) [ -e "$STATE/claim" ] && exit 1; : >"$STATE/claim" ;;
  delete-asset) mv "$STATE/claim" "$STATE/claim.deleted" ;;
esac
STUB
cat >"$t/bin/curl" <<'STUB'
#!/usr/bin/env bash
# A health read answers the next line of $STATE/versions (the last one repeats); the webhook call is counted.
if [ "$1" = -K ]; then cat >/dev/null; echo post >>"$STATE/posts"; printf '%s' "${HOOK_CODE:-204}"; exit 0; fi
n=$(($(cat "$STATE/n" 2>/dev/null || echo 0) + 1)); echo $n >"$STATE/n"
v=$(sed -n "${n}p" "$STATE/versions"); [ -n "$v" ] || v=$(tail -1 "$STATE/versions")
echo "{\"version\":\"$v\"}"
STUB
chmod +x "$t/bin/gh" "$t/bin/curl"
new() { export STATE=$t/$1; mkdir "$STATE"; echo '- One.' >"$STATE/body"; echo 'name: release-notes' >"$STATE/at-tag.yml"; printf '%s\n' "${@:2}" >"$STATE/versions"; }
run() { PATH="$t/bin:$PATH" LIVE_GAP=0 LIVE_READS=5 DISCORD_RELEASES_WEBHOOK=http://hook.invalid bash "$here/announce-release.sh" "$1" >"$STATE/out" 2>&1; echo $?; }
posts() { wc -l <"$STATE/posts" 2>/dev/null | tr -d ' ' || echo 0; }
n() { [ -e "$STATE/posts" ] && posts || echo 0; }

new live 1.5.51
ck "live: run passes" "$(run v1.5.51)" 0
ck "live: posts once" "$(n)" 1
ck "second run passes" "$(run v1.5.51)" 0
ck "second run posts nothing" "$(n)" 1
echo 1.5.50 >"$STATE/versions"; run v1.5.51 >/dev/null; echo 1.5.51 >"$STATE/versions"
ck "rolled back and rolled again: still one post" "$(run v1.5.51)/$(n)" 0/1
new failed 1.5.50
ck "roll failed: run is red" "$(run v1.5.51)" 1
ck "roll failed: nothing posted" "$(n)" 0
ck "roll failed: says so" "$(grep -c 'v1.5.51 is NOT live' "$STATE/out")" 1
new midroll 1.5.51 1.5.51 1.5.50 1.5.51
ck "one old pod among the reads: nothing posted" "$(run v1.5.51)/$(n)" 1/0
new newer 1.5.52
ck "prod on a later version: nothing posted" "$(run v1.5.51)/$(n)" 1/0
new rc 1.5.51-rc.1
ck "rc tag posts nothing" "$(run v1.5.51-rc.1)/$(n)" 0/0
new old 1.5.50
echo 'run: bash .github/scripts/discord-release.sh "$GITHUB_REF_NAME"' >"$STATE/at-tag.yml"
ck "a tag that posted at its own tag posts nothing" "$(run v1.5.50)/$(n)" 0/0
new hook 1.5.51
ck "refused post: red, claim taken back" "$(HOOK_CODE=400 run v1.5.51)/$([ -e "$STATE/claim" ] && echo claimed || echo free)" 1/free
ck "after it, a new run posts" "$(run v1.5.51)" 0
for code in 500 000; do
  new lost$code 1.5.51
  ck "answer $code: red, claim kept" "$(HOOK_CODE=$code run v1.5.51)/$([ -e "$STATE/claim" ] && echo claimed || echo free)" 1/claimed
  ck "answer $code: a new run posts nothing more" "$(run v1.5.51)/$(n)" 0/1
done
ck "the tag workflow posts nothing" "$(grep -ci 'discord' "$here/../workflows/release-notes.yml")" 0
new atleast 1.5.52
ck "atleast: an older tag is live" "$(PATH="$t/bin:$PATH" LIVE_GAP=0 LIVE_READS=3 bash "$here/live-version.sh" v1.5.9 atleast >/dev/null; echo $?)" 0
ck "atleast: a newer tag is not" "$(PATH="$t/bin:$PATH" LIVE_GAP=0 LIVE_READS=3 bash "$here/live-version.sh" v1.5.53 atleast >/dev/null; echo $?)" 1
exit $fail
