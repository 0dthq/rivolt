package peakrate

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/offpeak"
	"github.com/apohor/rivolt/internal/rivian"
)

func plan() Plan {
	return Plan{
		Schedule: offpeak.Schedule{TZ: "America/Chicago", Windows: []offpeak.Window{{Days: offpeak.All, Start: "21:00", End: "06:00", Rate: 0.12}}},
		HomeRate: 0.38, Currency: "USD", HomeLat: 40, HomeLon: -100,
	}
}

var chicago, _ = time.LoadLocation("America/Chicago")

func local(h, m int) time.Time { return time.Date(2026, 6, 10, h, m, 0, 0, chicago) }

func TestPrice(t *testing.T) {
	q, ok := Price(plan(), local(18, 0))
	if !ok || q.Rate != 0.38 || q.Cheap != 0.12 || !q.CheapFrom.Equal(local(21, 0)) {
		t.Fatalf("evening: %+v %v", q, ok)
	}
	if _, ok := Price(plan(), local(23, 0)); ok {
		t.Fatal("inside the cheap window")
	}
	// A price plan without off-peak hours: no rate is dearer than another, so no message.
	none := plan()
	none.Schedule.Windows = nil
	if _, ok := Price(none, local(18, 0)); ok {
		t.Fatal("a plan without off-peak hours")
	}
	// Inside an off-peak window, even with a cheaper one coming: not the peak.
	two := plan()
	two.Schedule.Windows = []offpeak.Window{{Days: offpeak.Weekdays, Start: "21:00", End: "06:00", Rate: 0.12}, {Days: offpeak.Weekends, Start: "06:00", End: "21:00", Rate: 0.11}}
	if q, ok := Price(two, local(2, 0)); ok {
		t.Fatalf("alert inside an off-peak window: %+v", q)
	}
	// Peak, then a middle window, then the cheap flat rate: cheap starts after both.
	adj := plan()
	adj.HomeRate = 0.10
	adj.Schedule.Windows = []offpeak.Window{{Days: offpeak.All, Start: "16:00", End: "20:00", Rate: 0.40}, {Days: offpeak.All, Start: "20:00", End: "22:00", Rate: 0.25}}
	if q, ok := Price(adj, local(17, 0)); !ok || q.Cheap != 0.10 || !q.CheapFrom.Equal(local(22, 0)) {
		t.Fatalf("adjacent windows: %+v %v", q, ok)
	}
	// Half an hour before the cheap window, 11 kW: only that half hour can be saved.
	near, _ := Price(plan(), local(20, 30))
	st := &rivian.State{ChargerPowerKW: 11, BatteryLevelPct: 40, ChargeTargetPct: 80}
	if v, _ := saving(st, 135, near, local(20, 30)); v > 11*0.5*(near.Rate-near.Cheap)+0.01 {
		t.Fatalf("saving overstated: %.2f", v)
	}
	// A middle window before the cheap rate is priced at its own rate: 10 min at 0.40, then 2 h at 0.25.
	mid, _ := Price(adj, local(19, 50))
	if v, _ := saving(st, 135, mid, local(19, 50)); v < 3.84 || v > 3.86 {
		t.Fatalf("saving through a middle window: %.2f", v)
	}
	// Two rates that read the same to the cent: nothing to say.
	cents := plan()
	cents.HomeRate = 0.1249
	cents.Schedule.Windows = []offpeak.Window{{Days: offpeak.All, Start: "21:00", End: "06:00", Rate: 0.1151}}
	if q, ok := Price(cents, local(18, 0)); ok {
		t.Fatalf("same cent: %+v", q)
	}
	// A saving under 1 is left out in any currency.
	eur, _ := Price(plan(), local(20, 50))
	eur.Currency = "EUR"
	if v, _ := saving(st, 135, eur, local(20, 50)); v != 0 {
		t.Fatalf("small saving: %.2f", v)
	}
	// A dearer window over a cheaper flat rate: cheap again when it ends.
	p := plan()
	p.HomeRate = 0.10
	p.Schedule.Windows = []offpeak.Window{{Days: offpeak.All, Start: "16:00", End: "20:00", Rate: 0.40}}
	q, ok = Price(p, local(17, 0))
	if !ok || q.Cheap != 0.10 || !q.CheapFrom.Equal(local(20, 0)) {
		t.Fatalf("peak window: %+v %v", q, ok)
	}
	if _, ok := Price(p, local(12, 0)); ok {
		t.Fatal("outside the peak window the flat rate is the cheapest")
	}
}

type fake struct {
	state   *rivian.State
	at      time.Time
	plugIn  time.Time
	claimed map[time.Time]bool
	v       Vehicle
}

func (f *fake) Vehicles(context.Context) ([]Vehicle, error)         { return []Vehicle{f.v}, nil }
func (f *fake) Plan(context.Context, uuid.UUID) (Plan, bool, error) { return plan(), true, nil }
func (f *fake) Latest(uuid.UUID, string) (*rivian.State, time.Time) { return f.state, f.at }
func (f *fake) Prune(context.Context, time.Time) (int64, error)     { return 0, nil }
func (f *fake) PluggedSince(context.Context, uuid.UUID, uuid.UUID) (time.Time, bool, error) {
	return f.plugIn, true, nil
}
func (f *fake) Claim(_ context.Context, _, _ uuid.UUID, p time.Time) (bool, error) {
	if f.claimed[p] {
		return false, nil
	}
	f.claimed[p] = true
	return true, nil
}

func TestOneAlertPerPlugInAndOnlyAtHome(t *testing.T) {
	f := &fake{claimed: map[time.Time]bool{}, plugIn: local(17, 0), v: Vehicle{VehicleID: uuid.New(), PackKWh: 135},
		state: &rivian.State{ChargerState: "charging_active", ChargerPowerKW: 11, Latitude: 40, Longitude: -100, BatteryLevelPct: 40, ChargeTargetPct: 80}}
	var sent []Quote
	now := local(18, 0)
	j := &Job{Source: f, Now: func() time.Time { return now }, Deliver: func(_ context.Context, _ uuid.UUID, q Quote) error {
		sent = append(sent, q)
		return nil
	}}
	tick := func(minutes int) {
		for range minutes {
			now = now.Add(time.Minute)
			f.at = now
			j.Tick(context.Background())
		}
	}
	f.state.Latitude = 41 // a charger away from home
	tick(10)
	if len(sent) != 0 {
		t.Fatal("sent away from home")
	}
	f.state.Latitude = 40
	tick(4)
	if len(sent) != 0 {
		t.Fatal("sent before the charge had run for SustainFor")
	}
	tick(20)
	if len(sent) != 1 || sent[0].TargetPct != 80 || sent[0].Saving < 7.8 || sent[0].Saving > 7.9 {
		t.Fatalf("sent %+v", sent)
	}
	f.state.ChargerState = "charging_complete"
	tick(2)
	f.state.ChargerState = "charging_active"
	tick(10)
	if len(sent) != 1 {
		t.Fatal("a second alert for the same plug-in")
	}
	f.plugIn = local(19, 0)
	f.state.ChargerState = "charger_disconnected"
	tick(2)
	f.state.ChargerState = "charging_active"
	tick(10)
	if len(sent) != 2 {
		t.Fatalf("the next plug-in gets its own: %d", len(sent))
	}
}
