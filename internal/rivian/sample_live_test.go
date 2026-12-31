package rivian

import (
	"context"
	"testing"
)

// The sample truck is an R1S and reports what a real one does, so Live on the demo has the same rows: doors, frunk, liftgate, their locks,
// the windows, and the plain health words. A real R1S never reports a tailgate or a tonneau, so the sample does not either.
func TestSampleTruckReportsWhatAnR1SReports(t *testing.T) {
	c, tl := sampleShared()
	frames, err := c.Frames(context.Background(), tl.start, tl.start.AddDate(0, 0, 10))
	if err != nil || len(frames) == 0 {
		t.Fatalf("no frames: %v", err)
	}
	seen := map[string]bool{}
	for _, st := range frames {
		mode := "parked"
		if st.Gear == "D" {
			mode = "driving"
		} else if st.ChargerState == "charging_active" {
			mode = "charging"
		}
		seen[mode] = true
		if want := closureTailgate | closureTonneau; st.ClosuresUnreported != want {
			t.Fatalf("%s %s: unreported %v, want %v", st.At, mode, st.ClosuresUnreported.names(), want.names())
		}
		if !st.Locked || !st.DoorsClosed || !st.FrunkClosed || !st.LiftgateClosed || closuresComplete("R1S", st.ClosuresSeen) {
			t.Fatalf("%s %s: locked=%v doors=%v frunk=%v liftgate=%v seen=%b", st.At, mode, st.Locked, st.DoorsClosed, st.FrunkClosed, st.LiftgateClosed, st.ClosuresSeen)
		}
		for _, w := range []string{st.WindowFrontLeftClosed, st.WindowFrontRightClosed, st.WindowRearLeftClosed, st.WindowRearRightClosed} {
			if w != "closed" {
				t.Fatalf("%s %s: window %q", st.At, mode, w)
			}
		}
		if st.TwelveVoltBatteryHealth == "" || st.WiperFluidState == "" || st.AlarmSoundStatus == "" || st.CabinPreconditioningStatus == "" || st.RemoteChargingAvailable == "" {
			t.Fatalf("%s %s: a health or comfort word is missing", st.At, mode)
		}
		if guard := map[bool]string{true: "unlocked", false: "locked"}[mode == "driving"]; st.GearGuardLocked != guard {
			t.Fatalf("%s %s: gear guard %q, want %q", st.At, mode, st.GearGuardLocked, guard)
		}
		port := "closed"
		if isPluggedSample(st) {
			port = "open"
		}
		if st.ChargePortState != port {
			t.Fatalf("%s %s: charge port %q, plug %q", st.At, mode, st.ChargePortState, st.ChargerStatus)
		}
		if st.HeadingDeg <= 0 || st.HeadingDeg > 360 {
			t.Fatalf("%s %s: heading %v", st.At, mode, st.HeadingDeg)
		}
		if mode == "charging" && st.TimeToEndMins <= 0 {
			t.Fatalf("%s: charging with no time left", st.At)
		}
		if mode != "charging" && st.TimeToEndMins != 0 {
			t.Fatalf("%s %s: time to full %v", st.At, mode, st.TimeToEndMins)
		}
	}
	for _, m := range []string{"parked", "driving", "charging"} {
		if !seen[m] {
			t.Errorf("no %s frame in ten days", m)
		}
	}
}

func isPluggedSample(st State) bool { return st.ChargerStatus == "chrgr_sts_connected_charging" }
