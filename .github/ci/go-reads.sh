#!/usr/bin/env bash
# go-reads.sh <web|ios>...    run the Go tests that read those directories, as listed in go-reads.txt (build.yml, go-shard "reads").
set -euo pipefail
list=$(cd "$(dirname "$0")" && pwd)/go-reads.txt
[ $# -gt 0 ] || { echo "no side given" >&2; exit 2; }
want=" $* "
files=$(while read -r kinds file _; do
  case "$kinds" in (''|'#'*) continue ;; esac
  for k in ${kinds//,/ }; do
    case "$want" in (*" $k "*) echo "$file"; break ;; esac
  done
done < "$list")
[ -n "$files" ] || { echo "go-reads.txt lists nothing for:$want" >&2; exit 1; }
status=0
for dir in $(for f in $files; do dirname "$f"; done | sort -u); do
  names=$(for f in $files; do if [ "$(dirname "$f")" = "$dir" ]; then sed -nE 's/^func (Test[A-Za-z0-9_]*)\(.*/\1/p' "$f"; fi; done | paste -sd'|' -)
  [ -n "$names" ] || { echo "$dir: the listed files have no test" >&2; exit 1; }
  echo "== ./$dir: $names"
  go test -race -run "^($names)\$" "./$dir" || status=1
done
exit $status
