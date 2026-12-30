#!/usr/bin/env bash
# announce-release.sh TAG: post a final release's notes to Discord, only once prod serves exactly that version, and only once ever.
# The claim is an asset on the GitHub release, uploaded before the post: a second run, or a rollback followed by a new roll, finds it
# and posts nothing. A failed post takes the claim back, so the run can be repeated.
# Env: GH_TOKEN, REPO, DISCORD_RELEASES_WEBHOOK; live-version.sh's LIVE_*.
set -uo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
tag=${1:-} repo=${REPO:-0dthq/rivolt} claim=discord-posted.txt
[[ $tag =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || { echo "announce: '$tag' is not a final release tag; nothing posted."; exit 0; }
# Releases before this one were posted at their tag, with no claim on them.
[ "$(printf 'v1.5.51\n%s\n' "$tag" | sort -V | head -1)" = v1.5.51 ] || { echo "announce: $tag is older than v1.5.51, posted at its tag already; nothing posted."; exit 0; }
t=$(mktemp -d)
gh release view "$tag" -R "$repo" --json body,isDraft,isPrerelease,assets >"$t/release.json" || { echo "::error::announce: no release $tag; nothing posted."; exit 1; }
if jq -e --arg c "$claim" '.assets | any(.name == $c)' "$t/release.json" >/dev/null; then echo "announce: $tag was already posted; nothing posted."; exit 0; fi
if ! bash "$here/live-version.sh" "$tag" exact; then
  echo "::error::announce: $tag is NOT live on prod; nothing posted to Discord. Run this again once it is."; exit 1
fi
jq -r '.body // ""' "$t/release.json" | tr -d '\r' >"$t/$tag.md"
if [ ! -s "$t/$tag.md" ] || grep -q 'rivolt:auto-notes' "$t/$tag.md"; then echo "::error::announce: $tag has no hand-written notes; nothing posted."; exit 1; fi
date -u +%FT%TZ >"$t/$claim"
gh release upload "$tag" "$t/$claim" -R "$repo" || { echo "::error::announce: could not claim $tag (posted by another run?); nothing posted."; exit 1; }
out=$(NOTES_DIR=$t bash "$here/discord-release.sh" "$tag"); echo "$out"
if ! grep -q "^discord: posted $tag\." <<<"$out"; then
  gh release delete-asset "$tag" "$claim" -R "$repo" -y || echo "::warning::announce: the claim on $tag stays; delete the asset $claim before a new run."
  echo "::error::announce: $tag is live, but the Discord post did not go out."; exit 1
fi
