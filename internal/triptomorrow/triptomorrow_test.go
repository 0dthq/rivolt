package triptomorrow

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/google/uuid"
)

// Denver start, leaving 08:00 local on Jan 20 2027 (15:00 UTC). The plan starts at 90, reaches its first charger at 38,
// with a target of 20: 18 to spare, so it needs 72, plus 3 lost overnight.
const (
	tripInputs = `{"origin":{"lat":39.7392,"lon":-104.9903},"target_soc":"20","departure_local":"2027-01-20T08:00","departure_tz":"America/Denver"}`
	tripPlan   = `{"Routes":[{"Waypoints":[
		{"WaypointType":"origin","DepartureSoC":90},
		{"WaypointType":"DC_CHARGE_STATION","ArrivalSoC":38,"DepartureSoC":65},
		{"WaypointType":"destination","ArrivalSoC":24}]}]}`
	lat, lon = 39.7392, -104.9903
)

func mt(t *testing.T, s string) time.Time {
	t.Helper()
	z, _ := time.LoadLocation("America/Denver")
	at, err := time.ParseInLocation("2006-01-02T15:04", s, z)
	if err != nil {
		t.Fatal(err)
	}
	return at
}

func TestNeed(t *testing.T) {
	cases := []struct {
		name, plan, target string
		want               int
		ok                 bool
	}{
		{"spare at the first charger", tripPlan, "20", 75, true},
		{"no target named takes the planner's 20", tripPlan, "", 75, true},
		{"a charger arrival under the target adds nothing", tripPlan, "50", 93, true},
		{"no charger: the destination, under target, adds the shortfall", `{"Routes":[{"Waypoints":[{"DepartureSoC":60},{"WaypointType":"destination","ArrivalSoC":15}]}]}`, "20", 68, true},
		{"over a full battery", `{"Routes":[{"Waypoints":[{"DepartureSoC":95},{"WaypointType":"destination","ArrivalSoC":10}]}]}`, "20", 108, true},
		{"a plan that does not get there", `{"Routes":[{"Waypoints":[{"DepartureSoC":90},{"WaypointType":"destination","NotReached":true}]}]}`, "20", 0, false},
		{"multi-day counts day one, its overnight stop adds nothing", `{"kind":"multiday","days":[{"plan":{"Routes":[{"Waypoints":[{"DepartureSoC":80},{"WaypointType":"destination","ArrivalSoC":12}]}]}},{"plan":{}}]}`, "20", 83, true},
		{"an empty plan", `{}`, "20", 0, false},
	}
	for _, c := range cases {
		got, _, ok := Need([]byte(c.plan), c.target)
		if got != c.want || ok != c.ok {
			t.Errorf("%s: %d %v, want %d %v", c.name, got, ok, c.want, c.ok)
		}
	}
}

func TestReadAndDue(t *testing.T) {
	d, ok := Read([]byte(tripInputs), []byte(tripPlan))
	if !ok || !d.At.Equal(mt(t, "2027-01-20T08:00")) || d.NeedPct != 75 {
		t.Fatalf("read: %+v %v", d, ok)
	}
	for at, want := range map[string]bool{
		"2027-01-19T18:59": false, "2027-01-19T19:00": true, "2027-01-19T21:59": true, "2027-01-19T22:00": false,
		"2027-01-18T20:00": false, "2027-01-20T07:00": false, "2027-01-20T19:30": false,
	} {
		if Due(d, mt(t, at)) != want {
			t.Errorf("due at %s: %v", at, !want)
		}
	}
	// Older saves: a wall clock read on the start's clock, or an instant.
	for _, dep := range []string{"2027-01-20T08:00", "2027-01-20T15:00:00Z"} {
		d, ok := Read([]byte(`{"origin":{"lat":39.7392,"lon":-104.9903},"departure_at":"`+dep+`"}`), []byte(tripPlan))
		if !ok || !d.At.Equal(mt(t, "2027-01-20T08:00")) {
			t.Errorf("departure_at %s: %v %v", dep, d.At, ok)
		}
	}
	for _, in := range []string{`{"origin":{"lat":39.7,"lon":-104.9}}`, `{"departure_local":"2027-01-20T08:00"}`} {
		if _, ok := Read([]byte(in), []byte(tripPlan)); ok {
			t.Errorf("read %s", in)
		}
	}
}

func TestDecide(t *testing.T) {
	d, _ := Read([]byte(tripInputs), []byte(tripPlan)) // needs 75
	now := mt(t, "2027-01-19T19:00")
	truck := func(pct float64, age time.Duration) Truck {
		return Truck{At: now.Add(-age), BatteryPct: pct, Lat: lat, Lon: lon, HasPos: true, LimitPct: 70}
	}
	plugged := func(pct, limit float64) Truck {
		x := truck(pct, time.Minute)
		x.PluggedIn, x.LimitPct = true, limit
		return x
	}
	far := truck(40, time.Minute)
	far.Lat = 41
	noPos := Truck{At: now.Add(-time.Hour), BatteryPct: 40}
	cases := []struct {
		name   string
		trucks []Truck
		want   Alert
		ok     bool
	}{
		{"short", []Truck{truck(48.6, time.Hour)}, Alert{BatteryPct: 48, NeedPct: 75}, true},
		{"enough", []Truck{truck(75, time.Hour)}, Alert{}, false},
		{"a hair under", []Truck{truck(74, time.Hour)}, Alert{BatteryPct: 74, NeedPct: 75}, true},
		{"old and close", []Truck{truck(70, 7*time.Hour)}, Alert{}, false},
		{"old and clearly short", []Truck{truck(69, 7*time.Hour)}, Alert{BatteryPct: 69, NeedPct: 75}, true},
		{"older than a day", []Truck{truck(40, 25*time.Hour)}, Alert{}, false},
		{"plugged in, limit too low", []Truck{plugged(48, 60)}, Alert{BatteryPct: 48, NeedPct: 75, LimitPct: 60}, true},
		{"plugged in, limit enough", []Truck{plugged(48, 80)}, Alert{}, false},
		{"plugged in, limit not known", []Truck{plugged(48, 0)}, Alert{}, false},
		{"far from the start", []Truck{far}, Alert{}, false},
		{"the only truck, no position, fresh", []Truck{noPos}, Alert{BatteryPct: 40, NeedPct: 75}, true},
		{"no position and another truck", []Truck{noPos, far}, Alert{}, false},
		{"two there, one has enough", []Truck{truck(40, time.Hour), truck(90, time.Hour)}, Alert{}, false},
		{"two there, both short: the fuller", []Truck{truck(40, time.Hour), truck(60, time.Hour)}, Alert{BatteryPct: 60, NeedPct: 75}, true},
	}
	for _, c := range cases {
		got, ok := Decide(d, c.trucks, now)
		if got != c.want || ok != c.ok {
			t.Errorf("%s: %+v %v, want %+v %v", c.name, got, ok, c.want, c.ok)
		}
	}
}

// The evening check against the plan's own starting charge: enough with 3 points or more to spare on the first leg, short
// without (the night costs them). Over a full battery it says 100, unless the truck already holds what the plan started with.
func TestAgainstThePlansStart(t *testing.T) {
	now := mt(t, "2027-01-19T19:00")
	leg := func(start, arrival int) []byte {
		return fmt.Appendf(nil, `{"Routes":[{"Waypoints":[{"DepartureSoC":%d},{"WaypointType":"DC_CHARGE_STATION","ArrivalSoC":%d,"DepartureSoC":60},{"WaypointType":"destination","ArrivalSoC":25}]}]}`, start, arrival)
	}
	cases := []struct {
		name           string
		start, arrival int
		battery        float64
		want           Alert
		ok             bool
	}{
		{"the plan's start, 3 to spare", 80, 23, 80, Alert{}, false},
		{"the plan's start, no spare", 80, 20, 80, Alert{BatteryPct: 80, NeedPct: 83}, true},
		{"over a full battery: needs 100", 100, 20, 70, Alert{BatteryPct: 70, NeedPct: 100}, true},
		{"over a full battery, truck at the plan's start", 98, 20, 98, Alert{}, false},
	}
	for _, c := range cases {
		d, ok := Read([]byte(tripInputs), leg(c.start, c.arrival))
		if !ok {
			t.Fatalf("%s: not read", c.name)
		}
		got, ok := Decide(d, []Truck{{At: now, BatteryPct: c.battery, Lat: lat, Lon: lon, HasPos: true}}, now)
		if got != c.want || ok != c.ok {
			t.Errorf("%s: %+v %v, want %+v %v", c.name, got, ok, c.want, c.ok)
		}
	}
}

type fake struct {
	trips   []Trip
	trucks  []Truck
	claimed map[int64]bool
}

func (f *fake) Trips(context.Context, time.Time) ([]Trip, error)   { return f.trips, nil }
func (f *fake) Trucks(context.Context, uuid.UUID) ([]Truck, error) { return f.trucks, nil }
func (f *fake) Prune(context.Context, time.Time) (int64, error)    { return 0, nil }
func (f *fake) Claim(_ context.Context, _, _ uuid.UUID, at time.Time) (bool, error) {
	if f.claimed[at.Unix()] {
		return false, nil
	}
	f.claimed[at.Unix()] = true
	return true, nil
}

// Once per departure across ticks; a moved departure counts anew.
func TestTickOncePerDeparture(t *testing.T) {
	now := mt(t, "2027-01-19T19:00")
	f := &fake{claimed: map[int64]bool{}, trips: []Trip{{Inputs: []byte(tripInputs), Plan: []byte(tripPlan)}},
		trucks: []Truck{{At: now, BatteryPct: 48, Lat: lat, Lon: lon, HasPos: true}}}
	var sent []Alert
	j := &Job{Source: f, Now: func() time.Time { return now }, Deliver: func(_ context.Context, _ uuid.UUID, a Alert) error {
		sent = append(sent, a)
		return nil
	}}
	j.Tick(context.Background())
	j.Tick(context.Background())
	if len(sent) != 1 {
		t.Fatalf("sent %d", len(sent))
	}
	f.trips[0].Inputs = []byte(`{"origin":{"lat":39.7392,"lon":-104.9903},"departure_local":"2027-01-20T10:00"}`)
	j.Tick(context.Background())
	if len(sent) != 2 {
		t.Fatalf("moved departure: sent %d", len(sent))
	}
}
