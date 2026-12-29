package tripweather

import (
	"math"
	"slices"
)

const (
	// easySoC is how far a charge is raised without a second thought: above it a fast charge slows down a lot.
	easySoC = 80.0
	fullSoC = 100.0
	// stopReserve is the most the truck is to arrive with at a charging stop. Less where the plan itself arrives with less.
	stopReserve = 10.0
	// stopFloor is the arrival at a charging stop from which the charge before it is raised, and from which it is worth going over
	// easySoC. The planner's page warns below it as well (STOP_FLOOR_PCT).
	stopFloor = 5.0
	// lostSoC is how much of the plan's own arrival the correction must take for it to be the reason.
	lostSoC = 2.0
)

// Raise is Adjust for a truck that charges as far as it has to. Where a corrected leg is not covered, or arrives at a charging stop below
// stopFloor or at the end below the target, the last charge before it is raised by what is missing to the plan's reserve. The raised
// levels are in Levels, and every figure is worked out from them.
//
// Raising a charge further back would not help: what counts is the level the truck leaves its last charge with, whatever it came with.
//
// A leg that not even a full charge covers stays as Adjust has it. Where the start is the last charge, LeaveWith is what it takes.
func Raise(startingSoC float64, waypoints []Waypoint, legs []Leg, targetArrivalSoC, baseMultiplier float64) *Adjustment {
	adj := Adjust(startingSoC, waypoints, legs, targetArrivalSoC, baseMultiplier)
	if adj == nil {
		return nil
	}
	leaveWith := 0.0
	for k := 1; k < len(waypoints); k++ {
		last := k == len(waypoints)-1
		planned := waypoints[k].ArrivalSoC
		if planned <= 0 {
			continue
		}
		stranded := adj.Stranded && adj.StrandedLeg == k-1
		got := adj.raw[k-1]
		reserve, floor := math.Min(stopReserve, planned), math.Min(stopFloor, planned)
		if last {
			reserve = math.Min(targetArrivalSoC, planned)
			floor = reserve
		}
		// In whole percents, as the figures are shown.
		if !stranded && (math.Round(got) >= math.Round(floor) || planned-got < lostSoC) {
			continue
		}
		from := k - 1
		for from > 0 && !waypoints[from].charges() {
			from--
		}
		need := func(arrive float64) float64 { return math.Ceil(adj.have[from] + arrive - got - 1e-6) }
		if from == 0 {
			if n := need(reserve); n <= fullSoC && leaveWith == 0 {
				leaveWith = n
			}
			if stranded {
				break
			}
			continue
		}
		level := math.Min(need(reserve), math.Max(easySoC, need(floor)))
		if level > fullSoC {
			if need(0) > fullSoC {
				if stranded {
					break
				}
				continue
			}
			level = fullSoC // it gets there, with less than the reserve
		}
		if level <= adj.have[from] {
			continue
		}
		levels := make([]float64, len(waypoints))
		copy(levels, adj.Levels)
		levels[from] = level
		adj = adjust(startingSoC, waypoints, legs, targetArrivalSoC, baseMultiplier, levels)
	}
	adj.LeaveWith = leaveWith
	return adj
}

// Raised reports whether a charge was raised.
func (a *Adjustment) Raised() bool {
	return slices.ContainsFunc(a.Levels, func(l float64) bool { return l > 0 })
}
