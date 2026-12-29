package ledger

import (
	"slices"
	"testing"
	"time"

	"github.com/apohor/rivolt/internal/charges"
)

// A failed try adds nothing: no price is shown, asked, estimated or counted for it, and it does not wait to be
// confirmed. A price really charged or typed still counts.
func TestReceiptFailedTries(t *testing.T) {
	start := ts("2026-10-09T02:00:00Z")
	try := func(id string, at time.Duration, kwh, endSoC float64) charges.Charge {
		return charges.Charge{ID: id, VehicleID: "veh-1", StartedAt: start.Add(at), EndedAt: start.Add(at + time.Minute),
			EnergyAddedKWh: kwh, StartSoCPct: 41, EndSoCPct: endSoC, MaxPowerKW: 100, Source: "live",
			NetworkState: "needs_confirmation", Lat: awayLat, Lon: awayLon}
	}
	receipt := func(cs ...charges.Charge) Receipt {
		t.Helper()
		var rows []Charge
		for _, c := range cs {
			rows = append(rows, FromCharge(c))
		}
		r, ok := receiptFor(rows, cfg(), Period{Start: start.Add(-time.Hour), End: start.Add(24 * time.Hour), Loc: time.UTC})
		if !ok {
			t.Fatal("no receipt")
		}
		return r
	}

	// An estimate on a trace of energy is not a price.
	trace := try("a", 0, 0.02, 41)
	trace.Cost, trace.PricePerKWh, trace.CostSource = 0.01, 0.56, "network_estimate"

	later := try("c", 4*time.Minute, 0, 42)
	later.StartSoCPct = 42

	for name, cs := range map[string][]charges.Charge{
		"one try":                         {trace},
		"traces add up past the crumb":    {trace, try("b", 2*time.Minute, 0.02, 41), try("c", 4*time.Minute, 0.02, 41)},
		"battery reads a point higher on": {try("a", 0, 0, 41), try("b", 2*time.Minute, 0, 41), later},
	} {
		r := receipt(cs...)
		if !r.NoEnergy || !r.NoPrice || r.NetworkState != nil || r.NeedsRate || r.UnpricedSessions != 0 {
			t.Errorf("%s: %+v", name, r)
		}
		for _, f := range r.Flags {
			if f == FlagUnpriced || f == FlagEstimatePending || f == FlagHomeRateAway {
				t.Errorf("%s: flag %s", name, f)
			}
		}
	}

	// The fields the iPhone app reads stay as they were: the estimate, its source and null_energy.
	old := receipt(trace)
	if old.Cost == nil || *old.Cost != 0.01 || old.CostSource != SourceNetworkEstimate || !slices.Contains(old.Flags, FlagNullEnergy) {
		t.Errorf("old fields: %+v", old)
	}

	// A price typed in another currency is still a price, folded with another try.
	foreign := try("f", 0, 0, 41)
	foreign.Cost, foreign.CostSource, foreign.Currency = 5, "user", "EUR"
	if r := receipt(foreign, try("b", 2*time.Minute, 0, 41)); r.NoPrice || !r.NoEnergy {
		t.Errorf("foreign typed price: %+v", r)
	}

	// A try folded with a good, confirmed charge leaves that charge's state.
	good := try("g", 2*time.Minute, 30, 70)
	good.Cost, good.PricePerKWh, good.CostSource, good.NetworkState = 15, 0.5, "rivian", "confirmed"
	r := receipt(trace, good)
	if r.NoEnergy || r.NoPrice || r.Cost == nil || *r.Cost != 15.01 || r.NetworkState == nil || *r.NetworkState != "confirmed" {
		t.Errorf("with a good charge: %+v", r)
	}
	if r.Sessions[0].NetworkState != nil || !r.Sessions[0].NoPrice || r.Sessions[1].NoPrice {
		t.Errorf("sessions: %+v", r.Sessions)
	}

	// A typed price on a try still counts; so does a charged one.
	for _, source := range []string{"user", "rivian"} {
		paid := try("p", 0, 0, 41)
		paid.Cost, paid.CostSource = 1, source
		if r := receipt(paid); !r.NoEnergy || r.NoPrice || r.Cost == nil || *r.Cost != 1 {
			t.Errorf("%s price: %+v", source, r)
		}
	}
}
