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

// A leg the corrected charge does not cover is served as unreachable, which the web and the app already warn about, on a copy.
func TestTripWeatherAdjustment_StrandedIsUnreachable(t *testing.T) {
	plan := &rivian.TripPlan{Routes: []rivian.TripRoute{{DestinationReached: true, ArrivalSoC: 20, Waypoints: []rivian.PlannedWaypoint{
		{WaypointType: "origin", DepartureSoC: 90},
		{ArrivalSoC: 15, DepartureSoC: 65},
		{WaypointType: "destination", ArrivalSoC: 20},
	}}}}
	adj := computeTripWeatherAdjustment(context.Background(), plan, 90, 10, nil, nil, 1.224, nil, false)
	if adj == nil || !adj.stranded || adj.FinalArrivalSoC != 0 || !adj.BelowTarget {
		t.Fatalf("adjustment = %+v, want stranded", adj)
	}
	if u := adj.Unreachable; u == nil || u.Waypoint != 1 || u.Cause != "setup" {
		t.Errorf("unreachable = %+v, want the first stop, the truck's setup", u)
	}
	out := unreachable(plan)
	rt := out.Routes[0]
	if rt.DestinationReached || rt.ArrivalSoC != 0 || rt.Waypoints[2].ArrivalSoC != 0 {
		t.Errorf("served route = %+v", rt)
	}
	if !plan.Routes[0].DestinationReached || plan.Routes[0].Waypoints[2].ArrivalSoC != 20 {
		t.Error("the planner's own plan was changed")
	}
}
