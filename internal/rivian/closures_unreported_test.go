package rivian

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"strings"
	"testing"
	"time"
)

func wsState(t *testing.T, fields string) *State {
	t.Helper()
	var d vehicleStateData
	if err := json.Unmarshal([]byte(`{"vehicleState":{`+fields+`}}`), &d); err != nil {
		t.Fatal(err)
	}
	return stateFromVehicleStateData("v", d)
}

// A door or lock the truck never reported is neither locked nor open: the state names it as not reported.
func TestUnreportedClosuresClaimNothing(t *testing.T) {
	st := wsState(t, `"batteryLevel":{"value":50},"gearStatus":{"value":"park"}`)
	body, err := json.Marshal(st)
	if err != nil {
		t.Fatal(err)
	}
	var got struct {
		Locked     bool     `json:"locked"`
		Unreported []string `json:"closures_unreported"`
	}
	if err := json.Unmarshal(body, &got); err != nil {
		t.Fatal(err)
	}
	if got.Locked {
		t.Error("a truck that reported no lock reads as locked")
	}
	if want := "[locked doors frunk liftgate tailgate tonneau]"; fmtList(got.Unreported) != want {
		t.Errorf("closures_unreported = %s, want %s", fmtList(got.Unreported), want)
	}
}

// A frame that says nothing about a door keeps what the truck said before.
func TestSilentFrameKeepsReportedClosures(t *testing.T) {
	prev := wsState(t, `"gearStatus":{"value":"park"},"closureFrunkClosed":{"value":"open"},"doorFrontLeftLocked":{"value":"unlocked"}`)
	next := wsState(t, `"gearStatus":{"value":"park"},"closureLiftgateClosed":{"value":"closed"}`)
	got := mergeState(prev, next)
	if got.FrunkClosed {
		t.Error("the open frunk read as closed after a frame that did not mention it")
	}
	if got.ClosuresUnreported.has(closureLocked) || got.ClosuresUnreported.has(closureFrunk) || got.ClosuresUnreported.has(closureLiftgate) {
		t.Errorf("reported closures marked unreported: %v", got.ClosuresUnreported.names())
	}
	if !got.ClosuresUnreported.has(closureTonneau) {
		t.Error("tonneau was never reported")
	}
}

// A recorded sample holds no closures: a replayed truck shows none, never an open truck.
func TestReplayedStateReportsNoClosures(t *testing.T) {
	s := replayFrame{ShiftState: "P"}.toState()
	if s.ClosuresUnreported != allClosures || s.Locked || !s.FrunkClosed || !s.DoorsClosed {
		t.Errorf("replayed state claims closures: unreported=%v locked=%v frunk_closed=%v", s.ClosuresUnreported.names(), s.Locked, s.FrunkClosed)
	}
}

func fmtList(s []string) string {
	out := "["
	for i, v := range s {
		if i > 0 {
			out += " "
		}
		out += v
	}
	return out + "]"
}

// One line per truck and pod start says which closures its model never reports: model and field names only, after the other feeds had time
// to fill them in.
func TestUnreportedClosuresAreLoggedOncePerTruck(t *testing.T) {
	var buf bytes.Buffer
	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	m := &StateMonitor{
		cache:                 map[string]*State{},
		vehicleInfo:           map[string]*Vehicle{"secret-truck": {Model: "R2"}},
		logger:                slog.New(slog.NewTextHandler(&buf, nil)),
		now:                   func() time.Time { return now },
		parallaxDriveDynamics: true,
	}
	put := func(unreported ClosureSet) {
		m.mu.Lock()
		m.putCacheLocked("secret-truck", &State{ClosuresUnreported: unreported})
		m.mu.Unlock()
	}
	put(allClosures)
	if buf.Len() != 0 {
		t.Fatalf("logged before the other feeds had a chance: %s", buf.String())
	}
	now = now.Add(11 * time.Minute)
	put(closureTailgate | closureTonneau)
	now = now.Add(time.Hour)
	put(closureTailgate | closureTonneau)
	got := buf.String()
	if strings.Count(got, "closures never reported") != 1 || !strings.Contains(got, "model=R2") || !strings.Contains(got, `fields=tailgate,tonneau`) {
		t.Errorf("want one line with the model and the two fields, got:\n%s", got)
	}
	if strings.Contains(got, "secret-truck") {
		t.Errorf("the line names the truck:\n%s", got)
	}
}
