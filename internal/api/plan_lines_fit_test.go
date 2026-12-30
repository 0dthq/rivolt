package api

import (
	"encoding/json"
	"math"
	"testing"

	"github.com/apohor/rivolt/internal/maps"
	"github.com/apohor/rivolt/internal/rivian"
	"github.com/apohor/rivolt/internal/tripmultiday"
)

// Days of nothing but bends would be too heavy to save: their lines get coarser until they fit, and still run through every stop. Days that
// fit keep their lines to the letter.
func TestFitDayLines(t *testing.T) {
	bends := func(n int) (string, []rivian.PlannedWaypoint) {
		line := make([][2]float64, n)
		for i := range line {
			line[i] = [2]float64{40 + float64(i)*0.0004, -100 + 0.0003*math.Sin(float64(i))}
		}
		at := func(i int) rivian.PlannedWaypoint {
			return rivian.PlannedWaypoint{Latitude: line[i][0], Longitude: line[i][1]}
		}
		return maps.EncodePolyline6(line), []rivian.PlannedWaypoint{at(0), at(n / 3), at(n / 2), at(n - 1)}
	}
	trip := func(points int) []tripPlanMultidayDay {
		days := make([]tripPlanMultidayDay, tripmultiday.MaxDays)
		for i := range days {
			g, w := bends(points)
			days[i].Plan = &rivian.TripPlan{Routes: []rivian.TripRoute{{Geometry: g, GeometryPrecision: 6, Waypoints: w}}}
		}
		return days
	}
	size := func(days []tripPlanMultidayDay) int {
		b, err := json.Marshal(days)
		if err != nil {
			t.Fatal(err)
		}
		return len(b)
	}

	small := trip(1000)
	before := small[0].Plan.Routes[0].Geometry
	if fitDayLines(small); small[0].Plan.Routes[0].Geometry != before {
		t.Error("days that fit were thinned")
	}
	big := trip(14000)
	was := size(big)
	fitDayLines(big)
	if now := size(big); was <= savedTripMaxBytes || now > dayLinesRoom {
		t.Fatalf("%d bytes became %d", was, now)
	}
	for i, d := range big {
		r := d.Plan.Routes[0]
		if got := len(legsOf(maps.DecodePolyline6(r.Geometry), r.Waypoints)); got != len(r.Waypoints)-1 {
			t.Fatalf("day %d: the line runs through %d of 3 legs' ends", i+1, got)
		}
	}
	fitDayLines([]tripPlanMultidayDay{{}, {Day: tripmultiday.Day{Plan: &rivian.TripPlan{}}}})
}
