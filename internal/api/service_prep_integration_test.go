//go:build integration

package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/ledger"
	"github.com/apohor/rivolt/internal/settings"
)

// The service report over the real tables: a fast session whose stored power fell and stayed low is listed with its readings, another
// account's truck with the same readings is not reachable, and a session with no readings is fine.
func TestServicePrepFromStoredReadings(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	pool, err := db.Open(ctx, crossTenantDSN(ctx, t))
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	a, _ := db.EnsureUser(ctx, pool, "sp-a")
	b, _ := db.EnsureUser(ctx, pool, "sp-b")
	cf := charges.NewFactory(pool, db.NewVehicleResolverFactory(pool))
	start := time.Now().UTC().Add(-48 * time.Hour).Truncate(time.Second)
	charge := func(id string, at time.Time) {
		t.Helper()
		if err := cf.For(a).Upsert(ctx, charges.Charge{ID: id, VehicleID: "sp-rv", StartedAt: at, EndedAt: at.Add(20 * time.Minute), StartSoCPct: 20, EndSoCPct: 50,
			EnergyAddedKWh: 35, MaxPowerKW: 180, FinalState: "charging_complete", Source: "live", Lat: 39.7392, Lon: -104.9903}); err != nil {
			t.Fatal(err)
		}
	}
	charge("sp-drop", start)
	charge("sp-bare", start.Add(5*time.Hour))
	if _, err := pool.ExecContext(ctx, `
		INSERT INTO vehicle_state (user_id, vehicle_id, at, source, battery_level_pct, charging_state, charger_power_kw)
		SELECT $1, (SELECT id FROM vehicles WHERE user_id = $1 AND rivian_vehicle_id = 'sp-rv'), $2::timestamptz + g * interval '10 seconds', 'live',
		       20 + g / 6.0, 'charging_active', CASE WHEN g < 60 THEN 180 ELSE 30 END
		  FROM generate_series(0, 119) g`, a, start); err != nil {
		t.Fatal(err)
	}
	api := newServicePrepAPI(Deps{DB: pool, Settings: settings.NewFactory(pool)})
	get := func(uid uuid.UUID) (int, ledger.ChargeProblems) {
		r := chi.NewRouter()
		r.Get("/service-prep/{vehicleID}", func(w http.ResponseWriter, r *http.Request) { api.get(uid, w, r) })
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest("GET", "/service-prep/sp-rv", nil).WithContext(ctx))
		var out ledger.ChargeProblems
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out
	}
	code, out := get(a)
	if code != http.StatusOK || len(out.Stops) != 1 || out.FastSessions != 2 || out.PowerChecked != 2 {
		t.Fatalf("%d %+v", code, out)
	}
	s := out.Stops[0]
	if s.ID != "sp-drop" || len(s.Events) != 1 || s.Events[0].Kind != ledger.ProblemPowerDrop || !s.Events[0].At.Equal(start.Add(10*time.Minute)) ||
		*s.Events[0].KWBefore != 180 || *s.Events[0].KWAfter != 30 || len(s.Power) != 1 || s.Worked == nil {
		t.Errorf("stop %+v", s)
	}
	if code, out := get(b); code != http.StatusOK || len(out.Stops) != 0 || out.FastSessions != 0 {
		t.Errorf("another account: %d %+v", code, out)
	}
}
