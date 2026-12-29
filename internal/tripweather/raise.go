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
	from := func(start float64) *Adjustment {
		return raise(start, waypoints, legs, targetArrivalSoC, baseMultiplier)
	}
	adj := from(startingSoC)
	if adj == nil {
		return nil
	}
	// The way the start's own charge has to cover: to the first charge, or the end.
	first := 1
	for first < len(waypoints)-1 && !waypoints[first].charges() {
		first++
	}
	if adj.Stranded && adj.StrandedLeg >= first {
		return adj // a later charge does not get there, whatever the truck starts with
	}
	var short []int
	for k := 1; k <= first; k++ {
		if adj.Stranded && k > adj.StrandedLeg || adj.short(waypoints, k, targetArrivalSoC) {
			short = append(short, k)
		}
	}
	if len(short) == 0 {
		return adj
	}
	for level := math.Floor(startingSoC) + 1; level <= fullSoC; level++ {
		more := from(level)
		if more.Stranded {
			continue
		}
		enough := !slices.ContainsFunc(short, func(k int) bool {
			keep, _ := reserve(waypoints, k, targetArrivalSoC)
			if level == fullSoC { // all there is: less than the reserve will do, nearly empty will not
				keep = math.Min(keep, stopFloor)
			}
			return more.raw[k-1] < keep-1e-6
		})
		if enough {
			adj.LeaveWith = level
			break
		}
	}
	return adj
}

// reserve is what the truck is to arrive with at waypoint k, and the arrival below which that is asked for.
func reserve(waypoints []Waypoint, k int, targetArrivalSoC float64) (keep, floor float64) {
	planned := waypoints[k].ArrivalSoC
	if k == len(waypoints)-1 {
		keep = math.Min(targetArrivalSoC, planned)
		return keep, keep
	}
	return math.Min(stopReserve, planned), math.Min(stopFloor, planned)
}

// short reports whether the truck does not get to waypoint k, or gets there with too little because of the correction.
func (a *Adjustment) short(waypoints []Waypoint, k int, targetArrivalSoC float64) bool {
	planned := waypoints[k].ArrivalSoC
	if planned <= 0 && k < len(waypoints)-1 {
		return false // no figure
	}
	if a.Stranded && a.StrandedLeg == k-1 {
		return true
	}
	// In whole percents, as the figures are shown.
	_, floor := reserve(waypoints, k, targetArrivalSoC)
	return math.Round(a.raw[k-1]) < math.Round(floor) && planned-a.raw[k-1] >= lostSoC
}

// raise is Raise without LeaveWith.
func raise(startingSoC float64, waypoints []Waypoint, legs []Leg, targetArrivalSoC, baseMultiplier float64) *Adjustment {
	adj := Adjust(startingSoC, waypoints, legs, targetArrivalSoC, baseMultiplier)
	if adj == nil {
		return nil
	}
	for k := 1; k < len(waypoints) && !(adj.Stranded && k-1 > adj.StrandedLeg); k++ {
		if !adj.short(waypoints, k, targetArrivalSoC) {
			continue
		}
		from := k - 1
		for from > 0 && !waypoints[from].charges() {
			from--
		}
		if from == 0 {
			continue // the start's: LeaveWith
		}
		got := adj.raw[k-1]
		keep, floor := reserve(waypoints, k, targetArrivalSoC)
		need := func(arrive float64) float64 { return math.Ceil(adj.have[from] + arrive - got - 1e-6) }
		if need(0) > fullSoC {
			continue
		}
		// Over fullSoC: it gets there, with less than the reserve.
		level := math.Min(math.Min(need(keep), math.Max(easySoC, need(floor))), fullSoC)
		if level <= adj.have[from] {
			continue
		}
		levels := make([]float64, len(waypoints))
		copy(levels, adj.Levels)
		levels[from] = level
		adj = adjust(startingSoC, waypoints, legs, targetArrivalSoC, baseMultiplier, levels)
	}
	return adj
}

// Raised reports whether a charge was raised.
func (a *Adjustment) Raised() bool {
	return slices.ContainsFunc(a.Levels, func(l float64) bool { return l > 0 })
}
