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

// Where the corrected plan would not get there, it is served with a longer charge before that leg, on a copy and with its price. All figures made up.
func TestCorrectedPlan_RaisesTheChargeBeforeALongLeg(t *testing.T) {
	plan := &rivian.TripPlan{Routes: []rivian.TripRoute{{DestinationReached: true, ArrivalSoC: 10, Waypoints: []rivian.PlannedWaypoint{
		{WaypointType: "origin", DepartureSoC: 90},
		{WaypointType: "DC_CHARGE_STATION", ArrivalSoC: 28, DepartureSoC: 62, DepartureReachableMeters: 310_000, ChargeDurationSec: 1020},
		{WaypointType: "destination", ArrivalSoC: 10},
	}}}}
	adj := computeTripWeatherAdjustment(context.Background(), plan, 90, 10, nil, nil, 1.22, nil, false)
	if adj == nil || adj.stranded || adj.Unreachable != nil || adj.BelowTarget {
		t.Fatalf("adjustment = %+v, want a plan that gets there", adj)
	}
	rt := correctedPlan(plan, adj).Routes[0]
	w := rt.Waypoints[1]
	if w.DepartureSoC != 74 || w.PlannedDepartureSoC != 62 || w.ChargeLonger != "setup" || w.ChargeDurationSec != 1020 || w.DepartureReachableMeters != 370_000 {
		t.Errorf("the charge = %+v", w)
	}
	if math.Abs(w.ArrivalSoC-(90-62*1.22)) > 1e-6 || w.PlannedArrivalSoC != 28 {
		t.Errorf("arrives at the charger with %v, planned %v", w.ArrivalSoC, w.PlannedArrivalSoC)
	}
	// 74 less 63.44 is within a point of the planner's 10, which stands everywhere.
	if !rt.DestinationReached || adj.FinalArrivalSoC != 10 || rt.ArrivalSoC != 10 {
		t.Errorf("the end = %+v, reached %v", rt.Waypoints[2], rt.DestinationReached)
	}
	kwh := tripadvice.EstimateRoute(&rt, tripadvice.Context{PackKWh: 100}).Breakdown[0].EnergyKWh
	if math.Abs(kwh-(74-w.ArrivalSoC)) > 1e-6 {
		t.Errorf("priced for %v kWh", kwh)
	}
	if p := plan.Routes[0].Waypoints[1]; p.DepartureSoC != 62 || p.DepartureReachableMeters != 310_000 {
		t.Error("the planner's plan was changed")
	}
}

// What helps is said with a figure where the start is the last charge, and never as more charge where a full one is not enough.
func TestTripWeatherAdjustment_WhatHelps(t *testing.T) {
	for _, tc := range []struct {
		from, leaveWith float64
		addStop         bool
	}{{60, 71, false}, {90, 0, true}} {
		plan := &rivian.TripPlan{Routes: []rivian.TripRoute{{DestinationReached: true, Waypoints: []rivian.PlannedWaypoint{
			{WaypointType: "origin", DepartureSoC: tc.from}, {WaypointType: "destination", ArrivalSoC: 10}}}}}
		u := computeTripWeatherAdjustment(context.Background(), plan, tc.from, 10, nil, nil, 1.22, nil, false).Unreachable
		if u == nil || u.LeaveWith != tc.leaveWith || u.AddStop != tc.addStop {
			t.Errorf("from %v: %+v", tc.from, u)
		}
	}
}

// The charge to leave with is for the way from the start, never put on a later leg that no charge at the start mends.
func TestTripWeatherAdjustment_LeaveWithIsForTheStart(t *testing.T) {
	plan := &rivian.TripPlan{Routes: []rivian.TripRoute{{DestinationReached: true, Waypoints: []rivian.PlannedWaypoint{
		{WaypointType: "origin", DepartureSoC: 60}, {WaypointType: "charging_station", ArrivalSoC: 14, DepartureSoC: 95}, {WaypointType: "destination", ArrivalSoC: 10}}}}}
	adj := computeTripWeatherAdjustment(context.Background(), plan, 60, 10, nil, nil, 1.22, nil, false)
	if u := adj.Unreachable; u == nil || u.Waypoint != 2 || u.LeaveWith != 0 || !u.AddStop || adj.LeaveWith != 0 {
		t.Errorf("%+v, leave with %v", u, adj.LeaveWith)
	}
}

// An alternative route's raised charge brings the truck's limit along: the page has only the plan's own adjustment to read it from.
func TestServe_LimitForAnAlternativeRoute(t *testing.T) {
	route := func(leave, end float64) rivian.TripRoute {
		return rivian.TripRoute{DestinationReached: true, ArrivalSoC: end, Waypoints: []rivian.PlannedWaypoint{
			{WaypointType: "origin", DepartureSoC: 90}, {WaypointType: "charging_station", ArrivalSoC: 50, DepartureSoC: leave}, {WaypointType: "destination", ArrivalSoC: end}}}
	}
	plan := &rivian.TripPlan{Routes: []rivian.TripRoute{route(80, 40), route(62, 10)}}
	e := &planEnricher{limitPct: 70, limitLoaded: true, profileMult: 1.22}
	first, _ := e.enrich(context.Background(), plan, 90, nil)
	if first == nil || first.ChargeLimitPct != 0 {
		t.Fatalf("the first route needs no raise: %+v", first)
	}
	out, _ := e.serve(context.Background(), plan, first, nil, 90, nil)
	if got := out.Routes[1].Waypoints[1].DepartureSoC; got <= 70 || first.ChargeLimitPct != 70 {
		t.Errorf("raised to %v, limit %v", got, first.ChargeLimitPct)
	}
}
