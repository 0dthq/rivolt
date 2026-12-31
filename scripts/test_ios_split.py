import os, subprocess, sys, unittest
sys.path.insert(0, os.path.dirname(__file__))
import ios_split as s

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def classes():
    """Every UI test class in the tree."""
    import glob, pathlib, re
    out = set()
    for p in glob.glob(os.path.join(ROOT, "ios", "RivoltUITests", "*.swift")):
        out.update(re.findall(r"^(?:@MainActor\s+)?(?:final\s+)?class (\w+UITests)\s*:\s*XCTestCase", pathlib.Path(p).read_text(), re.M))
    return out


def runs(args, name):
    """Does xcodebuild with these arguments run class NAME?"""
    only = [a.split("/")[1] for a in args if a.startswith("-only-testing:")]
    skip = [a.split("/")[1] for a in args if a.startswith("-skip-testing:")]
    return name not in skip and (not only or name in only)


class Split(unittest.TestCase):
    def test_every_class_runs_in_exactly_one_job(self):
        times = s.read_times()
        args = {shard: s.select(shard, times) for shard in s.SHARDS}
        found = classes()
        self.assertGreater(len(found), 30)
        for name in found | {"ABrandNewUITests"}:
            self.assertEqual(sum(runs(a, name) for a in args.values()), 1, name)
        # a class added later lands in the catch-all job
        self.assertTrue(runs(args[s.CATCH_ALL], "ABrandNewUITests"))

    def test_the_jobs_end_together(self):
        times = s.read_times()
        loads = [s.SHARDS[k] + sum(times[c] for c in v) for k, v in s.split(times).items()]
        self.assertLess(max(loads) - min(loads), max(times.values()), loads)

    def test_the_shards_are_the_workflows(self):
        import json, shutil
        if not shutil.which("yq"):
            self.skipTest("no yq")
        w = json.loads(subprocess.check_output(["yq", "-o=json", ".", os.path.join(ROOT, ".github/workflows/ios.yml")]))
        used = [w["jobs"]["build-test"]["env"]["SHARD"]] + [e["shard"] for e in w["jobs"]["ui-tests"]["strategy"]["matrix"]["include"]]
        self.assertEqual(sorted(used), sorted(s.SHARDS))

    def test_no_empty_job_runs_everything(self):
        with self.assertRaises(SystemExit):
            s.select("unit", {"OneUITests": 5.0})


if __name__ == "__main__":
    unittest.main()
