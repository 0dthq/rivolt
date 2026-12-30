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
	"github.com/apohor/rivolt/internal/sessions"
	"github.com/apohor/rivolt/internal/settings"
)

// Named chargers from the iPhone, through the real router with real app tokens: the person's own only, not there while the key is off, and no
// more than 30 writes a minute. Made-up places.
func TestAppTokenOwnChargers(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	pool, err := db.Open(ctx, crossTenantDSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	cf := charges.NewFactory(pool, db.NewVehicleResolverFactory(pool))
	ss, err := sessions.New(pool, []byte("0123456789abcdef0123456789abcdef"))
	if err != nil {
		t.Fatal(err)
	}
	svc, err := auth.New(auth.Config{UserIDFor: db.UserIDFor})
	if err != nil {
		t.Fatal(err)
	}
	svc.WithSessionStore(sessions.NewAuthAdapter(ss)).AcceptBearer(true)
	at := time.Now().UTC().Add(-48 * time.Hour).Truncate(time.Second)
	account := func(name string) (uuid.UUID, string) {
		t.Helper()
		uid := acceptedUser(ctx, t, pool, name)
		c := charges.Charge{ID: "fast-" + name, VehicleID: "rv-" + name, StartedAt: at, EndedAt: at.Add(20 * time.Minute), StartSoCPct: 20, EndSoCPct: 70,
			EnergyAddedKWh: 60, MaxPowerKW: 150, FinalState: "charging_complete", Lat: 30, Lon: -100, Source: "live"}
		if err := cf.For(uid).Upsert(ctx, c); err != nil {
			t.Fatal(err)
		}
		_, token, err := ss.Create(ctx, uid, time.Hour, sessions.CreateOpts{Kind: sessions.KindApp, DeviceLabel: "iPhone"})
		if err != nil {
			t.Fatal(err)
		}
		return uid, token
	}
	_, owner := account("named-app-a")
	_, other := account("named-app-b")

	var keys []string
	router := New(poolOn(t, Deps{Auth: svc, AuthEnforced: true, DB: pool, Settings: settings.NewFactory(pool), Charges: cf, DesignKeys: func() []string { return keys }}))
	want := func(token, method, path, body string, code int) string {
		t.Helper()
		req := httptest.NewRequest(method, "/api"+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != code {
			t.Fatalf("keys %v: %s %q = %d %s, want %d", keys, method, path, w.Code, w.Body, code)
		}
		return w.Body.String()
	}
	stored := func() (name, network string, chargers, linked, skipped int) {
		t.Helper()
		if err := pool.QueryRowContext(ctx, `SELECT COALESCE((SELECT max(name) FROM own_chargers), ''), COALESCE((SELECT max(network) FROM own_chargers), ''),
			(SELECT count(*) FROM own_chargers), (SELECT count(*) FROM charges WHERE own_charger_id IS NOT NULL), (SELECT count(*) FROM charges WHERE own_charger_skip)`).
			Scan(&name, &network, &chargers, &linked, &skipped); err != nil {
			t.Fatal(err)
		}
		return name, network, chargers, linked, skipped
	}
	const charge = "/charges/fast-named-app-a/charger"
	const body = `{"name":"Corner lot"}`

	want(owner, "PUT", charge, body, http.StatusNotFound) // the key is off
	keys = []string{ownChargersKey}
	var made struct {
		ID string `json:"charger_id"`
	}
	if err := json.Unmarshal([]byte(want(owner, "PUT", charge, body, http.StatusOK)), &made); err != nil || made.ID == "" {
		t.Fatalf("made %+v, %v", made, err)
	}
	mine := "/own-chargers/" + made.ID

	// Another person can reach none of it: not the charge, not the charger, not the charger by way of their own charge.
	want(other, "PUT", charge, body, http.StatusNotFound)
	want(other, "POST", charge+"/skip", "", http.StatusNotFound)
	want(other, "PUT", "/charges/fast-named-app-b/charger", `{"own_id":"`+made.ID+`"}`, http.StatusNotFound)
	want(other, "PATCH", mine, `{"name":"Not theirs"}`, http.StatusNotFound)
	want(other, "POST", mine+"/unfill", "", http.StatusNotFound)
	want(other, "DELETE", mine, "", http.StatusNotFound)
	if name, _, n, linked, skipped := stored(); name != "Corner lot" || n != 1 || linked != 1 || skipped != 0 {
		t.Fatalf("after the refusals: %q, %d chargers, %d linked, %d skipped", name, n, linked, skipped)
	}

	want(owner, "PATCH", mine, `{"name":"Back lot"}`, http.StatusNoContent)
	want(owner, "POST", mine+"/unfill", "", http.StatusOK)
	if name, _, _, _, _ := stored(); name != "Back lot" {
		t.Fatalf("after the rename: %q", name)
	}
	want(owner, "DELETE", mine, "", http.StatusNoContent)
	want(owner, "POST", charge+"/skip", "", http.StatusNoContent)
	if _, _, n, linked, skipped := stored(); n != 0 || linked != 0 || skipped != 1 {
		t.Fatalf("after the delete and skip: %d chargers, %d linked, %d skipped", n, linked, skipped)
	}

	// The writes share one bucket of 30 a minute.
	limited := false
	for range ownChargerWritesPerMin + 1 {
		req := httptest.NewRequest("POST", "/api"+charge+"/skip", nil)
		req.Header.Set("Authorization", "Bearer "+owner)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code == http.StatusTooManyRequests {
			limited = true
			break
		}
	}
	if !limited {
		t.Error("the writes are not limited")
	}
}
