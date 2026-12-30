#!/usr/bin/env bash
# ios.yml runs at most five Macs, repo-wide: every macOS job waits in one of five concurrency groups ("lanes") that keep every waiting job
# (`queue: max`). A lane named per run, or without the queue, would let GitHub cancel a waiting job or run more than five.
set -euo pipefail
cd "$(dirname "$0")/../.."
yq -o=json '.' .github/workflows/ios.yml | python3 -I -c '
import collections, json, re, sys
jobs = json.load(sys.stdin)["jobs"]
lanes, bad = collections.defaultdict(list), []
for key, job in jobs.items():
    if str(job["runs-on"]).startswith("ubuntu") or key in ("screenshots", "appstore"):   # picture jobs: manual runs and ios-screens only
        continue
    conc = job.get("concurrency") or {}
    if not conc.get("group"):
        bad.append(f"{key}: a macOS job with no lane"); continue
    if conc.get("queue") != "max" or conc.get("cancel-in-progress"):
        bad.append(f"{key}: the lane must keep every waiting job (queue: max, no cancel)")
    for entry in ((job.get("strategy") or {}).get("matrix") or {}).get("include") or [{}]:
        g = re.sub(r"\$\{\{ matrix\.(\w+) \}\}", lambda m: entry.get(m[1], "?"), conc["group"])
        lanes[g].append(entry.get("shard", key))
for g, members in sorted(lanes.items()):
    print(g.rsplit("-", 1)[-1], members)
    if "?" in g: bad.append(f"{g}: a matrix entry without a lane")
    if "run_id" in g: bad.append(f"{g}: a lane is shared by all runs, not named per run")
if len(lanes) != 5: bad.append(f"{len(lanes)} lanes, want 5")
sys.exit("\n".join(bad) if bad else 0)
'
echo "ok"
