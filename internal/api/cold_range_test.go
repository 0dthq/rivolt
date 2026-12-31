package api

import (
	"math"
	"testing"
)

func mkCold(n int, temp, eff, mi, mph float64) []coldDrive {
	var out []coldDrive
	for i := range n {
		out = append(out, coldDrive{TempC: temp, Eff: eff * (1 + 0.1*float64(i%5-2)), Mi: mi, Mph: mph})
	}
	return out
}

func coldMid(t *testing.T, m coldModel, ds []coldDrive, temp float64) float64 {
	t.Helper()
	b := m.band(ds, temp)
	if b.Insufficient {
		t.Fatalf("no figure at %v °C", temp)
	}
	return math.Sqrt(b.EffLow * b.EffHigh)
}

// A few long, quick runs near freezing use less per mile than many short errands at 10 °C. Comparing raw drives showed more
// range in the colder weather for such a mix.
func TestColdRangeDoesNotShowMoreRangeInTheColderMix(t *testing.T) {
	var ds []coldDrive
	for i := range 12 { // long steady trips at 0 °C
		ds = append(ds, coldDrive{TempC: 0, Eff: 1.8 + 0.15*float64(i), Mi: 60, Mph: 50})
	}
	ds = append(ds, mkCold(30, 10, 2.0, 12, 28)...) // short town trips at 10 °C
	m := newColdModel(ds)
	cold, mild := m.band(ds, 0), m.band(ds, 10)
	if cold.Insufficient || mild.Insufficient {
		t.Fatalf("a driven temperature lost its figure: %+v %+v", cold, mild)
	}
	if cold.EffLow > mild.EffLow || cold.EffHigh > mild.EffHigh {
		t.Errorf("0 °C shows %+v over 10 °C's %+v", cold, mild)
	}
}

// Whatever the drives say, colder never reads better below 20 °C and hotter never above 25 °C.
func TestColdFigureNeverImprovesAwayFromMild(t *testing.T) {
	var ds []coldDrive
	// backwards on purpose: the colder and the hotter drives used less
	for i, temp := range []float64{-15, -5, 5, 15, 22, 30, 38} {
		eff := 2.0 + 0.2*math.Abs(float64(i-3))
		ds = append(ds, mkCold(12, temp, eff, 20, 35)...)
	}
	m := newColdModel(ds)
	prev := 0.0
	for _, temp := range []float64{-15, -10, -5, 0, 5, 10, 15, 20} {
		if !coldNear(ds, temp) {
			continue
		}
		if got := coldMid(t, m, ds, temp); got < prev {
			t.Errorf("%v °C reads %v, below the colder %v", temp, got, prev)
		} else {
			prev = got
		}
	}
	if coldMid(t, m, ds, 38) > coldMid(t, m, ds, 22) {
		t.Error("38 °C reads better than 22 °C")
	}
}

func TestColdHotDrivesMakeHeatLookHot(t *testing.T) {
	ds := append(mkCold(30, 22, 2.4, 15, 30), mkCold(30, 38, 2.0, 15, 30)...)
	m := newColdModel(ds)
	if r := coldMid(t, m, ds, 38) / coldMid(t, m, ds, 22); r > 0.95 {
		t.Errorf("38 °C over 22 °C = %v, the drives say 0.83", r)
	}
}

func TestColdDrivesMakeColdLookCold(t *testing.T) {
	ds := append(mkCold(30, -10, 1.5, 15, 30), mkCold(30, 20, 2.3, 15, 30)...)
	m := newColdModel(ds)
	if r := coldMid(t, m, ds, -10) / coldMid(t, m, ds, 20); r < 0.55 || r > 0.8 {
		t.Errorf("-10 °C over 20 °C = %v, the drives say 0.65", r)
	}
}

func TestColdSameDrivesGiveTheirOwnFigure(t *testing.T) {
	var ds []coldDrive
	for range 8 {
		ds = append(ds, coldDrive{TempC: -7, Eff: 2, Mi: 20, Mph: 35})
	}
	b := newColdModel(ds).band(ds, -7)
	if math.Abs(b.EffLow-2) > 1e-9 || math.Abs(b.EffHigh-2) > 1e-9 || b.Drives != 8 || b.Miles != 160 || b.LoC != -7 || b.HiC != -7 {
		t.Errorf("band = %+v", b)
	}
}

func TestColdNeedsDrivesAndMilesNearby(t *testing.T) {
	if coldNear(mkCold(4, 0, 2, 20, 35), 0) {
		t.Error("four drives gave a figure")
	}
	if coldNear(mkCold(5, 0, 2, 5, 35), 0) {
		t.Error("25 miles gave a figure")
	}
	ds := mkCold(5, -1.7, 2, 20, 35)
	if !coldNear(ds, -6.7) {
		t.Error("drives 5 °C away: the wide window")
	}
	if coldNear(ds, -14.7) {
		t.Error("a temperature far from every drive got a figure")
	}
}

func TestColdQuantileWeighsDistance(t *testing.T) {
	// One long drive at 3.0 outweighs four short ones at 2.0.
	s := []coldValue{{2, 5}, {2, 5}, {2, 5}, {2, 5}, {3, 100}}
	if got := coldQuantile(s, 0.25); got != 3.0 {
		t.Errorf("q25 = %v, want 3.0 (the long drive holds most of the miles)", got)
	}
}

func TestParseColdGrid(t *testing.T) {
	if g, ok := parseColdGrid("-17.8, -6.7,4.4"); !ok || len(g) != 3 || g[1] != -6.7 {
		t.Errorf("grid = %v %v", g, ok)
	}
	for _, bad := range []string{"1,2,3,4,5,6,7,8,9", "x", "100", "1,,2"} {
		if _, ok := parseColdGrid(bad); ok {
			t.Errorf("grid %q accepted", bad)
		}
	}
	if g, ok := parseColdGrid(""); !ok || g != nil {
		t.Errorf("empty grid = %v %v", g, ok)
	}
}
