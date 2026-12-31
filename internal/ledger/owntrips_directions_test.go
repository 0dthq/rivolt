package ledger

import (
	"fmt"
	"maps"
	"slices"
	"testing"
	"time"
)

// What was left out moves nothing where the truck is known to have stood: the way there and back is still told. A leg that is left out is read from
// where the truck was before it and after it, and nothing is told when that can't be known.
func TestOwnTrip_DirectionsAcrossGaps(t *testing.T) {
	all := []string{"d1", "d2", "d3", "d4", "d5"}
	drive := func(in *Input, id string) *Drive {
		for i := range in.Drives {
			if in.Drives[i].ID == id {
				return &in.Drives[i]
			}
		}
		return nil
	}
	remove := func(in *Input, id string) {
		var ds []Drive
		for _, d := range in.Drives {
			if d.ID != id {
				ds = append(ds, d)
			}
		}
		in.Drives = ds
	}
	for _, c := range []struct {
		name   string
		picked []string
		change func(*Input) // after the pick
		want   map[string]string
	}{
		{"a short drive around the far end", []string{"d1", "d2", "d4", "d5"}, nil,
			map[string]string{"d1": "out", "d2": "out", "d4": "back", "d5": "back"}},
		{"the leg that arrives", []string{"d1", "d3", "d4", "d5"}, nil,
			map[string]string{"d1": "out", "d3": "local", "d4": "back", "d5": "back"}},
		{"the leg that leaves", []string{"d1", "d2", "d3", "d5"}, nil,
			map[string]string{"d1": "out", "d2": "out", "d3": "local", "d5": "back"}},
		{"a picked drive that is gone", all, func(in *Input) { remove(in, "d3") },
			map[string]string{"d1": "out", "d2": "out", "d4": "back", "d5": "back"}},
		{"no position beside the gap", []string{"d1", "d2", "d4", "d5"}, func(in *Input) { drive(in, "d4").StartLat = nil }, map[string]string{}},
		{"not from home", []string{"d2", "d4", "d5"}, nil, map[string]string{}},
	} {
		in := wholeTripInput()
		in.Own = []OwnTrip{ownTrip(in, "a", c.picked, nil)}
		if c.change != nil {
			c.change(&in)
		}
		w := buildOwn(t, in, "a")
		if !w.Own.Gaps {
			t.Errorf("%s: no gap", c.name)
		}
		if !maps.Equal(w.Directions, c.want) {
			t.Errorf("%s: directions = %v, want %v", c.name, w.Directions, c.want)
		}
	}
}

// Four short drives around the far end, none of them picked, don't take the way there and back away.
func TestOwnTrip_FourShortDrivesLeftOutAtTheFarEnd(t *testing.T) {
	in := wholeTripInput()
	around := in.Drives[2] // d3, the drive around the far end
	for i, id := range []string{"s1", "s2", "s3"} {
		d := around
		d.ID, d.StartedAt, d.EndedAt = id, around.StartedAt.Add(time.Duration(i+1)*time.Hour), around.EndedAt.Add(time.Duration(i+1)*time.Hour)
		in.Drives = append(in.Drives, d)
	}
	in.Own = []OwnTrip{ownTrip(in, "a", []string{"d1", "d2", "d4", "d5"}, nil)}
	w := buildOwn(t, in, "a")
	want := map[string]string{"d1": "out", "d2": "out", "d4": "back", "d5": "back"}
	if !w.Own.Gaps || !maps.Equal(w.Directions, want) {
		t.Errorf("gaps %v, directions = %v, want %v", w.Own.Gaps, w.Directions, want)
	}
}

// The truck came home in what was left out and went out again: that isn't one way there and back, so none is told.
func TestOwnTrip_CameHomeMidSetTellsNoDirections(t *testing.T) {
	in := wholeTripInput()
	home := in.Drives[0]
	in.Drives[1].StartLat, in.Drives[1].StartLon = home.StartLat, home.StartLon
	in.Own = []OwnTrip{ownTrip(in, "a", []string{"d1", "d2", "d5"}, nil)}
	w := buildOwn(t, in, "a")
	if !w.Own.Gaps || len(w.Directions) != 0 {
		t.Errorf("gaps %v, directions = %v", w.Own.Gaps, w.Directions)
	}
}

// Each set is picked from a truck that drove these places one after the other: what was left out must never turn a way around.
func TestOwnTrip_DirectionsReadWhatWasLeftOut(t *testing.T) {
	a, b, c := latHome+1.5, latHome+2.5, latHome+1.8 // ~170, ~280 and ~200 km north
	errand := latHome + 0.1
	h := latHome
	for _, tc := range []struct {
		name   string
		lats   []float64
		picked []string
		gone   string
		want   map[string]string
	}{
		{"came home in what was left out, same place on both sides", []float64{h, a, b, a, h, a, b, a, h}, []string{"d1", "d2", "d6", "d7", "d8"}, "", map[string]string{}},
		{"the far end was left out", []float64{h, a, b, a, c, h}, []string{"d1", "d4", "d5"}, "", map[string]string{"d1": "out", "d4": "back", "d5": "back"}},
		{"the last leg is not picked", []float64{h, a, b, a, h}, []string{"d1", "d2", "d3"}, "", map[string]string{"d1": "out", "d2": "out", "d3": "back"}},
		{"the last leg is gone", []float64{h, a, b, a, h}, []string{"d1", "d2", "d3", "d4"}, "d4", map[string]string{}},
		{"two outings with nothing left out", []float64{h, a, h, b, h}, []string{"d1", "d2", "d3", "d4"}, "", map[string]string{}},
		{"an errand before setting off has no way of its own", []float64{h, errand, h, b, h}, []string{"d1", "d2", "d3", "d4"}, "", map[string]string{"d3": "out", "d4": "back"}},
		{"an errand after getting back has none either", []float64{h, b, h, errand, h}, []string{"d1", "d2", "d3", "d4"}, "", map[string]string{"d1": "out", "d2": "back"}},
		{"a shorter outing before a long one", []float64{h, latHome + 2, h, latHome + 9, h}, []string{"d1", "d2", "d3", "d4"}, "", map[string]string{}},
		{"a drive the history never had", []float64{h, a, h, a, h}, []string{"d1", "d2", "d4"}, "d3", map[string]string{}},
		{"the history ends before getting home", []float64{h, a, b, a, h}, []string{"d1", "d3"}, "d4", map[string]string{"d1": "out"}},
	} {
		in := Input{Config: cfg(), Now: ts("2026-10-20T00:00:00Z")}
		for i := 1; i < len(tc.lats); i++ {
			start := ts("2026-10-03T08:00:00Z").Add(time.Duration(i-1) * 3 * time.Hour)
			in.Drives = append(in.Drives, drv(fmt.Sprintf("d%d", i), start.Format(time.RFC3339), 2*time.Hour, 100, 40, tc.lats[i-1], tc.lats[i]))
		}
		in.Own = []OwnTrip{ownTrip(in, "a", tc.picked, nil)}
		if tc.gone != "" {
			in.Drives = slices.DeleteFunc(in.Drives, func(d Drive) bool { return d.ID == tc.gone })
		}
		if w := buildOwn(t, in, "a"); !maps.Equal(w.Directions, tc.want) {
			t.Errorf("%s: directions = %v, want %v", tc.name, w.Directions, tc.want)
		}
	}
}
