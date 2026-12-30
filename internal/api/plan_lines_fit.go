package api

import (
	"encoding/json"
	"math"

	"github.com/apohor/rivolt/internal/maps"
	"github.com/apohor/rivolt/internal/rivian"
)

// dayLinesRoom is what the days of an answer may weigh: the saved trip's limit less room for the request and the form, which are saved with
// them and hold every place twice.
const dayLinesRoom = savedTripMaxBytes - 48<<10

// fitDayLines thins the road lines of a multi-day answer until its days fit what a saved trip may weigh. A trip is saved with every day as it
// was served, line included, so an answer over the limit is one a person can plan and not save. It runs last, on the days as they are sent.
// Even the longest trip fits as it is on ordinary roads; this is for days of very winding ones. The plans are changed in place, so they must
// be the answer's own.
func fitDayLines(days []tripPlanMultidayDay) {
	full := make([]string, len(days))
	for i, d := range days {
		if d.Plan != nil && len(d.Plan.Routes) > 0 {
			full[i] = d.Plan.Routes[0].Geometry
		}
	}
	for tol := 2 * geometryToleranceM; tol <= 48; tol *= 2 {
		if b, err := json.Marshal(days); err != nil || len(b) <= dayLinesRoom {
			return
		}
		for i := range days {
			if full[i] != "" {
				r := &days[i].Plan.Routes[0]
				r.Geometry = maps.EncodePolyline6(maps.JoinLegs(maps.SimplifyLegs(legsOf(maps.DecodePolyline6(full[i]), r.Waypoints), tol, maxGeometryPoints)))
			}
		}
	}
}

// legsOf cuts a served line at its stops, which are points of it, so that thinning keeps them.
func legsOf(line [][2]float64, stops []rivian.PlannedWaypoint) [][][2]float64 {
	var legs [][][2]float64
	from := 0
	for _, s := range stops {
		for i := from + 1; i < len(line)-1; i++ {
			if math.Abs(line[i][0]-s.Latitude) < 2e-6 && math.Abs(line[i][1]-s.Longitude) < 2e-6 {
				legs, from = append(legs, line[from:i+1]), i
				break
			}
		}
	}
	return append(legs, line[from:])
}
