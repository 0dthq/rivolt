package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/apohor/rivolt/internal/rivian"
	"github.com/apohor/rivolt/internal/tripmultiday"
	"github.com/apohor/rivolt/internal/zonelookup"
)

// The zone rule of the trip planner, the same for a start, a night and an arrival: a time belongs to the clock of the place it happens
// at. The zone is looked up offline from the place (zonelookup); a place that names none leaves the caller's own reading in use.

const (
	tripsZonesPerMin = 60
	// maxZonePoints covers a trip's start, its stops and its end.
	maxZonePoints = 25
	// wallTimeLayout is a date and time as read off a clock, with no zone: what a date-time field gives.
	wallTimeLayout = "2006-01-02T15:04"
)

// nameStopZones sets each stop's zone on a plan, so its times are shown on the clock there. The plan is changed in place: pass a labelled
// copy, never the planner's own.
func nameStopZones(plan *rivian.TripPlan) *rivian.TripPlan {
	if plan == nil {
		return nil
	}
	for _, r := range plan.Routes {
		for i := range r.Waypoints {
			r.Waypoints[i].Zone = zonelookup.For(r.Waypoints[i].Latitude, r.Waypoints[i].Longitude)
		}
	}
	return plan
}

// zoneAt is the zone at a place, the one the plan names there; nil when the place names none.
func zoneAt(w tripmultiday.Waypoint) *time.Location {
	name := zonelookup.For(w.Latitude, w.Longitude)
	if name == "" {
		return nil
	}
	l, err := time.LoadLocation(name)
	if err != nil {
		return nil
	}
	return l
}

// departureOf is when a trip leaves. wall ("2027-01-20T08:00") is read on the clock at the start and wins; moment (RFC 3339) is for a
// client that sends no wall time (an installed app: exactly the moment it always was) and for a start that names no zone. The zero time
// means the request names no departure. Days the clocks change: tripmultiday.ClockTime.
func departureOf(wall, moment string, start tripmultiday.Waypoint) (time.Time, error) {
	var at time.Time
	if moment != "" {
		t, err := time.Parse(time.RFC3339, moment)
		if err != nil {
			return time.Time{}, errors.New("must be an RFC 3339 time")
		}
		at = t
	}
	if wall == "" {
		return at, nil
	}
	read, err := time.Parse(wallTimeLayout, wall)
	if err != nil {
		return time.Time{}, errors.New("must be a local time like 2027-01-20T08:00")
	}
	loc := zoneAt(start)
	if loc == nil {
		if at.IsZero() {
			return time.Time{}, errors.New("needs a moment too: the start names no time zone")
		}
		return at, nil
	}
	return tripmultiday.ClockTime(read, loc), nil
}

type tripZonesRequest struct {
	Points []tripPoint `json:"points"`
}

// handleTripZones names the zone at each point, "" where there is none, so the planner can say whose clock a time is on before there is
// a plan. Computed from the request alone: nothing is stored, logged or sent on.
func handleTripZones(w http.ResponseWriter, r *http.Request) {
	var req tripZonesRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&req); err != nil {
		badRequest(w, "invalid body")
		return
	}
	if len(req.Points) == 0 || len(req.Points) > maxZonePoints {
		badRequest(w, "1 to 25 points required")
		return
	}
	zones := make([]string, len(req.Points))
	for i, p := range req.Points {
		wp := p.waypoint()
		zones[i] = zonelookup.For(wp.Latitude, wp.Longitude)
	}
	writeJSON(w, http.StatusOK, map[string]any{"zones": zones})
}
