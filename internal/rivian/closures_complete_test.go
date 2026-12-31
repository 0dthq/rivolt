package rivian

import (
	"context"
	"encoding/base64"
	"log/slog"
	"testing"
)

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

// A sent 0 is about its own frame: a later Parallax fix sets the real speed, and the next REST poll folding under the cache keeps it.
func TestSentZeroDoesNotStick(t *testing.T) {
	m := &StateMonitor{cache: map[string]*State{}}
	m.mu.Lock()
	m.putCacheLocked("v", wsState(t, `"gnssSpeed":{"value":0}`))
	moving := *m.cache["v"]
	m.mu.Unlock()
	moving.SpeedKph = 72 // what applyDynamicsGNSS does to a copy of the cache
	if got := mergeState(wsState(t, `"batteryLevel":{"value":50}`), &moving); got.SpeedKph != 72 || moving.speedZero {
		t.Errorf("an old 0 came back: %v km/h, cached flag %v", got.SpeedKph, moving.speedZero)
	}
}

// Only a number is a speed.
func TestSpeedWithoutANumberIsNoSpeed(t *testing.T) {
	moving := wsState(t, `"gnssSpeed":{"value":20}`)
	for _, f := range []string{`"gnssSpeed":{"value":null}`, `"gnssSpeed":{}`, `"gnssSpeed":null`} {
		if got := mergeState(moving, wsState(t, f)); got.SpeedKph != 72 {
			t.Errorf("%s read as a speed: %v km/h", f, got.SpeedKph)
		}
	}
}

// Stopped at a light with charger fields stuck after an unplug is still driving: no charge opens and the drive stays.
func TestSentZeroDoesNotSplitADrive(t *testing.T) {
	m := &StateMonitor{}
	s := &liveSessions{}
	stuck := `"gearStatus":{"value":"drive"},"chargerState":{"value":"charging_active"},"chargerStatus":{"value":"chrgr_sts_connected_charging"}`
	moving := wsState(t, stuck+`,"gnssSpeed":{"value":15}`)
	stopped := mergeState(moving, wsState(t, `"gnssSpeed":{"value":0}`))
	if stopped.SpeedKph != 0 {
		t.Fatalf("shown speed %v, want 0", stopped.SpeedKph)
	}
	if view := s.lifecycleView(stopped, m); view.Gear != "D" || view.ChargerState != "" {
		t.Errorf("a stop read as charging: gear %q, charger %q", view.Gear, view.ChargerState)
	}
}

// The closures and locks topics go into the same per-door record.
func TestParallaxClosureAndLockFrames(t *testing.T) {
	m := NewStateMonitor(nil, slog.New(slog.DiscardHandler))
	m.parallaxDriveDynamics = true
	m.cache["v"] = wsState(t, `"doorRearRightClosed":{"value":"open"},"doorRearRightLocked":{"value":"unlocked"}`)
	send := func(rvm string, inst, status int) *State {
		entry := pbMsg(1, append(pbVarint(1, uint64(inst)), pbVarint(2, uint64(status))...))
		m.onDriveDynamicsFrame(context.Background(), "v", DriveDynamicsFrame{RVM: rvm, Payload: base64.StdEncoding.EncodeToString(entry)})
		return m.cache["v"]
	}
	if st := send(rvmClosures, 1, closureStatusClose); st.DoorsClosed {
		t.Error("one closed door hid the open one")
	}
	if st := send(rvmLocks, 1, lockStatusLocked); st.Locked {
		t.Error("one locked door hid the unlocked one")
	}
	send(rvmClosures, 4, closureStatusClose)
	if st := send(rvmLocks, 4, lockStatusLocked); !st.DoorsClosed || !st.Locked {
		t.Errorf("both doors closed and locked, yet doors_closed=%v locked=%v", st.DoorsClosed, st.Locked)
	}
}

// An R1T's gear tunnel doors are never reported as closed, so it never qualifies.
func TestR1TNeverComplete(t *testing.T) {
	if closuresComplete("R1T", ^uint32(0)) {
		t.Error("complete for a model with doors no feed reports")
	}
}

// A REST poll while stopped at a light (REST says 0 too) keeps the held speed: the next frame still belongs to the drive and opens no charge.
func TestRESTPollAtAStopKeepsTheDrive(t *testing.T) {
	m := NewStateMonitor(nil, slog.New(slog.DiscardHandler))
	ctx := context.Background()
	stuck := `"gearStatus":{"value":"drive"},"chargerState":{"value":"charging_active"},"chargerStatus":{"value":"chrgr_sts_connected_charging"}`
	m.restFn = func(context.Context, string) (*State, error) {
		return wsState(t, stuck+`,"gnssSpeed":{"value":0}`), nil
	}
	push := func(fields string) {
		st := wsState(t, fields)
		m.applyVehicleStatePush(ctx, "v", st)
	}
	push(stuck + `,"gnssSpeed":{"value":15}`)
	push(`"gnssSpeed":{"value":0}`)
	m.refreshOnce(ctx, "v")
	push(`"batteryLevel":{"value":50}`)
	s := m.sessions["v"]
	if s == nil || s.drive == nil || s.charge != nil {
		t.Fatalf("want the drive open and no charge, got %+v", s)
	}
}

// "Doors closed" is said only once all four have said so; one open door is enough to say they are not.
func TestDoorsNeedAllFourToReadClosed(t *testing.T) {
	door := func(pos, word string) *State {
		return wsState(t, `"door`+pos+`Closed":{"value":"`+word+`"}`)
	}
	got := mergeState(nil, door("FrontLeft", "closed"))
	if !got.ClosuresUnreported.has(closureDoors) {
		t.Error("one closed door read as all doors reported")
	}
	for _, pos := range []string{"FrontRight", "RearLeft"} {
		got = mergeState(got, door(pos, "closed"))
	}
	if !got.ClosuresUnreported.has(closureDoors) {
		t.Error("three closed doors read as all doors reported")
	}
	got = mergeState(got, door("RearRight", "closed"))
	if got.ClosuresUnreported.has(closureDoors) || !got.DoorsClosed {
		t.Errorf("four closed doors: unreported=%v doors_closed=%v", got.ClosuresUnreported.has(closureDoors), got.DoorsClosed)
	}

	// One open door is known at once, and closing it leaves the other three unheard again.
	got = mergeState(nil, door("RearRight", "open"))
	if got.ClosuresUnreported.has(closureDoors) || got.DoorsClosed {
		t.Errorf("one open door: unreported=%v doors_closed=%v", got.ClosuresUnreported.has(closureDoors), got.DoorsClosed)
	}
	got = mergeState(got, door("RearRight", "closed"))
	if !got.ClosuresUnreported.has(closureDoors) {
		t.Error("closing the only door heard from read as all doors closed")
	}
}
