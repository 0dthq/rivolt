package ledger

import (
	"reflect"
	"testing"
	"time"
)

func TestSinceVisit(t *testing.T) {
	visit := time.Date(2026, 10, 10, 18, 0, 0, 0, time.UTC)
	kwh, kw := 40.0, 150.0
	in := Input{Charges: []Charge{
		{ID: "old", VehicleID: "v", StartedAt: visit.Add(-48 * time.Hour), EndedAt: visit.Add(-47 * time.Hour), EnergyKWh: &kwh, PeakKW: &kw},
		{ID: "new", VehicleID: "v", StartedAt: visit.Add(48 * time.Hour), EndedAt: visit.Add(49 * time.Hour), EnergyKWh: &kwh, PeakKW: &kw},
	}}
	stop := func(at time.Time, fast, suggested bool, kinds ...string) ProblemStop {
		s := ProblemStop{StartedAt: at, Fast: fast, Suggested: suggested}
		for _, k := range kinds {
			s.Events = append(s.Events, ProblemEvent{Kind: k})
		}
		return s
	}
	ps := ChargeProblems{Stops: []ProblemStop{
		stop(visit.Add(72*time.Hour), true, true, ProblemFailed),
		stop(visit.Add(70*time.Hour), false, false, ProblemCutOff), // only stopped at home: not a sign
		stop(visit.Add(-24*time.Hour), true, true, ProblemFailed, ProblemFailed, ProblemCutOff),
		stop(visit.Add(-30*time.Hour), false, true, ProblemCutOff),
	}}
	got := SinceVisit(in, ps, visit)
	want := []ProblemKind{{ProblemFailed, true, 1, 1}, {ProblemCutOff, true, 1, 0}, {ProblemCutOff, false, 1, 0}}
	if !reflect.DeepEqual(got.Kinds, want) || got.FastCharges != 1 || got.OtherCharges != 0 {
		t.Errorf("got %+v, want kinds %+v and one fast charge", got, want)
	}
}
