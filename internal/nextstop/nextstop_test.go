package nextstop

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/rivian"
)

const onePlan = `{"Routes":[{"Waypoints":[
 {"WaypointType":"ORIGIN","Latitude":40,"Longitude":-100,"DepartureSoC":90},
 {"WaypointType":"DC_CHARGE_STATION","Latitude":41,"Longitude":-100,"ArrivalSoC":15,"DepartureSoC":61.6},
 {"WaypointType":"WAYPOINT","Latitude":41.5,"Longitude":-100,"ArrivalSoC":40,"DepartureSoC":40},
 {"WaypointType":"DC_CHARGE_STATION","Name":"Second charger","Latitude":42,"Longitude":-100,"ArrivalSoC":12,"DepartureSoC":70},
 {"WaypointType":"DESTINATION","Latitude":43,"Longitude":-100,"ArrivalSoC":20}]}]}`

func TestTrip(t *testing.T) {
	at := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	stops, ends := Trip([]byte(onePlan), at)
	if len(stops) != 2 || stops[0].Target != 61.6 || stops[0].Next != "Second charger" || stops[1].Next != "" || !ends.Equal(at.Add(48*time.Hour)) {
		t.Fatalf("one day: %+v %v", stops, ends)
	}
	multi := `{"kind":"multiday","days":[{"depart_at":"2026-06-11T12:00:00Z","arrive_at":"2026-06-11T20:00:00Z","plan":` + onePlan + `},
		{"depart_at":"2026-06-12T12:00:00Z","arrive_at":"2026-06-12T20:00:00Z","plan":` + onePlan + `}]}`
	stops, ends = Trip([]byte(multi), at)
	if len(stops) != 4 || !ends.Equal(time.Date(2026, 6, 13, 8, 0, 0, 0, time.UTC)) {
		t.Fatalf("multi-day: %d %v", len(stops), ends)
	}
	if s, _ := Trip([]byte(`nope`), at); s != nil {
		t.Fatal("a plan it can't read has no stops")
	}
}

type fake struct {
	w       Watch
	state   *rivian.State
	at      time.Time
	claimed map[string]bool
}

func (f *fake) Watches(context.Context) ([]Watch, error)            { return []Watch{f.w}, nil }
func (f *fake) Latest(uuid.UUID, string) (*rivian.State, time.Time) { return f.state, f.at }
func (f *fake) Claim(_ context.Context, _, _ uuid.UUID, k string) (bool, error) {
	if f.claimed[k] {
		return false, nil
	}
	f.claimed[k] = true
	return true, nil
}

func TestAlertsWhenTheBatteryReachesThePlannedCharge(t *testing.T) {
	now := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	f := &fake{w: Watch{Plan: []byte(onePlan), EnabledAt: now}, claimed: map[string]bool{},
		state: &rivian.State{ChargerState: "charging_active", ChargerPowerKW: 150, Latitude: 41, Longitude: -100}}
	var sent []Alert
	j := &Job{Source: f, Now: func() time.Time { return now }, Deliver: func(_ context.Context, _ uuid.UUID, a Alert) error {
		sent = append(sent, a)
		return nil
	}}
	tick := func(pct float64) {
		now = now.Add(time.Minute)
		f.at, f.state.BatteryLevelPct = now, pct
		j.Tick(context.Background())
	}
	tick(70) // arrived with enough: nothing to say
	if len(sent) != 0 {
		t.Fatalf("arrived with enough: %+v", sent)
	}
	tick(30)
	tick(61)
	if len(sent) != 0 {
		t.Fatalf("short of 62: %+v", sent)
	}
	tick(62)
	tick(65)
	if len(sent) != 1 || sent[0] != (Alert{BatteryPct: 62, Next: "Second charger"}) {
		t.Fatalf("sent %+v", sent)
	}
	// Another charger, off the plan.
	f.state.Latitude = 41.2
	tick(20)
	tick(90)
	// The second stop, with a reading too old to trust.
	f.state.Latitude = 42
	tick(30)
	f.state.BatteryLevelPct = 75
	now = now.Add(11 * time.Minute)
	j.Tick(context.Background())
	if len(sent) != 1 {
		t.Fatalf("sent %+v", sent)
	}
}
