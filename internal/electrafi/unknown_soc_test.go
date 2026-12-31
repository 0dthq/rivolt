package electrafi

import (
	"testing"
	"time"
)

func TestABlankBatteryLevelMakesUpNoEnergy(t *testing.T) {
	at := time.Date(2026, 3, 2, 8, 0, 0, 0, time.UTC)
	snaps := func(first, last float64) []snapshot {
		return []snapshot{{at: at, batteryLevel: first}, {at: at.Add(time.Hour), batteryLevel: last}}
	}
	d := deriveDrive("d", "v", snaps(80, 0), 100)
	c := deriveCharge("c", "v", snaps(0, 80), 100)
	if d.EnergyUsedKWh != 0 || c.EnergyAddedKWh != 0 {
		t.Fatalf("drive used %v kWh, charge added %v kWh from one battery end", d.EnergyUsedKWh, c.EnergyAddedKWh)
	}
}
