//go:build integration

package peakrate

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/testpg"
)

// Against real Postgres: a new device has the switch on, one with it off is no candidate, the plug-in is named by the
// last unplugged sample, and a plug-in is claimed once.
func TestCandidatesPlugInAndClaim(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	pool, err := db.Open(ctx, testpg.DSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	on, _ := db.EnsureUser(ctx, pool, "pk-on")
	off, _ := db.EnsureUser(ctx, pool, "pk-off")
	mkVeh := func(uid uuid.UUID, rid string) uuid.UUID {
		var id uuid.UUID
		if err := pool.QueryRowContext(ctx, `INSERT INTO vehicles (user_id, rivian_vehicle_id, model) VALUES ($1,$2,'R1S') RETURNING id`, uid, rid).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	vOn := mkVeh(on, "pk-veh-on")
	mkVeh(off, "pk-veh-off")
	for uid, ep := range map[uuid.UUID]string{on: "https://fcm.googleapis.com/fcm/send/pk", off: "https://fcm.googleapis.com/fcm/send/pk2"} {
		if _, err := pool.ExecContext(ctx, `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1,$2,'p','a')`, uid, ep); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := pool.ExecContext(ctx, `UPDATE push_subscriptions SET on_peak_rate = FALSE WHERE user_id = $1`, off); err != nil {
		t.Fatal(err)
	}
	src := NewSource(pool, nil, nil, uuid.Nil)
	vs, err := src.Vehicles(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(vs) != 1 || vs[0].VehicleID != vOn {
		t.Fatalf("candidates = %+v, want only %s", vs, vOn)
	}

	if _, ok, err := src.PluggedSince(ctx, on, vOn); ok || err != nil {
		t.Fatalf("no history: %v %v", ok, err)
	}
	now := time.Now().UTC().Truncate(time.Second)
	for i, status := range []string{"chrgr_sts_not_connected", "chrgr_sts_not_connected", "chrgr_sts_connected_charging"} {
		if _, err := pool.ExecContext(ctx, `INSERT INTO vehicle_state (user_id, vehicle_id, at, charger_status, source) VALUES ($1,$2,$3,$4,'live')`,
			on, vOn, now.Add(time.Duration(i-3)*time.Minute), status); err != nil {
			t.Fatal(err)
		}
	}
	// Readings that prove nothing: blank charger fields, waiting mid-charge. The plug-in stays the same.
	for i, st := range []string{"", "waiting_on_charger", "charging_ready"} {
		if _, err := pool.ExecContext(ctx, `INSERT INTO vehicle_state (user_id, vehicle_id, at, charging_state, source) VALUES ($1,$2,$3,$4,'live')`,
			on, vOn, now.Add(time.Duration(i-3)*time.Second), st); err != nil {
			t.Fatal(err)
		}
	}
	plugIn, ok, err := src.PluggedSince(ctx, on, vOn)
	if err != nil || !ok || !plugIn.Equal(now.Add(-2*time.Minute)) {
		t.Fatalf("plug-in = %v %v %v", plugIn, ok, err)
	}
	if ok, err := src.Claim(ctx, on, vOn, plugIn); !ok || err != nil {
		t.Fatalf("first claim: %v %v", ok, err)
	}
	if ok, err := src.Claim(ctx, on, vOn, plugIn); ok || err != nil {
		t.Fatalf("second claim: %v %v", ok, err)
	}
	// Unplugged R1: charging_ready with not_connected is proof.
	off1 := now.Add(-30 * time.Second)
	if _, err := pool.ExecContext(ctx, `INSERT INTO vehicle_state (user_id, vehicle_id, at, charging_state, charger_status, source) VALUES ($1,$2,$3,'charging_ready','chrgr_sts_not_connected','live')`,
		on, vOn, off1); err != nil {
		t.Fatal(err)
	}
	if next, ok, err := src.PluggedSince(ctx, on, vOn); err != nil || !ok || !next.Equal(off1) {
		t.Fatalf("after not_connected = %v %v %v", next, ok, err)
	}
	// A drive ends the plug-in, also where the truck reports no charger status (R2).
	if _, err := pool.ExecContext(ctx, `INSERT INTO drives (user_id, vehicle_id, external_id, started_at, ended_at, source) VALUES ($1,$2,'pk-d',$3,$4,'live')`,
		on, vOn, now.Add(-time.Minute), now); err != nil {
		t.Fatal(err)
	}
	if next, ok, err := src.PluggedSince(ctx, on, vOn); err != nil || !ok || !next.Equal(now) {
		t.Fatalf("after a drive = %v %v %v", next, ok, err)
	}
}
