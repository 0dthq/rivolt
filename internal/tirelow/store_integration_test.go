//go:build integration

package tirelow

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/rivian"
	"github.com/apohor/rivolt/internal/testpg"
)

// The marker and the candidate query against real Postgres: one claim per episode, none while a recent alert named every
// one of the wheels, an alert for a wheel no recent one named, rows go with the vehicle, only accounts with the alert on
// are candidates.
func TestMarkerAndCandidates(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	pool, err := db.Open(ctx, testpg.DSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	on, _ := db.EnsureUser(ctx, pool, "tl-on")
	off, _ := db.EnsureUser(ctx, pool, "tl-off")
	mkVeh := func(uid uuid.UUID, rid string) uuid.UUID {
		var id uuid.UUID
		if err := pool.QueryRowContext(ctx, `INSERT INTO vehicles (user_id, rivian_vehicle_id, model) VALUES ($1,$2,'R1S') RETURNING id`, uid, rid).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	vOn, vOff := mkVeh(on, "tl-veh-on"), mkVeh(off, "tl-veh-off")
	if _, err := pool.ExecContext(ctx, `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, on_tire_low) VALUES ($1,'https://fcm.googleapis.com/fcm/send/tl','p','a',TRUE)`, on); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.ExecContext(ctx, `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, on_tire_low) VALUES ($1,'https://fcm.googleapis.com/fcm/send/tl2','p','a',FALSE)`, off); err != nil {
		t.Fatal(err)
	}
	src := NewSource(pool, nil, uuid.Nil)
	vs, err := src.Vehicles(ctx, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(vs) != 1 || vs[0].VehicleID != vOn || vs[0].Model != "R1S" || vs[0].RivianID != "tl-veh-on" {
		t.Fatalf("candidates = %+v, want only the opted-in account's truck %s (not %s)", vs, vOn, vOff)
	}
	// The dry run looks at every enabled account's truck, opted in or not.
	if all, err := src.Vehicles(ctx, true); err != nil || len(all) != 2 {
		t.Fatalf("dry-run candidates = %+v, %v; want both trucks", all, err)
	}

	start := time.Now().UTC().Truncate(time.Second)
	if ok, err := src.Claim(ctx, on, vOn, start, []string{"fl"}); !ok || err != nil {
		t.Fatalf("first claim: %v %v", ok, err)
	}
	if ok, _ := src.Claim(ctx, on, vOn, start, []string{"fl"}); ok {
		t.Error("the same episode was claimed twice")
	}
	if ok, _ := src.Claim(ctx, on, vOn, start.Add(time.Hour), []string{"fl"}); ok {
		t.Error("the same wheel was claimed again within the cooldown")
	}
	// A wheel the last alert did not name alerts again inside the cooldown, and a set it already covered does not.
	if ok, _ := src.Claim(ctx, on, vOn, start.Add(2*time.Hour), []string{"fl", "rr"}); !ok {
		t.Error("a second wheel could not be claimed inside the cooldown")
	}
	if ok, _ := src.Claim(ctx, on, vOn, start.Add(3*time.Hour), []string{"rr"}); ok {
		t.Error("a wheel the last alert already named was claimed again")
	}
	if ok, _ := src.Claim(ctx, on, vOn, start.Add(3*time.Hour), []string{"fl", "rr"}); ok {
		t.Error("a set the last alert already named was claimed again")
	}
	// The recent alerts count together: one for fr and one for rl already cover both.
	for i, w := range []string{"fr", "rl"} {
		if ok, _ := src.Claim(ctx, on, vOff, start.Add(time.Duration(i)*time.Minute), []string{w}); !ok {
			t.Errorf("%s could not be claimed", w)
		}
	}
	if ok, _ := src.Claim(ctx, on, vOff, start.Add(time.Hour), []string{"fr", "rl"}); ok {
		t.Error("two wheels that two recent alerts already named were claimed again")
	}
	// Past the cooldown the same wheel can be claimed again.
	if _, err := pool.ExecContext(ctx, `UPDATE tire_low_alerts SET sent_at = now() - interval '8 days' WHERE vehicle_id = $1`, vOn); err != nil {
		t.Fatal(err)
	}
	if ok, _ := src.Claim(ctx, on, vOn, start.Add(4*time.Hour), []string{"fl"}); !ok {
		t.Error("a claim after the cooldown could not be made")
	}

	// The prune keeps recent rows and drops old ones.
	if n, err := src.Prune(ctx, time.Now().Add(-PruneAfter)); err != nil || n != 0 {
		t.Fatalf("prune of recent rows = %d, %v", n, err)
	}
	if _, err := pool.ExecContext(ctx, `UPDATE tire_low_alerts SET sent_at = now() - interval '31 days' WHERE vehicle_id = $1 AND sent_at < now() - interval '1 day'`, vOn); err != nil {
		t.Fatal(err)
	}
	if n, err := src.Prune(ctx, time.Now().Add(-PruneAfter)); err != nil || n != 2 {
		t.Fatalf("prune = %d, %v", n, err)
	}
	var left int
	_ = pool.QueryRowContext(ctx, `SELECT count(*) FROM tire_low_alerts WHERE vehicle_id = $1`, vOn).Scan(&left)
	if left != 1 {
		t.Errorf("%d markers left, want 1", left)
	}
	if _, err := pool.ExecContext(ctx, `DELETE FROM vehicles WHERE id = $1`, vOn); err != nil {
		t.Fatal(err)
	}
	_ = pool.QueryRowContext(ctx, `SELECT count(*) FROM tire_low_alerts WHERE vehicle_id = $1`, vOn).Scan(&left)
	if left != 0 {
		t.Errorf("%d markers survived the vehicle", left)
	}
}

// Several server copies that see the same low wheel send one alert, also when each counted the episode from its own start (the clocks are
// in memory, so two copies never agree on it). The trigger holds every insert open long enough that all the claims overlap.
func TestOnlyOneOfSeveralCopiesClaimsAnAlert(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	pool, err := db.Open(ctx, testpg.DSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	uid, _ := db.EnsureUser(ctx, pool, "tl-copies")
	var veh uuid.UUID
	if err := pool.QueryRowContext(ctx, `INSERT INTO vehicles (user_id, rivian_vehicle_id) VALUES ($1,'tl-veh-copies') RETURNING id`, uid).Scan(&veh); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`CREATE FUNCTION tl_slow() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(0.3); RETURN NEW; END $$`,
		`CREATE TRIGGER tl_slow BEFORE INSERT ON tire_low_alerts FOR EACH ROW EXECUTE FUNCTION tl_slow()`,
	} {
		if _, err := pool.ExecContext(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	const copies = 5
	start := time.Now().UTC().Truncate(time.Second)
	won := make(chan bool, copies)
	begin := make(chan struct{})
	for i := range copies {
		go func() {
			<-begin
			ok, err := NewSource(pool, nil, uuid.Nil).Claim(ctx, uid, veh, start.Add(time.Duration(i)*time.Second), []string{"fl"})
			if err != nil {
				t.Error(err)
			}
			won <- ok
		}()
	}
	close(begin)
	winners := 0
	for range copies {
		if <-won {
			winners++
		}
	}
	if winners != 1 {
		t.Errorf("%d of %d copies claimed the alert, want 1", winners, copies)
	}
}

// Readings shaped as trucks send them ("OK", "warning_soft", each with Rivian's own time), through the job and real Postgres, with two
// server copies on the same truck: a warning that lasts a minute sends nothing, 30 minutes low in Park sends one push, and the wheel
// reading OK and then low again sends no second one.
func TestAsTrucksSendItOneLowTireMakesOnePush(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	pool, err := db.Open(ctx, testpg.DSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	uid, _ := db.EnsureUser(ctx, pool, "tl-real")
	if _, err := pool.ExecContext(ctx, `INSERT INTO vehicles (user_id, rivian_vehicle_id, model) VALUES ($1,'tl-veh-real','R1S')`, uid); err != nil {
		t.Fatal(err)
	}
	// A device that never touched the switch: it is on.
	if _, err := pool.ExecContext(ctx, `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1,'https://fcm.googleapis.com/fcm/send/tl-real','p','a')`, uid); err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC().Truncate(time.Second)
	word := "OK"
	latest := func(uuid.UUID, string) (*rivian.State, time.Time) {
		return &rivian.State{Gear: "P", TirePressureStatusFL: word, TirePressureStatusFR: "OK", TirePressureStatusRL: "OK", TirePressureStatusRR: "OK",
			TireStatusAt: [4]time.Time{now, now, now, now}}, now
	}
	pushes := 0
	var copies []*Job
	for range 2 {
		copies = append(copies, &Job{
			Source: NewSource(pool, latest, uuid.Nil), Live: true, Now: func() time.Time { return now },
			Deliver: func(context.Context, uuid.UUID, string, []string, []string) error { pushes++; return nil },
		})
	}
	// run advances the clock a minute at a time with the front left reading w, both copies ticking.
	run := func(w string, minutes int) {
		word = w
		for range minutes {
			now = now.Add(time.Minute)
			for _, j := range copies {
				j.Tick(ctx)
			}
		}
	}

	run("warning_soft", 1)
	run("OK", 45)
	if pushes != 0 {
		t.Fatalf("a warning that lasted a minute sent %d pushes", pushes)
	}
	run("warning_soft", 29)
	if pushes != 0 {
		t.Fatalf("sent before 30 minutes low: %d", pushes)
	}
	run("warning_soft", 3)
	if pushes != 1 {
		t.Fatalf("31 minutes low in Park with two server copies sent %d pushes, want 1", pushes)
	}
	run("OK", 5)
	run("warning_soft", 45)
	if pushes != 1 {
		t.Errorf("OK and then low again sent %d pushes, want still 1", pushes)
	}
}
