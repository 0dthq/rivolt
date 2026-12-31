package ledger

import (
	"maps"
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
