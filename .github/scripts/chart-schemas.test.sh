#!/usr/bin/env bash
# Tests for chart-schemas.sh with a stub curl: a failed download is retried by curl and then fails the check, a cached or committed schema is not
# downloaded, a kind no source has fails by name, a bad body is never kept, every URL is pinned, and the workflow gives kubeconform no URL.
set -uo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
t=$(mktemp -d); fail=0
mkdir "$t/bin"
cat >"$t/bin/curl" <<'S'
#!/usr/bin/env bash
for a; do case $a in https://*) url=$a;; esac; done
while [ $# -gt 0 ]; do [ "$1" = -o ] && out=$2; shift; done
echo "$url" >>"$STUB_LOG"
[ "${STUB:-ok}" = down ] && exit 28
if [ "${STUB:-ok}" = html ]; then echo '<html>' >"$out"; printf 200; exit 0; fi
case "$url" in *nosuch*) printf 404; exit 0;; */yannh/*monitoring*) printf 404; exit 0;; esac
echo '{"type":"object"}' >"$out"; printf 200
S
chmod +x "$t/bin/curl"
m=$'apiVersion: v1\nkind: Service\n---\napiVersion: apps/v1\nkind: Deployment\n---\napiVersion: networking.k8s.io/v1\nkind: Ingress\n---\napiVersion: postgresql.cnpg.io/v1\nkind: Cluster\n---\n'
run() { # dir manifests [env...]
  local d=$1 in=$2; shift 2; : >"$t/log"
  printf '%s' "$in" | env STUB_LOG="$t/log" KUBE_VERSION=1.35.0 PATH="$t/bin:$PATH" "$@" bash "$here/chart-schemas.sh" "$d" >"$t/out" 2>&1; rc=$?
}
ok() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; cat "$t/out" "$t/log"; fail=1; fi; }

run "$t/a" "$m"
ok "every kind is fetched to kubeconform's path" '[ $rc = 0 ] && [ -s "$t/a/v1/service_v1.json" ] && [ -s "$t/a/apps/deployment_v1.json" ] && [ -s "$t/a/networking.k8s.io/ingress_v1.json" ] && [ -s "$t/a/postgresql.cnpg.io/cluster_v1.json" ]'
ok "both sources are pinned to a commit" '[ "$(wc -l <"$t/log")" -eq 4 ] && ! grep -vE "/(yannh/kubernetes-json-schema|datreeio/CRDs-catalog)/[0-9a-f]{40}/" "$t/log"'
run "$t/a" "$m" STUB=down
ok "with all of them cached nothing is downloaded, so a dead network passes" '[ $rc = 0 ] && [ ! -s "$t/log" ]'
run "$t/b" "$m" STUB=down
ok "a download that keeps failing fails the check" '[ $rc != 0 ] && grep -q "could not download" "$t/out"'
run "$t/c" "$m" STUB=html
ok "a body that is not a schema fails and is not kept" '[ $rc != 0 ] && [ -z "$(find "$t/c" -name "*.json")" ]'
run "$t/d" $'apiVersion: nosuch.example.com/v1\nkind: Thing\n'
ok "a kind no source has fails by name" '[ $rc != 0 ] && grep -q "no schema for nosuch.example.com/v1 thing" "$t/out"'
mkdir -p "$t/repo/x.example.com"; echo '{}' >"$t/repo/x.example.com/thing_v1.json"
run "$t/e" $'apiVersion: x.example.com/v1\nkind: Thing\n' REPO_SCHEMAS="$t/repo"
ok "a schema the repo carries is not downloaded" '[ $rc = 0 ] && [ ! -s "$t/log" ]'
run "$t/f" ''
ok "no manifests is a failure, not a pass" '[ $rc != 0 ]'
ok "curl is told to retry" 'grep -q -- "--retry 6" "$here/chart-schemas.sh" && grep -q -- "--retry-all-errors" "$here/chart-schemas.sh"'
wf="$here/../workflows/build.yml"
ok "kubeconform gets no URL and no default location" 'grep -q "kubeconform -strict" "$wf" && ! grep -E "schema-location +(default|.?https?:)" "$wf"'
exit $fail
