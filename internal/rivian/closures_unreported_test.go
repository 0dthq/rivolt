package rivian

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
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

// A frame that carries only a door applies it, with or without a gear or power state beside it: an open frunk must not stay open (and send a
// left-open push) because the frame that closed it said nothing else.
func TestBareClosureFrameApplies(t *testing.T) {
	open := wsState(t, `"gearStatus":{"value":"park"},"closureFrunkClosed":{"value":"open"}`)
	if got := mergeState(open, wsState(t, `"closureFrunkClosed":{"value":"closed"}`)); !got.FrunkClosed {
		t.Error("the frunk stayed open after the frame that closed it")
	}
	quiet := wsState(t, `"batteryLevel":{"value":50}`)
	if got := mergeState(quiet, wsState(t, `"closureFrunkClosed":{"value":"open"}`)); got.FrunkClosed || got.ClosuresUnreported.has(closureFrunk) {
		t.Errorf("a reported open frunk was dropped: closed=%v unreported=%v", got.FrunkClosed, got.ClosuresUnreported.names())
	}
}

// The registry's monitors log with the account id; this one line goes out without it.
func TestUnreportedClosuresLineCarriesNoAccount(t *testing.T) {
	var buf bytes.Buffer
	uid := uuid.New()
	accounts := NewLiveAccountRegistry(func(uuid.UUID) *LiveClient { return NewLive() })
	reg := NewMonitorRegistry(nil, accounts, nil, nil, nil, nil, slog.New(slog.NewTextHandler(&buf, nil)))
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	reg.SetParent(ctx)
	c := accounts.For(uid).(*LiveClient)
	c.mu.Lock()
	c.userSessionToken = "u"
	c.mu.Unlock()
	m := reg.Start(ctx, uid)
	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	m.mu.Lock()
	m.now = func() time.Time { return now }
	m.parallaxDriveDynamics = true
	m.vehicleInfo["v"] = &Vehicle{Model: "R2"}
	m.putCacheLocked("v", &State{ClosuresUnreported: allClosures})
	now = now.Add(11 * time.Minute)
	m.putCacheLocked("v", &State{ClosuresUnreported: allClosures})
	m.mu.Unlock()
	for _, msg := range []string{"closures never reported", "live fields never reported"} {
		var line string
		for _, l := range strings.Split(buf.String(), "\n") {
			if strings.Contains(l, msg) {
				line = l
			}
		}
		if line == "" || strings.Contains(line, uid.String()) || strings.Contains(line, "user_id") {
			t.Errorf("want the line %q without an account, got %q", msg, line)
		}
	}
}

// A truck let go and taken back within the wait gets the whole wait again.
func TestForgottenTruckWaitsAgain(t *testing.T) {
	var buf bytes.Buffer
	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	m := NewStateMonitor(nil, slog.New(slog.NewTextHandler(&buf, nil)))
	m.now = func() time.Time { return now }
	m.parallaxDriveDynamics = true
	m.vehicleInfo["v"] = &Vehicle{Model: "R1T"}
	m.Prime("v", &State{ClosuresUnreported: allClosures})
	now = now.Add(time.Minute)
	m.forgetVehicle("v")
	now = now.Add(3 * time.Hour)
	m.Prime("v", &State{ClosuresUnreported: allClosures})
	if strings.Contains(buf.String(), "closures never reported") {
		t.Error("logged on the first state after the truck was taken back")
	}
}
