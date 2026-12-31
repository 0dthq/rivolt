package ledger

import (
	"fmt"
	"testing"
	"time"
)

// A network price the user confirmed is no longer an estimate: it leaves the "% estimated" of the month and of a trip.
func TestAConfirmedNetworkPriceIsNotCountedAsEstimated(t *testing.T) {
	a := priced(charge("a", "2026-10-09T18:00:00Z", 20*time.Minute, 50, 150), 0.50)
	a.CostSource, a.Network, a.NetworkState = SourceNetworkEstimate, "Electrify America", "confirmed"
	b := priced(charge("b", "2026-10-11T18:00:00Z", 20*time.Minute, 50, 150), 0.50)
	b.CostSource, b.Network, b.NetworkState = SourceNetworkEstimate, "Electrify America", "estimated"

	month, _ := ParsePeriod("2026-10", chicago)
	m := Build(Input{Charges: []Charge{a, b}, Config: cfg(), Now: ts("2026-10-20T00:00:00Z")}, month, false)
	if m.Spend.EstimatedShare == nil || *m.Spend.EstimatedShare != 0.5 || m.Spend.BySource[SourceNetworkEstimate] != 50 {
		t.Errorf("month share %v, by_source %v; want 0.5 of 50 by network price", m.Spend.EstimatedShare, m.Spend.BySource)
	}
	tr, _ := sumTrip([]tripEvent{{start: a.StartedAt, end: a.EndedAt, charge: &a}, {start: b.StartedAt, end: b.EndedAt, charge: &b}}, cfg())
	if tr.EstimatedShare == nil || *tr.EstimatedShare != 0.5 {
		t.Errorf("trip share %v, want 0.5", tr.EstimatedShare)
	}
}

// The same rule everywhere else that says "estimated": typical prices, the coach and the statement's receipt label.
func TestAConfirmedPriceIsNotAnEstimateElsewhere(t *testing.T) {
	a := priced(charge("a", "2026-10-09T18:00:00Z", 20*time.Minute, 50, 150), 0.50)
	a.CostSource, a.Network, a.NetworkState = SourceObservedEstimate, "Electrify America", "confirmed"
	b := priced(charge("b", "2026-10-11T18:00:00Z", 20*time.Minute, 40, 150), 0.50)
	b.CostSource, b.Network, b.NetworkState = SourceObservedEstimate, "Electrify America", "estimated"
	b.VehicleID = "veh-2" // its own receipt

	month, _ := ParsePeriod("2026-10", chicago)
	m := Build(Input{Charges: []Charge{a, b}, Config: cfg(), Now: ts("2026-10-20T00:00:00Z")}, month, true)
	if m.Spend.ObservedEstimateSessions != 1 || m.Spend.ObservedEstimateCost != 20 {
		t.Errorf("typical price part %v in %d sessions, want 20 in 1", m.Spend.ObservedEstimateCost, m.Spend.ObservedEstimateSessions)
	}
	var confirmed []bool
	for _, r := range m.Receipts {
		confirmed = append(confirmed, r.Confirmed())
	}
	if len(confirmed) != 2 || confirmed[0] == confirmed[1] {
		t.Errorf("receipts confirmed %v, want one of the two", confirmed)
	}
	if isEstimateSource(a, a.CostSource, cfg()) || !isEstimateSource(b, b.CostSource, cfg()) {
		t.Error("coach: the confirmed price must not count as estimated, the other must")
	}
}

// With Rivian's receipts on, the confirmed price leaves "estimated" without leaving the sum; a try with no price changes nothing.
func TestAConfirmedPriceUnderBilledAccounts(t *testing.T) {
	a := priced(charge("a", "2026-10-09T18:00:00Z", 20*time.Minute, 50, 150), 0.50)
	a.CostSource, a.Network, a.NetworkState = SourceNetworkEstimate, "Electrify America", "confirmed"
	b := priced(charge("b", "2026-10-11T18:00:00Z", 20*time.Minute, 40, 150), 0.50)
	b.CostSource, b.Network, b.NetworkState = SourceNetworkEstimate, "Electrify America", "estimated"
	b.VehicleID = "veh-2"
	c := cfg()
	c.Billed = true
	month, _ := ParsePeriod("2026-10", chicago)
	m := Build(Input{Charges: []Charge{a, b}, Config: c, Now: ts("2026-10-20T00:00:00Z")}, month, false)
	if m.Spend.ConfirmedTotal == nil || *m.Spend.ConfirmedTotal != 25 || m.Spend.ConfirmedSessions != 1 || *m.Spend.EstimatedTotal != 45 {
		t.Errorf("confirmed %v in %d, not billed %v; want 25 in 1 of 45", m.Spend.ConfirmedTotal, m.Spend.ConfirmedSessions, m.Spend.EstimatedTotal)
	}
	confirmed, state := "confirmed", SourceNetworkEstimate
	r := Receipt{Sessions: []ReceiptSession{{CostSource: state, NetworkState: &confirmed}, {CostSource: state, NoPrice: true}}}
	if !r.Confirmed() {
		t.Error("a try with no price must not reopen a confirmed receipt")
	}
}

// Plan vs actual and the whole-trip days.
func TestAConfirmedPriceOnAPlanAndATripDay(t *testing.T) {
	base := unpricedBarstow(sampleLedger(t))
	p := vegasPlan(t, "2026-01-23T07:30:00Z")
	trip := MatchPlan(p, base)[0].TripID
	in := pricedBarstow(base, 0.40)
	for i := range in.Charges {
		if in.Charges[i].CostSource == SourceNetworkEstimate {
			in.Charges[i].NetworkState = "confirmed"
		}
	}
	cmp, _ := ComparePlan(p, in, trip)
	cost := metric(t, cmp, "cost")
	if cost.ActualSources[SourceNetworkEstimate] != 0 || cost.ActualSources[SourceUser] == 0 || hasReason(cost, "estimated") != nil {
		t.Errorf("confirmed plan cost: sources %v, reasons %+v", cost.ActualSources, cost.Reasons)
	}

	estimated := func(state string) (sum float64) {
		w := wholeTripInput()
		i := 3 // the paid charge: ok1
		w.Charges[i].CostSource, w.Charges[i].NetworkState = SourceNetworkEstimate, state
		tr, ok := BuildWholeTrip(w, "trip_d1", chicago)
		if !ok {
			t.Fatal("trip not found")
		}
		for _, d := range tr.Days {
			sum += d.EstimatedCost
		}
		return sum
	}
	if open, confirmed := estimated("estimated"), estimated("confirmed"); confirmed >= open {
		t.Errorf("days estimated cost: open %v, confirmed %v; confirming must lower it", open, confirmed)
	}
}

// One billed, one typed, one confirmed, one estimated: the parts add up to the total.
func TestATypedPriceUnderBilledAccountsIsNotEstimated(t *testing.T) {
	var cs []Charge
	for i, src := range []string{SourceNetworkEstimate, SourceUser, SourceNetworkEstimate, SourceNetworkEstimate} {
		c := priced(charge(fmt.Sprint("c", i), fmt.Sprintf("2026-10-%02dT18:00:00Z", 5+2*i), 20*time.Minute, float64(20+10*i), 150), 0.50)
		c.CostSource, c.Network, c.NetworkState, c.VehicleID = src, "Electrify America", "estimated", fmt.Sprint("veh-", i)
		cs = append(cs, c)
	}
	billed := 7.0
	cs[0].BilledCost, cs[0].BilledCurrency = &billed, "USD"
	cs[2].NetworkState = "confirmed"
	c := cfg()
	c.Billed = true
	month, _ := ParsePeriod("2026-10", chicago)
	s := Build(Input{Charges: cs, Config: c, Now: ts("2026-10-20T00:00:00Z")}, month, false).Spend
	if s.ConfirmedTotal == nil || *s.ConfirmedTotal != 35 || s.ConfirmedSessions != 2 || *s.EstimatedTotal-*s.ConfirmedTotal != 25 || *s.BilledTotal+*s.EstimatedTotal != s.Total {
		t.Errorf("billed %v, not billed %v, typed or confirmed %v in %d, total %v; want 7, 60, 35 in 2, 67", *s.BilledTotal, *s.EstimatedTotal, s.ConfirmedTotal, s.ConfirmedSessions, s.Total)
	}
}
