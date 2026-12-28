#!/usr/bin/env bash
# chart-schemas.sh DIR: read rendered manifests on stdin and put the JSON schema of every kind in them into DIR, as
# DIR/<group>/<kind>_<version>.json ("v1" is the group of core kinds: kubeconform's {{.Group}}), so that kubeconform needs no network.
#
# A schema that is already in DIR (the CI cache) is not fetched again. Both sources are pinned to a commit, so a schema changes only by an edit here.
# A failed download is retried; a kind that neither source has fails the check by name, unless the repo carries its schema (REPO_SCHEMAS).
# Why (Dec 28, 2026): kubeconform fetched every schema from the sources' main branches on every run, and two main builds failed on a network error.
set -euo pipefail
KUBE_VERSION=${KUBE_VERSION:?}
K8S_SCHEMAS_REF=d1c4696e4196b30341bd6831f1eaead0585ce936    # yannh/kubernetes-json-schema, 2026-12-17
CRD_CATALOG_REF=6e41066928e40c53fca051e347546547ec96bb43    # datreeio/CRDs-catalog, before 2026-12-22
REPO_SCHEMAS=${REPO_SCHEMAS:-}
RAW=${SCHEMA_BASE_URL:-https://raw.githubusercontent.com}   # tests point this at a local server
dir=${1:?usage: chart-schemas.sh DIR < manifests}

# get URL FILE: 0 fetched, 4 the source does not have it, 1 anything else after the retries.
get() {
  local code tmp="$2.part"
  mkdir -p "$(dirname "$2")"
  code=$(curl -sS -L --max-time 60 --connect-timeout 10 --retry 6 --retry-delay "${SCHEMA_RETRY_DELAY:-5}" --retry-all-errors -o "$tmp" -w '%{http_code}' "$1") || return 1
  case $code in
    200) jq -e 'type == "object"' "$tmp" >/dev/null 2>&1 || { echo "not a JSON schema: $1" >&2; return 1; }; mv "$tmp" "$2";;
    404) return 4;;
    *) echo "HTTP $code: $1" >&2; return 1;;
  esac
}

kinds=$(yq -N 'select(.kind != null) | .apiVersion + " " + .kind' | sort -u)
[ -n "$kinds" ] || { echo "::error::no manifests on stdin"; exit 1; }
fetched=0; had=0; carried=0
while read -r api kind; do
  kind=$(tr '[:upper:]' '[:lower:]' <<<"$kind"); group=${api%%/*}; version=${api##*/}
  name="$group/${kind}_$version.json"
  if [ -n "$REPO_SCHEMAS" ] && [ -f "$REPO_SCHEMAS/$name" ]; then carried=$((carried+1)); continue; fi
  if [ -s "$dir/$name" ]; then had=$((had+1)); continue; fi
  if [ "$api" = "$version" ]; then file="$kind-$version"; else file="$kind-${group%%.*}-$version"; fi
  k8s="$RAW/yannh/kubernetes-json-schema/$K8S_SCHEMAS_REF/v$KUBE_VERSION-standalone-strict/$file.json"
  crd="$RAW/datreeio/CRDs-catalog/$CRD_CATALOG_REF/$name"
  # A built-in group has no dot or ends in .k8s.io; so do a few CRDs, so the catalog is asked next.
  case $group in *.k8s.io) urls="$k8s $crd";; *.*) urls=$crd;; *) urls=$k8s;; esac
  rc=4
  for u in $urls; do rc=0; get "$u" "$dir/$name" || rc=$?; [ $rc = 4 ] || break; done
  case $rc in
    0) fetched=$((fetched+1));;
    4) echo "::error::no schema for $api $kind in the pinned sources; move the pin in chart-schemas.sh or commit the schema"; exit 1;;
    *) echo "::error::could not download the schema of $api $kind after the retries"; exit 1;;
  esac
done <<<"$kinds"
echo "chart schemas: $fetched fetched, $had already there, $carried from the repo"
