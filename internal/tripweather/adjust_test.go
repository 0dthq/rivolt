package tripweather

import (
	"math"
	"testing"

	"github.com/apohor/rivolt/internal/weather"
)

func TestMultiplier_NilAndPassthrough(t *testing.T) {
	if m := Multiplier(nil); m != 1.0 {
		t.Errorf("nil snapshot: got %v want 1.0", m)
	}
	// Neutral conditions: 21C, no wind, no precip.
	s := &weather.Snapshot{HasApparent: true, ApparentTempC: 21, HasHeadwind: true, HeadwindKPH: 0}
	if m := Multiplier(s); m != 1.0 {
		t.Errorf("neutral: got %v want 1.0", m)
	}
}

func TestMultiplier_ColdDerate(t *testing.T) {
	// 0C apparent → 1 + 0.008 * 21 = 1.168
	s := &weather.Snapshot{HasApparent: true, ApparentTempC: 0}
	if got := roundTo(Multiplier(s), 3); got != 1.168 {
		t.Errorf("0C: got %v want 1.168", got)
	}
	// -7C apparent → 1 + 0.008 * 28 = 1.224 (matches the ~22% loss anchor)
	s.ApparentTempC = -7
	if got := roundTo(Multiplier(s), 3); got != 1.224 {
		t.Errorf("-7C: got %v want 1.224", got)
	}
	// Falls back to TempC when ApparentTempC isn't reported.
	s2 := &weather.Snapshot{HasTemp: true, TempC: 0}
	if got := roundTo(Multiplier(s2), 3); got != 1.168 {
		t.Errorf("TempC fallback: got %v want 1.168", got)
	}
}

func TestMultiplier_HeatDerate(t *testing.T) {
	// 37C → 1 + 0.004 * 10 = 1.04 (A/C is cheaper than cabin heat — by design).
	s := &weather.Snapshot{HasApparent: true, ApparentTempC: 37}
	if got := roundTo(Multiplier(s), 3); got != 1.04 {
		t.Errorf("37C: got %v want 1.04", got)
	}
	// 27C is the boundary — exactly at the threshold should pass through.
	s.ApparentTempC = 27
	if got := Multiplier(s); got != 1.0 {
		t.Errorf("27C boundary: got %v want 1.0", got)
	}
}

func TestMultiplier_HeadwindAndTailwind(t *testing.T) {
	// +20 kph headwind → 1 + 0.012 * 20 = 1.24
	s := &weather.Snapshot{HasHeadwind: true, HeadwindKPH: 20}
	if got := roundTo(Multiplier(s), 3); got != 1.24 {
		t.Errorf("headwind 20: got %v want 1.24", got)
	}
	// -20 kph (tailwind) → 1 - 0.012 * 20 = 0.76
	s.HeadwindKPH = -20
	if got := roundTo(Multiplier(s), 3); got != 0.76 {
		t.Errorf("tailwind 20: got %v want 0.76", got)
	}
	// Clamped at ±30: a 50 kph headwind reads as 30.
	s.HeadwindKPH = 50
	if got := roundTo(Multiplier(s), 3); got != 1.36 {
		t.Errorf("headwind clamp: got %v want 1.36", got)
	}
}

func TestMultiplier_Precip(t *testing.T) {
	// 0.3 mm is below threshold — no adjustment.
	s := &weather.Snapshot{HasPrecip: true, PrecipMM: 0.3}
	if got := Multiplier(s); got != 1.0 {
		t.Errorf("trace precip: got %v want 1.0", got)
	}
	// 1.0 mm crosses the on/off threshold.
	s.PrecipMM = 1.0
	if got := roundTo(Multiplier(s), 3); got != 1.05 {
		t.Errorf("wet: got %v want 1.05", got)
	}
}

func TestMultiplier_Compounds(t *testing.T) {
	// 0C apparent + 20 kph head + wet → 1.168 * 1.24 * 1.05 ≈ 1.521
	s := &weather.Snapshot{
		HasApparent: true, ApparentTempC: 0,
		HasHeadwind: true, HeadwindKPH: 20,
		HasPrecip: true, PrecipMM: 2,
	}
	got := Multiplier(s)
	want := 1.168 * 1.24 * 1.05
	if math.Abs(got-want) > 1e-3 {
		t.Errorf("compound: got %v want ~%v", got, want)
	}
}

func TestMultiplier_Floor(t *testing.T) {
	// Pathological tailwind alone can't reach 0.7 (min is 0.64), but a
	// hot tailwind day shouldn't go free-energy below 0.7.
	s := &weather.Snapshot{HasHeadwind: true, HeadwindKPH: -30}
	if got := Multiplier(s); got < 0.7 || got > 0.7+1e-9 {
		// Verify floor pin at exactly 0.7 — math says 1 - 0.012*30 = 0.64.
		if got != 0.7 {
			t.Errorf("floor: got %v want 0.7", got)
		}
	}
}

// Made-up plans. drive is a place passed with no charge, charge one the truck leaves fuller than it came.
func start(soc float64) Waypoint { return Waypoint{DepartureSoC: soc} }
func drive(soc float64) Waypoint { return Waypoint{ArrivalSoC: soc, DepartureSoC: soc} }
func charge(arrive, depart float64) Waypoint {
	return Waypoint{ArrivalSoC: arrive, DepartureSoC: depart}
}
func end(soc float64) Waypoint { return Waypoint{ArrivalSoC: soc} }

func TestAdjust(t *testing.T) {
	cold := &weather.Snapshot{HasApparent: true, ApparentTempC: 2}
	hot := &weather.Snapshot{HasApparent: true, ApparentTempC: 37}
	tail := &weather.Snapshot{HasHeadwind: true, HeadwindKPH: -10}
	mild := &weather.Snapshot{HasApparent: true, ApparentTempC: 22}
	c, h, w := Multiplier(cold), Multiplier(hot), Multiplier(tail)
	for _, tc := range []struct {
		name   string
		points []Waypoint
		legs   []*weather.Snapshot
		want   []float64
		below  bool // against a 10% target
	}{
		{"no correction leaves the plan as it is", []Waypoint{start(80), charge(20, 70), end(30)}, []*weather.Snapshot{mild, mild}, []float64{20, 30}, false},
		{"no weather on a leg leaves that leg as planned", []Waypoint{start(80), drive(50), end(25)}, []*weather.Snapshot{cold, nil}, []float64{80 - 30*c, 80 - 30*c - 25}, false},
		{"cold, arriving higher than at the charger", []Waypoint{start(45), charge(40, 80), end(44)}, []*weather.Snapshot{cold, cold}, []float64{45 - 5*c, 80 - 36*c}, false},
		{"cold, arriving lower than at the charger", []Waypoint{start(85), charge(20, 70), end(15)}, []*weather.Snapshot{cold, cold}, []float64{85 - 65*c, 70 - 55*c}, true},
		{"heat", []Waypoint{start(90), charge(15, 65), end(20)}, []*weather.Snapshot{hot, hot}, []float64{90 - 75*h, 65 - 45*h}, false},
		{"tailwind", []Waypoint{start(90), charge(15, 65), end(20)}, []*weather.Snapshot{tail, tail}, []float64{90 - 75*w, 65 - 45*w}, false},
		{"tailwind past the plan's charge level: the truck keeps what it has", []Waypoint{start(90), charge(60, 62), end(20)}, []*weather.Snapshot{tail, tail}, []float64{90 - 30*w, (90 - 30*w) - 42*w}, false},
		{"several stops", []Waypoint{start(90), charge(20, 70), charge(18, 75), end(22)}, []*weather.Snapshot{cold, cold, cold}, []float64{90 - 70*c, 70 - 52*c, 75 - 53*c}, false},
		{"a night at a hotel", []Waypoint{start(60), charge(25, 100), end(48)}, []*weather.Snapshot{cold, cold}, []float64{60 - 35*c, 100 - 52*c}, false},
		{"a stop without charging carries the correction", []Waypoint{start(80), drive(55), end(30)}, []*weather.Snapshot{cold, cold}, []float64{80 - 25*c, 80 - 50*c}, false},
		{"a leg below nothing is not rescued by the charge after it", []Waypoint{start(80), charge(5, 70), end(40)}, []*weather.Snapshot{cold, cold}, []float64{0, 0}, true},
		{"the last leg below nothing", []Waypoint{start(50), end(4)}, []*weather.Snapshot{cold}, []float64{0}, true},
		{"a place with no figures: the leg runs on", []Waypoint{start(80), {}, end(30)}, []*weather.Snapshot{cold, cold}, []float64{0, 80 - 50*c}, false},
		{"no departure figure where it did not charge", []Waypoint{start(80), {ArrivalSoC: 55}, end(30)}, []*weather.Snapshot{cold, cold}, []float64{80 - 25*c, 80 - 50*c}, false},
		{"no departure figure at a charge: what was lost stays lost", []Waypoint{start(80), {ArrivalSoC: 30}, end(50)}, []*weather.Snapshot{cold, cold}, []float64{80 - 50*c, 50 - 50*(c-1)}, false},
		{"a rise too small to be a charge changes nothing", []Waypoint{start(80), charge(55, 55.2), end(30)}, []*weather.Snapshot{cold, cold}, []float64{80 - 25*c, 80 - 25*c - 25.2*c}, false},
		{"no arrival figure at a charge: that leg cannot be read", []Waypoint{start(80), charge(30, 70), {DepartureSoC: 65}, end(40)}, []*weather.Snapshot{cold, cold, cold}, []float64{80 - 50*c, 0, 65 - 25*c}, false},
		{"no departure figure at the start", []Waypoint{{}, end(30)}, []*weather.Snapshot{cold}, []float64{80 - 50*c}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			legs := make([]Leg, len(tc.legs))
			for i, s := range tc.legs {
				legs[i] = Leg{Weather: s}
			}
			from := tc.points[0].DepartureSoC
			if from == 0 {
				from = 80
			}
			adj := Adjust(from, tc.points, legs, 10, 1.0)
			if adj == nil {
				t.Fatal("Adjust returned nil")
			}
			for i, want := range tc.want {
				if math.Abs(adj.AdjustedArrivalSoC[i]-want) > 1e-6 {
					t.Errorf("waypoint %d: %.3f want %.3f", i+1, adj.AdjustedArrivalSoC[i], want)
				}
			}
			if adj.FinalArrivalSoC != adj.AdjustedArrivalSoC[len(tc.want)-1] || adj.BelowTarget != tc.below {
				t.Errorf("final %.3f below=%v, want below=%v", adj.FinalArrivalSoC, adj.BelowTarget, tc.below)
			}
		})
	}
}

// The profile multiplier sits on top of the weather's.
func TestAdjust_BaseMultiplier(t *testing.T) {
	adj := Adjust(80, []Waypoint{start(80), end(30)}, []Leg{{}}, 10, 1.1)
	if math.Abs(adj.FinalArrivalSoC-(80-50*1.1)) > 1e-6 {
		t.Errorf("final %v", adj.FinalArrivalSoC)
	}
}

func TestAdjust_LengthMismatchReturnsNil(t *testing.T) {
	if adj := Adjust(80, []Waypoint{start(80), end(25)}, []Leg{{}, {}}, 20, 1.0); adj != nil {
		t.Errorf("mismatched lengths should return nil, got %+v", adj)
	}
}

func TestCause(t *testing.T) {
	cold := &weather.Snapshot{HasApparent: true, ApparentTempC: -10, HasHeadwind: true, HeadwindKPH: 5}
	mild := &weather.Snapshot{HasApparent: true, ApparentTempC: 16}
	for name, c := range map[string]struct {
		want    string
		snaps   []*weather.Snapshot
		weights []float64
	}{
		"cold":               {"cold", []*weather.Snapshot{cold}, []float64{20}},
		"61 F is not cold":   {"weather", []*weather.Snapshot{mild}, []float64{20}},
		"cold, then mild":    {"cold", []*weather.Snapshot{cold, mild}, []float64{30, 5}},
		"heat":               {"heat", []*weather.Snapshot{{HasTemp: true, TempC: 40}}, []float64{20}},
		"wind on a mild day": {"headwind", []*weather.Snapshot{{HasApparent: true, ApparentTempC: 16, HasHeadwind: true, HeadwindKPH: 25}}, []float64{20}},
		"rain":               {"rain", []*weather.Snapshot{{HasApparent: true, ApparentTempC: 21, HasPrecip: true, PrecipMM: 3}}, []float64{20}},
		"nothing known":      {"weather", []*weather.Snapshot{nil}, []float64{20}},
	} {
		if got := Cause(c.snaps, c.weights); got != c.want {
			t.Errorf("%s: Cause = %q, want %q", name, got, c.want)
		}
	}
}
