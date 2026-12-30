#!/usr/bin/env bash
# release-notes.sh vX.Y.Z [commit]: print that version's notes as they are in the commit (default HEAD).
#
# A change with a user-facing note adds its own small file, release-notes/next/<slug>.md: one "- " line per note, so two changes never
# touch the same file. Nobody has to put them together: the tag check, the GitHub release (and so What's new and Discord) call this.
# The version's notes are, with the "- iPhone:" notes last:
#   - the lines of release-notes/vX.Y.Z.md, if there is one;
#   - lines of an earlier version's file that its release did not have (a hotfix took that number, or the line was added later);
#   - every next/ file no earlier release already had, by file name.
# It never fails for want of notes: an emergency release must not wait for them. Needs the tags and the history (a full checkout).
set -euo pipefail
version=${1:-}
ref=${2:-HEAD}
[[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "usage: $0 vX.Y.Z [commit]" >&2; exit 2; }
git rev-parse -q --verify "$ref^{commit}" >/dev/null || { echo "no commit $ref" >&2; exit 2; }

# The earlier releases, oldest first.
tags=$({ git tag -l 'v*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' || true; echo "$version"; } | sort -Vu | awk -v v="$version" '$0 == v { exit } 1')

# Each file goes through $(...), which drops its trailing newlines, and gets one back: two notes are never glued together.
notes=""
file() { git cat-file blob "$1:release-notes/$2.md" 2>/dev/null; }
if mine=$(file "$ref" "$version"); then notes+=$mine$'\n'; fi

# Lines an earlier version's file has here and did not have when it was released. Looked at from the last release in this history on:
# older files are not reopened.
recent=""
for tag in $(echo "$tags" | sort -rV); do
  recent="$tag $recent"
  git merge-base --is-ancestor "$tag^{commit}" "$ref" 2>/dev/null && break
done
for tag in $recent; do
  here=$(file "$ref" "$tag") || continue
  shipped=$(file "$tag" "$tag") || shipped=""
  missed=$(grep -vxF -f <(printf '%s\n' "$shipped") <<<"$here" || true)
  [[ "$missed" =~ [^[:space:]] ]] || continue
  echo "carried over from release-notes/$tag.md, not in the $tag release" >&2
  notes+=$missed$'\n'
done

# "<mode> <type> <blob>\t<name>" for each note file in a next/ folder.
list() { git -c core.quotepath=false ls-tree "$1" | awk -F'\t' '$2 !~ /^\./ && $1 ~ / blob /'; }
# The next/ folders of the earlier releases, asked for in one go (there are hundreds of tags, most without one).
released=""
for tree in $(printf '%s\n' $tags | sed 's|$|:release-notes/next|' | git cat-file --batch-check='%(objectname) %(objecttype)' | awk '$2 == "tree" { print $1 }' | sort -u); do
  released+=$(list "$tree")$'\n'
done
if git rev-parse -q --verify "$ref:release-notes/next" >/dev/null; then
  while IFS=$'\t' read -r meta name; do
    [ -n "$name" ] || continue
    grep -qxF -- "$meta"$'\t'"$name" <<<"$released" && continue
    body=$(git cat-file blob "$(awk '{ print $3 }' <<<"$meta")")
    [[ "$body" =~ [^[:space:]] ]] || { echo "empty note: release-notes/next/$name" >&2; continue; }
    notes+=$body$'\n'
  done < <(list "$ref:release-notes/next")
fi

# A line that does not start with "- " continues the note above it.
joined=$(printf '%s' "$notes" | awk '!/[^[:space:]]/ { next } /^- / { iphone = /^- iPhone:/ } iphone { phone = phone $0 "\n"; next } { print } END { printf "%s", phone }')
if [ -z "$joined" ]; then
  echo "no notes for $version: it says 'Fixes and improvements.'; to say more, add release-notes/next/<slug>.md with one '- ' line" >&2
  joined="- Fixes and improvements."
fi
printf '%s\n' "$joined"
