#!/usr/bin/env bash
# join-release-notes.sh vX.Y.Z: put the notes waiting in release-notes/next/ into release-notes/vX.Y.Z.md, before that version's rc is cut.
#
# A change with a user-facing note adds its own small file, release-notes/next/<slug>.md: one "- " line per note, so two changes never
# touch the same file. This script appends them (by file name) to the lines vX.Y.Z.md already has, keeps the "- iPhone:" lines last, and
# removes the parts. Commit the result through a PR. release.yml refuses to cut a version whose commit still has parts waiting.
set -euo pipefail
version=${1:-}
[[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "usage: $0 vX.Y.Z" >&2; exit 2; }
cd "$(git rev-parse --show-toplevel)"
out="release-notes/$version.md"

shopt -s nullglob
parts=(release-notes/next/*.md)
empty=0
for p in ${parts[@]+"${parts[@]}"}; do
  grep -q '[^[:space:]]' "$p" || { echo "empty note: $p" >&2; empty=1; }
done
[ "$empty" = 0 ] || { echo "nothing written: give each note a line or delete its file" >&2; exit 1; }
if [ ${#parts[@]} -eq 0 ]; then
  if [ -f "$out" ] && grep -q '[^[:space:]]' "$out"; then echo "no notes waiting; $out is unchanged"; exit 0; fi
  echo "no notes for $version: $out is missing or empty and release-notes/next/ has no notes" >&2
  exit 1
fi

sources=()
[ -f "$out" ] && sources+=("$out")
sources+=("${parts[@]}")
# awk reads a last line without a newline as a line of its own, so two notes are never glued together.
joined=$(awk '!/[^[:space:]]/ { next } /^- iPhone:/ { phone = phone $0 "\n"; next } { print } END { printf "%s", phone }' "${sources[@]}")
printf '%s\n' "$joined" >"$out"
git add -- "$out"
git rm -q -f -- "${parts[@]}"
echo "$out: ${#parts[@]} note file(s) added; review it, then commit"
