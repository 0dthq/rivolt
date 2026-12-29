package api

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/ledger"
	"github.com/apohor/rivolt/internal/trips"
)

// nullLists names every list or map in a decoded answer that came as null: a field without omitempty is always sent, and the pages loop over it.
func nullLists(v reflect.Value, at string) (out []string) {
	switch v.Kind() {
	case reflect.Pointer:
		if !v.IsNil() {
			out = nullLists(v.Elem(), at)
		}
	case reflect.Slice, reflect.Array:
		for i := range v.Len() {
			out = append(out, nullLists(v.Index(i), at+"[]")...)
		}
	case reflect.Struct:
		for i := range v.NumField() {
			f, x := v.Type().Field(i), v.Field(i)
			tag := f.Tag.Get("json")
			if !f.IsExported() || tag == "-" {
				continue
			}
			name, _, _ := strings.Cut(tag, ",")
			if (x.Kind() == reflect.Slice || x.Kind() == reflect.Map) && x.IsNil() && !strings.Contains(tag, ",omit") {
				out = append(out, at+"."+name)
				continue
			}
			if name != "" {
				out = append(out, nullLists(x, at+"."+name)...)
				continue
			}
			for _, bad := range nullLists(x, at) { // embedded: a field the outer struct has too is not sent
				if !strings.Contains(strings.TrimPrefix(bad, at+"."), ".") && hasJSON(v.Type(), strings.TrimPrefix(bad, at+".")) {
					continue
				}
				out = append(out, bad)
			}
		}
	}
	return out
}

func hasJSON(t reflect.Type, name string) bool {
	for i := range t.NumField() {
		if n, _, _ := strings.Cut(t.Field(i).Tag.Get("json"), ","); n == name {
			return true
		}
	}
	return false
}

// No road-trip answer may carry null for a list (v1.5.36: "insights":null broke the page). The bare rows below have as little as a stored row can.
func TestRoadTrips_NoNullLists(t *testing.T) {
	type rows struct {
		cs []ledger.Charge
		ds []ledger.Drive
	}
	full, _ := wholeTripFixture()
	cs, ds, _ := full.ledger.load(context.Background(), uuid.Nil, "", time.Time{}, time.Time{})
	bare := make([]ledger.Drive, len(ds))
	for i, d := range ds {
		bare[i] = ledger.Drive{ID: d.ID, VehicleID: d.VehicleID, StartedAt: d.StartedAt, EndedAt: d.EndedAt, Source: d.Source, DistanceMi: d.DistanceMi}
	}
	failed := ledger.Charge{ID: "f1", VehicleID: "veh-1", StartedAt: cs[0].StartedAt.Add(-5 * time.Minute), EndedAt: cs[0].StartedAt.Add(-3 * time.Minute),
		FinalState: "charging_station_error", Source: "live", Lat: cs[0].Lat, Lon: cs[0].Lon}
	base, _ := full.plans.input(context.Background(), uuid.Nil, time.Time{}, time.Time{})
	item := func(kind, id string, from, to time.Time) ledger.OwnItem {
		return ledger.OwnItem{Kind: kind, ID: id, StartedAt: from, EndedAt: to}
	}
	drive := item("drive", ds[0].ID, ds[0].StartedAt, ds[0].EndedAt)
	charge := item("charge", cs[0].ID, cs[0].StartedAt, cs[0].EndedAt)
	gone := item("drive", "gone", ds[1].StartedAt, ds[1].EndedAt)

	for name, in := range map[string]rows{"all": {cs, ds}, "failed plug-in": {[]ledger.Charge{failed, cs[0]}, ds}, "no charge": {nil, ds}, "bare drives": {nil, bare}, "bare drives and a charge": {cs, bare}, "nothing": {}} {
		for _, link := range []string{"none", "suggested", "linked", "free account"} {
			for own, items := range map[string][]ledger.OwnItem{"": nil, "own drive": {drive}, "own charge": {charge}, "own drive and charge": {drive, charge}, "own with one gone": {drive, gone}} {
				a, st := wholeTripFixture()
				a.ledger.load = func(context.Context, uuid.UUID, string, time.Time, time.Time) ([]ledger.Charge, []ledger.Drive, error) {
					return in.cs, in.ds, nil
				}
				a.plans.input = func(context.Context, uuid.UUID, time.Time, time.Time) (ledger.Input, error) {
					i := base
					i.Charges, i.Drives = in.cs, in.ds
					return i, nil
				}
				id := "trip_d1"
				if items != nil {
					ot := ledger.OwnTrip{ID: uuid.NewString(), VehicleID: "veh-1", Title: "Mine", Items: items}
					id = ledger.OwnTripPrefix + ot.ID
					a.own = func(context.Context, uuid.UUID, uuid.UUID) (ledger.OwnTrip, error) { return ot, nil }
					a.ledger.ownTrips = func(context.Context, uuid.UUID, string, time.Time, time.Time) ([]ledger.OwnTrip, error) {
						return []ledger.OwnTrip{ot}, nil
					}
				}
				switch link {
				case "none":
					a.saved = func(context.Context, uuid.UUID) ([]trips.SavedTrip, error) { return nil, nil }
				case "linked":
					conf := 0.9
					a.linkedDays = func(context.Context, uuid.UUID, time.Time, time.Time) (map[planDayKey]bool, error) {
						return map[planDayKey]bool{{st.ID, 0}: true}, nil
					}
					a.plans.links = &fakePlanLinks{rows: []planLink{{TripID: "trip_d1", Status: "linked", Confidence: &conf, StartedAt: ds[0].StartedAt,
						EndedAt: ds[1].EndedAt, Snapshot: planSnapshot{Inputs: st.Inputs, Plan: st.Plan}}}}
				case "free account":
					a.pro = func(context.Context, uuid.UUID) bool { return false }
				}
				at := name + ", plan " + link + ", " + own
				rec, page := getWholeTrip(t, a, id, context.Background())
				if rec.Code == 200 {
					if bad := nullLists(reflect.ValueOf(page), "page"); len(bad) > 0 {
						t.Errorf("%s: null for %v", at, bad)
					}
					// The cases must reach what they are named after.
					if name == "all" && own == "" && (link == "suggested" || link == "linked") && (len(page.Days[0].Plans) != 1 || page.Days[0].Plans[0].Status != link) {
						t.Errorf("%s: plans = %+v", at, page.Days[0].Plans)
					}
					if name == "failed plug-in" && own == "" && len(page.Trouble) != 1 {
						t.Errorf("%s: trouble = %+v", at, page.Trouble)
					}
				} else if name == "all" || rec.Code != 404 {
					t.Errorf("%s: page = %d %s", at, rec.Code, rec.Body)
				}
				rec = httptest.NewRecorder()
				a.ledger.trips(uuid.New(), rec, httptest.NewRequest("GET", "/api/ledger/trips?tz=America/Chicago", nil))
				var list ledger.TripsResponse
				if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &list) != nil {
					t.Fatalf("%s: list = %d %s", at, rec.Code, rec.Body)
				}
				if name == "all" && len(list.Trips) == 0 {
					t.Errorf("%s: the list is empty, so it checks nothing", at)
				}
				if bad := nullLists(reflect.ValueOf(list), "list"); len(bad) > 0 {
					t.Errorf("%s: null for %v", at, bad)
				}
			}
		}
	}
}

func TestNullLists_FindsThem(t *testing.T) {
	var page wholeTripResponse
	if err := json.Unmarshal([]byte(`{"trip":{"drive_ids":[],"charge_ids":[],"cost_source_mix":{}},"directions":{},"insights":null,"trouble":[],"days":[{"drive_ids":[],"charge_ids":[],"plans":null}]}`), &page); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(nullLists(reflect.ValueOf(page), "page"), " "); got != "page.insights page.days[].plans" {
		t.Errorf("found %q", got)
	}
}
