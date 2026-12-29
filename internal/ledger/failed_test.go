package ledger

import "testing"

// A start of 0% is a real reading: with it, or with the start missing, an end level above 0 is not "No energy added".
func TestNothingAddedWithNoStartLevel(t *testing.T) {
	f := func(v float64) *float64 { return &v }
	for _, c := range []struct {
		name string
		c    Charge
		want bool
	}{
		{"0 to 30 percent, energy lost", Charge{StartSoC: f(0), EndSoC: f(30)}, false},
		{"start missing, ends at 30", Charge{EndSoC: f(30)}, false},
		{"nothing recorded at all", Charge{}, true},
		{"level did not move", Charge{StartSoC: f(41), EndSoC: f(41)}, true},
		{"crumb, level did not move", Charge{EnergyKWh: f(0.03), StartSoC: f(41), EndSoC: f(41)}, true},
		{"crumb, no levels", Charge{EnergyKWh: f(0.03)}, true},
	} {
		if got := AddedNothing(c.c); got != c.want {
			t.Errorf("%s: AddedNothing = %v, want %v", c.name, got, c.want)
		}
		if got := failedPlugIn(c.c); got != c.want {
			t.Errorf("%s: failedPlugIn = %v, want %v", c.name, got, c.want)
		}
	}
}
