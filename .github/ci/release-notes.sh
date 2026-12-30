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

# "<mode> <type> <blob>\t<name>" for each note file in a next/ folder.
list() { git ls-tree "$1" | grep '\.md$' || true; }
# The next/ folders of the earlier releases, asked for in one go (there are hundreds of tags, most without one).
earlier=$({ git tag -l 'v*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' || true; echo "$version"; } | sort -Vu |
  awk -v v="$version" '$0 == v { exit } { print $0 ":release-notes/next" }' | git cat-file --batch-check='%(objectname) %(objecttype)' |
  awk '$2 == "tree" { print $1 }' | sort -u)
released=""
for tree in $earlier; do released+=$(list "$tree")$'\n'; done

# Each note goes through $(...), which drops its trailing newlines, and gets one back: two notes are never glued together.
notes=""
if old=$(git cat-file blob "$ref:release-notes/$version.md" 2>/dev/null); then notes+=$old$'\n'; fi
while IFS=$'\t' read -r meta path; do
  [ -n "$path" ] || continue
  grep -qxF -- "$meta"$'\t'"$path" <<<"$released" && continue
  body=$(git cat-file blob "$ref:release-notes/next/$path")
  [[ "$body" =~ [^[:space:]] ]] || { echo "empty note: release-notes/next/$path" >&2; continue; }
  notes+=$body$'\n'
done < <(if git rev-parse -q --verify "$ref:release-notes/next" >/dev/null; then list "$ref:release-notes/next"; fi)

joined=$(printf '%s' "$notes" | awk '!/[^[:space:]]/ { next } /^- iPhone:/ { phone = phone $0 "\n"; next } { print } END { printf "%s", phone }')
if [ -z "$joined" ]; then
  echo "no notes for $version: add release-notes/next/<slug>.md with one '- ' line and tag the commit that has it" >&2
  exit 1
fi
printf '%s\n' "$joined"
