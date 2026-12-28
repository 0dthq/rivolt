//go:build integration

package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/drives"
	"github.com/apohor/rivolt/internal/histwin"
	"github.com/apohor/rivolt/internal/ledger"
	"github.com/apohor/rivolt/internal/settings"
)

// Own road trips through the real handlers on real rows: made, listed, opened, changed, refused and deleted, with every drive and charge left as it was.
func TestOwnTrips(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	pool, err := db.Open(ctx, crossTenantDSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	a, _ := db.EnsureUser(ctx, pool, "own-trip-a")
	b, _ := db.EnsureUser(ctx, pool, "own-trip-b")
	resolvers := db.NewVehicleResolverFactory(pool)
	cf, df, sf := charges.NewFactory(pool, resolvers), drives.NewFactory(pool, resolvers), settings.NewFactory(pool)
	base := time.Now().UTC().Truncate(24*time.Hour).AddDate(0, 0, -20).Add(14 * time.Hour)
	drive := func(u uuid.UUID, id, vehicle string, day int) {
		t.Helper()
		at := base.AddDate(0, 0, day)
		if err := df.For(u).Upsert(ctx, drives.Drive{ID: id, VehicleID: vehicle, StartedAt: at, EndedAt: at.Add(time.Hour), StartSoCPct: 80, EndSoCPct: 70, DistanceMi: 20, EnergyUsedKWh: 8, Source: "live"}); err != nil {
			t.Fatal(err)
		}
	}
	for _, u := range []uuid.UUID{a, b} {
		drive(u, "d1", "rv-own", 0)
		drive(u, "d2", "rv-own", 1)
		drive(u, "d3", "rv-own", 3)
		drive(u, "other", "rv-two", 1)
		at := base.Add(3 * time.Hour)
		if err := cf.For(u).Upsert(ctx, charges.Charge{ID: "c1", VehicleID: "rv-own", StartedAt: at, EndedAt: at.Add(time.Hour), EnergyAddedKWh: 20, MaxPowerKW: 11, FinalState: "charging_complete", Source: "live"}); err != nil {
			t.Fatal(err)
		}
	}
	keys := []string{wholeTripKey, ownTripsKey}
	d := Deps{DB: pool, Settings: sf, DesignKeys: func() []string { return keys }}
	la := newLedgerAPI(pool, sf)
	la.ownTrips = func(ctx context.Context, uid uuid.UUID, v string, from, to time.Time) ([]ledger.OwnTrip, error) {
		if !ownTripsOn(d) {
			return nil, nil
		}
		return ownTripsIn(ctx, pool, uid, v, from, to)
	}
	wt, ot := newWholeTripAPI(d, la), ownTripsAPI{db: pool, ledger: la}
	var window time.Time
	rt := chi.NewRouter()
	h := func(f func(uuid.UUID, http.ResponseWriter, *http.Request)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			u, _ := auth.UserFromContext(r.Context())
			f(u, w, r)
		}
	}
	rt.Get("/trips", h(la.trips))
	rt.Get("/trips/{id}", h(wt.get))
	rt.Put("/trips/{id}/name", h(wt.rename))
	rt.Post("/trips", h(ot.create))
	rt.Get("/activities", h(ot.activities))
	rt.Put("/trips/{id}", h(ot.update))
	rt.Delete("/trips/{id}", h(ot.remove))
	do := func(u uuid.UUID, method, path, body string) (int, string) {
		c := auth.WithUser(ctx, u)
		if !window.IsZero() {
			c = histwin.With(c, histwin.W{Since: window})
		}
		rec := httptest.NewRecorder()
		rt.ServeHTTP(rec, httptest.NewRequest(method, path, strings.NewReader(body)).WithContext(c))
		return rec.Code, rec.Body.String()
	}
	want := func(u uuid.UUID, method, path, body string, code int, says string) string {
		t.Helper()
		got, out := do(u, method, path, body)
		if got != code || !strings.Contains(out, says) {
			t.Fatalf("%s %s %s: %d %s, want %d with %q", method, path, body, got, out, code, says)
		}
		return out
	}
	idIn := func(out string) string {
		var v struct {
			ID string `json:"trip_id"`
		}
		_ = json.Unmarshal([]byte(out), &v)
		return v.ID
	}
	list := func(u uuid.UUID) (out []string) {
		t.Helper()
		_, body := do(u, "GET", "/trips?from="+base.AddDate(0, 0, -2).Format("2006-01-02")+"&to="+base.AddDate(0, 0, 10).Format("2006-01-02"), "")
		var v struct{ Trips []ledger.Trip }
		if err := json.Unmarshal([]byte(body), &v); err != nil {
			t.Fatal(err, body)
		}
		for _, tr := range v.Trips {
			out = append(out, tr.Name)
		}
		return out
	}
	rows := func() (out string) {
		t.Helper()
		if err := pool.QueryRowContext(ctx, `SELECT (SELECT md5(string_agg(x::text, '|' ORDER BY x::text)) FROM drives x) || (SELECT md5(string_agg(x::text, '|' ORDER BY x::text)) FROM charges x)`).Scan(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	before := rows()

	for _, c := range []struct{ body, says string }{
		{`{`, "invalid json"},
		{`{"title":"x","charge_ids":["c1"]}`, "at least one drive"},
		{`{"title":"x","drive_ids":["d1","gone"]}`, "aren't in your history"},
		{`{"title":"x","drive_ids":["gone"]}`, "aren't in your history"},
		{`{"title":"x","drive_ids":["d1","other"]}`, "one vehicle"},
		{`{"title":"` + strings.Repeat("x", 81) + `","drive_ids":["d1"]}`, "80 characters"},
	} {
		want(a, "POST", "/trips", c.body, 400, c.says)
	}
	id := idIn(want(a, "POST", "/trips", `{"title":" Two  days ","drive_ids":["d1","d2"],"charge_ids":["c1"]}`, 201, "own_"))
	if got := list(a); !slices.Equal(got, []string{"Two days"}) {
		t.Fatalf("listed: %q", got)
	}
	page := want(a, "GET", "/trips/"+id, "", 200, `"own":`)
	var w wholeTripResponse
	if err := json.Unmarshal([]byte(page), &w); err != nil || w.Trip.Name != "Two days" || w.Trip.Miles != 40 || len(w.Trip.DriveIDs) != 2 || len(w.Trip.ChargeIDs) != 1 {
		t.Fatalf("page: %v %s", err, page)
	}
	// Another account sees none of it and can't touch it, and may group its own rows of the same ids.
	want(b, "GET", "/trips/"+id, "", 404, "")
	want(b, "PUT", "/trips/"+id, `{"title":"x","drive_ids":["d1"]}`, 404, "")
	want(b, "DELETE", "/trips/"+id, "", 404, "")
	want(b, "PUT", "/trips/"+id+"/name", `{"name":"x"}`, 404, "")
	theirs := idIn(want(b, "POST", "/trips", `{"title":"Theirs","drive_ids":["d1"]}`, 201, "own_"))
	// One own trip per activity, and the answer names the one that has it.
	out := want(a, "POST", "/trips", `{"title":"y","drive_ids":["d2","d3"],"charge_ids":["c1"]}`, 409, `"in_another_trip"`)
	var taken ownTripTaken
	if err := json.Unmarshal([]byte(out), &taken); err != nil || taken.Trip == nil || taken.Trip.TripID != id || taken.Trip.Name != "Two days" || !slices.Equal(taken.DriveIDs, []string{"d2"}) || !slices.Equal(taken.ChargeIDs, []string{"c1"}) {
		t.Fatalf("taken: %s", out)
	}
	// Changed: exactly the new set, and the drive let go is free again.
	want(a, "PUT", "/trips/"+id, `{"title":"Longer","drive_ids":["d1","d3"],"charge_ids":["c1"]}`, 200, id)
	if err := json.Unmarshal([]byte(want(a, "GET", "/trips/"+id, "", 200, `"gaps":true`)), &w); err != nil || !slices.Equal(w.Trip.DriveIDs, []string{"d1", "d3"}) || w.Trip.Name != "Longer" {
		t.Fatalf("changed: %v %+v", err, w.Trip)
	}
	want(a, "PUT", "/trips/"+id+"/name", `{"name":"Renamed"}`, 200, "")
	want(a, "GET", "/trips/"+id, "", 200, "Renamed")

	// What can be picked: every row of these days once, with the trip that has it; the last day counts whole.
	pickable := func(u uuid.UUID, first, last int) (out []ledger.OwnActivity) {
		t.Helper()
		var v struct{ Activities []ledger.OwnActivity }
		q := "/activities?from=" + base.AddDate(0, 0, first).Format("2006-01-02") + "&to=" + base.AddDate(0, 0, last).Format("2006-01-02")
		if err := json.Unmarshal([]byte(want(u, "GET", q, "", 200, "activities")), &v); err != nil {
			t.Fatal(err)
		}
		return v.Activities
	}
	var got []string
	for _, x := range pickable(a, 0, 1) {
		s := x.Kind + ":" + x.ID
		if x.Trip != nil {
			s += "=" + x.Trip.Name
		}
		got = append(got, s)
	}
	t.Logf("pickable: %q", got)
	if len(got) == 0 || len(pickable(b, 0, 3)) == 0 {
		t.Fatal("nothing to pick")
	}
	want(a, "GET", "/activities?from=2026-10-02&to=2026-10-01", "", 400, "from the first day to the last")
	want(a, "GET", "/activities?from=2024-10-02&to=2026-10-01", "", 400, "366 days")
	want(a, "GET", "/activities?from=2025-11-01&to=2026-11-01&tz=America/Chicago", "", 200, "activities") // 366 days with two clock changes back

	// Two saves at once take a free activity once.
	var wg sync.WaitGroup
	codes := make([]int, 6)
	for i := range codes {
		wg.Add(1)
		go func() {
			defer wg.Done()
			codes[i], _ = do(a, "POST", "/trips", `{"title":"race","drive_ids":["d2"]}`)
		}()
	}
	wg.Wait()
	slices.Sort(codes)
	if !slices.Equal(codes, []int{201, 409, 409, 409, 409, 409}) {
		t.Fatalf("at once: %v", codes)
	}

	// Outside the history window it can't be opened, made or changed, but it can be deleted.
	window = base.AddDate(0, 0, 2)
	want(a, "GET", "/trips/"+id, "", 402, "outside_free_window")
	want(a, "PUT", "/trips/"+id, `{"title":"x","drive_ids":["d3"]}`, 402, "outside_free_window")
	want(b, "POST", "/trips", `{"title":"x","drive_ids":["d2"]}`, 402, "outside_free_window")
	if got := list(a); len(got) != 0 {
		t.Fatalf("listed outside the window: %q", got)
	}
	want(b, "DELETE", "/trips/"+theirs, "", 204, "")
	window = time.Time{}

	// Key off: as before this feature.
	keys = []string{wholeTripKey}
	want(a, "GET", "/trips/"+id, "", 404, "")
	if got := list(a); len(got) != 0 {
		t.Fatalf("listed with the key off: %q", got)
	}
	keys = []string{wholeTripKey, ownTripsKey}

	want(a, "DELETE", "/trips/"+id, "", 204, "")
	want(a, "DELETE", "/trips/"+id, "", 404, "")
	want(a, "GET", "/trips/"+id, "", 404, "")
	if got := list(a); !slices.Equal(got, []string{"race"}) {
		t.Fatalf("after the delete: %q", got)
	}
	if rows() != before {
		t.Error("a drive or charge changed")
	}

	// A trip that began before the window doesn't stand in for anything in it, and a choice it holds is refused without its name.
	long := idIn(want(a, "POST", "/trips", `{"title":"Long","drive_ids":["d1","d3"]}`, 201, "own_"))
	later := "/trips?from=" + base.AddDate(0, 0, 2).Format("2006-01-02") + "&to=" + base.AddDate(0, 0, 10).Format("2006-01-02")
	want(a, "GET", later, "", 200, `"trips":[]`)
	window = base.AddDate(0, 0, 2)
	want(a, "GET", later, "", 200, `"trips":[]`)
	if out := want(a, "POST", "/trips", `{"title":"x","drive_ids":["d3"]}`, 409, long); strings.Contains(out, "Long") || strings.Contains(out, "started_at") {
		t.Fatalf("says too much: %s", out)
	}
	if l := pickable(a, 3, 3); len(l) != 1 || l[0].Trip == nil || l[0].Trip.TripID != long || l[0].Trip.Name != "" {
		t.Fatalf("pickable in the window: %+v", l)
	}
	want(a, "GET", "/activities?from="+base.Format("2006-01-02")+"&to="+base.AddDate(0, 0, 3).Format("2006-01-02"), "", 402, "outside_free_window")
	// The window can begin during a day: that day is listed from there on.
	window = base.AddDate(0, 0, 3).Add(-6 * time.Hour)
	want(a, "GET", "/activities?from="+base.AddDate(0, 0, 2).Format("2006-01-02")+"&to="+base.AddDate(0, 0, 3).Format("2006-01-02"), "", 402, "outside_free_window")
	if l := pickable(a, 3, 3); len(l) != 1 {
		t.Fatalf("pickable from the day the window begins in: %+v", l)
	}
	window = time.Time{}

	// A backup from before: its version replaces the trip, but never empties one, and an odd id is stored in one spelling.
	at := func(day int) time.Time { return base.AddDate(0, 0, day) }
	back := func(id, title string, it ...string) {
		t.Helper()
		v := ledger.OwnTrip{ID: id, VehicleID: "rv-own", Title: title, CreatedAt: base, UpdatedAt: base}
		for i, x := range it {
			v.Items = append(v.Items, ledger.OwnItem{Kind: ledger.KindDrive, ID: x, StartedAt: at(i), EndedAt: at(i).Add(time.Hour)})
		}
		if !validOwnTrip(&v) {
			t.Fatalf("not valid: %+v", v)
		}
		if err := restoreOwnTrip(ctx, pool, a, v); err != nil {
			t.Fatal(err)
		}
	}
	back(strings.TrimPrefix(long, "own_"), "Emptied", "d2") // d2 is in "race" now
	want(a, "GET", "/trips/"+long, "", 200, `"Long"`)
	back(strings.TrimPrefix(long, "own_"), "Older", "d1", "d2")
	if err := json.Unmarshal([]byte(want(a, "GET", "/trips/"+long, "", 200, `"Older"`)), &w); err != nil || !slices.Equal(w.Trip.DriveIDs, []string{"d1"}) {
		t.Fatalf("restored: %v %+v", err, w.Trip)
	}
	odd := uuid.NewString()
	back("urn:uuid:"+odd, "Odd", "d3")
	want(a, "GET", "/trips/own_"+odd, "", 200, `"Odd"`)

	// The account goes, and its trips with it.
	if _, err := pool.ExecContext(ctx, `DELETE FROM users WHERE id = $1`, a); err != nil {
		t.Fatal(err)
	}
	var left sql.NullInt64
	if err := pool.QueryRowContext(ctx, `SELECT (SELECT count(*) FROM own_trips) + (SELECT count(*) FROM own_trip_items)`).Scan(&left); err != nil || left.Int64 != 0 {
		t.Fatalf("rows left: %v %v", left, err)
	}
}
