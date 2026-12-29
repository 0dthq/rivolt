package tripweather

import (
	"math"
	"slices"
	"testing"
)

// The base factor stands in for the cold. All plans are made up.
func TestRaise(t *testing.T) {
	const m = 1.22
	for _, tc := range []struct {
		name         string
		from, target float64
		points       []Waypoint
		levels       []float64 // nil: no charge raised
		arrive       []float64
		leaveWith    float64
		stranded     bool
	}{
		{"covered: nothing is raised", 90, 10, []Waypoint{start(90), charge(50, 80), end(40)}, nil, []float64{90 - 40*m, 80 - 40*m}, 0, false},
		{"a leg not covered: as far as it and the target need", 90, 10, []Waypoint{start(90), charge(28, 62), end(10)},
			[]float64{0, 74, 0}, []float64{90 - 62*m, 74 - 52*m}, 0, false},
		{"under the target at the end", 90, 10, []Waypoint{start(90), charge(50, 60), end(15)},
			[]float64{0, 65, 0}, []float64{90 - 40*m, 65 - 45*m}, 0, false},
		{"a stop at 5% or more is left alone", 90, 10, []Waypoint{start(90), charge(50, 60), charge(20, 60), end(30)}, nil,
			[]float64{90 - 40*m, 60 - 40*m, 60 - 30*m}, 0, false},
		{"a stop nearly empty: to the plan's own reserve there", 90, 10, []Waypoint{start(90), charge(50, 60), charge(12, 70), end(40)},
			[]float64{0, 69, 0, 0}, []float64{90 - 40*m, 69 - 48*m, 70 - 30*m}, 0, false},
		{"each charge for its own way", 90, 10, []Waypoint{start(90), charge(40, 60), charge(8, 58), end(10)},
			[]float64{0, 72, 69, 0}, []float64{90 - 50*m, 72 - 52*m, 69 - 48*m}, 0, false},
		{"past a place without a charge", 90, 10, []Waypoint{start(90), charge(40, 60), drive(35), end(10)},
			[]float64{0, 71, 0, 0}, []float64{90 - 50*m, 71 - 25*m, 71 - 50*m}, 0, false},
		{"over 80% for the target at the end", 90, 10, []Waypoint{start(90), charge(40, 75), end(12)},
			[]float64{0, 87, 0}, []float64{90 - 50*m, 87 - 63*m}, 0, false},
		{"over 80% only as far as it has to for a stop", 90, 10, []Waypoint{start(90), charge(40, 72), charge(10, 70), end(40)},
			[]float64{0, 81, 0, 0}, []float64{90 - 50*m, 81 - 62*m, 70 - 30*m}, 0, false},
		{"a full charge gets there under the target", 90, 20, []Waypoint{start(90), charge(40, 96), end(20)},
			[]float64{0, 100, 0}, []float64{90 - 50*m, 100 - 76*m}, 0, false},
		{"not even a full charge", 90, 10, []Waypoint{start(90), charge(40, 95), end(10)}, nil, []float64{90 - 50*m, 0}, 0, true},
		{"the start is the last charge", 60, 10, []Waypoint{start(60), end(10)}, nil, []float64{0}, 71, true},
		{"the start is the last charge, and too little arrives", 60, 10, []Waypoint{start(60), end(14)}, nil, []float64{60 - 46*m}, 67, false},
		{"a full charge at the start gets there under the target", 90, 10, []Waypoint{start(90), end(13)}, nil, []float64{0}, 100, true},
		{"a later leg is the one too long: no charge at the start mends it", 60, 10, []Waypoint{start(60), charge(14, 95), end(10)}, nil,
			[]float64{60 - 46*m, 0}, 0, true},
		{"both the start and a later leg too long", 60, 10, []Waypoint{start(60), charge(10, 95), end(10)}, nil, []float64{0, 0}, 0, true},
		{"as far as the first charge, past a stop of one's own", 80, 10, []Waypoint{start(80), drive(20), end(10)}, nil,
			[]float64{80 - 60*m, 0}, 96, true},
		{"the plan arrives with nothing", 90, 10, []Waypoint{start(90), charge(50, 60), end(0)}, []float64{0, 74, 0}, []float64{90 - 40*m, 74 - 60*m}, 0, false},
		{"the start would need more than a full charge", 90, 10, []Waypoint{start(98), end(12)}, nil, []float64{0}, 0, true},
		{"a full charge at the start would arrive nearly empty", 90, 10, []Waypoint{start(90), end(12)}, nil, []float64{0}, 0, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			adj := Raise(tc.from, tc.points, make([]Leg, len(tc.points)-1), tc.target, m)
			if !slices.Equal(adj.Levels, tc.levels) || adj.LeaveWith != tc.leaveWith || adj.Stranded != tc.stranded {
				t.Fatalf("levels %v leave with %v stranded %v, want %v %v %v (arrivals %v)", adj.Levels, adj.LeaveWith, adj.Stranded, tc.levels, tc.leaveWith, tc.stranded, adj.AdjustedArrivalSoC)
			}
			for i, want := range tc.arrive {
				if math.Abs(adj.AdjustedArrivalSoC[i]-want) > 1e-6 {
					t.Errorf("waypoint %d: %.2f want %.2f", i+1, adj.AdjustedArrivalSoC[i], want)
				}
			}
		})
	}
}
