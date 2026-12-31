package api

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/apohor/rivolt/internal/rivian"
	"github.com/apohor/rivolt/internal/settings"
)

// The web's example values, kept as the calculation moved here.
func TestArrivalOf(t *testing.T) {
	f := func(v float64) *float64 { return &v }
	// Near: one figure.
	if a := arrivalOf(60, 200, f(20), 40, 16); a == nil || a.LowPct != 53 || a.HighPct != 53 {
		t.Fatalf("near: %+v", a)
	}
	// Far out: a range.
	if a := arrivalOf(60, 200, f(90), 40, 16); a == nil || a.LowPct >= a.HighPct {
		t.Fatalf("far: %+v", a)
	}
	for name, a := range map[string]*liveArrival{
		"too little driven": arrivalOf(60, 200, f(20), 4, 1),
		"no destination":    arrivalOf(60, 200, nil, 40, 16),
		"no battery":        arrivalOf(0, 200, f(20), 40, 16),
		"below empty":       arrivalOf(60, 200, f(250), 40, 16),
	} {
		if a != nil {
			t.Errorf("%s: %+v, want none", name, a)
		}
	}
}

func TestLiveDriveOfPricesOnlyWhatIsKnown(t *testing.T) {
	drive := &rivian.LiveDrive{EnergyUsedKWh: 14}
	cfg := settings.ChargingConfig{HomePricePerKWh: 0.25, HomeCurrency: "EUR"}
	if r := liveDriveOf(drive, cfg); r.EstimatedCost != 3.5 || r.EstimatedCurrency != "EUR" {
		t.Fatalf("priced: %+v", r)
	}
	for name, r := range map[string]liveDriveResponse{
		"no rate":   liveDriveOf(drive, settings.ChargingConfig{}),
		"no energy": liveDriveOf(&rivian.LiveDrive{}, cfg),
	} {
		raw, err := json.Marshal(r)
		if err != nil || strings.Contains(string(raw), "estimated_") {
			t.Errorf("%s: %s %v", name, raw, err)
		}
	}
}
