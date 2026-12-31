#!/usr/bin/env python3
"""ios_quiet.py MARK command...: runs the command (an xcodebuild test run) and passes its output on. When no line about a test has come for too long,
it writes MARK, stops the command and exits 98: run 52896107477 stood 37 minutes in one test, and xcodebuild's own time allowance never ended it.

Limits in seconds: IOS_QUIET_START_S until the first test starts (install and runner launch), IOS_QUIET_S after that (the 240 s test allowance and a
margin for its spindump and restart), IOS_QUIET_END_S once the whole run's suite has ended (the result bundle is written)."""
import os
import re
import select
import signal
import subprocess
import sys
import time

# The lines scripts/ios-ci.sh keeps: anything else (the app's own log) can go on while the test run stands still.
LINE = re.compile(rb"^(Test [Ss]uite|Test [Cc]ase|Testing |Restarting after|Failing tests|Writing result bundle|\*\* TEST|\t)|error:|exceeded execution time")
STARTED = re.compile(rb"^Test [Cc]ase .* started")
ENDED = re.compile(rb"^Test Suite '(All tests|Selected tests)' (passed|failed)|^\*\* TEST")


def main(mark, command):
    start = float(os.environ.get("IOS_QUIET_START_S", 600))
    run = float(os.environ.get("IOS_QUIET_S", 360))
    end = float(os.environ.get("IOS_QUIET_END_S", 600))
    proc = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)

    def stop(sig):
        try:
            os.killpg(proc.pid, sig)
        except OSError:
            pass

    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda s, _: (stop(signal.SIGKILL), sys.exit(128 + s)))
    out, fd = sys.stdout.buffer, proc.stdout.fileno()
    limit, last, rest = start, time.monotonic(), b""
    while True:
        if select.select([fd], [], [], 1)[0]:
            data = os.read(fd, 65536)
            if not data:
                break
            out.write(data)
            out.flush()
            lines = (rest + data).split(b"\n")
            rest = lines.pop()
            for line in lines:
                if ENDED.search(line):
                    limit, last = end, time.monotonic()
                elif STARTED.search(line):
                    limit, last = run, time.monotonic()
                elif LINE.search(line):
                    last = time.monotonic()
        if time.monotonic() - last > limit:
            open(mark, "w").close()
            out.write(b"\nTesting stalled: no test line for %d s; ending xcodebuild\n" % limit)
            out.flush()
            stop(signal.SIGINT)   # a chance to finish the result bundle
            try:
                proc.wait(float(os.environ.get("IOS_QUIET_KILL_S", 30)))
            except subprocess.TimeoutExpired:
                pass
            stop(signal.SIGKILL)
            proc.wait()
            return 98
    return proc.wait()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1], sys.argv[2:]))
