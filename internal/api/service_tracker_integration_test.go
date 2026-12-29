//go:build integration

package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/flags"
	"github.com/apohor/rivolt/internal/sessions"
	"github.com/apohor/rivolt/internal/settings"
	"github.com/apohor/rivolt/internal/testpg"
)

// Each service page has its own flag, read from the row an operator writes: one user's flag opens nothing for the other part or another user.
func TestServiceFlagsThroughTheRouter(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	pool, err := db.Open(ctx, testpg.DSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	ss, err := sessions.New(pool, []byte("0123456789abcdef0123456789abcdef"))
	if err != nil {
		t.Fatal(err)
	}
	authSvc, err := auth.New(auth.Config{UserIDFor: db.UserIDFor})
	if err != nil {
		t.Fatal(err)
	}
	authSvc.WithSessionStore(sessions.NewAuthAdapter(ss))
	cf := charges.NewFactory(pool, db.NewVehicleResolverFactory(pool))
	account := func(name string) (uuid.UUID, string) {
		uid := acceptedUser(ctx, t, pool, name)
		at := time.Now().UTC().Add(-48 * time.Hour)
		if err := cf.For(uid).Upsert(ctx, charges.Charge{ID: name, VehicleID: name + "-rv", StartedAt: at, EndedAt: at.Add(time.Hour), EnergyAddedKWh: 10, Source: "live"}); err != nil {
			t.Fatal(err)
		}
		_, tok, err := ss.Create(ctx, uid, time.Hour, sessions.CreateOpts{})
		if err != nil {
			t.Fatal(err)
		}
		return uid, tok
	}
	// Sending a trip also needs the planner itself.
	if _, err := pool.ExecContext(ctx, `INSERT INTO flags (name, value, updated_by) VALUES ($1, '{"enabled":true}', 'ops')`, flags.TripPlannerEnabledName); err != nil {
		t.Fatal(err)
	}
	a, tokA := account("svc-a")
	_, tokB := account("svc-b")

	for _, tc := range []struct {
		flag          string
		prep, tracker int
		send          int
		enabled       string
	}{
		// 409 and the 200 of send: the part is on, and this account has no Rivian client here.
		{flags.ServicePrepName, http.StatusOK, http.StatusNotFound, http.StatusNotFound, `{"prep":true,"tracker":false,"send_to_truck":false}`},
		{flags.ServiceTrackerName, http.StatusNotFound, http.StatusConflict, http.StatusNotFound, `{"prep":false,"tracker":true,"send_to_truck":false}`},
		{flags.SendToTruckName, http.StatusNotFound, http.StatusNotFound, http.StatusOK, `{"prep":false,"tracker":false,"send_to_truck":true}`},
	} {
		if _, err := pool.ExecContext(ctx, `DELETE FROM flags WHERE name IN ($1, $2, $3)`, flags.ServicePrepName, flags.ServiceTrackerName, flags.SendToTruckName); err != nil {
			t.Fatal(err)
		}
		if _, err := pool.ExecContext(ctx, `INSERT INTO flags (name, value, updated_by) VALUES ($1, jsonb_build_object('users', jsonb_build_array($2::text)), 'ops')`, tc.flag, a.String()); err != nil {
			t.Fatal(err)
		}
		fl, err := flags.OpenStore(ctx, pool, nil)
		if err != nil {
			t.Fatal(err)
		}
		router := New(poolOn(t, Deps{Auth: authSvc, AuthEnforced: true, DB: pool, Flags: fl, Settings: settings.NewFactory(pool), ChargersArchive: emptyArchive(t)}))
		get := func(tok, path string) *httptest.ResponseRecorder {
			r := httptest.NewRequest(http.MethodGet, path, nil)
			r.AddCookie(&http.Cookie{Name: "rivolt_session", Value: tok})
			w := httptest.NewRecorder()
			router.ServeHTTP(w, r)
			return w
		}
		if w := get(tokA, "/api/service-prep/svc-a-rv"); w.Code != tc.prep {
			t.Errorf("%s: service-prep %d %s, want %d", tc.flag, w.Code, w.Body, tc.prep)
		}
		if w := get(tokA, "/api/service-tracker/svc-a-rv"); w.Code != tc.tracker {
			t.Errorf("%s: service-tracker %d %s, want %d", tc.flag, w.Code, w.Body, tc.tracker)
		}
		if w := get(tokA, "/api/send-to-truck/svc-a-rv"); w.Code != tc.send {
			t.Errorf("%s: send-to-truck %d %s, want %d", tc.flag, w.Code, w.Body, tc.send)
		}
		// A send needs the flag and the account's own truck; a body that is no trip is turned away before anything else.
		for _, p := range []struct {
			tok, vid string
			want     int
		}{{tokA, "svc-a-rv", max(tc.send, http.StatusBadRequest)}, {tokA, "svc-b-rv", http.StatusNotFound}, {tokB, "svc-b-rv", http.StatusNotFound}} {
			r := httptest.NewRequest(http.MethodPost, "/api/send-to-truck/"+p.vid, strings.NewReader("{}"))
			r.Header.Set("Content-Type", "application/json")
			r.AddCookie(&http.Cookie{Name: "rivolt_session", Value: p.tok})
			w := httptest.NewRecorder()
			router.ServeHTTP(w, r)
			if w.Code != p.want {
				t.Errorf("%s: send to %s: %d %s, want %d", tc.flag, p.vid, w.Code, w.Body, p.want)
			}
		}
		if tc.flag == flags.SendToTruckName {
			// The hour's limit on sends: the wait is minutes, and asking whether the account may still answers.
			var last *httptest.ResponseRecorder
			n := 1 // the one above
			for ; n <= sendTripPerHour; n++ {
				r := httptest.NewRequest(http.MethodPost, "/api/send-to-truck/svc-a-rv", strings.NewReader("{}"))
				r.Header.Set("Content-Type", "application/json")
				r.AddCookie(&http.Cookie{Name: "rivolt_session", Value: tokA})
				last = httptest.NewRecorder()
				router.ServeHTTP(last, r)
				if last.Code == http.StatusTooManyRequests {
					break
				}
			}
			wait, _ := strconv.Atoi(last.Header().Get("Retry-After"))
			if n != sendTripPerHour || last.Code != http.StatusTooManyRequests || wait < 120 {
				t.Errorf("after %d sends: %d, retry after %d s, want 429 on send %d with minutes to wait", n, last.Code, wait, sendTripPerHour+1)
			}
			if w := get(tokA, "/api/send-to-truck/svc-a-rv"); w.Code != http.StatusOK {
				t.Errorf("asking after the last send: %d", w.Code)
			}
		}
		if w := get(tokA, "/api/service/enabled"); w.Code != http.StatusOK || trimmed(w) != tc.enabled {
			t.Errorf("%s: enabled %d %s", tc.flag, w.Code, w.Body)
		}
		for _, p := range []string{"/api/service-prep/svc-b-rv", "/api/service-tracker/svc-b-rv", "/api/send-to-truck/svc-b-rv"} {
			if w := get(tokB, p); w.Code != http.StatusNotFound {
				t.Errorf("%s: %s for a user without the flag: %d", tc.flag, p, w.Code)
			}
		}
		if w := get(tokA, "/api/service-tracker/svc-b-rv"); w.Code != http.StatusNotFound {
			t.Errorf("%s: another user's truck: %d", tc.flag, w.Code)
		}
	}
}

func trimmed(w *httptest.ResponseRecorder) string {
	b := w.Body.Bytes()
	for len(b) > 0 && b[len(b)-1] == '\n' {
		b = b[:len(b)-1]
	}
	return string(b)
}
