//go:build integration

package triptomorrow

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/push"
	"github.com/apohor/rivolt/internal/testpg"
)

// Against real Postgres: a trip is read only near its departure and while a device wants the alert (on until switched off),
// a truck is its newest reading with its newest position, and a departure is claimed once.
func TestTripsTrucksAndClaim(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	pool, err := db.Open(ctx, testpg.DSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	uid, _ := db.EnsureUser(ctx, pool, "tt-on")
	now := time.Now()
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := pool.ExecContext(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	var trip, veh uuid.UUID
	if err := pool.QueryRowContext(ctx, `INSERT INTO saved_trips (user_id, name, inputs, plan) VALUES ($1,'t', jsonb_build_object('departure_local', $2::text), '{}') RETURNING id`,
		uid, now.Add(20*time.Hour).UTC().Format("2006-01-02T15:04")).Scan(&trip); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRowContext(ctx, `INSERT INTO vehicles (user_id, rivian_vehicle_id, model) VALUES ($1,'tt-veh','R1S') RETURNING id`, uid).Scan(&veh); err != nil {
		t.Fatal(err)
	}
	src := NewSource(pool, uuid.Nil, push.TripTomorrowDefault)
	trips := func() int {
		got, err := src.Trips(ctx, now)
		if err != nil {
			t.Fatal(err)
		}
		return len(got)
	}
	if trips() != 0 {
		t.Fatal("no device, read")
	}
	store := push.NewFactory(pool).For(uid)
	exec(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1,'https://push.example/tt','k','a')`, uid)
	if trips() != 1 {
		t.Fatal("a device that never touched the switch is on")
	}
	if ok, err := store.SetTripTomorrow(ctx, "https://push.example/tt", false); err != nil || !ok {
		t.Fatal(ok, err)
	}
	if trips() != 0 {
		t.Fatal("switched off, read")
	}
	if ok, err := store.SetTripTomorrow(ctx, "https://push.example/tt", true); err != nil || !ok {
		t.Fatal(ok, err)
	}
	if subs, err := store.List(ctx); err != nil || len(subs) != 1 || !subs[0].OnTripTomorrow {
		t.Fatalf("subs: %+v %v", subs, err)
	}
	if got, _ := src.Trips(ctx, now.Add(10*24*time.Hour)); len(got) != 0 {
		t.Fatal("a departure long past, read")
	}

	one := func() Truck {
		ts, err := src.Trucks(ctx, uid)
		if err != nil || len(ts) != 1 {
			t.Fatal(ts, err)
		}
		return ts[0]
	}
	if x := one(); !x.At.IsZero() || x.HasPos {
		t.Fatalf("no reading: %+v", x)
	}
	exec(`INSERT INTO vehicle_state (vehicle_id, user_id, at, source, battery_level_pct, lat, lon) VALUES ($1,$2, now() - interval '3 days', 't', 90, 39.7, -104.9)`, veh, uid)
	exec(`INSERT INTO vehicle_state (vehicle_id, user_id, at, source, battery_level_pct, charge_limit_pct, charger_status) VALUES ($1,$2, now() - interval '1 hour', 't', 48, 60, 'chrgr_sts_connected_no_chrg')`, veh, uid)
	x := one()
	if x.BatteryPct != 48 || x.LimitPct != 60 || !x.PluggedIn || !x.HasPos || x.Lat != 39.7 {
		t.Fatalf("truck: %+v", x)
	}

	at := now.Add(20 * time.Hour)
	for i, want := range []bool{true, false} {
		if won, err := src.Claim(ctx, uid, trip, at); err != nil || won != want {
			t.Fatalf("claim %d: %v %v", i, won, err)
		}
	}
	exec(`DELETE FROM saved_trips WHERE id = $1`, trip)
	if n, err := src.Prune(ctx, now.Add(time.Hour)); err != nil || n != 0 {
		t.Fatalf("the claim goes with its trip: %d %v", n, err)
	}
}
