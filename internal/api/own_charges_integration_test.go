//go:build integration

package api

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/testpg"
)

// Only the account's own DC sessions that added real energy count, and none at all once another account holds the same truck.
func TestOwnChargesAreTheAccountsOwn(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	pool, err := db.Open(ctx, testpg.DSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	factory := charges.NewFactory(pool, db.NewVehicleResolverFactory(pool))
	user := func(name string) uuid.UUID {
		t.Helper()
		id, err := db.EnsureUser(ctx, pool, name)
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	a, b := user("own-charge-a"), user("own-charge-b")
	day := time.Date(2026, 12, 1, 18, 0, 0, 0, time.UTC)
	add := func(uid uuid.UUID, id, vehicle string, days int, lat, kw, kwh float64) {
		t.Helper()
		start := day.AddDate(0, 0, days)
		c := charges.Charge{ID: id, VehicleID: vehicle, StartedAt: start, EndedAt: start.Add(30 * time.Minute), EnergyAddedKWh: kwh, MaxPowerKW: kw,
			FinalState: "charging_complete", Lat: lat, Lon: -97, Source: "live"}
		if lat == 0 {
			c.Lon = 0
		}
		if err := factory.For(uid).Upsert(ctx, c); err != nil {
			t.Fatal(err)
		}
	}
	add(a, "good", "truck-a", 1, 31, 120, 40)
	add(a, "newer", "truck-a", 5, 32, 150, 50)
	add(a, "ac", "truck-a", 6, 33, 11, 40)
	add(a, "failed", "truck-a", 7, 34, 120, 0.2)
	add(a, "blip", "truck-a", 8, 35, 120, 2) // a peak, then nothing: 4 kW on average
	add(a, "no-place", "truck-a", 9, 0, 120, 40)
	add(a, "estimated", "truck-a", 10, 36, 120, 40)
	if _, err := pool.ExecContext(ctx, `UPDATE charges SET metadata = COALESCE(metadata, '{}'::jsonb) || '{"energy_estimated": true}' WHERE external_id = 'estimated'`); err != nil {
		t.Fatal(err)
	}
	add(a, "copied", "truck-a", 13, 36.5, 120, 40)
	if _, err := pool.ExecContext(ctx, `UPDATE charges SET metadata = COALESCE(metadata, '{}'::jsonb) || '{"shared_backfill": {"batch": "x"}}' WHERE external_id = 'copied'`); err != nil {
		t.Fatal(err)
	}
	add(b, "other", "truck-b", 11, 37, 120, 40)

	// Through the request's own path, with only the system pool there: the shared check must never use the request pool.
	d := Deps{DesignPreview: []string{hotelBackupKey}, SystemDB: pool}
	read := func(uid uuid.UUID) (lats []float64) {
		for _, c := range ownChargesFrom(withOwnCharges(ctx, d, uid)) {
			lats = append(lats, c.Lat)
		}
		return lats
	}
	if got := read(a); len(got) != 2 || got[0] != 32 || got[1] != 31 {
		t.Errorf("a: %v, want its two real DC sessions, latest first", got)
	}
	if got := read(b); len(got) != 1 || got[0] != 37 {
		t.Errorf("b: %v", got)
	}
	// b adds a's truck: neither sees any, not even from b's own other truck.
	add(b, "shared", "truck-a", 12, 38, 120, 40)
	if got := append(read(a), read(b)...); len(got) != 0 {
		t.Errorf("shared truck: %v", got)
	}
}
