//go:build integration

package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/entitlements"
	"github.com/apohor/rivolt/internal/maps"
	"github.com/apohor/rivolt/internal/radar"
	"github.com/apohor/rivolt/internal/rivian"
	"github.com/apohor/rivolt/internal/settings"
	"github.com/apohor/rivolt/internal/testpg"
	"github.com/apohor/rivolt/internal/tripmultiday"
	"github.com/apohor/rivolt/internal/trips"
	"github.com/apohor/rivolt/internal/weather"
)

type flatDEM struct{}

func (flatDEM) LookupBlocking(_ context.Context, lat, _ float64) (float64, bool) {
	return 1200 + 400*math.Sin(lat*20), true
}

type dryRadar struct{}

func (dryRadar) At(context.Context, float64, float64, time.Time) (radar.Reading, bool) {
	return radar.Reading{Level: radar.Dry}, true
}

// chargingPlanner answers with that many routes a day, each through every stop asked for, with a charging stop between every two.
type chargingPlanner struct{ routes int }

func (p chargingPlanner) PlanTrip(_ context.Context, in rivian.PlanTripInput) (*rivian.TripPlan, error) {
	var rt rivian.TripRoute
	add := func(kind, name string, lat, lon float64) {
		at := in.DepartureTime.Add(time.Duration(len(rt.Waypoints)) * 20 * time.Minute).UTC().Format(time.RFC3339)
		rt.Waypoints = append(rt.Waypoints, rivian.PlannedWaypoint{WaypointType: kind, EntityID: "00000000-0000-4000-8000-000000000000", Name: name, Latitude: lat, Longitude: lon,
			MaxPowerKW: 350, ChargeDurationSec: 1234, ArrivalSoC: 32.345678, DepartureSoC: 76.543219, ArrivalReachableMeters: 123456.789, DepartureReachableMeters: 345678.912,
			ArrivalTimeUTC: at, DepartureTimeUTC: at, DistanceFromOriginMeters: 456789.123})
	}
	for i, w := range in.Waypoints {
		if i > 0 {
			was := in.Waypoints[i-1]
			add("DC_CHARGE_STATION", "Made-up fast charger at the sample shopping center", (was.Latitude+w.Latitude)/2, w.Longitude)
		}
		add(w.WaypointType, "", w.Latitude, w.Longitude)
	}
	rt.DestinationReached, rt.ArrivalSoC, rt.TotalDriveDurationSec, rt.TotalTripDurationSec, rt.TotalDriveDistanceMeters = true, 40, 9*3600, 12*3600, 650_000
	out := &rivian.TripPlan{Status: "OK"}
	for range p.routes {
		out.Routes = append(out.Routes, rt)
	}
	return out, nil
}

// What a person can plan they can save, open and update: the longest trip the planner takes (every day, every stop a day, with a charging stop
// between every two, three routes a day), through the real handlers. A refusal belongs here, not at someone's Save.
func TestLongestTripIsPlannedSavedOpenedAndUpdated(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	pool, err := db.Open(ctx, testpg.DSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	uid, _ := db.EnsureUser(ctx, pool, "longest-trip")
	ent, store := entitlements.New(pool, entitlements.Config{}), trips.NewFactory(pool).For(uid)

	type place struct {
		Latitude  float64 `json:"latitude"`
		Longitude float64 `json:"longitude"`
		Label     string  `json:"label"`
	}
	lat := 5.0
	next := func() place {
		lat += 5.0 / (tripmultiday.MaxDayWaypoints - 1) // about 550 km a day
		return place{lat, -100, fmt.Sprintf("Made-up place %.2f, Sample County, Sampleland", lat)}
	}
	var places []place
	var days []map[string]any
	for range tripmultiday.MaxDays {
		var vias []place
		for range tripmultiday.MaxDayWaypoints - 2 {
			vias = append(vias, next())
		}
		end := next()
		places = append(append(places, vias...), end)
		days = append(days, map[string]any{"vias": vias, "end": end, "overnight": map[string]any{"l2_kw": 11, "until": "08:00", "max_soc_pct": 85}})
	}
	delete(days[len(days)-1], "overnight")
	request := map[string]any{"vehicle_id": "v1", "starting_soc": 90, "pack_kwh": 131, "start_at": testNow.Add(24 * time.Hour).UTC().Format(time.RFC3339),
		"origin": place{5, -100, "Made-up start"}, "days": days}

	// Weather for every leg, heights, radar: a day carries all of it, and all of it is saved.
	om := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		var h struct {
			Time []string  `json:"time"`
			Temp []float64 `json:"temperature_2m"`
			Feel []float64 `json:"apparent_temperature"`
			Rain []float64 `json:"precipitation"`
			Wind []float64 `json:"wind_speed_10m"`
			Dir  []float64 `json:"wind_direction_10m"`
		}
		for i := range 24 * 16 {
			h.Time = append(h.Time, testNow.UTC().Truncate(24*time.Hour).Add(time.Duration(i)*time.Hour).Format("2006-01-02T15:04"))
			h.Temp, h.Feel, h.Rain, h.Wind, h.Dir = append(h.Temp, 11.4), append(h.Feel, 9.7), append(h.Rain, 0.3), append(h.Wind, 14.8), append(h.Dir, 187)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"hourly": h})
	}))
	defer om.Close()
	mgr, err := settings.NewManager(ctx, weatherOnKV{}, settings.AIConfig{})
	if err != nil {
		t.Fatal(err)
	}
	wc := &weather.Client{HTTP: om.Client(), BaseURL: om.URL, ForecastURL: om.URL}
	rt := chi.NewRouter()
	rt.Post("/trips/plan-multiday", func(w http.ResponseWriter, r *http.Request) {
		handleTripPlanMultiday(plannerClient{Client: rivian.NewStub(), TripPlanner: chargingPlanner{routes: 3}}, nil, nil, uid, mgr, nil, wc, weather.NewMemCache(0, 0))(w, r.WithContext(
			withPlanRadar(withPlanElevation(withPlanGeometry(r.Context(), &windingRouter{fakeGeoRouter{enabled: true}}, nil), flatDEM{}), dryRadar{})))
	})
	rt.Get("/trips/saved", handleSavedTripsList(store, ent, uid))
	rt.Post("/trips/saved", handleSavedTripCreate(store, ent, uid))
	rt.Put("/trips/saved/{id}", handleSavedTripUpdate(store, ent, uid))
	call := func(method, path string, body any, want int) []byte {
		t.Helper()
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		rec := httptest.NewRecorder()
		rt.ServeHTTP(rec, httptest.NewRequest(method, path, bytes.NewReader(b)).WithContext(auth.WithUser(ctx, uid)))
		if rec.Code != want {
			t.Fatalf("%s %s with %d KB: %d %.300s", method, path, len(b)>>10, rec.Code, rec.Body)
		}
		return rec.Body.Bytes()
	}

	type servedDay struct {
		Plan    struct{ Routes []rivian.TripRoute } `json:"plan"`
		Profile *elevationProfileDTO                `json:"elevation_profile"`
		Weather tripWeatherAdjustmentDTO            `json:"weather_adjustment"`
	}
	check := func(when string, days []servedDay) {
		t.Helper()
		if len(days) != tripmultiday.MaxDays {
			t.Fatalf("%s: %d days", when, len(days))
		}
		for i, d := range days {
			if len(d.Plan.Routes) != 1 || len(d.Plan.Routes[0].Waypoints) != 2*tripmultiday.MaxDayWaypoints-1 || d.Plan.Routes[0].Geometry == "" {
				t.Fatalf("%s: day %d is not whole: %d routes", when, i+1, len(d.Plan.Routes))
			}
			if l := d.Weather.Legs; len(l) != 2*tripmultiday.MaxDayWaypoints-2 || l[0].TempC == nil || l[0].Radar == nil || l[0].ClimbM == nil || d.Profile == nil {
				b, _ := json.Marshal(d.Weather)
				t.Fatalf("%s: day %d has no weather, radar or heights (%.300s, profile %t): the test would weigh too little", when, i+1, b, d.Profile != nil)
			}
		}
	}
	var plan struct {
		Days  json.RawMessage `json:"days"`
		Total json.RawMessage `json:"total"`
	}
	var served []servedDay
	raw := call("POST", "/trips/plan-multiday", request, http.StatusOK)
	if err := json.Unmarshal(raw, &plan); err != nil || json.Unmarshal(plan.Days, &served) != nil {
		t.Fatal("the plan does not read")
	}
	check("planned", served)
	r0, off := served[0].Plan.Routes[0], 0.0
	line := maps.DecodePolyline6(r0.Geometry)
	for _, p := range longRoad([2]float64{r0.Waypoints[0].Latitude, -100}, [2]float64{r0.Waypoints[1].Latitude, -100}) {
		off = math.Max(off, distToLine(p, line[:min(len(line), 900)]))
	}

	body := map[string]any{"name": "The longest way", "inputs": map[string]any{"origin": place{5, -100, "Made-up start"}, "extra_stops": places[:len(places)-1], "destination": places[len(places)-1]},
		"plan": map[string]any{"kind": "multiday", "request": request, "days": plan.Days, "total": plan.Total}}
	size, _ := json.Marshal(body)
	t.Logf("%d KB of %d, the line up to %.1f m off the road", len(size)>>10, savedTripMaxBytes>>10, off)
	if off > geometryToleranceM+0.1 {
		t.Errorf("the longest trip lost its good line: up to %.1f m off the road", off)
	}
	var saved struct {
		ID   string `json:"id"`
		Name string `json:"name"`
		Plan struct {
			Days []servedDay `json:"days"`
		} `json:"plan"`
	}
	if err := json.Unmarshal(call("POST", "/trips/saved", body, http.StatusCreated), &saved); err != nil {
		t.Fatal(err)
	}
	check("saved", saved.Plan.Days)
	body["name"] = "The longest way, changed"
	call("PUT", "/trips/saved/"+saved.ID, body, http.StatusOK)
	list := []struct {
		Name string `json:"name"`
		Plan struct {
			Days []servedDay `json:"days"`
		} `json:"plan"`
	}{}
	if err := json.Unmarshal(call("GET", "/trips/saved", nil, http.StatusOK), &list); err != nil || len(list) != 1 || list[0].Name != body["name"] {
		t.Fatalf("opened: %v, %d trips", err, len(list))
	}
	check("opened", list[0].Plan.Days)
}

// longRoad is a road north with small bends and wide ones, the wider the further out, as real roads have: thinned to 10 m it keeps about half
// the points it has at 3 m. A vertex every 80 m.
func longRoad(from, to [2]float64) [][2]float64 {
	n := int((to[0] - from[0]) * 111_195 / 80)
	out := make([][2]float64, 0, n+1)
	for i := range n + 1 {
		f := float64(i) / float64(n)
		la, m := from[0]+(to[0]-from[0])*f, 0.0
		for wave := 500.0; wave < 9000; wave *= 2 {
			m += 5 * math.Pow(wave/500, 1.7) * math.Sin(2*math.Pi*la*111_195/wave+wave)
		}
		m *= math.Min(1, 40*math.Min(f, 1-f)) // straight into the stops
		out = append(out, [2]float64{la, from[1] + m/111_195/math.Cos(la*math.Pi/180)})
	}
	out[0], out[n] = from, to
	return out
}

// windingRouter answers with such a road between every two stops.
type windingRouter struct{ fakeGeoRouter }

func (*windingRouter) RouteChecked(_ context.Context, locs [][2]float64, _ maps.RouteOpts) (maps.Route, error) {
	var rt maps.Route
	for i := 0; i+1 < len(locs); i++ {
		rt.Legs = append(rt.Legs, maps.RouteLeg{Shape: longRoad(locs[i], locs[i+1])})
	}
	return rt, nil
}
