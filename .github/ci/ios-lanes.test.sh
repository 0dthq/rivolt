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

# One head gets one full run. A PR opened with the label starts two runs a second apart (opened, then labeled): only the labeled one may ask
# for Macs. Each case lists the runs GitHub starts and how many of them run each macOS job (and wait behind uploads for one).
yq -o=json '.' .github/workflows/ios.yml | python3 -I -c '
import json, re, sys
jobs = json.load(sys.stdin)["jobs"]
def on(expr, name, action, labels, label, skip=""):
    expr = re.sub(r"contains\(github\.event\.pull_request\.labels\.\*\.name, \x27([^\x27]+)\x27\)", lambda m: str(m[1] in labels), expr)
    for var, val in (("github.event.label.name", label), ("github.event.action", action), ("github.event_name", name)):
        expr = expr.replace(var, repr(val))
    expr = expr.replace("needs.gate.outputs.skip", repr(skip)).replace("!inputs.suite_only", "True")
    return eval(expr.replace("&&", " and ").replace("||", " or "), {"__builtins__": {}})
pr = lambda action, labels, label="": ("pull_request", action, labels, label)
def cases(want):
    return [("opened with the label", [pr("opened", [want]), pr("labeled", [want], want)], 1),
            ("opened without it", [pr("opened", [])], 0),
            ("label added later", [pr("labeled", [want], want)], 1),
            ("another label after it", [pr("labeled", [want, "flow:x"], "flow:x")], 0),
            ("push with the label on", [pr("synchronize", [want])], 1),
            ("reopened with the label on", [pr("reopened", [want])], 1)]
wait = next(s for s in jobs["uploads-first"]["steps"] if "uploads-first.sh" in s.get("run", ""))
asks = {k: (j["if"], "ios-screens" if k in ("screenshots", "appstore") else "full-ci") for k, j in jobs.items() if not str(j["runs-on"]).startswith("ubuntu")}
asks["gate"] = (jobs["gate"]["if"], "full-ci")
asks.update({f"uploads-first wait ({l})": (wait["if"], l) for l in ("full-ci", "ios-screens")})
bad = [f"{key}, {case}: {got} runs, want {n}" for key, (expr, label) in asks.items() for case, events, n in cases(label)
       if (got := sum(on(expr, *e) for e in events)) != n]
bad += [f"{key}: a push to main or a manual run does not run it" for key, (expr, label) in asks.items() if label == "full-ci" and "wait" not in key
        and not all(on(expr, name, "", [], "") for name in ("push", "workflow_dispatch"))]
# A push to main that the merged PR already tests (gate) asks for no Mac.
bad += [f"{key}: runs on main although gate said the PR run covers it" for key, (expr, label) in asks.items()
        if key != "gate" and "wait" not in key and label == "full-ci" and on(expr, "push", "", [], "", skip="true")]
report = next(s for s in jobs["ios-report"]["steps"] if "RESULT" in s.get("env", {}))
# A run a newer main commit cancelled reports a job that had already failed, never a green.
def reports(cancelled, failed):
    expr = jobs["ios-report"]["if"].replace("!cancelled()", str(not cancelled)).replace("always()", "True").replace("contains(needs.*.result, \x27failure\x27)", str(failed))
    expr = expr.replace("needs.gate.outputs.skip", "\x27\x27").replace("github.event_name", "\x27push\x27").replace("github.ref", "\x27refs/heads/main\x27").replace("inputs.suite_only", "False")
    return eval(expr.replace("&&", " and ").replace("||", " or "), {"__builtins__": {}})
for cancelled, failed, want in ((False, False, True), (False, True, True), (True, True, True), (True, False, False)):
    if bool(reports(cancelled, failed)) != want: bad.append(f"ios-report: cancelled={cancelled} failed={failed} should report: {want}")
if "needs.gate.result != \x27success\x27" not in report["env"]["RESULT"]:
    bad.append("ios-report: a gate that failed or was cancelled reads as a green suite")
sys.exit("\n".join(bad) if bad else 0)
'
echo "ok"
