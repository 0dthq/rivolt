package api

import (
	"context"
	"math"
	"testing"

	"github.com/apohor/rivolt/internal/rivian"
)

// A leg driven after a charge is corrected from what the truck left the charger with, not from what it arrived there with. All figures made up.
func TestTripWeatherAdjustment_AfterACharge(t *testing.T) {
	plan := &rivian.TripPlan{Routes: []rivian.TripRoute{{Waypoints: []rivian.PlannedWaypoint{
		{WaypointType: "origin", DepartureSoC: 45},
		{ArrivalSoC: 40, DepartureSoC: 80},
		{WaypointType: "destination", ArrivalSoC: 44},
	}}}}
	const m = 1.152
	adj := computeTripWeatherAdjustment(context.Background(), plan, 45, 40, nil, nil, m, nil, false)
	if adj == nil {
		t.Fatal("no adjustment")
	}
	want := 80 - 36*m
	if math.Abs(adj.FinalArrivalSoC-want) > 1e-6 || !adj.BelowTarget {
		t.Errorf("final %.2f below=%v, want %.2f below the 40%% target", adj.FinalArrivalSoC, adj.BelowTarget, want)
	}
}
