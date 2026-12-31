package rivian

import "testing"

// Every door, the frunk, the back closures and every lock an R1S has, all closed and locked.
const allShutR1S = `"doorFrontLeftClosed":{"value":"closed"},"doorFrontRightClosed":{"value":"closed"},"doorRearLeftClosed":{"value":"closed"},"doorRearRightClosed":{"value":"closed"},` +
	`"doorFrontLeftLocked":{"value":"locked"},"doorFrontRightLocked":{"value":"locked"},"doorRearLeftLocked":{"value":"locked"},"doorRearRightLocked":{"value":"locked"},` +
	`"closureFrunkClosed":{"value":"closed"},"closureFrunkLocked":{"value":"locked"},"closureLiftgateClosed":{"value":"closed"},"closureLiftgateLocked":{"value":"locked"},` +
	`"closureTailgateClosed":{"value":"closed"},"closureTailgateLocked":{"value":"locked"}`

// One door's frame does not speak for the other three: the open rear door stays open.
func TestOneDoorDoesNotSpeakForTheOthers(t *testing.T) {
	prev := wsState(t, `"doorRearRightClosed":{"value":"open"},"doorRearRightLocked":{"value":"unlocked"}`)
	got := mergeState(prev, wsState(t, `"doorFrontLeftClosed":{"value":"closed"},"doorFrontLeftLocked":{"value":"locked"}`))
	if got.DoorsClosed || got.Locked {
		t.Errorf("rear right door open and unlocked, yet doors_closed=%v locked=%v", got.DoorsClosed, got.Locked)
	}
	got = mergeState(got, wsState(t, `"doorRearRightClosed":{"value":"closed"},"doorRearRightLocked":{"value":"locked"}`))
	if !got.DoorsClosed || !got.Locked {
		t.Errorf("that door closed and locked, yet doors_closed=%v locked=%v", got.DoorsClosed, got.Locked)
	}
}

// "All closed and locked" may be said only when every door, closure and lock the model has was reported.
func TestClosuresCompleteOnlyWhenEveryOneWasReported(t *testing.T) {
	m := &StateMonitor{cache: map[string]*State{}, vehicleInfo: map[string]*Vehicle{"v": {Model: "R1S"}, "u": {}}}
	put := func(id string, st *State) bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		m.putCacheLocked(id, mergeState(m.cache[id], st))
		return m.cache[id].ClosuresComplete
	}
	if put("v", wsState(t, `"doorFrontLeftClosed":{"value":"closed"},"doorFrontLeftLocked":{"value":"locked"}`)) {
		t.Error("complete after one door")
	}
	if !put("v", wsState(t, allShutR1S)) {
		t.Error("not complete with everything an R1S has reported")
	}
	if !put("v", wsState(t, `"batteryLevel":{"value":50}`)) {
		t.Error("a silent frame took completeness away")
	}
	if put("u", wsState(t, allShutR1S)) {
		t.Error("complete for a model we do not know")
	}
}

// The Parallax closures and locks topics feed the same per-door record.
func TestParallaxClosureMembers(t *testing.T) {
	st := wsState(t, `"doorRearRightClosed":{"value":"open"}`)
	next := *st
	next.setClosure(doorFL, false)
	next.deriveClosures()
	if next.DoorsClosed {
		t.Error("one closed door from Parallax hid the open one")
	}
}

// A speed of 0 the truck sent stops the shown speed; a frame without a speed leaves it.
func TestSentZeroSpeedApplies(t *testing.T) {
	moving := wsState(t, `"gnssSpeed":{"value":20}`)
	if got := mergeState(moving, wsState(t, `"batteryLevel":{"value":50}`)); got.SpeedKph != 72 {
		t.Errorf("a frame without a speed changed it: %v", got.SpeedKph)
	}
	if got := mergeState(moving, wsState(t, `"gnssSpeed":{"value":0}`)); got.SpeedKph != 0 {
		t.Errorf("a sent 0 was dropped: %v km/h", got.SpeedKph)
	}
}
