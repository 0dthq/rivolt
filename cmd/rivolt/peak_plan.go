package main

import (
	"context"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/offpeak"
	"github.com/apohor/rivolt/internal/peakrate"
	"github.com/apohor/rivolt/internal/settings"
)

// peakPlan reads what the peak-rate alert needs from the account's settings; ok is false without a schedule, a home rate the user typed or a saved home,
// and for an account that says its electricity is one flat rate.
func peakPlan(f *settings.Factory) peakrate.PlanFunc {
	return func(ctx context.Context, uid uuid.UUID) (peakrate.Plan, bool, error) {
		st := f.For(uid)
		sch, ok, err := settings.GetOffpeak(ctx, st)
		if err != nil || !ok {
			return peakrate.Plan{}, false, err
		}
		if flat, err := settings.GetFlatRate(ctx, st); err != nil || flat {
			return peakrate.Plan{}, false, err
		}
		cfg, err := settings.GetChargingConfig(ctx, st)
		if err != nil {
			return peakrate.Plan{}, false, err
		}
		home, err := settings.GetHomeLocation(ctx, st)
		if err != nil {
			return peakrate.Plan{}, false, err
		}
		p, ok := planFrom(sch, cfg, home)
		return p, ok, nil
	}
}

// planFrom needs a home rate the user typed (a state average is our estimate, not the account's rate) and a saved home.
func planFrom(sch offpeak.Schedule, cfg settings.ChargingConfig, home settings.HomeLocation) (peakrate.Plan, bool) {
	if cfg.HomePricePerKWh <= 0 || cfg.HomePriceSource == settings.PriceSourceStateAverage || !home.Set {
		return peakrate.Plan{}, false
	}
	return peakrate.Plan{Schedule: sch, HomeRate: cfg.HomePricePerKWh, Currency: cfg.HomeCurrency, HomeLat: home.Latitude, HomeLon: home.Longitude}, true
}
