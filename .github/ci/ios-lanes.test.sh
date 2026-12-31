#!/usr/bin/env bash
# ios.yml runs at most five Macs, repo-wide: every macOS job waits in one of five concurrency groups ("lanes") that keep every waiting job
# (`queue: max`). A lane named per run, or without the queue, would let GitHub cancel a waiting job or run more than five.
# And a run is exactly five macOS jobs, one per lane, so no job of a run waits for another of the same run.
set -euo pipefail
cd "$(dirname "$0")/../.."
yq -o=json '.' .github/workflows/ios.yml | python3 -I -c '
import collections, json, re, sys
jobs = json.load(sys.stdin)["jobs"]
lanes, bad = collections.defaultdict(list), []
if "uploads-first" not in (jobs["gate"].get("needs") or []):
    bad.append("gate must need uploads-first: main is read after the wait")
for key, job in jobs.items():
    if str(job["runs-on"]).startswith("ubuntu"):
        continue
    if key in ("screenshots", "appstore"):   # picture jobs: manual runs and ios-screens only, no lane
        if "uploads-first" not in (job.get("needs") or []):
            bad.append(f"{key}: needs uploads-first")
        continue
    if not {"uploads-first", "gate"} <= set(job.get("needs") or []):
        bad.append(f"{key}: a macOS job that does not wait for TestFlight uploads and the main the PR merges (needs uploads-first, gate)")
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
    if len(members) != 1: bad.append(f"{g}: {members} wait for each other in one run; a job does more as steps, not as a second job")
if len(lanes) != 5: bad.append(f"{len(lanes)} lanes, want 5")
sys.exit("\n".join(bad) if bad else 0)
'
echo "ok"
