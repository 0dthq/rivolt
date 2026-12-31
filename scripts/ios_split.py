#!/usr/bin/env python3
"""Which UI test classes each UI job of .github/workflows/ios.yml runs, cut by measured minutes so the jobs end together.

  ios_split.py select SHARD     the xcodebuild -only-testing / -skip-testing arguments of that job
  ios_split.py show             every job's classes and seconds
  ios_split.py update LOG...    rewrite the times from the logs of a green run's UI jobs (gh api .../actions/jobs/<id>/logs)

The last shard takes every class no other shard names (-skip-testing of theirs), so a class added later, or one with no time yet,
still runs. Times: .github/ci/ios-times.tsv. Stdlib only.
"""
import os
import re
import sys

TIMES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".github", "ci", "ios-times.tsv")
# Shard -> seconds that job spends on other things than UI tests. "unit" is the job named build-test: it also builds and runs the unit
# tests. The last one is the catch-all.
SHARDS = {"unit": 480, "data": 0, "trips": 0, "rest": 0}
CATCH_ALL = "rest"
TARGET = "RivoltUITests"


def read_times(path=TIMES):
    out = {}
    with open(path) as f:
        for line in f:
            if line.strip() and not line.startswith("#"):
                name, seconds = line.split("\t")
                out[name] = float(seconds)
    return out


def split(times):
    """{shard: [class, ...]}: the longest class first, each into the shard with the least so far."""
    load = dict(SHARDS)
    out = {s: [] for s in SHARDS}
    for name, seconds in sorted(times.items(), key=lambda kv: (-kv[1], kv[0])):
        shard = min(load, key=lambda s: load[s])
        load[shard] += seconds
        out[shard].append(name)
    return out


def select(shard, times):
    parts = split(times)
    if shard not in parts:
        raise SystemExit(f"no shard {shard!r}; have {', '.join(parts)}")
    if shard == CATCH_ALL:
        return [f"-skip-testing:{TARGET}/{c}" for s in parts if s != CATCH_ALL for c in sorted(parts[s])]
    if not parts[shard]:
        raise SystemExit(f"shard {shard!r} has no class: without -only-testing it would run the whole suite")
    return [f"-only-testing:{TARGET}/{c}" for c in sorted(parts[shard])]


def from_logs(paths):
    """Seconds by class, every iteration of every test counted."""
    out = {}
    pattern = re.compile(r"Test Case '-\[%s\.(\w+) \w+\]' (?:passed|failed) \(([0-9.]+) seconds\)" % TARGET)
    for p in paths:
        with open(p, errors="replace") as f:
            for name, seconds in pattern.findall(f.read()):
                out[name] = out.get(name, 0.0) + float(seconds)
    return out


def main(argv):
    if len(argv) == 2 and argv[0] == "select":
        print(" ".join(select(argv[1], read_times())))
    elif argv == ["show"]:
        times = read_times()
        for shard, classes in split(times).items():
            print(f"{shard}: {sum(times[c] for c in classes):.0f} s of tests + {SHARDS[shard]} s: {', '.join(classes)}")
    elif len(argv) > 1 and argv[0] == "update":
        times = from_logs(argv[1:])
        if not times:
            raise SystemExit("no test times in those logs")
        with open(TIMES, "w") as f:
            f.write("# Seconds of UI tests by class, from the logs of one green run. Rewritten by: scripts/ios_split.py update LOG...\n")
            f.writelines(f"{c}\t{s:.0f}\n" for c, s in sorted(times.items()))
        print(f"{len(times)} classes, {sum(times.values()):.0f} s")
    else:
        raise SystemExit(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
