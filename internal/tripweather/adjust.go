// Package tripweather corrects a trip plan's per-waypoint SoC curve for
// conditions its planner did not count.
//
// Which those are depends on the planner. Rivian's takes no weather in the
// request, but its figures follow the temperature and the wind on the road at
// the departure it is asked for (measured December 2026): counting them here
// again would count them twice, so a plan from Rivian is corrected with
// NotCountedByRivian's part of the weather only. Our own planners (the demo's
// and preview's, TripPlan.Simulated) know no weather and get all of it.
//
// Adjust takes the plan's waypoint sequence plus a parallel slice of
// per-leg weather snapshots, applies an energy multiplier per leg,
// and re-runs the cumulative SoC subtraction. The output mirrors the
// input shape (corrected ArrivalSoC per waypoint) plus a top-level
// flag for whether the corrected final arrival is below the user's
// target floor.
//
// The multiplier model lives here as pure functions so it can be
// unit-tested without booting Postgres or hitting Open-Meteo. See
// docs/ROADMAP.md "Weather-aware range adjustment" for what's in v1
// and what's deferred.
package tripweather

import (
	"math"

	"github.com/apohor/rivolt/internal/weather"
)

// Leg is the input shape for one driving segment between two
// waypoints. Multiplier is computed from Weather; callers may pass
// a nil Weather to signal "no snapshot available" — that leg gets a
// pass-through multiplier of 1.0.
type Leg struct {
	Weather *weather.Snapshot
}

// Adjustment is the output. AdjustedArrivalSoC[i] is the corrected arrival at
// waypoint i+1 (the origin has none), in percent, and Multipliers[i] the
// multiplier of the leg that ends there.
type Adjustment struct {
	AdjustedArrivalSoC []float64
	Multipliers        []float64
	// BelowTarget is true when the final corrected arrival SoC is
	// below TargetArrivalSoCPercent. Caller renders the warning chip
	// based on this single boolean — keeps the SPA decision local.
	BelowTarget bool
	// Stranded is true when the corrected charge does not cover some leg.
	Stranded bool
	// StrandedLeg is the first leg not covered; only meaningful when Stranded.
	StrandedLeg int
	// FinalArrivalSoC is a convenience alias for the last entry of
	// AdjustedArrivalSoC so callers don't have to index.
	FinalArrivalSoC float64
	// Levels are the charges Raise changed, by waypoint: the level the truck is to charge to there, 0 where the plan's stands. nil from Adjust.
	Levels []float64
	// LeaveWith is the charge to start with when the way to the first charge (or the end) is too long for the one it has. With it the truck
	// gets all the way. 0 when that is not what is wrong, or more charge at the start does not mend it.
	LeaveWith float64

	raw  []float64 // like AdjustedArrivalSoC, but below nothing where the truck does not get there
	have []float64 // what the truck leaves each waypoint with
}

// Multiplier returns the per-leg energy multiplier for the given
// weather snapshot. A return value of 1.0 means "no adjustment";
// 1.15 means "this leg needs 15% more energy than Rivian planned".
//
// Model (see docs/ROADMAP.md for the underlying empirical sources):
//
//	cold:    1 + 0.008 * max(0, 21 - apparent_temp_C)   // 30% loss at -7C
//	heat:    1 + 0.004 * max(0, apparent_temp_C - 27)   // A/C draw
//	wind:    1 + 0.012 * clamp(headwind_kph, -30, 30)   // drag, symmetric
//	wet:     × 1.05 when precip_mm > 0.5                // coarse on/off
//
// Factors are multiplicative so a cold + headwind + wet leg compounds.
// nil snapshot returns 1.0.
func Multiplier(s *weather.Snapshot) float64 {
	if s == nil {
		return 1.0
	}
	m := 1.0
	if temp, ok := feels(s); ok {
		if temp < 21 {
			m *= 1 + 0.008*(21-temp)
		}
		if temp > 27 {
			m *= 1 + 0.004*(temp-27)
		}
	}
	if s.HasHeadwind {
		hw := s.HeadwindKPH
		if hw > 30 {
			hw = 30
		} else if hw < -30 {
			hw = -30
		}
		m *= 1 + 0.012*hw
	}
	if s.HasPrecip && s.PrecipMM > 0.5 {
		m *= 1.05
	}
	// Floor at 0.7 — pathological combinations of cold + tailwind
	// otherwise produce free-energy multipliers that aren't real.
	if m < 0.7 {
		m = 0.7
	}
	return m
}

// NotCountedByRivian is the part of a leg's weather that Rivian's own figures
// are not known to hold: rain and snow. Temperature and wind are left out. This
// is the one place that decides it.
func NotCountedByRivian(s *weather.Snapshot) *weather.Snapshot {
	if s == nil {
		return nil
	}
	return &weather.Snapshot{HasPrecip: s.HasPrecip, PrecipMM: s.PrecipMM, HasConditions: s.HasConditions, Conditions: s.Conditions}
}

// Waypoint is what the plan says about one place on the route, in percent: the
// charge the truck arrives with and the charge it leaves with. 0 is also what
// a missing figure reads as.
type Waypoint struct {
	ArrivalSoC   float64
	DepartureSoC float64
}

// chargeSoC is the rise at a place, in percent, from which it counts as a
// charge; less is a figure's noise.
const chargeSoC = 0.5

// charges reports whether the plan charges here.
func (w Waypoint) charges() bool { return w.ArrivalSoC > 0 && w.DepartureSoC > w.ArrivalSoC+chargeSoC }

// The weather is named only when a person on the road would call it that.
const (
	coldC       = 5.0  // at or below: "cold" (41 °F)
	heatC       = 30.0 // at or above: "heat" (86 °F)
	headwindKPH = 15.0
	rainMM      = 0.5
)

// Cause names what adds most to the energy over these legs: "cold", "heat",
// "headwind", "rain" or "snow"; "weather" when none of them stands out. weights is what
// each leg uses (its planned charge), in the legs' order.
func Cause(snaps []*weather.Snapshot, weights []float64) string {
	total := map[string]float64{}
	for i, s := range snaps {
		if s == nil || i >= len(weights) || weights[i] <= 0 {
			continue
		}
		w := weights[i]
		if temp, ok := feels(s); ok {
			switch {
			case temp <= coldC:
				total["cold"] += w * 0.008 * (21 - temp)
			case temp >= heatC:
				total["heat"] += w * 0.004 * (temp - 27)
			}
		}
		if s.HasHeadwind && s.HeadwindKPH >= headwindKPH {
			total["headwind"] += w * 0.012 * math.Min(s.HeadwindKPH, 30)
		}
		if s.HasPrecip && s.PrecipMM > rainMM {
			wet := "rain"
			if s.Snowing() {
				wet = "snow"
			}
			total[wet] += w * 0.05
		}
	}
	cause, most := "weather", 0.0
	for _, name := range []string{"cold", "heat", "headwind", "rain", "snow"} {
		if total[name] > most {
			cause, most = name, total[name]
		}
	}
	return cause
}

// feels is the temperature the model reads: the apparent one (it has the wind
// chill), else the air's.
func feels(s *weather.Snapshot) (float64, bool) {
	switch {
	case s.HasApparent:
		return s.ApparentTempC, true
	case s.HasTemp:
		return s.TempC, true
	}
	return 0, false
}

// Adjust drives the plan again with each leg's energy scaled. waypoints are the
// plan's places in order, the origin first; len(legs) must be one less, leg i
// ending at waypoint i+1.
//
// A leg uses what the plan says the truck left the place before with, less what
// it arrives with: that, and only that, is scaled. At a charge the truck leaves
// with the plan's departure figure (it charges to the level the plan names, so
// a cold leg costs charging time, which is not counted here), or with what it
// has if that is already more. A place without a charge changes nothing.
//
// A leg the corrected charge does not cover ends at 0, and so does everything
// after it: the plan's later charges are no use to a truck that has not got
// there.
//
// baseMultiplier is a trip-wide multiplier applied to every leg on top of its
// weather multiplier (the profile correction, internal/tripprofile); 1.0 when
// there is none. BelowTarget is true when the corrected final arrival is below
// targetArrivalSoC.
func Adjust(startingSoC float64, waypoints []Waypoint, legs []Leg, targetArrivalSoC, baseMultiplier float64) *Adjustment {
	return adjust(startingSoC, waypoints, legs, targetArrivalSoC, baseMultiplier, nil)
}

// adjust is Adjust with the charges in levels (by waypoint, 0 for the plan's own) in place of the plan's.
func adjust(startingSoC float64, waypoints []Waypoint, legs []Leg, targetArrivalSoC, baseMultiplier float64, levels []float64) *Adjustment {
	if len(waypoints) < 2 || len(legs) != len(waypoints)-1 {
		return nil
	}
	if baseMultiplier <= 0 {
		baseMultiplier = 1.0
	}
	out := &Adjustment{
		AdjustedArrivalSoC: make([]float64, len(legs)),
		Multipliers:        make([]float64, len(legs)),
		Levels:             levels,
		raw:                make([]float64, len(legs)),
		have:               make([]float64, len(waypoints)),
	}
	out.have[0] = startingSoC
	left := waypoints[0].DepartureSoC // what the plan says the truck left the last place with
	if left <= 0 {
		left = startingSoC
	}
	have := startingSoC // what it really left with
	stranded := false
	for i, w := range waypoints[1:] {
		mult := Multiplier(legs[i].Weather) * baseMultiplier
		out.Multipliers[i] = mult
		last := i == len(legs)-1
		// A place on the way with no figures at all: the leg runs on to the next one.
		if stranded || (!last && w.ArrivalSoC <= 0 && w.DepartureSoC <= 0) {
			continue
		}
		// No arrival figure where the truck leaves with one: this leg cannot be
		// read. What was already lost stays lost.
		if !last && w.ArrivalSoC <= 0 {
			left, have = w.DepartureSoC, math.Max(0, w.DepartureSoC-math.Max(0, left-have))
			out.have[i+1] = have
			continue
		}
		var arrive float64
		if used := left - w.ArrivalSoC; used >= 0 {
			arrive = have - used*mult
		} else {
			// The plan arrives with more than it left with, so a figure is missing
			// on the way: what was already lost stays lost.
			arrive = w.ArrivalSoC - math.Max(0, left-have)
		}
		out.raw[i] = arrive
		if arrive < 0 {
			stranded, out.StrandedLeg = true, i
			continue
		}
		out.AdjustedArrivalSoC[i] = arrive
		switch {
		case w.DepartureSoC <= 0: // no departure figure: take it as no charge
			left, have = w.ArrivalSoC, arrive
		case w.charges():
			left, have = w.DepartureSoC, math.Max(w.DepartureSoC, arrive)
			if levels != nil {
				have = math.Max(have, levels[i+1])
			}
		default:
			left, have = w.DepartureSoC, math.Max(0, arrive-math.Max(0, w.ArrivalSoC-w.DepartureSoC))
		}
		out.have[i+1] = have
	}
	out.FinalArrivalSoC = out.AdjustedArrivalSoC[len(out.AdjustedArrivalSoC)-1]
	out.Stranded = stranded
	out.BelowTarget = stranded || out.FinalArrivalSoC < targetArrivalSoC
	return out
}

// roundTo is a small helper used in tests to compare floats with a
// finite precision; not exported because callers should use
// reflect.DeepEqual via the test helpers in adjust_test.go.
func roundTo(v float64, places int) float64 {
	p := math.Pow10(places)
	return math.Round(v*p) / p
}
