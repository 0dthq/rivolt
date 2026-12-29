package api

import (
	"context"
	"encoding/json"
	"math"
	"strings"
	"testing"

	"github.com/apohor/rivolt/internal/rivian"
	"github.com/apohor/rivolt/internal/tripadvice"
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
	out := correctedPlan(plan, adj)
	rt := out.Routes[0]
	if rt.DestinationReached || rt.ArrivalSoC != 0 || rt.Waypoints[2].ArrivalSoC != 0 {
		t.Errorf("served route = %+v", rt)
	}
	if !plan.Routes[0].DestinationReached || plan.Routes[0].Waypoints[2].ArrivalSoC != 20 {
		t.Error("the planner's own plan was changed")
	}
}

// The served plan carries the corrected arrivals, and the planner's own go beside them. All figures made up.
func TestCorrectedPlan_ServesCorrectedArrivals(t *testing.T) {
	plan := &rivian.TripPlan{Routes: []rivian.TripRoute{{DestinationReached: true, ArrivalSoC: 44, Waypoints: []rivian.PlannedWaypoint{
		{WaypointType: "origin", DepartureSoC: 70},
		{ArrivalSoC: 55, DepartureSoC: 55},
		{ArrivalSoC: 40, DepartureSoC: 80},
		{WaypointType: "destination", ArrivalSoC: 44},
	}}}}
	const m = 1.2
	adj := computeTripWeatherAdjustment(context.Background(), plan, 70, 10, nil, nil, m, nil, false)
	rt := correctedPlan(plan, adj).Routes[0]
	for i, want := range []float64{70, 52, 34, 36.8} {
		got := rt.Waypoints[i].ArrivalSoC
		if i == 0 {
			got = rt.Waypoints[0].DepartureSoC
		}
		if math.Abs(got-want) > 1e-6 {
			t.Errorf("waypoint %d arrives %v, want %v", i, got, want)
		}
	}
	if rt.Waypoints[1].DepartureSoC != 52 || rt.Waypoints[2].DepartureSoC != 80 || math.Abs(rt.ArrivalSoC-36.8) > 1e-6 {
		t.Errorf("leaves %v and %v, arrives %v", rt.Waypoints[1].DepartureSoC, rt.Waypoints[2].DepartureSoC, rt.ArrivalSoC)
	}
	if w := rt.Waypoints[2]; w.ChargeLonger != "setup" || w.PlannedArrivalSoC != 40 || rt.Waypoints[1].ChargeLonger != "" {
		t.Errorf("the charge: longer %q planned %v", w.ChargeLonger, w.PlannedArrivalSoC)
	}
	if plan.Routes[0].Waypoints[2].ArrivalSoC != 40 {
		t.Error("the planner's plan was changed")
	}
}

// An unreached place is served without charge figures.
func TestPlannedWaypoint_NotReachedHasNoFigures(t *testing.T) {
	b, err := json.Marshal(rivian.PlannedWaypoint{NotReached: true, ChargeDurationSec: 1500})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`"ArrivalSoC":null`, `"DepartureSoC":null`, `"ChargeDurationSec":null`, `"NotReached":true`} {
		if !strings.Contains(string(b), want) {
			t.Errorf("%s not in %s", want, b)
		}
	}
}

// The served plan is priced, not the planner's; a route not got through has no price. All figures made up.
func TestPrice_ServedPlan(t *testing.T) {
	e := &planEnricher{}
	plan := &rivian.TripPlan{Routes: []rivian.TripRoute{{Waypoints: []rivian.PlannedWaypoint{{NotReached: true}}}}}
	got := e.price(plan, []tripadvice.CostEstimate{{Currency: "USD", DCFCSpendLow: 20, PricedStops: 1}})
	if got[0].Currency != "USD" || got[0].PricedStops != 0 || got[0].DCFCSpendLow != 0 {
		t.Errorf("price = %+v", got[0])
	}
}
