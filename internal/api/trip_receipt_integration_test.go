//go:build integration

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

	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/geocoding"
	"github.com/apohor/rivolt/internal/settings"
	"github.com/apohor/rivolt/internal/trips"
)

// The answer holds a time of day only when Full details asks for it: a Private or a mixed image, and an app from before that, get none.
func TestTripReceiptDepartureOnRequestPool(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	owner, err := db.Open(ctx, crossTenantDSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = owner.Close() })
	uid, _ := db.EnsureUser(ctx, owner, "receipt-a")
	d := poolOn(t, Deps{DB: owner, Trips: trips.NewFactory(owner), Settings: settings.NewFactory(owner)})

	var plan map[string]any
	if err := json.Unmarshal(shareTestPlan(t, 36.0123, -115.0371), &plan); err != nil {
		t.Fatal(err)
	}
	wps := plan["Routes"].([]any)[0].(map[string]any)["Waypoints"].([]any)
	wps[0].(map[string]any)["DepartureTimeUTC"] = "2026-11-20T15:00:00Z"
	wps[1].(map[string]any)["DistanceFromOriginMeters"] = 60000
	wps[2].(map[string]any)["DistanceFromOriginMeters"] = 119000
	wps[2].(map[string]any)["ArrivalTimeUTC"] = "2026-11-20T16:45:00Z"
	stored, _ := json.Marshal(plan)
	// Planned for 7:00 PST on the 20th, saved to leave at 8:00 PST on the 22nd.
	inputs := json.RawMessage(`{"origin":{"lat":36.0123,"lon":-115.0371},"departure_at":"2026-11-22T10:00","departure_local":"2026-11-22T08:00","departure_tz":"America/Los_Angeles"}`)
	saved, err := d.Trips.For(uid).Create(auth.WithUser(ctx, uid), "Vegas run", inputs, stored, nil)
	if err != nil {
		t.Fatal(err)
	}

	r := chi.NewRouter()
	r.Post("/{id}", func(w http.ResponseWriter, r *http.Request) {
		handleTripReceipt(d.Trips, d.Settings, &geocoding.PhotonClient{})(uid, w, r.WithContext(auth.WithUser(r.Context(), uid)))
	})
	for body, departs := range map[string]bool{
		`{"exact":true,"departure":true,"viewer_tz":"America/Chicago"}`:  true,
		`{"exact":true,"viewer_tz":"America/Chicago"}`:                   false, // a mix with exact figures
		`{"exact":false,"departure":true,"viewer_tz":"America/Chicago"}`: false,
		`{"exact":true}`:  false, // an app from before this
		`{"exact":false}`: false,
	} {
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest("POST", "/"+saved.ID.String(), strings.NewReader(body)))
		got := rec.Body.String()
		if rec.Code != http.StatusOK || departs != strings.Contains(got, `"arrive_at":"2026-11-22T17:45:00Z"`) || !strings.Contains(got, `"trip_s":6300`) {
			t.Errorf("%s: %d %s", body, rec.Code, got)
		}
		if departs != strings.Contains(got, `"depart_at":"2026-11-22T16:00:00Z","depart_tz":"America/Los_Angeles"`) || departs != strings.Contains(got, "depart_") {
			t.Errorf("%s: departure on it, want %v: %s", body, departs, got)
		}
	}
}
