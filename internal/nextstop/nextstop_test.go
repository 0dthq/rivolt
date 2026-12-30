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
	short   map[string]bool
	dropped int
}

func (f *fake) Watches(context.Context) ([]Watch, error)            { return []Watch{f.w}, nil }
func (f *fake) Latest(uuid.UUID, string) (*rivian.State, time.Time) { return f.state, f.at }
func (f *fake) Drop(context.Context, uuid.UUID, uuid.UUID, time.Time) error {
	f.dropped++
	return nil
}
func (f *fake) Short(_ context.Context, _, _ uuid.UUID, k string) error {
	if f.short == nil {
		f.short = map[string]bool{}
	}
	f.short[k] = true
	return nil
}
func (f *fake) Claim(_ context.Context, _, _ uuid.UUID, k string) (bool, error) {
	if !f.short[k] || f.claimed[k] {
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
	if len(sent) != 1 || sent[0] != (Alert{NeedPct: 62, Next: "Second charger"}) {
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

// run feeds a job one reading a minute from start, at the charger at (41, -100), and returns what it sent.
func run(plan string, enabled, start time.Time, pcts ...float64) []Alert {
	now := start
	f := &fake{w: Watch{Plan: []byte(plan), EnabledAt: enabled}, claimed: map[string]bool{},
		state: &rivian.State{ChargerState: "charging_active", ChargerPowerKW: 150, Latitude: 41, Longitude: -100}}
	var sent []Alert
	j := &Job{Source: f, Now: func() time.Time { return now }, Deliver: func(_ context.Context, _ uuid.UUID, a Alert) error {
		sent = append(sent, a)
		return nil
	}}
	for _, p := range pcts {
		now = now.Add(time.Minute)
		f.at, f.state.BatteryLevelPct = now, p
		j.Tick(context.Background())
	}
	return sent
}

// Two days out and back through the same charger, which needs 50% going and 85% coming back.
func roundTrip() string {
	day := func(d, need, next string) string {
		return `{"depart_at":"` + d + `T08:00:00Z","arrive_at":"` + d + `T20:00:00Z","plan":{"Routes":[{"Waypoints":[
		{"WaypointType":"DC_CHARGE_STATION","Latitude":41,"Longitude":-100,"ArrivalSoC":15,"DepartureSoC":` + need + `},
		{"WaypointType":"DC_CHARGE_STATION","Name":"` + next + `","Latitude":44,"Longitude":-100,"ArrivalSoC":15,"DepartureSoC":60}]}]}}`
	}
	return `{"kind":"multiday","days":[` + day("2026-06-11", "50", "North") + `,` + day("2026-06-12", "85", "South") + `]}`
}

func TestTheDayUnderWayPicksItsOwnStop(t *testing.T) {
	enabled := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	back := time.Date(2026, 6, 12, 14, 0, 0, 0, time.UTC)
	if s := run(roundTrip(), enabled, back, 30, 51); len(s) != 0 {
		t.Fatalf("on the way back 51%% is not enough: %+v", s)
	}
	if s := run(roundTrip(), enabled, back, 30, 85); len(s) != 1 || s[0] != (Alert{NeedPct: 85, Next: "South"}) {
		t.Fatalf("way back: %+v", s)
	}
}

func TestSilentBeforeTheTripStarts(t *testing.T) {
	plan := `{"kind":"multiday","days":[{"depart_at":"2026-06-24T08:00:00Z","arrive_at":"2026-06-24T20:00:00Z","plan":` + onePlan + `}]}`
	at := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	if s := run(plan, at, at, 30, 63); len(s) != 0 {
		t.Fatalf("two weeks early: %+v", s)
	}
}

func TestSameChargerTwiceWithoutDatesIsSilent(t *testing.T) {
	plan := `{"Routes":[{"Waypoints":[
	{"Latitude":41,"Longitude":-100,"ArrivalSoC":15,"DepartureSoC":50},
	{"Latitude":44,"Longitude":-100,"ArrivalSoC":15,"DepartureSoC":60},
	{"Latitude":41,"Longitude":-100,"ArrivalSoC":15,"DepartureSoC":85}]}]}`
	at := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	if s := run(plan, at, at, 30, 51, 90); len(s) != 0 {
		t.Fatalf("which visit is this? %+v", s)
	}
}

// A one-day trip saved with its departure days ahead is still watched on that day, and switched on after its dates it
// still works for a while.
func TestOneDayTripKeepsItsDates(t *testing.T) {
	plan := `{"depart_at":"2026-06-20T08:00:00Z","Routes":[{"Waypoints":[
	{"WaypointType":"ORIGIN","Latitude":40,"Longitude":-100,"DepartureSoC":90,"DepartureTimeUTC":"2026-06-20T08:00:00Z"},
	{"Latitude":41,"Longitude":-100,"ArrivalSoC":15,"DepartureSoC":61.4,"ArrivalTimeUTC":"2026-06-20T10:00:00Z"},
	{"WaypointType":"DESTINATION","Latitude":43,"Longitude":-100,"ArrivalSoC":20,"ArrivalTimeUTC":"2026-06-20T14:00:00Z"}]}]}`
	enabled := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	day := time.Date(2026, 6, 20, 10, 0, 0, 0, time.UTC)
	// 61 is less than the 61.4 the plan leaves with: nothing until 62.
	if s := run(plan, enabled, day, 30, 61); len(s) != 0 {
		t.Fatalf("short of the plan: %+v", s)
	}
	if s := run(plan, enabled, day, 30, 64); len(s) != 1 || s[0] != (Alert{NeedPct: 62}) {
		t.Fatalf("on the day: %+v", s)
	}
	later := time.Date(2026, 6, 25, 10, 0, 0, 0, time.UTC)
	if s := run(plan, later, later, 30, 64); len(s) != 1 {
		t.Fatalf("switched on again after the dates: %+v", s)
	}
}

// A new job (restart, or another copy) and a gap in readings must not forget the truck was short.
func TestRemembersItWasShort(t *testing.T) {
	now := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	f := &fake{w: Watch{Plan: []byte(onePlan), EnabledAt: now}, claimed: map[string]bool{},
		state: &rivian.State{ChargerState: "charging_active", ChargerPowerKW: 150, Latitude: 41, Longitude: -100, BatteryLevelPct: 60}}
	var sent []Alert
	job := func() *Job {
		return &Job{Source: f, Now: func() time.Time { return now }, Deliver: func(_ context.Context, _ uuid.UUID, a Alert) error {
			sent = append(sent, a)
			return nil
		}}
	}
	f.at = now
	job().Tick(context.Background())
	now = now.Add(11 * time.Minute)
	job().Tick(context.Background())
	f.at, f.state.BatteryLevelPct = now, 63
	job().Tick(context.Background())
	if len(sent) != 1 {
		t.Fatalf("sent %+v", sent)
	}
}

func TestMidTripLastStopNamesTheDaysEnd(t *testing.T) {
	multi := `{"kind":"multiday","days":[{"depart_at":"2026-06-11T12:00:00Z","arrive_at":"2026-06-11T20:00:00Z","plan":` + onePlan + `},
		{"depart_at":"2026-06-12T12:00:00Z","arrive_at":"2026-06-12T20:00:00Z","plan":` + onePlan + `}]}`
	stops, _ := Trip([]byte(multi), time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC))
	if stops[1].Next != "the end of today's drive" || stops[3].Next != "" {
		t.Fatalf("%q %q", stops[1].Next, stops[3].Next)
	}
}

// Out and back through one charger on the same day: a truck running late must not be given the way back's lower figure.
func TestLateTruckAtAChargerPassedTwice(t *testing.T) {
	plan := `{"depart_at":"2026-06-20T08:00:00Z","Routes":[{"Waypoints":[
	{"WaypointType":"ORIGIN","Latitude":40,"Longitude":-100,"DepartureTimeUTC":"2026-06-20T08:00:00Z"},
	{"Latitude":41,"Longitude":-100,"ArrivalSoC":15,"DepartureSoC":85,"ArrivalTimeUTC":"2026-06-20T10:00:00Z"},
	{"Latitude":41,"Longitude":-100,"ArrivalSoC":15,"DepartureSoC":50,"ArrivalTimeUTC":"2026-06-20T12:00:00Z"},
	{"WaypointType":"DESTINATION","Latitude":43,"Longitude":-100,"ArrivalTimeUTC":"2026-06-20T14:00:00Z"}]}]}`
	enabled := time.Date(2026, 6, 19, 12, 0, 0, 0, time.UTC)
	if s := run(plan, enabled, time.Date(2026, 6, 20, 11, 31, 0, 0, time.UTC), 30, 51); len(s) != 0 {
		t.Fatalf("which visit is this? %+v", s)
	}
}

// Without a named departure the waypoint times are only when it was planned: it counts from the switch.
func TestPlannedWithoutADeparture(t *testing.T) {
	plan := `{"Routes":[{"Waypoints":[
	{"WaypointType":"ORIGIN","Latitude":40,"Longitude":-100,"DepartureTimeUTC":"2026-06-10T19:00:00Z"},
	{"Latitude":41,"Longitude":-100,"ArrivalSoC":15,"DepartureSoC":62},
	{"WaypointType":"DESTINATION","Latitude":43,"Longitude":-100,"ArrivalTimeUTC":"2026-06-10T23:00:00Z"}]}]}`
	enabled := time.Date(2026, 6, 10, 19, 0, 0, 0, time.UTC)
	if s := run(plan, enabled, time.Date(2026, 6, 11, 14, 0, 0, 0, time.UTC), 30, 63); len(s) != 1 {
		t.Fatalf("the next day: %+v", s)
	}
}

func TestEndedSwitchIsDropped(t *testing.T) {
	now := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	f := &fake{w: Watch{Plan: []byte(onePlan), EnabledAt: now.Add(-49 * time.Hour)}}
	(&Job{Source: f, Now: func() time.Time { return now }}).Tick(context.Background())
	if f.dropped != 1 {
		t.Fatalf("dropped %d", f.dropped)
	}
}

// A second truck arriving with enough does not send what the first one, still short, is waiting for.
func TestEachTruckIsShortForItself(t *testing.T) {
	now := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	f := &fake{w: Watch{Plan: []byte(onePlan), EnabledAt: now, VehicleID: uuid.New()}, claimed: map[string]bool{},
		state: &rivian.State{ChargerState: "charging_active", ChargerPowerKW: 150, Latitude: 41, Longitude: -100, BatteryLevelPct: 30}}
	sent := 0
	j := &Job{Source: f, Now: func() time.Time { return now }, Deliver: func(context.Context, uuid.UUID, Alert) error {
		sent++
		return nil
	}}
	f.at = now
	j.Tick(context.Background())
	f.w.VehicleID, f.state.BatteryLevelPct = uuid.New(), 90
	j.Tick(context.Background())
	if sent != 0 {
		t.Fatalf("sent %d", sent)
	}
}
