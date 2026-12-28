package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/histwin"
	"github.com/apohor/rivolt/internal/ledger"
	"github.com/apohor/rivolt/internal/sessions"
	"github.com/apohor/rivolt/internal/trips"
)

// A made-up trip: out on the 3rd with a saved plan, back on the 5th without one.
func wholeTripFixture() (*wholeTripAPI, *trips.SavedTrip) {
	f := func(v float64) *float64 { return &v }
	at := func(s string) time.Time { t, _ := time.Parse(time.RFC3339, s); return t }
	drive := func(id, start string, from, to, a, b float64) ledger.Drive {
		return ledger.Drive{ID: id, VehicleID: "veh-1", StartedAt: at(start), EndedAt: at(start).Add(3 * time.Hour), Source: "live",
			DistanceMi: f(250), EnergyKWh: f(100), StartLat: f(from), StartLon: f(-97), EndLat: f(to), EndLon: f(-97), StartSoC: f(a), EndSoC: f(b)}
	}
	in := ledger.Input{
		Drives: []ledger.Drive{drive("d1", "2026-10-03T14:00:00Z", 30, 33, 70, 20), drive("d2", "2026-10-05T14:00:00Z", 33, 30, 90, 30)},
		Charges: []ledger.Charge{{ID: "c1", VehicleID: "veh-1", StartedAt: at("2026-10-03T17:10:00Z"), EndedAt: at("2026-10-03T17:50:00Z"),
			EnergyKWh: f(60), PeakKW: f(180), FinalState: "charging_complete", Source: "live", Lat: f(33), Lon: f(-97)}},
		Config: ledger.Config{Currency: "USD", Home: &ledger.LatLon{Lat: 30, Lon: -97}}, Now: at("2026-10-20T00:00:00Z"),
	}
	st := &trips.SavedTrip{ID: uuid.New(), Name: "North and back", CreatedAt: at("2026-10-01T00:00:00Z"),
		Inputs: json.RawMessage(`{"origin":{"lat":30,"lon":-97},"destination":{"lat":33,"lon":-97},"departure_at":"2026-10-03T14:00:00Z"}`),
		Plan: json.RawMessage(`{"Routes":[{"TotalTripDurationSec":10800,"TotalDriveDistanceMeters":402336,"ArrivalSoC":30,"EnergyConsumptionKWh":95,"Waypoints":[
			{"WaypointType":"origin","Latitude":30,"Longitude":-97,"DepartureSoC":85},{"WaypointType":"destination","Latitude":33,"Longitude":-97}]}]}`)}
	input := func(context.Context, uuid.UUID, time.Time, time.Time) (ledger.Input, error) { return in, nil }
	return &wholeTripAPI{
		ledger: ledgerAPI{
			load: func(context.Context, uuid.UUID, string, time.Time, time.Time) ([]ledger.Charge, []ledger.Drive, error) {
				return in.Charges, in.Drives, nil
			},
			owns:   func(context.Context, uuid.UUID, string) (bool, error) { return true, nil },
			config: func(context.Context, uuid.UUID) (ledger.Config, error) { return in.Config, nil },
			now:    func() time.Time { return in.Now },
		},
		driveStart: func(_ context.Context, _ uuid.UUID, id string) (time.Time, error) {
			if id != "d1" {
				return time.Time{}, sql.ErrNoRows
			}
			return in.Drives[0].StartedAt, nil
		},
		saved: func(context.Context, uuid.UUID) ([]trips.SavedTrip, error) { return []trips.SavedTrip{*st}, nil },
		linkedDays: func(context.Context, uuid.UUID, time.Time, time.Time) (map[planDayKey]bool, error) {
			return nil, nil
		},
		plans: &planActualAPI{links: &fakePlanLinks{}, input: input, parse: ledger.ParsePlan, match: ledger.MatchPlan,
			compare: ledger.ComparePlan, window: ledger.PlanWindow, now: time.Now},
		pro: func(context.Context, uuid.UUID) bool { return true },
	}, st
}

func getWholeTrip(t *testing.T, a *wholeTripAPI, id string, ctx context.Context) (*httptest.ResponseRecorder, wholeTripResponse) {
	t.Helper()
	r := chi.NewRouter()
	r.Get("/api/ledger/trips/{id}", func(w http.ResponseWriter, r *http.Request) { a.get(uuid.New(), w, r) })
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest("GET", "/api/ledger/trips/"+id+"?tz=America/Chicago", nil).WithContext(ctx))
	var out wholeTripResponse
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
	}
	return rec, out
}

func TestWholeTrip_PlansBesideDays(t *testing.T) {
	a, st := wholeTripFixture()
	// Not confirmed: the plan shows as a suggestion and says nothing among the insights.
	rec, out := getWholeTrip(t, a, "trip_d1", context.Background())
	if rec.Code != 200 || len(out.Days) != 3 {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if d := out.Days[0]; d.PlanStatus != "compared" || len(d.Plans) != 1 || d.Plans[0].Status != "suggested" || d.Plans[0].Name != st.Name || d.Plans[0].Comparison == nil {
		t.Errorf("day 1 = %+v", d)
	}
	if d := out.Days[2]; d.PlanStatus != "none" || d.Plans == nil || len(d.Plans) != 0 || d.Miles != 250 {
		t.Errorf("day 3 = %+v", d)
	}
	for _, i := range out.Insights {
		if i.Code == "left_low" {
			t.Errorf("a suggestion spoke as fact: %+v", i)
		}
	}

	// Confirmed: the comparison's lines come first.
	conf := 0.9
	a.plans.links = &fakePlanLinks{rows: []planLink{{TripID: "trip_d1", Status: "linked", Confidence: &conf,
		StartedAt: out.Trip.StartedAt, EndedAt: out.Trip.EndedAt, Snapshot: planSnapshot{Inputs: st.Inputs, Plan: st.Plan}}}}
	_, out = getWholeTrip(t, a, "trip_d1", context.Background())
	if out.Days[0].Plans[0].Status != "linked" || len(out.Insights) < 2 || out.Insights[0].Code != "left_low" || out.Insights[0].Date != "2026-10-03" {
		t.Errorf("linked: %+v %+v", out.Days[0].Plans, out.Insights)
	}
}

// A trip with nothing to point out answers an empty list: the page fails on null.
func TestWholeTrip_NothingStoodOut(t *testing.T) {
	a, _ := wholeTripFixture()
	load, price := a.ledger.load, 24.0
	a.ledger.load = func(ctx context.Context, uid uuid.UUID, v string, from, to time.Time) ([]ledger.Charge, []ledger.Drive, error) {
		cs, ds, err := load(ctx, uid, v, from, to)
		cs = slices.Clone(cs)
		cs[0].Cost, cs[0].CostSource, cs[0].Currency = &price, "billed", "USD"
		return cs, ds, err
	}
	for _, pro := range []bool{true, false} {
		a.pro = func(context.Context, uuid.UUID) bool { return pro }
		rec, out := getWholeTrip(t, a, "trip_d1", context.Background())
		if rec.Code != 200 || len(out.Insights) != 0 {
			t.Fatalf("pro %v: %d %+v, want a trip with no insights", pro, rec.Code, out.Insights)
		}
		if !strings.Contains(rec.Body.String(), `"insights":[]`) || !strings.Contains(rec.Body.String(), `"trouble":[]`) {
			t.Errorf("pro %v: a list is null: %s", pro, rec.Body)
		}
	}
}

func TestWholeTrip_Gates(t *testing.T) {
	a, _ := wholeTripFixture()
	for _, id := range []string{"trip_nope", "d1", "trip_"} {
		if rec, _ := getWholeTrip(t, a, id, context.Background()); rec.Code != http.StatusNotFound {
			t.Errorf("%s = %d, want 404", id, rec.Code)
		}
	}
	// A free account sees the trip without the plans, which are Pro.
	a.pro = func(context.Context, uuid.UUID) bool { return false }
	rec, out := getWholeTrip(t, a, "trip_d1", context.Background())
	if rec.Code != 200 || out.Days[0].PlanStatus != "pro" || len(out.Days[0].Plans) != 0 || strings.Contains(rec.Body.String(), "North and back") {
		t.Errorf("free account: %d %+v", rec.Code, out.Days)
	}
	// And not a trip older than its window.
	ctx := histwin.With(context.Background(), histwin.W{Since: time.Date(2026, 10, 10, 0, 0, 0, 0, time.UTC), Days: 90})
	if rec, _ := getWholeTrip(t, a, "trip_d1", ctx); rec.Code != http.StatusPaymentRequired {
		t.Errorf("old trip = %d, want 402", rec.Code)
	}
}

// The line driven is compared with the plan as linked; a failed read of the links drops the line, not the page.
func TestWholeTrip_RouteLine(t *testing.T) {
	a, st := wholeTripFixture()
	conf := 0.9
	plan := func(line string) json.RawMessage {
		return json.RawMessage(strings.Replace(string(st.Plan), `"ArrivalSoC":30`, `"ArrivalSoC":30,"Geometry":`+strconv.Quote(line), 1))
	}
	const (
		straight6 = "_w`fx@~bl_xD_kbvD?"        // 30,-97 to 33,-97 at precision 6
		straight5 = "_kbvD~h`oQ_}hQ?"           // the same at precision 5
		around5   = "_kbvD~h`oQ?_ibE_}hQ??~hbE" // by 1 degree east
	)
	link := func(p json.RawMessage) *fakePlanLinks {
		return &fakePlanLinks{rows: []planLink{{TripID: "trip_d1", Status: "linked", Confidence: &conf, StartedAt: time.Date(2026, 10, 3, 14, 0, 0, 0, time.UTC),
			EndedAt: time.Date(2026, 10, 5, 17, 0, 0, 0, time.UTC), Snapshot: planSnapshot{Inputs: st.Inputs, Plan: p}}}}
	}
	has := func(out wholeTripResponse) bool {
		for _, i := range out.Insights {
			if i.Code == "different_route" {
				return true
			}
		}
		return false
	}
	for _, c := range []struct {
		name, driven string
		want         bool
	}{{"as planned", straight5, false}, {"another way", around5, true}, {"no stored line", "", false}} {
		a.plans.links = link(plan(straight6))
		a.routes = func(context.Context, uuid.UUID, []string) (map[string]string, error) {
			return map[string]string{"d1": c.driven}, nil
		}
		if _, out := getWholeTrip(t, a, "trip_d1", context.Background()); has(out) != c.want {
			t.Errorf("%s: different route = %v, want %v", c.name, has(out), c.want)
		}
	}
}

// With receipts on, the page counts what was billed, and so does the list while the page is on.
func TestWholeTrip_BilledMatchesList(t *testing.T) {
	a, _ := wholeTripFixture()
	load := a.ledger.load
	a.ledger.load = func(ctx context.Context, u uuid.UUID, v string, from, to time.Time) ([]ledger.Charge, []ledger.Drive, error) {
		cs, ds, err := load(ctx, u, v, from, to)
		cs = append([]ledger.Charge(nil), cs...)
		est, bill := 20.0, 31.5
		cs[0].Cost, cs[0].Currency, cs[0].CostSource = &est, "USD", ledger.SourceNetworkEstimate
		cs[0].BilledCost, cs[0].BilledCurrency = &bill, "USD"
		return cs, ds, err
	}
	a.ledger.billed = func(uuid.UUID) bool { return true }
	_, out := getWholeTrip(t, a, "trip_d1", context.Background())
	if out.Trip.Cost != 31.5 || out.Days[0].Cost != 31.5 {
		t.Errorf("cost: page %v, day %v, want 31.5", out.Trip.Cost, out.Days[0].Cost)
	}
	// The list follows the page's key: off, it is as it was.
	for on, want := range map[bool]float64{true: 31.5, false: 20} {
		a.ledger.tripsBilled = func() bool { return on }
		rec := httptest.NewRecorder()
		a.ledger.trips(uuid.New(), rec, httptest.NewRequest("GET", "/api/ledger/trips?from=2026-10-01&to=2026-10-20", nil))
		var list ledger.TripsResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil || len(list.Trips) != 1 {
			t.Fatalf("%v %s", err, rec.Body)
		}
		if list.Trips[0].Cost != want {
			t.Errorf("key on %v: list cost %v, want %v", on, list.Trips[0].Cost, want)
		}
	}
}

// A name belongs to the trip that covers more than half of the time it was given for, whatever the trip's id has become.
func TestTripNameFollowsTheTrip(t *testing.T) {
	day := func(d float64) time.Time {
		return time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC).Add(time.Duration(d * 24 * float64(time.Hour)))
	}
	trip := func(a, b float64) ledger.Trip {
		return ledger.Trip{VehicleID: "veh-1", StartedAt: day(a), EndedAt: day(b)}
	}
	name := func(s string, a, b float64) tripName {
		return tripName{VehicleID: "veh-1", StartedAt: day(a), EndedAt: day(b), Name: s, UpdatedAt: day(a)}
	}
	lake := []tripName{name("Lake", 2, 6)}
	other := trip(2, 6)
	other.VehicleID = "veh-2"
	for _, c := range []struct {
		why   string
		trip  ledger.Trip
		names []tripName
		want  string
	}{
		{"the same trip", trip(2, 6), lake, "Lake"},
		{"an earlier drive arrived late", trip(1.5, 6), lake, "Lake"},
		{"the first drive was deleted", trip(2.5, 6), lake, "Lake"},
		{"named on the first morning, days before the end", trip(2, 9), []tripName{name("Lake", 2, 2.1)}, "Lake"},
		{"split: the longer part", trip(3.5, 6), lake, "Lake"},
		{"split: the shorter part", trip(2, 3.5), lake, ""},
		{"split in two equal parts", trip(2, 4), lake, ""},
		{"the trip after it", trip(6, 9), lake, ""},
		{"another truck at the same time", other, lake, ""},
		{"two named trips became one: the longer", trip(1, 9), append([]tripName{name("Hills", 7, 9)}, lake...), "Lake"},
		{"two of the same length: the later named", trip(1, 9), []tripName{name("Hills", 7, 9), name("Coast", 1, 3)}, "Hills"},
	} {
		if got := nameOf(c.trip, c.names); got != c.want {
			t.Errorf("%s: %q, want %q", c.why, got, c.want)
		}
	}
}

// The list loads as far around its period as the page does, so a long trip that runs past it is the same trip on both.
func TestTripsList_LoadsLongTripsWhole(t *testing.T) {
	a, _ := wholeTripFixture()
	var from, to time.Time
	a.ledger.load = func(_ context.Context, _ uuid.UUID, _ string, f, u time.Time) ([]ledger.Charge, []ledger.Drive, error) {
		from, to = f, u
		return nil, nil, nil
	}
	start, end := time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC), time.Date(2026, 10, 20, 0, 0, 0, 0, time.UTC)
	for on, pad := range map[bool][2]time.Duration{true: {ledger.TripMaxParkedAway, wholeTripSpan}, false: {tripsPadding, tripsPadding}} {
		a.ledger.tripsBilled = func() bool { return on }
		a.ledger.trips(uuid.New(), httptest.NewRecorder(), httptest.NewRequest("GET", "/api/ledger/trips?from=2026-10-01T00:00:00Z&to=2026-10-20T00:00:00Z", nil))
		if !from.Equal(start.Add(-pad[0])) || !to.Equal(end.Add(pad[1])) {
			t.Errorf("key on %v: loaded %v to %v", on, from, to)
		}
	}
}

func TestCleanTripName(t *testing.T) {
	for in, want := range map[string]string{"  Lake \n weekend ": "Lake weekend", "": "", "   ": "", "Été 🏔️": "Été 🏔️", strings.Repeat("é", 80): strings.Repeat("é", 80)} {
		if got, ok := cleanTripName(in); !ok || got != want {
			t.Errorf("%q: %q %v", in, got, ok)
		}
	}
	for _, in := range []string{strings.Repeat("é", 81), "a\x00b", "a\u202eb", "a\xffb"} {
		if got, ok := cleanTripName(in); ok {
			t.Errorf("%q was taken as %q", in, got)
		}
	}
}

// Renaming stores the name for the trip's own time; the page and the list then say it, and an empty name brings the dates back.
func TestWholeTrip_Rename(t *testing.T) {
	a, _ := wholeTripFixture()
	var stored []tripName
	a.setName = func(_ context.Context, _ uuid.UUID, tr ledger.Trip, name string) error {
		stored = nil
		if name != "" {
			stored = []tripName{{VehicleID: tr.VehicleID, StartedAt: tr.StartedAt, EndedAt: tr.EndedAt, Name: name}}
		}
		return nil
	}
	a.ledger.tripNames = func(context.Context, uuid.UUID, time.Time, time.Time) ([]tripName, error) { return stored, nil }
	put := func(ctx context.Context, id, body string) int {
		r := chi.NewRouter()
		r.Put("/api/ledger/trips/{id}/name", func(w http.ResponseWriter, r *http.Request) { a.rename(uuid.New(), w, r) })
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest("PUT", "/api/ledger/trips/"+id+"/name", strings.NewReader(body)).WithContext(ctx))
		return rec.Code
	}
	bg := context.Background()
	for _, want := range []string{"Lake weekend", ""} {
		if code := put(bg, "trip_d1", `{"name":" `+want+` "}`); code != http.StatusOK {
			t.Fatalf("put %q: %d", want, code)
		}
		if _, out := getWholeTrip(t, a, "trip_d1", bg); out.Trip.Name != want {
			t.Errorf("page: %q, want %q", out.Trip.Name, want)
		}
		rec := httptest.NewRecorder()
		a.ledger.trips(uuid.New(), rec, httptest.NewRequest("GET", "/api/ledger/trips?from=2026-10-01&to=2026-10-20", nil))
		var list ledger.TripsResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil || len(list.Trips) != 1 || list.Trips[0].Name != want {
			t.Errorf("list: %v %s, want name %q", err, rec.Body, want)
		}
	}
	put(bg, "trip_d1", `{"name":"Kept"}`)
	late := histwin.With(bg, histwin.W{Since: time.Date(2026, 10, 10, 0, 0, 0, 0, time.UTC), Days: 90})
	for _, c := range []struct {
		ctx      context.Context
		id, body string
		want     int
	}{{bg, "trip_none", `{"name":"x"}`, 404}, {bg, "d1", `{"name":"x"}`, 404}, {bg, "trip_d1", `{}`, 400}, {bg, "trip_d1", `{"name":null}`, 400}, {bg, "trip_d1", `nope`, 400},
		{bg, "trip_d1", `{"name":"` + strings.Repeat("x", 81) + `"}`, 400}, {late, "trip_d1", `{"name":"x"}`, http.StatusPaymentRequired},
		{auth.WithImpersonation(bg, uuid.New(), uuid.New()), "trip_d1", `{"name":"x"}`, http.StatusForbidden}} {
		if code := put(c.ctx, c.id, c.body); code != c.want {
			t.Errorf("%s %s: %d, want %d", c.id, c.body, code, c.want)
		}
	}
	if len(stored) != 1 || stored[0].Name != "Kept" {
		t.Errorf("a refused rename changed the name: %+v", stored)
	}
}

// From the iPhone app's own session, through the list of writes it may send: the caller's trip takes a name of the web's length and no more, and
// another account's trip is not found and keeps its name.
func TestWholeTrip_RenameFromTheApp(t *testing.T) {
	owner, stranger := uuid.New(), uuid.New()
	a, _ := wholeTripFixture()
	start := a.driveStart
	a.driveStart = func(ctx context.Context, uid uuid.UUID, id string) (time.Time, error) {
		if uid != owner {
			return time.Time{}, sql.ErrNoRows
		}
		return start(ctx, uid, id)
	}
	var kept []string
	a.setName = func(_ context.Context, uid uuid.UUID, _ ledger.Trip, name string) error {
		if uid != owner {
			t.Errorf("a name was written for %s", uid)
		}
		kept = append(kept, name)
		return nil
	}
	put := func(uid uuid.UUID, name string) int {
		r := chi.NewRouter()
		r.Put("/api/ledger/trips/{id}/name", func(w http.ResponseWriter, r *http.Request) { a.rename(uid, w, r) })
		rec := httptest.NewRecorder()
		asSession(appWriteAllowlistMW(r), sessions.KindApp).ServeHTTP(rec, httptest.NewRequest("PUT", "/api/ledger/trips/trip_d1/name", strings.NewReader(`{"name":"`+name+`"}`)))
		return rec.Code
	}
	longest := strings.Repeat("x", 80)
	if code := put(owner, longest); code != http.StatusOK {
		t.Errorf("80 characters: %d", code)
	}
	if code := put(owner, longest+"x"); code != http.StatusBadRequest {
		t.Errorf("81 characters: %d, want 400", code)
	}
	if code := put(stranger, "Mine now"); code != http.StatusNotFound {
		t.Errorf("another account's trip: %d, want 404", code)
	}
	if len(kept) != 1 || kept[0] != longest {
		t.Errorf("names written: %q", kept)
	}
}
