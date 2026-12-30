//go:build integration

package nextstop

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/testpg"
)

// Against real Postgres: the switch is off until set, only the trip's owner can set it, a watch needs the switch, a stop
// is claimed once per charge, and deleting the trip takes both rows.
func TestSwitchWatchAndClaim(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	pool, err := db.Open(ctx, testpg.DSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	uid, _ := db.EnsureUser(ctx, pool, "ns-on")
	other, _ := db.EnsureUser(ctx, pool, "ns-other")
	var trip uuid.UUID
	if err := pool.QueryRowContext(ctx, `INSERT INTO saved_trips (user_id, name, inputs, plan) VALUES ($1,'t','{}',$2) RETURNING id`, uid, onePlan).Scan(&trip); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.ExecContext(ctx, `INSERT INTO vehicles (user_id, rivian_vehicle_id, model) VALUES ($1,'ns-veh','R1S')`, uid); err != nil {
		t.Fatal(err)
	}
	src := NewSource(pool, nil, uuid.Nil)
	store := NewStore(pool)
	watching := func() int {
		ws, err := src.Watches(ctx)
		if err != nil {
			t.Fatal(err)
		}
		return len(ws)
	}
	if err := store.Set(ctx, other, trip, true); err != nil {
		t.Fatal(err)
	}
	if watching() != 0 {
		t.Fatal("another account switched this trip on")
	}
	if err := store.Set(ctx, uid, trip, true); err != nil {
		t.Fatal(err)
	}
	if watching() != 1 {
		t.Fatal("switched on, not watched")
	}
	if won, err := src.Claim(ctx, uid, trip, "41,-100"); err != nil || won {
		t.Fatalf("never seen short, claimed: %v %v", won, err)
	}
	if err := src.Short(ctx, uid, trip, "41,-100"); err != nil {
		t.Fatal(err)
	}
	for i, want := range []bool{true, false} {
		if won, err := src.Claim(ctx, uid, trip, "41,-100"); err != nil || won != want {
			t.Fatalf("claim %d: %v %v", i, won, err)
		}
	}
	if _, err := pool.ExecContext(ctx, `UPDATE next_stop_alerts SET sent_at = now() - interval '13 hours'`); err != nil {
		t.Fatal(err)
	}
	if won, err := src.Claim(ctx, uid, trip, "41,-100"); err != nil || !won {
		t.Fatalf("a later charge at the same stop: %v %v", won, err)
	}
	if _, err := pool.ExecContext(ctx, `UPDATE next_stop_switches SET enabled_at = now() - interval '90 days'`); err != nil {
		t.Fatal(err)
	}
	if watching() != 1 {
		t.Fatal("a switch set long before its trip is still on")
	}
	var at time.Time
	if err := pool.QueryRowContext(ctx, `SELECT enabled_at FROM next_stop_switches`).Scan(&at); err != nil {
		t.Fatal(err)
	}
	if err := src.Drop(ctx, uid, trip, at.Add(-time.Second)); err != nil || watching() != 1 {
		t.Fatalf("switched on since: kept %v", err)
	}
	if err := src.Drop(ctx, uid, trip, at); err != nil || watching() != 0 {
		t.Fatalf("an ended switch: %v", err)
	}
	if _, err := pool.ExecContext(ctx, `DELETE FROM saved_trips WHERE id = $1`, trip); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := pool.QueryRowContext(ctx, `SELECT (SELECT count(*) FROM next_stop_switches) + (SELECT count(*) FROM next_stop_alerts)`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("left after the trip went: %d %v", n, err)
	}
}
