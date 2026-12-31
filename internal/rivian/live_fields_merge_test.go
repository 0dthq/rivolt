package rivian

import "testing"

// Readings only the truck's push carries stay held: through the merge of a push into the cache, and of the cache into a later REST poll.
func TestPushOnlyReadingsSurviveMerges(t *testing.T) {
	rest := &State{BatteryLevelPct: 60}
	push := wsState(t, `"activeDriverName":{"value":"Driver"},"gearGuardLocked":{"value":"locked"},"petModeStatus":{"value":"off"},"petModeTemperatureStatus":{"value":"nominal"},"cabinHoldStatus":{"value":"off"},"windowFrontLeftClosed":{"value":"closed"},"windowFrontRightClosed":{"value":"open"},"windowRearLeftClosed":{"value":"closed"},"windowRearRightClosed":{"value":"closed"}`)
	held := mergeState(rest, push)
	// The two directions the monitor merges in: a push over the cache, and the cache folded over a fresh REST poll.
	for name, got := range map[string]*State{"after the push": held, "after a REST poll": mergeState(&State{BatteryLevelPct: 61}, held)} {
		for field, v := range map[string]string{
			"driver": got.ActiveDriverName, "gear guard": got.GearGuardLocked, "pet mode": got.PetModeStatus, "pet temperature": got.PetModeTemperatureStatus,
			"cabin hold": got.CabinHoldStatus, "window FL": got.WindowFrontLeftClosed, "window FR": got.WindowFrontRightClosed,
			"window RL": got.WindowRearLeftClosed, "window RR": got.WindowRearRightClosed,
		} {
			if v == "" {
				t.Errorf("%s: %s is lost", name, field)
			}
		}
	}
}
