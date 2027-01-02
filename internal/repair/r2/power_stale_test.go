package r2

import (
	"testing"
	"time"
)

// A drive whose stored power read "ready" throughout: by power there is no trip, by movement there is one, with the odometer's miles.
func TestWithoutPowerFindsTheTrip(t *testing.T) {
	t0 := time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC)
	var rows []Row
	for i := 0; i <= 30; i++ {
		km := 0
		if i > 5 {
			km = min(i-5, 20)
		}
		rows = append(rows, Row{At: t0.Add(time.Duration(i) * time.Minute), Power: "ready", Gear: "P", OdoMi: 100 + float64(km)*0.621371, SoC: 60, Lat: 1 + float64(km)/111, Lon: 1})
	}
	if trips, _ := OdometerTrips(rows); len(trips) != 0 {
		t.Fatalf("by power: %d trips, want none", len(trips))
	}
	trips, _ := OdometerTrips(WithoutPower(rows))
	if len(trips) != 1 {
		t.Fatalf("by movement: %d trips, want 1", len(trips))
	}
	if d := trips[0].DistanceMi(); d < 12.42 || d > 12.43 {
		t.Errorf("distance = %.2f, want 12.43", d)
	}
	if rows[0].Power != "ready" {
		t.Error("the input rows were changed")
	}
}
