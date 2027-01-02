package rivian

import (
	"math"
	"testing"
)

// lateGo is gearlessCorpus with every "go" held back until the truck is under way: the first one arrives at t=165 with its event time
// 60, and the later copies repeat that event time (the Jan 2027 shape). The gear stays at the old P throughout.
func lateGo(km int) (ev []corpusEvent, miles float64) {
	all, miles, _, _ := gearlessCorpus(km, 0)
	sent := false
	for _, e := range all {
		if e.Kind == "px" && e.RVM == rvmPowerState && e.T == 60 {
			continue
		}
		if !sent && e.T >= 165 {
			ev, sent = append(ev, evPx(165, rvmPowerState, pxPowerGo, 60)), true
		}
		ev = append(ev, e)
	}
	return ev, miles
}

// A "go" delivered 105 s late is applied, and the drive is recorded once with the odometer's distance.
func TestLateGoRecordsTheDrive(t *testing.T) {
	ev, miles := lateGo(17)
	rows, open, tr := closedDrives(t, gearlessRun("R2"), ev)
	if open != nil || len(rows) != 1 {
		t.Fatalf("drives = %d (%v), open %v; want exactly one closed", len(rows), tr.Drives, open != nil)
	}
	if math.Abs(rows[0].DistanceMi-miles) > 0.01 {
		t.Errorf("distance = %.3f mi, want %.3f (the odometer's rise)", rows[0].DistanceMi, miles)
	}
}

// What the age limit is there for still holds: a late frame older than the state we hold, a copy of one already seen, and a late frame
// with nothing to compare it with (after a restart) change nothing. A late change applies, except that a sleep gives way
// only to a late go.
func TestLatePowerFrames(t *testing.T) {
	start := corpusEvent{T: 0, Kind: "vs", MPH: ptrF(0), Odo: ptrF(0), CS: "sna", Status: "chrgr_sts_not_connected", SoC: 60}
	seeded := start
	seeded.Power = "sleep"
	for _, tc := range []struct {
		name string
		ev   []corpusEvent
		want string
	}{
		{"late go after ready", []corpusEvent{start, evPx(30, rvmPowerState, pxReady, 30), evPx(200, rvmPowerState, pxPowerGo, 60)}, "go"},
		{"late ready after go", []corpusEvent{start, evPx(30, rvmPowerState, pxPowerGo, 30), evPx(200, rvmPowerState, pxReady, 60)}, "ready"},
		{"late go after the sleep held", []corpusEvent{start, evPx(30, rvmPowerState, pxSleep, 30), evPx(200, rvmPowerState, pxPowerGo, 60)}, "go"},
		{"late ready after the sleep held", []corpusEvent{start, evPx(30, rvmPowerState, pxSleep, 30), evPx(200, rvmPowerState, pxReady, 60)}, "sleep"},
		{"late go older than the sleep held", []corpusEvent{start, evPx(90, rvmPowerState, pxSleep, 90), evPx(200, rvmPowerState, pxPowerGo, 60)}, "sleep"},
		{"copies of an old ready while asleep", []corpusEvent{start, evPx(30, rvmPowerState, pxReady, 30), evPx(90, rvmPowerState, pxSleep, 90),
			evPx(300, rvmPowerState, pxReady, 30), evPx(480, rvmPowerState, pxReady, 30)}, "sleep"},
		{"late ready with no Parallax state held", []corpusEvent{seeded, evPx(300, rvmPowerState, pxReady, 30)}, "sleep"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := gearlessRun("R2")
			r.run(t, tc.ev)
			if got := r.cached().PowerState; got != tc.want {
				t.Errorf("power state = %q, want %q", got, tc.want)
			}
		})
	}
}
