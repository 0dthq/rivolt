package ledger

import (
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
