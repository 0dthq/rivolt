#!/usr/bin/env bash
# release-notes.sh vX.Y.Z [commit]: print that version's notes as they are in the commit (default HEAD).
#
# A change with a user-facing note adds its own small file, release-notes/next/<slug>.md: one "- " line per note, so two changes never
# touch the same file. Nobody has to put them together: the tag check, the GitHub release (and so What's new and Discord) call this.
# The version's notes are the lines of release-notes/vX.Y.Z.md, if there is one, then every next/ file no earlier release already had,
# by file name, with the "- iPhone:" lines last. Needs the tags (a full checkout).
set -euo pipefail
version=${1:-}
ref=${2:-HEAD}
[[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "usage: $0 vX.Y.Z [commit]" >&2; exit 2; }
git rev-parse -q --verify "$ref^{commit}" >/dev/null || { echo "no commit $ref" >&2; exit 2; }

# "<mode> <type> <blob> <path>" for each note file in a commit: a file counts as released only with the same name and the same words.
list() { git ls-tree -r --full-tree "$1" -- release-notes/next/ | grep '\.md$' || true; }
released=""
while read -r tag; do
  [ "$tag" = "$version" ] && break
  released+=$(list "$tag")$'\n'
done < <({ git tag -l 'v*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' || true; echo "$version"; } | sort -Vu)

# Each note goes through $(...), which drops its trailing newlines, and gets one back: two notes are never glued together.
notes=""
if old=$(git cat-file blob "$ref:release-notes/$version.md" 2>/dev/null); then notes+=$old$'\n'; fi
while IFS=$'\t' read -r meta path; do
  [ -n "$path" ] || continue
  grep -qxF -- "$meta"$'\t'"$path" <<<"$released" && continue
  body=$(git cat-file blob "$ref:$path")
  [[ "$body" =~ [^[:space:]] ]] || { echo "empty note: $path" >&2; continue; }
  notes+=$body$'\n'
done < <(list "$ref")

joined=$(printf '%s' "$notes" | awk '!/[^[:space:]]/ { next } /^- iPhone:/ { phone = phone $0 "\n"; next } { print } END { printf "%s", phone }')
if [ -z "$joined" ]; then
  echo "no notes for $version: add release-notes/next/<slug>.md with one '- ' line and tag the commit that has it" >&2
  exit 1
fi
printf '%s\n' "$joined"
