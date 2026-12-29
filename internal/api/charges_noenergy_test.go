package api

import (
	"context"
	"testing"
	"time"

	"github.com/apohor/rivolt/internal/charges"
)

// A failed try goes out marked, with no network waiting to be confirmed, so it is off the to-confirm list too.
func TestDecorateCharges_FailedTry(t *testing.T) {
	start := time.Date(2026, 10, 2, 10, 0, 0, 0, time.UTC)
	try := charges.Charge{ID: "t", VehicleID: "veh-1", StartedAt: start, EndedAt: start.Add(time.Minute),
		StartSoCPct: 41, EndSoCPct: 41, Source: "live", NetworkState: "needs_confirmation"}
	real := try
	real.ID, real.EnergyAddedKWh, real.EndSoCPct = "r", 20, 60
	out := decorateCharges(context.Background(), []charges.Charge{try, real}, nil, false)
	if out[0].Classification == nil || !out[0].NoEnergy || !out[0].NoPrice || out[0].NetworkStateOut != nil {
		t.Errorf("failed try = %+v", out[0])
	}
	if out[1].NoEnergy || out[1].NetworkStateOut == nil {
		t.Errorf("real charge = %+v", out[1])
	}
}
