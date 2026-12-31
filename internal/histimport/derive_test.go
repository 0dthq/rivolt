package histimport

import "testing"

func TestOneBatteryEndMakesUpNoEnergy(t *testing.T) {
	p := &parser{o: Options{PackKWh: 100}}
	d := Drive{StartSoCPct: 80}
	p.deriveDrive(&d)
	c := Charge{EndSoCPct: 80, EnergyEstimated: true}
	p.deriveCharge(&c)
	if d.EnergyUsedKWh != 0 || c.EnergyAddedKWh != 0 {
		t.Fatalf("drive used %v kWh, charge added %v kWh from one battery end", d.EnergyUsedKWh, c.EnergyAddedKWh)
	}
}
