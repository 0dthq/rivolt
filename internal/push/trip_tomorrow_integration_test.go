//go:build integration

package push

import (
	"testing"

	"github.com/apohor/rivolt/internal/db"
)

// An iPhone that never touched the switch is on; its owner alone turns it off, and a re-registration keeps that.
func TestTripTomorrowSwitchOnAnIPhone(t *testing.T) {
	ctx, pool := apnsDB(t)
	uid, _ := db.EnsureUser(ctx, pool, "trip-tomorrow-a")
	other, _ := db.EnsureUser(ctx, pool, "trip-tomorrow-b")
	st, _ := OpenStore(pool, uid)
	stOther, _ := OpenStore(pool, other)
	sess := session(t, ctx, pool, uid)
	register := func() {
		t.Helper()
		if err := st.UpsertAPNsDevice(ctx, sess, APNsDevice{Token: tok(0), Env: EnvSandbox, BundleID: "me.apoh.rivolt"}); err != nil {
			t.Fatal(err)
		}
	}
	on := func() bool {
		t.Helper()
		devs, err := st.ListLiveAPNsDevices(ctx)
		if err != nil || len(devs) != 1 {
			t.Fatal(devs, err)
		}
		p, ok, err := st.APNsPrefs(ctx, tok(0))
		if err != nil || !ok || p.OnTripTomorrow != devs[0].Prefs.OnTripTomorrow {
			t.Fatal(p, ok, err)
		}
		return p.OnTripTomorrow
	}
	register()
	if !on() {
		t.Fatal("a new device is off")
	}
	if ok, _ := stOther.SetAPNsTripTomorrow(ctx, tok(0), false); ok || !on() {
		t.Fatal("another user changed it")
	}
	if ok, err := st.SetAPNsTripTomorrow(ctx, tok(0), false); !ok || err != nil || on() {
		t.Fatal("the owner could not turn it off:", ok, err)
	}
	register()
	if on() {
		t.Fatal("re-registering switched it back on")
	}
}
