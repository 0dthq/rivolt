package ledger

import (
	"fmt"
	"maps"
	"math/rand/v2"
	"slices"
	"testing"
	"time"
)

// chain is a truck that drove these places one after the other, three hours apart; lats are degrees north.
func chain(lats []float64) Input {
	in := Input{Config: cfg(), Now: ts("2026-11-20T00:00:00Z")}
	for i := 1; i < len(lats); i++ {
		start := ts("2026-10-03T08:00:00Z").Add(time.Duration(i-1) * 3 * time.Hour)
		in.Drives = append(in.Drives, drv(fmt.Sprintf("d%d", i), start.Format(time.RFC3339), 2*time.Hour, 100, 40, lats[i-1], lats[i]))
	}
	return in
}

func wantWays(t *testing.T, name string, lats []float64, picked []string, gone string, want map[string]string) {
	t.Helper()
	in := chain(lats)
	in.Own = []OwnTrip{ownTrip(in, "a", picked, nil)}
	if gone != "" {
		in.Drives = slices.DeleteFunc(in.Drives, func(d Drive) bool { return d.ID == gone })
	}
	if w := buildOwn(t, in, "a"); !maps.Equal(w.Directions, want) {
		t.Errorf("%s: directions = %v, want %v", name, w.Directions, want)
	}
}

// Four short drives around the far end, none of them picked, don't take the way there and back away.
func TestOwnTrip_FourShortDrivesLeftOutAtTheFarEnd(t *testing.T) {
	h, a, b := latHome, latHome+1.5, latHome+2.5
	wantWays(t, "out and back", []float64{h, a, b, b + 0.005, b, b - 0.006, b, a, h}, []string{"d1", "d2", "d7", "d8"}, "",
		map[string]string{"d1": "out", "d2": "out", "d7": "back", "d8": "back"})
}

// The truck came home in what was left out and went out again: that isn't one way there and back, so none is told.
func TestOwnTrip_CameHomeMidSetTellsNoDirections(t *testing.T) {
	h, a, b := latHome, latHome+1.5, latHome+2.5
	wantWays(t, "came home", []float64{h, a, b, a, h, a, b, a, h}, []string{"d1", "d2", "d7", "d8"}, "", map[string]string{})
}

// Anything left out that could have changed a way, or that the history doesn't have, leaves the ways untold.
func TestOwnTrip_NoDirectionsUnlessTheTruckStayed(t *testing.T) {
	h, a, b, c := latHome, latHome+1.5, latHome+2.5, latHome+3.5
	none := map[string]string{}
	wantWays(t, "the leg that arrives is left out", []float64{h, a, b, a, h}, []string{"d1", "d3", "d4"}, "", none)
	wantWays(t, "the truck moved in what was left out", []float64{h, a, a + 0.1, h}, []string{"d1", "d3"}, "", none)
	wantWays(t, "further in what was left out", []float64{h, a, b, c, b, a, h}, []string{"d1", "d2", "d5", "d6"}, "", none)
	wantWays(t, "a picked drive is gone", []float64{h, a, b, b + 0.005, b, a, h}, []string{"d1", "d2", "d3", "d5", "d6"}, "d3", none)
	wantWays(t, "a drive the history never had", []float64{h, a, b, b + 0.1, b, a, h}, []string{"d1", "d2", "d5", "d6"}, "d4", none)
	wantWays(t, "not from home", []float64{h, a, b, b + 0.005, b, a, h}, []string{"d2", "d5", "d6"}, "", none)
}

// Whenever ways are told with drives left out, they are the ones of the set with nothing left out from its first drive to its last.
func TestOwnTrip_ToldDirectionsAreTheWholeSets(t *testing.T) {
	places := []float64{latHome, latHome + 0.1, latHome + 1.5, latHome + 2.5, latHome + 2.505, latHome + 2.9}
	r := rand.New(rand.NewPCG(1, 2))
	told := 0
	for range 20000 {
		lats := []float64{latHome}
		for range 3 + r.IntN(7) {
			lats = append(lats, places[r.IntN(len(places))])
		}
		in := chain(lats)
		var picked []string
		for _, d := range in.Drives {
			if r.IntN(4) > 0 {
				picked = append(picked, d.ID)
			}
		}
		if len(picked) < 2 {
			continue
		}
		in.Own = []OwnTrip{ownTrip(in, "a", picked, nil)}
		var all []string
		in1 := false
		for _, d := range in.Drives {
			in1 = in1 || d.ID == picked[0]
			if in1 {
				all = append(all, d.ID)
			}
			if d.ID == picked[len(picked)-1] {
				break
			}
		}
		got := buildOwn(t, in, "a").Directions
		if len(got) == 0 || len(all) == len(picked) {
			continue
		}
		told++
		in.Own = []OwnTrip{ownTrip(in, "a", all, nil)}
		whole := buildOwn(t, in, "a").Directions
		for id, w := range got {
			if whole[id] != w {
				t.Fatalf("%v picked %v: %s told as %q, the whole set says %q", lats, picked, id, w, whole[id])
			}
		}
	}
	if told < 100 {
		t.Fatalf("only %d sets told anything", told)
	}
}

// Moving the truck at home, or a short errand, before leaving or after coming back isn't coming home from the trip.
func TestOwnTrip_MovesNearHomeKeepTheWays(t *testing.T) {
	h, a, b := latHome, latHome+1.5, latHome+2.5
	for name, near := range map[string]float64{"moved at home": h + 0.0005, "short errand": h + 0.05} {
		wantWays(t, name+" before leaving", []float64{h, near, h, a, b, b + 0.005, b, a, h}, []string{"d1", "d2", "d3", "d4", "d7", "d8"}, "",
			map[string]string{"d1": "out", "d2": "out", "d3": "out", "d4": "out", "d7": "back", "d8": "back"})
		wantWays(t, name+" after coming back", []float64{h, a, b, b + 0.005, b, a, h, near, h}, []string{"d1", "d2", "d5", "d6", "d7", "d8"}, "",
			map[string]string{"d1": "out", "d2": "out", "d5": "back", "d6": "back", "d7": "back", "d8": "back"})
	}
}

// A set that never gets 25 km from home has no there and back, so nothing calls its drive home "While there".
func TestOwnTrip_NeverFarFromHomeTellsNoDirections(t *testing.T) {
	h, near := latHome, latHome+0.1
	wantWays(t, "complete", []float64{h, near, h}, []string{"d1", "d2"}, "", map[string]string{})
	wantWays(t, "one left out", []float64{h, near, near + 0.005, near, h}, []string{"d1", "d4"}, "", map[string]string{})
}
