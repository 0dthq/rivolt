#!/usr/bin/env bash
# go-reads.sh <web|ios>...    run the Go packages whose tests read those directories, from go-reads.txt (build.yml, go-shard "reads").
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
# Whole packages, not the listed files' tests alone: other tests of a package reach the same files through their helpers (tripFixturesDir).
pkgs=$(for f in $files; do echo "./$(dirname "$f")"; done | sort -u)
echo "$pkgs"
go test -race $pkgs
