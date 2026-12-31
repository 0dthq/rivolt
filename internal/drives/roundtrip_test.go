package drives

import "testing"

func TestMergeLeavesEnergyOutWhenALevelIsUnknown(t *testing.T) {
	known := Drive{DistanceMi: 5, StartSoCPct: 80, EndSoCPct: 75, EnergyUsedKWh: 2}
	for _, levels := range [][2]float64{{0, 75}, {0, 0}} {
		leg := Drive{DistanceMi: 5, StartSoCPct: levels[0], EndSoCPct: levels[1]}
		if got := mergeChain([]Drive{known, leg}).EnergyUsedKWh; got != 0 {
			t.Errorf("levels %v: energy %v, want 0", levels, got)
		}
	}
}
