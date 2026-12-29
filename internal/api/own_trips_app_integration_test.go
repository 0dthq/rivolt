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

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/drives"
	"github.com/apohor/rivolt/internal/sessions"
	"github.com/apohor/rivolt/internal/settings"
)

// Own road trips from the iPhone, through the real router with real app tokens: made, changed and deleted by their owner only, never a trip Rivolt
// found, and not there at all unless both design keys are on.
func TestAppTokenOwnTrips(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	pool, err := db.Open(ctx, crossTenantDSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	resolvers := db.NewVehicleResolverFactory(pool)
	cf, df := charges.NewFactory(pool, resolvers), drives.NewFactory(pool, resolvers)
	ss, err := sessions.New(pool, []byte("0123456789abcdef0123456789abcdef"))
	if err != nil {
		t.Fatal(err)
	}
	svc, err := auth.New(auth.Config{UserIDFor: db.UserIDFor})
	if err != nil {
		t.Fatal(err)
	}
	svc.WithSessionStore(sessions.NewAuthAdapter(ss)).AcceptBearer(true)
	at := time.Now().UTC().Add(-48 * time.Hour)
	account := func(name string) (uuid.UUID, string) {
		t.Helper()
		uid := acceptedUser(ctx, t, pool, name)
		for i, id := range []string{"d1", "d2"} {
			s := at.Add(time.Duration(i) * 2 * time.Hour)
			if err := df.For(uid).Upsert(ctx, drives.Drive{ID: id, VehicleID: "rv-" + name, StartedAt: s, EndedAt: s.Add(time.Hour), StartSoCPct: 80, EndSoCPct: 70, DistanceMi: 20, EnergyUsedKWh: 8, Source: "live"}); err != nil {
				t.Fatal(err)
			}
		}
		_, token, err := ss.Create(ctx, uid, time.Hour, sessions.CreateOpts{Kind: sessions.KindApp, DeviceLabel: "iPhone"})
		if err != nil {
			t.Fatal(err)
		}
		return uid, token
	}
	_, owner := account("own-app-a")
	_, other := account("own-app-b")

	var keys []string
	router := New(poolOn(t, Deps{Auth: svc, AuthEnforced: true, DB: pool, Settings: settings.NewFactory(pool), Drives: df, Charges: cf, DesignKeys: func() []string { return keys }}))
	want := func(token, method, path, body string, code int) string {
		t.Helper()
		req := httptest.NewRequest(method, "/api/ledger/trips"+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != code {
			t.Fatalf("keys %v: %s %q = %d %s, want %d", keys, method, path, w.Code, w.Body, code)
		}
		return w.Body.String()
	}
	stored := func() (title string, trips, driven int) {
		t.Helper()
		if err := pool.QueryRowContext(ctx, `SELECT COALESCE((SELECT max(title) FROM own_trips), ''), (SELECT count(*) FROM own_trips), (SELECT count(*) FROM drives)`).Scan(&title, &trips, &driven); err != nil {
			t.Fatal(err)
		}
		return title, trips, driven
	}
	const both = `{"title":"North loop","drive_ids":["d1","d2"]}`

	keys = []string{wholeTripKey, ownTripsKey}
	var made struct {
		ID string `json:"trip_id"`
	}
	if err := json.Unmarshal([]byte(want(owner, "POST", "", both, http.StatusCreated)), &made); err != nil || !strings.HasPrefix(made.ID, "own_") {
		t.Fatalf("made %+v, %v", made, err)
	}
	mine := "/" + made.ID

	// With either key off, or both, none of it is there, also for the owner of a stored trip.
	for _, k := range [][]string{nil, {wholeTripKey}, {ownTripsKey}} {
		keys = k
		want(owner, "POST", "", both, http.StatusNotFound)
		want(owner, "PUT", mine, both, http.StatusNotFound)
		want(owner, "DELETE", mine, "", http.StatusNotFound)
	}
	keys = []string{wholeTripKey, ownTripsKey}

	// Another person's trip is a 404; a trip Rivolt found is refused as an app write.
	want(other, "PUT", mine, `{"title":"Not theirs","drive_ids":["d1"]}`, http.StatusNotFound)
	want(other, "DELETE", mine, "", http.StatusNotFound)
	for _, m := range []string{"PUT", "DELETE"} {
		if out := want(owner, m, "/trip_d1", both, http.StatusForbidden); !strings.Contains(out, appWriteDenied) {
			t.Errorf("%s a found trip: %s", m, out)
		}
	}
	if title, trips, _ := stored(); title != "North loop" || trips != 1 {
		t.Errorf("after the refusals: %q, %d trips", title, trips)
	}

	want(owner, "PUT", mine, `{"title":"Shorter","drive_ids":["d1"]}`, http.StatusOK)
	if title, trips, _ := stored(); title != "Shorter" || trips != 1 {
		t.Errorf("after the change: %q, %d trips", title, trips)
	}
	want(owner, "DELETE", mine, "", http.StatusNoContent)
	want(owner, "DELETE", mine, "", http.StatusNotFound)
	if _, trips, driven := stored(); trips != 0 || driven != 4 {
		t.Errorf("after the delete: %d trips, %d drives, want 0 and every drive", trips, driven)
	}
}
