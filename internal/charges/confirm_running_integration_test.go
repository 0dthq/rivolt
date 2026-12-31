//go:build integration

package charges_test

import (
	"context"
	"database/sql"
	"testing"
	"time"

	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/ledger"
)

// A charge still running has nothing to confirm: its cost is not final, and a confirmed one is not re-priced.
func TestConfirm_WhileCharging(t *testing.T) {
	factory, uidA, _ := setupEnv(t)
	store := factory.For(uidA)
	ctx := context.Background()
	c := sampleCharge("run", "rv-A", time.Now().UTC().Add(-10*time.Minute).Truncate(time.Second), "charging_active")
	c.EndedAt = time.Now().UTC()
	c.EnergyAddedKWh, c.Cost, c.PricePerKWh, c.Currency, c.CostSource, c.Network = 10, 4, 0.4, "USD", "network_estimate", "EVgo"
	if err := store.Upsert(ctx, c); err != nil {
		t.Fatal(err)
	}
	if n, err := store.ConfirmNetwork(ctx, "run"); err != nil || n != 0 {
		t.Errorf("confirm = %d, %v; want 0", n, err)
	}
	if batch, refused, err := store.ConfirmAll(ctx, []charges.Shown{{ID: "run", PricePerKWh: 0.4}}); err != nil || batch != "" || len(refused) != 1 {
		t.Errorf("confirm all = %q %v, %v; want refused", batch, refused, err)
	}
	if n, _, err := ledger.CountToConfirm(ctx, envDB.(*sql.DB), uidA, ledger.Config{}); err != nil || n != 0 {
		t.Errorf("to confirm = %d, %v; want 0 while charging", n, err)
	}
	c.EnergyAddedKWh, c.Cost, c.FinalState = 50, 20, "charging_complete"
	if err := store.Upsert(ctx, c); err != nil {
		t.Fatal(err)
	}
	if n, _, err := ledger.CountToConfirm(ctx, envDB.(*sql.DB), uidA, ledger.Config{}); err != nil || n != 1 {
		t.Errorf("to confirm = %d, %v; want 1 once done", n, err)
	}
	got, err := store.GetByExternalID(ctx, "run")
	if err != nil || got == nil || got.Cost != 20 {
		t.Errorf("after the charge: %+v, %v; want cost 20", got, err)
	}
}
