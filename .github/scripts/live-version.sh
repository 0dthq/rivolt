#!/usr/bin/env bash
# live-version.sh VERSION [exact|atleast]: exit 0 only when prod serves VERSION (or, with atleast, VERSION or newer) on every one of
# LIVE_READS reads of LIVE_URL, LIVE_GAP seconds apart. One read reaches one pod, so one lucky answer during a roll proves nothing.
set -uo pipefail
want=${1#v} mode=${2:-exact}
url=${LIVE_URL:-https://rivolt.dev/api/health} reads=${LIVE_READS:-20} gap=${LIVE_GAP:-3}
[[ $want =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "live: '$1' is not a release version"; exit 2; }
for ((i = 1; i <= reads; i++)); do
  got=$(curl -sS --max-time 10 -H 'Cache-Control: no-cache' "$url?live=$i" 2>/dev/null | jq -r '.version // empty' 2>/dev/null)
  got=${got#v}
  if [ "$mode" = atleast ]; then
    [[ $got =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] && [ "$(printf '%s\n%s\n' "$want" "$got" | sort -t. -k1,1n -k2,2n -k3,3n | head -1)" = "$want" ] ||
      { echo "live: read $i of $reads says '${got:-no answer}', older than $want"; exit 1; }
  else
    [ "$got" = "$want" ] || { echo "live: read $i of $reads says '${got:-no answer}', not $want"; exit 1; }
  fi
  [ "$i" = "$reads" ] || sleep "$gap"
done
echo "live: $reads of $reads reads serve $want${mode/exact/}"
