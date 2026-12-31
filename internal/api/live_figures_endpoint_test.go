package api

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/rivian"
	"github.com/apohor/rivolt/internal/settings"
)

// One settings row behind database/sql, so the handler reads a home rate without Postgres.
type rateDB struct{}
type rateConn struct{}
type rateRows struct{ done bool }

func (rateDB) Connect(context.Context) (driver.Conn, error) { return rateConn{}, nil }
func (rateDB) Driver() driver.Driver                        { return nil }
func (rateConn) Prepare(string) (driver.Stmt, error)        { return nil, driver.ErrSkip }
func (rateConn) Close() error                               { return nil }
func (rateConn) Begin() (driver.Tx, error)                  { return nil, driver.ErrSkip }
func (rateConn) QueryContext(context.Context, string, []driver.NamedValue) (driver.Rows, error) {
	return &rateRows{}, nil
}
func (*rateRows) Columns() []string { return []string{"value"} }
func (*rateRows) Close() error      { return nil }
func (r *rateRows) Next(dest []driver.Value) error {
	if r.done {
		return io.EOF
	}
	r.done = true
	dest[0] = []byte(`{"charging.home_price_per_kwh":"0.25","charging.home_currency":"EUR"}`)
	return nil
}

// drivingMonitor has an open drive: 18.6 mi and 10 points of battery used, 60% and 300 km of range left.
func drivingMonitor(t *testing.T) *rivian.StateMonitor {
	t.Helper()
	mon := rivian.NewStateMonitor(nil, nil)
	start := time.Now().Add(-20 * time.Minute)
	for i, st := range []rivian.State{
		{BatteryLevelPct: 70, OdometerKm: 1000, DistanceToEmpty: 350},
		{BatteryLevelPct: 60, OdometerKm: 1030, DistanceToEmpty: 300},
	} {
		st.VehicleID, st.Gear, st.SpeedKph, st.At = fwdVehicle, "D", 90, start.Add(time.Duration(i)*time.Minute)
		mon.ApplyStateForTest(context.Background(), fwdVehicle, &st)
	}
	return mon
}

func TestLiveDriveEndpointPricesTheDrive(t *testing.T) {
	pool := sql.OpenDB(rateDB{})
	defer pool.Close()
	store, err := settings.OpenStore(pool, uuid.New())
	if err != nil {
		t.Fatal(err)
	}
	r := chi.NewRouter()
	r.Get("/live-drive/{vehicleID}", handleLiveDrive(rivian.NewMock(), drivingMonitor(t), store, nil))
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/live-drive/"+fwdVehicle, nil))
	var got struct {
		EnergyUsedKWh     float64 `json:"energy_used_kwh"`
		EstimatedCost     float64 `json:"estimated_cost"`
		EstimatedCurrency string  `json:"estimated_currency"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("%d %s: %v", rec.Code, rec.Body, err)
	}
	if got.EnergyUsedKWh <= 0 || got.EstimatedCost != got.EnergyUsedKWh*0.25 || got.EstimatedCurrency != "EUR" {
		t.Errorf("priced drive: %+v (%s)", got, rec.Body)
	}
}

func TestLiveDestinationEndpointArrival(t *testing.T) {
	mon := drivingMonitor(t)
	mon.SetNavDecodeGate(func() bool { return true })
	h := destRouter(true, true, nil, rivian.NewMock(), mon)
	trip := func(charges ...bool) string {
		legs := make([]float64, len(charges))
		legs[0] = 32000 // 19.9 mi
		mon.ApplyNavFrameForTest(fwdVehicle, &rivian.NavFrame{Info: &rivian.NavInfo{Name: "N", Lat: 41.2718, Lon: -96.3314, Stops: len(charges), LegMetres: legs, StopNames: make([]string, len(charges)), StopCharges: charges}})
		mon.ApplyNavFrameForTest(fwdVehicle, &rivian.NavFrame{Progress: &rivian.NavProgress{ETA: time.Now().Add(time.Hour), LegMetres: legs[0], HasLegDist: true}})
		rec := destGet(h, true)
		var got struct {
			Arrival json.RawMessage `json:"arrival"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
			t.Fatalf("%d %s: %v", rec.Code, rec.Body, err)
		}
		return string(got.Arrival)
	}
	// From the drive's use 49.3, from the truck's range 53.6: the mean is 51.
	if got := trip(false); got != `{"low_pct":51,"high_pct":51}` {
		t.Errorf("arrival %q", got)
	}
	if got := trip(true, false); got != "" {
		t.Errorf("arrival with a charging stop ahead %q, want none", got)
	}
	// The destination being a charger is no stop on the way.
	if got := trip(true); got == "" {
		t.Error("no arrival at a charger that is the destination")
	}
}
