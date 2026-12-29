//go:build integration

package charges_test

import (
	"context"
	"testing"
	"time"

	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/db"
)

// The receipt's place is read through the charge's own receipt_txn_id, is per user, and never comes from a home charger.
func TestReceiptPlaces(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	pool, err := db.Open(ctx, pgDSN(ctx, t))
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	uid, err := db.EnsureUser(ctx, pool, "places-a")
	if err != nil {
		t.Fatal(err)
	}
	other, err := db.EnsureUser(ctx, pool, "places-b")
	if err != nil {
		t.Fatal(err)
	}
	f := charges.NewFactory(pool, db.NewVehicleResolverFactory(pool))
	store := f.For(uid)
	base := time.Now().UTC().Add(-72 * time.Hour).Truncate(time.Second)
	for i, id := range []string{"rp-away", "rp-home", "rp-none"} {
		if err := store.Upsert(ctx, sampleCharge(id, "rp-rv", base.Add(time.Duration(i)*2*time.Hour), "charging_complete")); err != nil {
			t.Fatal(err)
		}
	}
	for _, r := range []struct {
		txn, charge, vendor, name, city string
		home                            bool
	}{{"t-away", "rp-away", "Electrify America", "EA Reno 12", "Reno", false}, {"t-home", "rp-home", "Rivian", "Wall Charger", "Reno", true}} {
		if _, err := pool.ExecContext(ctx, `INSERT INTO rivian_receipts (user_id, transaction_id, started_at, ended_at, total_cost, currency, vendor, charger_name, city, is_home_charger)
			VALUES ($1,$2,$3,$3,5,'USD',$4,$5,$6,$7)`, uid, r.txn, base, r.vendor, r.name, r.city, r.home); err != nil {
			t.Fatal(err)
		}
		if _, err := pool.ExecContext(ctx, `UPDATE charges SET receipt_cost = 5, receipt_currency = 'USD', receipt_txn_id = $3, receipt_source = 'rivian_receipt' WHERE user_id = $1 AND external_id = $2`, uid, r.charge, r.txn); err != nil {
			t.Fatal(err)
		}
	}
	got, err := store.ReceiptPlaces(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got["rp-away"].Charger != "EA Reno 12" || got["rp-away"].City != "Reno" || got["rp-away"].Vendor != "Electrify America" {
		t.Errorf("places = %+v", got)
	}
	if one, err := store.ReceiptPlaces(ctx, "rp-none"); err != nil || len(one) != 0 {
		t.Errorf("one = %+v %v", one, err)
	}
	if theirs, err := f.For(other).ReceiptPlaces(ctx, ""); err != nil || len(theirs) != 0 {
		t.Errorf("another user's = %+v %v", theirs, err)
	}
}
