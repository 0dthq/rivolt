package overnight

import (
	"context"
	"testing"
	"time"

	"github.com/apohor/rivolt/internal/chargers"
)

func ownAt(km float64, day int, kw float64) OwnCharge {
	return OwnCharge{Lat: 34 + km/111.195, Lon: -118, At: time.Date(2026, 12, day, 18, 0, 0, 0, time.UTC), MaxPowerKW: kw}
}

func TestWithOwnCharge(t *testing.T) {
	a := placedArchive{fakeArchive: &fakeArchive{dcfc: []chargers.POI{fast("Listed", 10, false), fast("Super", 5, true), fast("Pair A", 20, false), fast("Pair B", 20.2, false)}}}
	ask := func(noTesla bool, own ...OwnCharge) Backup {
		t.Helper()
		fc, err := BackupChargerFor(context.Background(), a, 34, -118, noTesla)
		if err != nil {
			t.Fatal(err)
		}
		before := *fc
		got, err := WithOwnCharge(context.Background(), a, Backup{Charger: fc, WithinKm: BackupKm}, own, 34, -118, noTesla)
		if err != nil {
			t.Fatal(err)
		}
		if *fc != before {
			t.Errorf("the listed charger was changed: %+v", fc)
		}
		return got
	}
	plain := func(what string, b Backup) {
		t.Helper()
		if b.Charger.Name != "Listed" || b.Charger.Own != nil || b.OwnNear != nil {
			t.Errorf("%s: %+v %+v", what, b.Charger, b.OwnNear)
		}
	}
	plain("none of its own", ask(true))
	// Closer than the listed one: named next to it, never in its place. The latest charge at that place counts, not a later one elsewhere.
	got := ask(true, ownAt(3, 1, 200), ownAt(3.1, 14, 120), ownAt(30, 20, 150))
	if got.Charger.Name != "Listed" || got.Charger.Own != nil {
		t.Errorf("an own place took the place of a listed charger: %+v", got.Charger)
	}
	if n := got.OwnNear; n == nil || !n.Unlisted || n.At.Day() != 14 || n.MaxPowerKW != 120 || n.DistanceM < 3000 || n.DistanceM > 3200 {
		t.Errorf("own place: %+v", n)
	}
	// At the listed one: marked, and not called unlisted.
	if got := ask(true, ownAt(10.1, 14, 120)); got.Charger.Name != "Listed" || got.Charger.Own == nil || got.Charger.Own.Unlisted || got.OwnNear != nil {
		t.Errorf("at the listed one: %+v %+v", got.Charger, got.OwnNear)
	}
	// 500 m from a listed one it may be that one: not called unlisted.
	if got := ask(true, ownAt(9.5, 14, 120)); got.OwnNear != nil || got.Charger.Own == nil || got.Charger.Own.Unlisted {
		t.Errorf("500 m from the listed one: %+v %+v", got.Charger, got.OwnNear)
	}
	plain("farther than the listed one", ask(true, ownAt(12, 14, 120)))
	plain("at another listed one", ask(true, ownAt(5.1, 14, 120)))
	plain("two listed ones there", ask(true, ownAt(20.1, 14, 120)))

	bare := func(own ...OwnCharge) (Backup, error) {
		return WithOwnCharge(context.Background(), placedArchive{fakeArchive: &fakeArchive{}}, Backup{WithinKm: BackupKm}, own, 34, -118, false)
	}
	if got, err := bare(ownAt(60, 14, 120)); err != nil || got.Charger != nil || got.OwnNear != nil {
		t.Errorf("too far: %+v, %v", got, err)
	}
	if got, err := bare(ownAt(20, 14, 120)); err != nil || got.Charger == nil || got.Charger.Own == nil || !got.Charger.Own.Unlisted {
		t.Errorf("nothing listed: %+v, %v", got, err)
	}
	// The only listed one has a connector the truck can't use: the own place is the backup.
	tesla := placedArchive{fakeArchive: &fakeArchive{dcfc: []chargers.POI{fast("Super", 5, true)}}}
	super := &FastCharger{Name: "Super", DistanceM: 5000, TeslaOnly: true}
	if got, err := WithOwnCharge(context.Background(), tesla, Backup{Charger: super}, []OwnCharge{ownAt(20, 14, 120)}, 34, -118, true); err != nil || got.Charger.Name != "" || got.Charger.Own == nil {
		t.Errorf("no usable listed one: %+v, %v", got.Charger, err)
	}
	// Whether it is listed can't be read: nothing is claimed.
	failing := placedArchive{fakeArchive: &fakeArchive{}, failFast: true}
	if got, err := WithOwnCharge(context.Background(), failing, Backup{}, []OwnCharge{ownAt(20, 14, 120)}, 34, -118, false); err == nil || got.Charger != nil || got.OwnNear != nil {
		t.Errorf("listing not read: %+v, %v", got, err)
	}
}

func TestSuggestUsesOwnCharges(t *testing.T) {
	a := placedArchive{fakeArchive: &fakeArchive{hotels: []chargers.POI{hotel("Bare", 795, 2, 7)}}}
	res, err := Suggest(a, Request{Path: route(1000), DriveSec: 10 * 3600, BudgetHours: 8, Backup: true, Own: []OwnCharge{ownAt(800, 14, 120)}})
	if err != nil || len(res.Candidates) != 1 {
		t.Fatalf("%+v, %v", res, err)
	}
	if b := res.Candidates[0].Backup; b == nil || b.Charger == nil || b.Charger.Own == nil {
		t.Errorf("backup: %+v", b)
	}
}
