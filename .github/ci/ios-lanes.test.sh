#!/usr/bin/env bash
# ios.yml keeps a run at three Macs with job-level concurrency groups ("lanes"). Two jobs per lane at most: GitHub keeps one running and one
# waiting per group, and a third would cancel the waiting one.
set -euo pipefail
cd "$(dirname "$0")/../.."
yq -o=json '.' .github/workflows/ios.yml | python3 -I -c '
import collections, json, re, sys
jobs = json.load(sys.stdin)["jobs"]
lanes, bad = collections.defaultdict(list), []
for key, job in jobs.items():
    if str(job["runs-on"]).startswith("ubuntu"):
        continue
    if key in ("screenshots", "appstore"):   # picture jobs: manual runs and ios-screens only, no lane
        if "uploads-first" not in (job.get("needs") or []):
            bad.append(f"{key}: needs uploads-first")
        continue
    if key == "ui-tests-small":   # main only; waits for the UI matrix, so it is never a fourth Mac
        if job.get("needs") != ["ui-tests"]:
            bad.append("ui-tests-small must need ui-tests")
        continue
    if "uploads-first" not in (job.get("needs") or []):
        bad.append(f"{key}: a macOS job that does not wait for TestFlight uploads (needs uploads-first)")
    group = (job.get("concurrency") or {}).get("group")
    if not group:
        bad.append(f"{key}: a macOS job with no lane"); continue
    for entry in ((job.get("strategy") or {}).get("matrix") or {}).get("include") or [{}]:
        g = re.sub(r"\$\{\{ matrix\.(\w+) \}\}", lambda m: entry.get(m[1], "?"), group)
        lanes[g].append(entry.get("shard", key))
for g, members in lanes.items():
    print(g.rsplit("-", 1)[-1], members)
    if len(members) > 2: bad.append(f"{g}: {len(members)} jobs, GitHub would cancel one")
    if "?" in g: bad.append(f"{g}: a matrix entry without a lane")
if len(lanes) != 3: bad.append(f"{len(lanes)} lanes, want 3")
sys.exit("\n".join(bad) if bad else 0)
'
echo "ok"
