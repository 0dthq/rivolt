//go:build integration

package push

import (
	"testing"

	"github.com/apohor/rivolt/internal/db"
)

// KindsOn counts the account's browsers and signed-in iPhones: it is what shows the website's one-tap stops to someone whose
// only device with a switch on is the iPhone.
func TestKindsOnCountsBrowsersAndSignedInIPhones(t *testing.T) {
	ctx, pool := apnsDB(t)
	uid, _ := db.EnsureUser(ctx, pool, "kinds-on-a")
	other, _ := db.EnsureUser(ctx, pool, "kinds-on-b")
	st, _ := OpenStore(pool, uid)
	stOther, _ := OpenStore(pool, other)
	check := func(s *Store, plug, milestones, leftOpen bool) {
		t.Helper()
		on, err := s.KindsOn(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if on["plug_in_reminder"] != plug || on["milestones"] != milestones || on["left_open"] != leftOpen {
			t.Fatalf("KindsOn = %v, want plug %v milestones %v left open %v", on, plug, milestones, leftOpen)
		}
	}
	check(st, false, false, false)

	sess := session(t, ctx, pool, uid)
	if err := st.UpsertAPNsDevice(ctx, sess, APNsDevice{Token: tok(0), Env: EnvSandbox, BundleID: "me.apoh.rivolt"}); err != nil {
		t.Fatal(err)
	}
	if ok, err := st.SetAPNsLeftOpen(ctx, tok(0), true); !ok || err != nil {
		t.Fatalf("set iPhone left open: %v %v", ok, err)
	}
	check(st, false, false, true)
	check(stOther, false, false, false)

	if err := st.Upsert(ctx, Subscription{Endpoint: "https://fcm.googleapis.com/fcm/send/k", P256dh: "p", Auth: "a"}); err != nil {
		t.Fatal(err)
	}
	yes := true
	if _, err := st.SetOptIns(ctx, "https://fcm.googleapis.com/fcm/send/k", nil, &yes); err != nil {
		t.Fatal(err)
	}
	check(st, false, true, true)

	// A signed-out iPhone gets nothing, so it offers nothing to stop.
	if _, err := pool.ExecContext(ctx, `UPDATE sessions SET revoked_at = now() WHERE user_id = $1`, uid); err != nil {
		t.Fatal(err)
	}
	check(st, false, true, false)

	// The low-tire alert is counted, so it can be stopped from a browser that does not have it.
	if err := st.Upsert(ctx, Subscription{Endpoint: "https://fcm.googleapis.com/fcm/send/kinds-tire", P256dh: "p", Auth: "a"}); err != nil {
		t.Fatal(err)
	}
	if ok, err := st.SetTireLow(ctx, "https://fcm.googleapis.com/fcm/send/kinds-tire", true); !ok || err != nil {
		t.Fatalf("turn tire low on: %v %v", ok, err)
	}
	if on, err := st.KindsOn(ctx); err != nil || !on["tire_low"] {
		t.Fatalf("tire low turned on: %v %v", on, err)
	}
	if _, err := st.SwitchOffAll(ctx, "tire_low"); err != nil {
		t.Fatal(err)
	}
	if on, err := st.KindsOn(ctx); err != nil || on["tire_low"] {
		t.Fatalf("tire low after it is turned off: %v %v", on, err)
	}
}
