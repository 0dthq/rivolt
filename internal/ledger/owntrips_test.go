package ledger

import (
	"maps"
	"slices"
	"testing"
	"time"
)

func ownItem(in Input, kind, id string) OwnItem {
	for _, d := range in.Drives {
		if kind == KindDrive && d.ID == id {
			return OwnItem{kind, id, d.StartedAt, d.EndedAt}
		}
	}
	for _, c := range in.Charges {
		if kind == KindCharge && c.ID == id {
			return OwnItem{kind, id, c.StartedAt, c.EndedAt}
		}
	}
	panic("no " + kind + " " + id)
}

func ownTrip(in Input, id string, drives, charges []string) OwnTrip {
	t := OwnTrip{ID: id, VehicleID: in.Drives[0].VehicleID, Title: "Mine " + id}
	for _, d := range drives {
		t.Items = append(t.Items, ownItem(in, KindDrive, d))
	}
	for _, c := range charges {
		t.Items = append(t.Items, ownItem(in, KindCharge, c))
	}
	return t
}

func october(in Input) []Trip {
	return BuildTrips(in, ts("2026-10-01T00:00:00Z"), ts("2026-11-01T00:00:00Z"), chicago).Trips
}

func buildOwn(t *testing.T, in Input, id string) WholeTrip {
	t.Helper()
	w, ok := BuildOwnTrip(in, OwnTripPrefix+id, chicago)
	if !ok || w.Own == nil {
		t.Fatalf("own trip %s: %v", id, ok)
	}
	return w
}

// An own trip is listed instead of the automatic one it shares an activity with, needs no fast charge or distance, and gives it back when it goes.
func TestOwnTrip_ReplacesTheAutomaticOne(t *testing.T) {
	in := wholeTripInput()
	if got := october(in); len(got) != 1 || got[0].TripID != "trip_d1" || got[0].Own {
		t.Fatalf("automatic: %+v", got)
	}
	auto := october(in)[0]
	if OwnTripOf(in, auto) != nil {
		t.Error("replaced by nothing")
	}
	in.Own = []OwnTrip{ownTrip(in, "a", []string{"d3"}, nil)}
	got := october(in)
	if len(got) != 1 || got[0].TripID != "own_a" || !got[0].Own || got[0].Name != "Mine a" || got[0].Miles != 5 || got[0].FastSessions != 0 || got[0].Cost != 0 {
		t.Fatalf("own: %+v", got)
	}
	if r := OwnTripOf(in, auto); r == nil || r.TripID != "own_a" || r.Name != "Mine a" {
		t.Errorf("replaced by %+v", r)
	}
	// Another truck's trip hides nothing.
	in.Own[0].VehicleID = "another"
	if got := october(in); len(got) != 2 || got[1].TripID != "trip_d1" && got[0].TripID != "trip_d1" {
		t.Errorf("another truck's: %+v", got)
	}
}

// The whole outing picked is the same page as the automatic trip's.
func TestOwnTrip_WholeOutingReadsTheSame(t *testing.T) {
	in := wholeTripInput()
	auto, _ := BuildWholeTrip(in, "trip_d1", chicago)
	in.Own = []OwnTrip{ownTrip(in, "a", auto.Trip.DriveIDs, auto.Trip.ChargeIDs)}
	w := buildOwn(t, in, "a")
	if w.Own.Gaps || w.Own.MissingDrives+w.Own.MissingCharges != 0 {
		t.Errorf("own = %+v", w.Own)
	}
	if w.Trip.Miles != auto.Trip.Miles || w.Trip.Cost != auto.Trip.Cost || w.ChargingMin != auto.ChargingMin || len(w.Days) != len(auto.Days) ||
		len(w.Trouble) != len(auto.Trouble) || len(w.Insights) != len(auto.Insights) || len(w.Directions) != len(auto.Directions) {
		t.Errorf("own %+v\nauto %+v", w, auto)
	}
	for id, d := range auto.Directions {
		if w.Directions[id] != d {
			t.Errorf("%s = %q, want %q", id, w.Directions[id], d)
		}
	}
}

// What was left out is never spoken about: no quiet days, no parked loss across it, no trouble told in part.
func TestOwnTrip_GapsAreNotGuessed(t *testing.T) {
	in := wholeTripInput()
	in.Own = []OwnTrip{ownTrip(in, "a", []string{"d1", "d2", "d5"}, []string{"f1", "f2", "f3", "again"})}
	w := buildOwn(t, in, "a")
	// The way there and back is still told: the truck's places on either side of what was left out are known (owntrips_directions_test.go).
	if !w.Own.Gaps || !maps.Equal(w.Directions, map[string]string{"d1": DirectionOut, "d2": DirectionOut, "d5": DirectionBack}) {
		t.Errorf("gaps %v, directions %v", w.Own.Gaps, w.Directions)
	}
	var days []string
	for _, d := range w.Days {
		days = append(days, d.Date)
	}
	if !slices.Equal(days, []string{"2026-10-03", "2026-10-07"}) { // the 5th has a drive that isn't in the trip
		t.Errorf("days = %v", days)
	}
	if len(w.Trouble) != 0 { // ok1 worked, and cut was cut off: both left out
		t.Errorf("trouble = %+v", w.Trouble)
	}
	for _, i := range w.Insights {
		if i.Code == "parked_loss" {
			t.Errorf("parked loss over a gap: %+v", i)
		}
	}
	if w.Trip.Miles != 375 || w.Trip.KWhUsed != 150 {
		t.Errorf("totals = %v mi, %v kWh", w.Trip.Miles, w.Trip.KWhUsed)
	}
	// Days on which the truck did nothing at all are known, so they stay.
	in = wholeTripInput()
	in.Own = []OwnTrip{ownTrip(in, "a", []string{"d1", "d2", "d3"}, []string{"f1", "f2", "f3", "ok1"})}
	if w = buildOwn(t, in, "a"); len(w.Days) != 3 || w.Own.Gaps || len(w.Trouble) != 1 {
		t.Errorf("days %d, own %+v, trouble %d", len(w.Days), w.Own, len(w.Trouble))
	}
	// Not back home: none of it is the way back. And a set that begins away from home has no way there.
	for id, d := range w.Directions {
		if d == DirectionBack {
			t.Errorf("%s is the way back of a trip that never came back", id)
		}
	}
	in.Own = []OwnTrip{ownTrip(in, "a", []string{"d4", "d5"}, []string{"cut", "again"})}
	if w = buildOwn(t, in, "a"); len(w.Directions) != 0 {
		t.Errorf("directions = %v", w.Directions)
	}
}

// The choice outlives its rows: merged, split, stored again under another id, or a duplicate of a better one.
func TestOwnTrip_FindsRowsAgain(t *testing.T) {
	base := wholeTripInput()
	pick := ownTrip(base, "a", []string{"d1", "d2"}, []string{"ok1", "hotel"})
	drive := func(in *Input, id string) *Drive {
		for i := range in.Drives {
			if in.Drives[i].ID == id {
				return &in.Drives[i]
			}
		}
		return nil
	}
	for _, c := range []struct {
		name    string
		change  func(*Input)
		drives  []string
		charges []string
		missing int
	}{
		{"unchanged", func(*Input) {}, []string{"d1", "d2"}, []string{"ok1", "hotel"}, 0},
		{"new id, a few seconds off", func(in *Input) { d := drive(in, "d1"); d.ID, d.StartedAt = "d1x", d.StartedAt.Add(20*time.Second) }, []string{"d1x", "d2"}, []string{"ok1", "hotel"}, 0},
		{"a longer import covers it", func(in *Input) {
			d := *drive(in, "d1")
			d.ID, d.Source = "imp", "electrafi_import"
			d.EndedAt = d.EndedAt.Add(time.Minute)
			in.Drives = append(in.Drives, d)
		}, []string{"d1", "d2"}, []string{"ok1", "hotel"}, 0},
		{"split in two", func(in *Input) {
			d := drive(in, "d1")
			second := *d
			d.EndedAt = d.StartedAt.Add(50 * time.Minute)
			second.ID, second.StartedAt = "d1b", d.EndedAt.Add(5*time.Minute)
			in.Drives = append(in.Drives, second)
		}, []string{"d1", "d1b", "d2"}, []string{"ok1", "hotel"}, 0},
		{"gone", func(in *Input) { in.Drives = slices.DeleteFunc(in.Drives, func(d Drive) bool { return d.ID == "d1" }) }, []string{"d2"}, []string{"ok1", "hotel"}, 1},
	} {
		in := wholeTripInput()
		in.Own = []OwnTrip{pick}
		c.change(&in)
		w := buildOwn(t, in, "a")
		if !slices.Equal(w.Trip.DriveIDs, c.drives) || !slices.Equal(w.Trip.ChargeIDs, c.charges) || w.Own.MissingDrives != c.missing || w.Own.MissingCharges != 0 {
			t.Errorf("%s: drives %v charges %v %+v", c.name, w.Trip.DriveIDs, w.Trip.ChargeIDs, w.Own)
		}
	}
	// With everything gone it still has its title and its dates.
	in := Input{Config: base.Config, Now: base.Now, Own: []OwnTrip{pick}}
	w := buildOwn(t, in, "a")
	if w.Trip.Name != "Mine a" || !w.Trip.StartedAt.Equal(base.Drives[0].StartedAt) || w.Own.MissingDrives != 2 || w.Own.MissingCharges != 2 || w.Days == nil || len(october(in)) != 1 {
		t.Errorf("all gone: %+v", w)
	}
}

// Two trips that each had one part of what is now one row: it counts in one of them only.
func TestOwnTrip_MergedRowCountsOnce(t *testing.T) {
	in := wholeTripInput()
	a, b := ownTrip(in, "a", []string{"d1", "d2"}, nil), ownTrip(in, "b", []string{"d3"}, nil)
	first := a.Items[0]
	b.Items = append(b.Items, OwnItem{KindDrive, "piece", first.EndedAt.Add(-20 * time.Minute), first.EndedAt})
	in.Own = []OwnTrip{b, a}
	if w := buildOwn(t, in, "a"); !slices.Equal(w.Trip.DriveIDs, []string{"d1", "d2"}) {
		t.Errorf("a = %v", w.Trip.DriveIDs)
	}
	if w := buildOwn(t, in, "b"); !slices.Equal(w.Trip.DriveIDs, []string{"d3"}) || w.Own.MissingDrives != 0 {
		t.Errorf("b = %v %+v", w.Trip.DriveIDs, w.Own)
	}
}

func TestPickOwn(t *testing.T) {
	in := wholeTripInput()
	dup := in.Drives[0]
	dup.ID, dup.Source = "imp", "electrafi_import"
	other := in.Drives[2]
	other.ID, other.VehicleID = "o1", "another"
	in.Drives = append(in.Drives, dup, other)
	p := PickOwn(in, "", []string{"imp", "d1", "d2"}, []string{"ok1"})
	if len(p.Items) != 3 || p.Vehicles != 1 || p.VehicleID != in.Drives[0].VehicleID || p.Unknown != nil || p.TakenBy != nil || p.Items[0].ID != "d1" || p.Items[0].EndedAt != in.Drives[0].EndedAt {
		t.Errorf("a duplicate: %+v", p)
	}
	if p := PickOwn(in, "", []string{"d1", "nope"}, nil); len(p.Unknown) != 1 || p.Unknown[0] != "drive:nope" {
		t.Errorf("unknown: %+v", p)
	}
	if p := PickOwn(in, "", []string{"d1", "o1"}, nil); p.Vehicles != 2 {
		t.Errorf("two trucks: %+v", p)
	}
	in.Own = []OwnTrip{ownTrip(in, "a", []string{"d2"}, nil)}
	if p := PickOwn(in, "", []string{"d1", "d2"}, nil); p.TakenBy == nil || p.TakenBy.TripID != "own_a" || len(p.Taken) != 1 || p.Taken[0].ID != "d2" {
		t.Errorf("taken: %+v", p)
	}
}

// Only the start that is stored decides the period: a later period, for which the beginning isn't loaded, doesn't list the trip again.
func TestOwnTrip_ListedInItsOwnPeriodOnly(t *testing.T) {
	in := wholeTripInput()
	in.Own = []OwnTrip{ownTrip(in, "a", []string{"d1", "d5"}, nil)}
	in.Drives = in.Drives[4:]
	if got := BuildTrips(in, ts("2026-10-06T00:00:00Z"), ts("2026-11-01T00:00:00Z"), chicago).Trips; len(got) != 0 {
		t.Errorf("listed again: %+v", got)
	}
}

// An activity that is gone is a gap like one that was left out.
func TestOwnTrip_GoneIsAGap(t *testing.T) {
	in := wholeTripInput()
	in.Own = []OwnTrip{ownTrip(in, "a", []string{"d1", "d2", "d3", "d4", "d5"}, []string{"ok1"})}
	in.Drives = slices.DeleteFunc(in.Drives, func(d Drive) bool { return d.ID == "d3" })
	in.Charges = slices.DeleteFunc(in.Charges, func(c Charge) bool { return c.ID == "hotel" })
	for i := range in.Drives {
		if in.Drives[i].ID == "d4" {
			in.Drives[i].StartSoC = f(20)
		}
	}
	w := buildOwn(t, in, "a")
	if !w.Own.Gaps || w.Own.MissingDrives != 1 || !w.Own.GapBefore["d4"] || !w.Own.GapBefore["d2"] || w.Own.GapBefore["d5"] != true {
		t.Errorf("own = %+v", w.Own) // d2 and d5 follow plug-ins that were left out
	}
	if len(w.Days) != 2 {
		t.Errorf("days = %+v", w.Days)
	}
	for _, i := range w.Insights {
		if i.Code == "parked_loss" {
			t.Errorf("parked loss across a drive that is gone: %+v", i)
		}
	}
}

// Whatever a trip's page shows can be saved as that trip, and what another one shows can't.
func TestPickOwn_AgreesWithThePages(t *testing.T) {
	in := wholeTripInput()
	a, b := ownTrip(in, "a", []string{"d1", "d2"}, nil), ownTrip(in, "b", []string{"d3"}, nil)
	first := a.Items[0]
	b.Items = append(b.Items, OwnItem{KindDrive, "piece", first.EndedAt.Add(-20 * time.Minute), first.EndedAt})
	in.Own = []OwnTrip{b, a}
	w := buildOwn(t, in, "a")
	if p := PickOwn(in, "a", w.Trip.DriveIDs, w.Trip.ChargeIDs); p.TakenBy != nil || len(p.Items) != 2 {
		t.Errorf("a as shown: %+v", p)
	}
	if p := PickOwn(in, "b", []string{"d1", "d3"}, nil); p.TakenBy == nil || p.TakenBy.TripID != "own_a" {
		t.Errorf("b with a's drive: %+v", p)
	}
	// The trip that stored the row's very id has it, not one that stored a duplicate of it: the stored key allows one.
	dup := in.Drives[0]
	dup.ID, dup.Source = "imp", "electrafi_import"
	in.Drives = append(in.Drives, dup)
	in.Own = []OwnTrip{{ID: "old", VehicleID: a.VehicleID, Items: []OwnItem{{KindDrive, "imp", dup.StartedAt, dup.EndedAt}}}, a}
	if p := PickOwn(in, "old", []string{"imp"}, nil); p.TakenBy == nil || p.TakenBy.TripID != "own_a" {
		t.Errorf("a duplicate: %+v", p)
	}
}

func TestOwnActivities(t *testing.T) {
	in := wholeTripInput()
	dup := in.Drives[0]
	dup.ID, dup.Source = "imp", "electrafi_import"
	in.Drives = append(in.Drives, dup)
	in.Own = []OwnTrip{ownTrip(in, "a", []string{"d3"}, nil)}
	var got []string
	for _, a := range OwnActivities(in, ts("2026-10-03T05:00:00Z"), ts("2026-10-06T05:00:00Z"), chicago) {
		s := a.Date[8:] + " " + a.ID + " " + a.Place
		if a.Failed {
			s += " failed"
		}
		if a.Trip != nil {
			s += " " + a.Trip.TripID
		}
		got = append(got, s)
	}
	want := []string{"03 d1 ", "03 f1 away failed", "03 f2 away failed", "03 f3 away failed", "03 ok1 fast", "03 d2 ", "05 d3  own_a", "05 hotel away"}
	if !slices.Equal(got, want) {
		t.Errorf("got  %q\nwant %q", got, want)
	}
}
