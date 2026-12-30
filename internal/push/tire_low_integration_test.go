//go:build integration

package push

import (
	"testing"

	"github.com/apohor/rivolt/internal/db"
)

// A re-registration keeps the stored tire-low switch, only its own setter (for the owner) changes it, and one-tap off
// clears it on every browser. The test sets the switch itself: it assumes no default.
func TestTireLowSwitchIsKeptAndOwnerOnly(t *testing.T) {
	ctx, pool := apnsDB(t)
	uid, _ := db.EnsureUser(ctx, pool, "tire-low-a")
	other, _ := db.EnsureUser(ctx, pool, "tire-low-b")
	st, _ := OpenStore(pool, uid)
	stOther, _ := OpenStore(pool, other)

	// The iPhone.
	sess := session(t, ctx, pool, uid)
	if err := st.UpsertAPNsDevice(ctx, sess, APNsDevice{Token: tok(0), Env: EnvSandbox, BundleID: "me.apoh.rivolt"}); err != nil {
		t.Fatal(err)
	}
	if ok, err := st.SetAPNsTireLow(ctx, tok(0), true); !ok || err != nil {
		t.Fatalf("owner could not turn it on: %v %v", ok, err)
	}
	devs, _ := st.ListLiveAPNsDevices(ctx)
	if len(devs) != 1 || !devs[0].Prefs.OnTireLow {
		t.Fatalf("turned on: %+v", devs)
	}
	if ok, _ := stOther.SetAPNsTireLow(ctx, tok(0), false); ok {
		t.Error("another user changed a device's tire-low switch")
	}
	if ok, err := st.SetAPNsTireLow(ctx, tok(0), false); !ok || err != nil {
		t.Fatalf("owner could not set it: %v %v", ok, err)
	}
	_ = st.UpsertAPNsDevice(ctx, sess, APNsDevice{Token: tok(0), Env: EnvProduction, BundleID: "me.apoh.rivolt"}) // re-register
	devs, _ = st.ListLiveAPNsDevices(ctx)
	if devs[0].Prefs.OnTireLow {
		t.Error("re-registering switched it back on: it must keep what was stored")
	}
	if p, ok, _ := st.APNsPrefs(ctx, tok(0)); !ok || p.OnTireLow {
		t.Errorf("APNsPrefs = %+v %v", p, ok)
	}

	// The browser.
	if err := st.Upsert(ctx, Subscription{Endpoint: "https://fcm.googleapis.com/fcm/send/tl", P256dh: "p", Auth: "a", OnChargingDone: true}); err != nil {
		t.Fatal(err)
	}
	if ok, err := st.SetTireLow(ctx, "https://fcm.googleapis.com/fcm/send/tl", true); !ok || err != nil {
		t.Fatalf("owner could not turn it on: %v %v", ok, err)
	}
	subs, _ := st.List(ctx)
	if len(subs) != 1 || !subs[0].OnTireLow {
		t.Fatalf("turned on: %+v", subs)
	}
	if ok, _ := stOther.SetTireLow(ctx, subs[0].Endpoint, false); ok {
		t.Error("another user changed a subscription's tire-low switch")
	}
	if ok, _ := st.SetTireLow(ctx, subs[0].Endpoint, false); !ok {
		t.Fatal("owner could not set it")
	}
	_ = st.Upsert(ctx, Subscription{Endpoint: subs[0].Endpoint, P256dh: "p", Auth: "a", OnChargingDone: true}) // a stale client re-subscribes
	if got, _ := st.Get(ctx, subs[0].Endpoint); got == nil || got.OnTireLow {
		t.Errorf("re-subscribing changed the switch: %+v", got)
	}
	// Both back on, so the one-tap off below has something to clear.
	_, _ = st.SetTireLow(ctx, subs[0].Endpoint, true)
	_, _ = st.SetAPNsTireLow(ctx, tok(0), true)
	// One-tap off clears it on the browser and the iPhone.
	if n, err := st.SwitchOffAll(ctx, "tire_low"); err != nil || n != 2 {
		t.Fatalf("SwitchOffAll = %d, %v", n, err)
	}
	if got, _ := st.Get(ctx, subs[0].Endpoint); got.OnTireLow {
		t.Error("one-tap off left it on")
	}
	if p, ok, _ := st.APNsPrefs(ctx, tok(0)); !ok || p.OnTireLow {
		t.Error("one-tap off left it on for the iPhone")
	}
}
