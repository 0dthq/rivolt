package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/histwin"
	"github.com/apohor/rivolt/internal/ledger"
)

// Made-up stops: a fault at a charger near Denver and one at home.
func servicePrepFixture(loaded *[2]time.Time) *servicePrepAPI {
	f := func(v float64) *float64 { return &v }
	at := func(s string) time.Time { t, _ := time.Parse(time.RFC3339, s); return t }
	home := &ledger.LatLon{Lat: 40.5, Lon: -100.5}
	cs := []ledger.Charge{
		{ID: "away", VehicleID: "veh-1", StartedAt: at("2026-10-03T17:10:00Z"), EndedAt: at("2026-10-03T17:12:00Z"), FinalState: "charging_station_error", Source: "live",
			Lat: f(39.7392), Lon: f(-104.9903), Network: "Example Charging"},
		{ID: "fast", VehicleID: "veh-1", StartedAt: at("2026-10-03T17:20:00Z"), EndedAt: at("2026-10-03T17:50:00Z"), EnergyKWh: f(50), PeakKW: f(180),
			FinalState: "charging_complete", Source: "live", Lat: f(39.7392), Lon: f(-104.9903), Network: "Example Charging"},
		{ID: "home", VehicleID: "veh-1", StartedAt: at("2026-10-05T02:00:00Z"), EndedAt: at("2026-10-05T03:00:00Z"), EnergyKWh: f(10), PeakKW: f(11),
			FinalState: "charging_station_error", Source: "live", Lat: &home.Lat, Lon: &home.Lon},
	}
	return &servicePrepAPI{
		ledger: ledgerAPI{
			load: func(_ context.Context, _ uuid.UUID, vid string, from, to time.Time) ([]ledger.Charge, []ledger.Drive, error) {
				*loaded = [2]time.Time{from, to}
				if vid != "veh-1" {
					return nil, nil, nil
				}
				return cs, nil, nil
			},
			owns:   func(context.Context, uuid.UUID, string) (bool, error) { return true, nil },
			config: func(context.Context, uuid.UUID) (ledger.Config, error) { return ledger.Config{Home: home}, nil },
			now:    func() time.Time { return at("2026-10-20T00:00:00Z") },
		},
		power: func(_ context.Context, _ uuid.UUID, _ string, cs []ledger.Charge) (map[string][]ledger.PowerFrame, error) {
			out := map[string][]ledger.PowerFrame{}
			for _, c := range cs {
				out[c.ID] = nil
			}
			return out, nil
		},
		area: func(_ context.Context, lat, _ float64) string {
			if lat == home.Lat {
				return "asked for home"
			}
			return "Exampleton area"
		},
	}
}

func getServicePrep(a *servicePrepAPI, q string, ctx context.Context) *httptest.ResponseRecorder {
	r := chi.NewRouter()
	r.Get("/api/service-prep/{vehicleID}", func(w http.ResponseWriter, r *http.Request) { a.get(uuid.New(), w, r) })
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest("GET", "/api/service-prep/veh-1"+q, nil).WithContext(ctx))
	return rec
}

func TestServicePrep(t *testing.T) {
	var loaded [2]time.Time
	a := servicePrepFixture(&loaded)
	rec := getServicePrep(a, "?tz=America/Chicago", context.Background())
	var out ledger.ChargeProblems
	if err := json.Unmarshal(rec.Body.Bytes(), &out); rec.Code != http.StatusOK || err != nil {
		t.Fatalf("%d %v %s", rec.Code, err, rec.Body)
	}
	if len(out.Stops) != 2 || out.FastSessions != 1 || out.PowerChecked != 0 {
		t.Fatalf("%+v", out)
	}
	h, s := out.Stops[0], out.Stops[1]
	if h.Place != "home" || h.Area != "" || s.Place != "away" || s.Area != "Exampleton area" || s.Network != "Example Charging" || s.TZ != "America/Denver" {
		t.Errorf("home %+v, away %+v", h, s)
	}
	if s.Worked == nil || s.Worked.TZ != "America/Denver" {
		t.Errorf("worked next has its own zone: %+v", s.Worked)
	}
	for _, banned := range []string{`"lat"`, `"lon"`, "39.73", "-104.99", "40.5"} {
		if strings.Contains(rec.Body.String(), banned) {
			t.Errorf("the answer carries %q", banned)
		}
	}
	if !loaded[0].Equal(time.Date(2025, 10, 20, 0, 0, 0, 0, time.UTC)) {
		t.Errorf("loaded from %v, want 12 months back", loaded[0])
	}
	// A shorter history window wins.
	since := time.Date(2026, 5, 1, 0, 0, 0, 0, time.UTC)
	getServicePrep(a, "", histwin.With(context.Background(), histwin.W{Since: since}))
	if !loaded[0].Equal(since) {
		t.Errorf("loaded from %v, want the window's start", loaded[0])
	}
	if rec := getServicePrep(a, "?tz=Nowhere", context.Background()); rec.Code != http.StatusBadRequest {
		t.Errorf("bad zone: %d", rec.Code)
	}
}
