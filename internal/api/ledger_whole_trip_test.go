package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/histwin"
	"github.com/apohor/rivolt/internal/ledger"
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
