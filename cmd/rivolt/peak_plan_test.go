package main

import (
	"testing"

	"github.com/apohor/rivolt/internal/offpeak"
	"github.com/apohor/rivolt/internal/settings"
)

func TestPeakPlanNeedsTheAccountsOwnRate(t *testing.T) {
	home := settings.HomeLocation{Set: true, Latitude: 40, Longitude: -100}
	cfg := settings.ChargingConfig{HomePricePerKWh: 0.3, HomePriceSource: "user"}
	if _, ok := planFrom(offpeak.Schedule{}, cfg, home); !ok {
		t.Fatal("a typed rate and a home make a plan")
	}
	cfg.HomePriceSource = settings.PriceSourceStateAverage
	if _, ok := planFrom(offpeak.Schedule{}, cfg, home); ok {
		t.Fatal("a state average is not the account's rate")
	}
}
