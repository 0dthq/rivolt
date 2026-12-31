//go:build integration

package api

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/drives"
	"github.com/apohor/rivolt/internal/settings"
)

// /api/activity on one fixture month: the web's rows and figures. A round trip is merged
// as lib/drives.ts does (legs, driving seconds, summed distance, energy and cost),
// re-parking and short drives are left out, charges carry the ledger's classification
// with the cluster label deciding kind/place where the ledger cannot (three slow
// charges at one spot are home by their cluster alone, a lone slow one is away, a
// 150 kW one is dcfc), and the payload has no coordinates, polyline, place name or
// cluster geometry.
func TestActivity(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	pool, err := db.Open(ctx, crossTenantDSN(ctx, t))
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	a, _ := db.EnsureUser(ctx, pool, "act-a")
	b, _ := db.EnsureUser(ctx, pool, "act-b")
	resolvers := db.NewVehicleResolverFactory(pool)
	df := drives.NewFactory(pool, resolvers)
	cf := charges.NewFactory(pool, resolvers)
	sf := settings.NewFactory(pool)
	base := time.Now().UTC().Add(-72 * time.Hour).Truncate(time.Hour)
	home := [2]float64{37.7749, -122.4194}
	dest := [2]float64{37.8044, -122.2712}
	drive := func(uid uuid.UUID, id, vid string, at time.Time, dur time.Duration, miles, s, e, kwh float64, from, to [2]float64) {
		t.Helper()
		if err := df.For(uid).Upsert(ctx, drives.Drive{ID: id, VehicleID: vid, StartedAt: at, EndedAt: at.Add(dur),
			StartSoCPct: s, EndSoCPct: e, DistanceMi: miles, EnergyUsedKWh: kwh, MaxSpeedMph: 60, AvgSpeedMph: 30, Source: "live",
			StartLat: from[0], StartLon: from[1], EndLat: to[0], EndLon: to[1], RoutePolyline: "_p~iF~ps|U_ulLnnqC"}); err != nil {
			t.Fatal(err)
		}
	}
	charge := func(uid uuid.UUID, id, vid string, at time.Time, kwh, peak, lat, lon float64) {
		t.Helper()
		if err := cf.For(uid).Upsert(ctx, charges.Charge{ID: id, VehicleID: vid, StartedAt: at, EndedAt: at.Add(40 * time.Minute),
			StartSoCPct: 30, EndSoCPct: 60, EnergyAddedKWh: kwh, MaxPowerKW: peak, Lat: lat, Lon: lon,
			Cost: kwh * 0.4, Currency: "USD", PricePerKWh: 0.4, FinalState: "charging_complete", Source: "live"}); err != nil {
			t.Fatal(err)
		}
	}
	// Charges first (the drives' cost rate comes from the charge before them).
	charge(a, "act-h1", "act-rv-1", base, 10, 11, 30.2, -97.7)
	charge(a, "act-h2", "act-rv-1", base.Add(time.Hour), 10, 11, 30.2, -97.7)
	charge(a, "act-h3", "act-rv-1", base.Add(2*time.Hour), 10, 11, 30.2001, -97.7001)
	charge(a, "act-p1", "act-rv-1", base.Add(3*time.Hour), 5, 7, 40.0, -100.0)
	charge(a, "act-f1", "act-rv-1", base.Add(4*time.Hour), 30, 150, 35.0, -90.0)
	charge(b, "act-b1", "act-rv-b", base, 99, 11, 30.2, -97.7)
	t0 := base.Add(24 * time.Hour)
	drive(a, "act-d1", "act-rv-1", t0, 20*time.Minute, 5, 80, 75, 2, home, dest)
	drive(a, "act-d2", "act-rv-1", t0.Add(40*time.Minute), 20*time.Minute, 5, 75, 70, 2, dest, home)
	drive(a, "act-d3", "act-rv-1", t0.Add(24*time.Hour), 30*time.Minute, 12, 70, 60, 4, home, [2]float64{37.3382, -121.8863})
	drive(a, "act-reparking", "act-rv-1", t0.Add(30*time.Hour), 10*time.Minute, 0.01, 60, 60, 0, home, home)
	drive(a, "act-short", "act-rv-1", t0.Add(31*time.Hour), 30*time.Second, 1, 60, 59, 0.3, home, home)
	drive(b, "act-bd", "act-rv-b", t0, 20*time.Minute, 7, 80, 75, 2, home, dest)

	get := func(uid uuid.UUID, q string) (int, activityResponse, string) {
		req := httptest.NewRequest(http.MethodGet, "/api/activity"+q, nil).WithContext(auth.WithUser(ctx, uid))
		w := httptest.NewRecorder()
		handleActivity(df.For(uid), cf.For(uid), sf.For(uid), nil, 0)(w, req)
		var out activityResponse
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out, w.Body.String()
	}
	window := "?since=" + base.Add(-time.Hour).Format(time.RFC3339) + "&until=" + base.Add(72*time.Hour).Format(time.RFC3339)

	code, out, raw := get(a, window)
	if code != 200 || len(out.Drives) != 2 || len(out.Charges) != 5 {
		t.Fatalf("all: %d drives=%d charges=%d %s", code, len(out.Drives), len(out.Charges), raw)
	}
	// Newest first: the one-way drive, then the merged round trip (headed by the first leg).
	d3, rt := out.Drives[0], out.Drives[1]
	if d3.ID != "act-d3" || d3.RoundTripLegs != 0 || d3.DrivingSecs != 0 || d3.DistanceMi != 12 || d3.EnergyUsedKWh != 4 {
		t.Errorf("one-way drive = %+v", d3)
	}
	if rt.ID != "act-d1" || rt.RoundTripLegs != 2 || rt.DrivingSecs != 2400 || rt.DistanceMi != 10 || rt.EnergyUsedKWh != 4 ||
		rt.StartSoCPct != 80 || rt.EndSoCPct != 70 || !rt.EndedAt.Equal(t0.Add(time.Hour)) {
		t.Errorf("round trip = %+v", rt)
	}
	if len(rt.Legs) != 2 || rt.Legs[0].ID != "act-d1" || rt.Legs[0].ParkedMinAfter == nil || rt.Legs[1].ParkedMinAfter != nil || len(d3.Legs) != 0 {
		t.Errorf("round trip legs = %+v", rt.Legs)
	}
	if rt.EstimatedCost == nil || math.Abs(*rt.EstimatedCost-1.6) > 1e-9 || rt.EstimatedPricePerKWh == nil || math.Abs(*rt.EstimatedPricePerKWh-0.4) > 1e-9 || rt.EstimatedCurrency != "USD" {
		t.Errorf("round trip cost = %v %v %q", rt.EstimatedCost, rt.EstimatedPricePerKWh, rt.EstimatedCurrency)
	}
	// Charges, newest first, with the cluster fallback resolved.
	byID := map[string]activityCharge{}
	for _, c := range out.Charges {
		byID[c.ID] = c
	}
	if out.Charges[0].ID != "act-f1" {
		t.Errorf("not newest first: %s", out.Charges[0].ID)
	}
	for _, id := range []string{"act-h1", "act-h2", "act-h3"} {
		if c := byID[id]; c.Place != "home" || (c.Kind != "ac" && c.Kind != "") {
			t.Errorf("%s: kind %q place %q, want home decided by its cluster", id, c.Kind, c.Place)
		}
	}
	if c := byID["act-p1"]; c.Place != "away" || (c.Kind != "ac" && c.Kind != "") {
		t.Errorf("lone slow charge: kind %q place %q, want away", c.Kind, c.Place)
	}
	if c := byID["act-f1"]; c.Kind != "dcfc" || c.MaxPowerKW != 150 || c.EnergyAddedKWh != 30 || c.Cost != 12 || c.Currency != "USD" {
		t.Errorf("fast charge = %+v", c)
	}
	// Nothing that locates the user, and no other user's data.
	for _, banned := range []string{"lat", "lon", "polyline", "route", "centroid", "member", "radius", "home_location", "37.77", "30.2", "-97.7", "_p~if", "act-b", "act-rv-b"} {
		if strings.Contains(strings.ToLower(raw), banned) {
			t.Errorf("the payload carries %q: %s", banned, raw)
		}
	}
	// Round trips off: three drives, nothing merged.
	if _, o, _ := get(a, window+"&round_trips=0"); len(o.Drives) != 3 || o.Drives[2].RoundTripLegs != 0 {
		t.Errorf("round_trips=0: %d drives", len(o.Drives))
	}
	// A radius too small to close the loop keeps the legs apart? (it is the same spot, so 1 m still merges.)
	if _, o, _ := get(a, window+"&round_trip_radius_m=1"); len(o.Drives) != 2 {
		t.Errorf("1 m radius: %d drives", len(o.Drives))
	}
	// A parked gap longer than the allowed one splits them (the legs are 20 minutes apart).
	if _, o, _ := get(a, window+"&round_trip_gap_min=10"); len(o.Drives) != 3 {
		t.Errorf("10 min gap: %d drives", len(o.Drives))
	}
	// Window (the end is exclusive) and truck.
	if _, o, _ := get(a, "?since="+base.Add(-time.Hour).Format(time.RFC3339)+"&until="+t0.Format(time.RFC3339)); len(o.Drives) != 0 || len(o.Charges) != 5 {
		t.Errorf("window ending where the first drive starts: %d drives %d charges", len(o.Drives), len(o.Charges))
	}
	if _, o, _ := get(a, window+"&vehicle_id=act-rv-b"); len(o.Drives) != 0 || len(o.Charges) != 0 {
		t.Errorf("another user's truck: %+v", o)
	}
	// The other user sees only their own.
	if _, o, _ := get(b, window); len(o.Drives) != 1 || len(o.Charges) != 1 {
		t.Errorf("user b: %d drives %d charges", len(o.Drives), len(o.Charges))
	}
}

// Six years of history, 6,000 drives: a period early in it shows its own drives, however many came after them.
func TestActivityOldPeriodAfterManyDrives(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	pool, err := db.Open(ctx, crossTenantDSN(ctx, t))
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	uid, _ := db.EnsureUser(ctx, pool, "act-many")
	ds := drives.NewFactory(pool, db.NewVehicleResolverFactory(pool)).For(uid)
	start := time.Date(2021, 1, 1, 12, 0, 0, 0, time.UTC)
	if err := ds.Upsert(ctx, drives.Drive{ID: "many-0", VehicleID: "many-rv", StartedAt: start, EndedAt: start.Add(20 * time.Minute), DistanceMi: 5, Source: "live"}); err != nil {
		t.Fatal(err)
	}
	// 5,999 more, one every 8h45m, to the start of 2027. None returns to where it started, so none merge.
	if _, err := pool.ExecContext(ctx, `
		INSERT INTO drives (user_id, vehicle_id, external_id, started_at, ended_at, distance_mi, source)
		SELECT user_id, vehicle_id, 'many-' || g, started_at + g * interval '525 minutes', ended_at + g * interval '525 minutes', 5, source
		FROM drives, generate_series(1, 5999) g WHERE user_id = $1 AND external_id = 'many-0'`, uid); err != nil {
		t.Fatal(err)
	}
	// Build 200 is the first with full history here.
	call := func(build, since, until string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "/api/activity?vehicle_id=many-rv&since="+since+"&until="+until, nil).WithContext(auth.WithUser(ctx, uid))
		req.Header.Set(appBuildHeader, build)
		w := httptest.NewRecorder()
		handleActivity(ds, nil, settings.NewFactory(pool).For(uid), nil, 200)(w, req)
		return w
	}
	get := func(since, until string) activityResponse {
		t.Helper()
		began := time.Now()
		w := call("200", since, until)
		var out activityResponse
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &out) != nil {
			t.Fatalf("%s..%s: %d %s", since, until, w.Code, w.Body.String())
		}
		t.Logf("%s..%s: %d drives, %d bytes, %v", since, until, len(out.Drives), w.Body.Len(), time.Since(began))
		return out
	}
	if n := len(get("2021-03-01T00:00:00Z", "2021-04-01T00:00:00Z").Drives); n < 80 {
		t.Errorf("March 2021: %d drives, want the month's 85", n)
	}
	// The app's "All time": 1 January 2020 to tomorrow.
	if out := get("2020-01-01T06:00:00Z", "2027-01-02T06:00:00Z"); len(out.Drives) != 6000 || out.OlderLeftOut {
		t.Errorf("All time: %d drives (cut %v), want all 6000", len(out.Drives), out.OlderLeftOut)
	}

	// A build before it keeps its limit on All time.
	if w := call("199", "2020-01-01T06:00:00Z", "2027-01-02T06:00:00Z"); w.Code != http.StatusBadRequest {
		t.Errorf("an older build, All time: %d, want 400", w.Code)
	}

	// The website's list: the newest page, then the older ones from where the answer says.
	ids, before, pages := map[string]bool{}, "", 0
	for {
		q := "/api/drives?limit=5000&slim=1"
		if before != "" {
			q += "&before=" + url.QueryEscape(before)
		}
		req := httptest.NewRequest(http.MethodGet, q, nil).WithContext(auth.WithUser(ctx, uid))
		w := httptest.NewRecorder()
		handleDrives(ds, nil, settings.NewFactory(pool).For(uid))(w, req)
		var rows []struct{ ID string }
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &rows) != nil {
			t.Fatalf("%s: %d %s", q, w.Code, w.Body.String())
		}
		for _, r := range rows {
			ids[r.ID] = true
		}
		pages++
		if before = w.Header().Get("X-Older-Before"); before == "" || pages > 3 {
			break
		}
	}
	if len(ids) != 6000 || pages != 2 {
		t.Errorf("pages: %d drives in %d pages, want 6000 in 2", len(ids), pages)
	}

	// Past what one answer carries, it says so.
	was, oldWas := activityMaxRows, activityOldMaxRows
	activityMaxRows, activityOldMaxRows = 100, 50
	t.Cleanup(func() { activityMaxRows, activityOldMaxRows = was, oldWas })
	var month activityResponse
	if w := call("199", "2021-03-01T00:00:00Z", "2021-04-01T00:00:00Z"); json.Unmarshal(w.Body.Bytes(), &month) != nil || len(month.Drives) != 50 || !month.OlderLeftOut {
		t.Errorf("an older build, a month past its cap: %d drives, older_left_out %v", len(month.Drives), month.OlderLeftOut)
	}
	if out := get("2020-01-01T06:00:00Z", "2027-01-02T06:00:00Z"); len(out.Drives) != 100 || !out.OlderLeftOut {
		t.Errorf("cut: %d drives, older_left_out %v", len(out.Drives), out.OlderLeftOut)
	}
}

// "All time" (over 400 days) is answered up to 1,000 drives and charges together, and refused above that as it was before.
// A shorter period is answered whatever it holds.
func TestActivityLongPeriodRowLimit(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	pool, err := db.Open(ctx, crossTenantDSN(ctx, t))
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	uid, _ := db.EnsureUser(ctx, pool, "act-long")
	vr := db.NewVehicleResolverFactory(pool)
	ds, cs := drives.NewFactory(pool, vr).For(uid), charges.NewFactory(pool, vr).For(uid)
	start := time.Date(2024, 1, 1, 12, 0, 0, 0, time.UTC)
	if err := ds.Upsert(ctx, drives.Drive{ID: "long-0", VehicleID: "long-rv", StartedAt: start, EndedAt: start.Add(20 * time.Minute), DistanceMi: 5, Source: "live"}); err != nil {
		t.Fatal(err)
	}
	if err := cs.Upsert(ctx, charges.Charge{ID: "long-c", VehicleID: "long-rv", StartedAt: start.Add(time.Hour), EndedAt: start.Add(2 * time.Hour),
		EnergyAddedKWh: 10, FinalState: "charging_complete", Source: "live"}); err != nil {
		t.Fatal(err)
	}
	// 998 more drives: with the charge, 1,000 rows.
	if _, err := pool.ExecContext(ctx, `
		INSERT INTO drives (user_id, vehicle_id, external_id, started_at, ended_at, distance_mi, source)
		SELECT user_id, vehicle_id, 'long-' || g, started_at + g * interval '1 day', ended_at + g * interval '1 day', 5, source
		FROM drives, generate_series(1, 998) g WHERE user_id = $1 AND external_id = 'long-0'`, uid); err != nil {
		t.Fatal(err)
	}
	get := func(since, until string) (int, activityResponse) {
		req := httptest.NewRequest(http.MethodGet, "/api/activity?vehicle_id=long-rv&since="+since+"&until="+until, nil).WithContext(auth.WithUser(ctx, uid))
		w := httptest.NewRecorder()
		handleActivity(ds, cs, settings.NewFactory(pool).For(uid), nil, 0)(w, req)
		var out activityResponse
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}
	all := func() (int, activityResponse) { return get("2020-01-01T06:00:00Z", "2027-01-02T06:00:00Z") }
	if code, out := all(); code != http.StatusOK || len(out.Drives)+len(out.Charges) != 1000 {
		t.Errorf("1,000 rows: %d with %d rows, want 200 with 1000", code, len(out.Drives)+len(out.Charges))
	}
	at := start.Add(999 * 24 * time.Hour)
	if err := ds.Upsert(ctx, drives.Drive{ID: "long-999", VehicleID: "long-rv", StartedAt: at, EndedAt: at.Add(20 * time.Minute), DistanceMi: 5, Source: "live"}); err != nil {
		t.Fatal(err)
	}
	if code, _ := all(); code != http.StatusBadRequest {
		t.Errorf("1,001 rows: %d, want 400", code)
	}
	if code, out := get("2024-01-01T00:00:00Z", "2025-01-01T00:00:00Z"); code != http.StatusOK || len(out.Drives) == 0 {
		t.Errorf("one year of it: %d with %d drives, want 200", code, len(out.Drives))
	}
}

// Older rows are not crowded out: by later charges, by re-parking rows that are never shown, or by a chart's newest-rows bound.
func TestFullHistoryKeepsOldRows(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	pool, err := db.Open(ctx, crossTenantDSN(ctx, t))
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	uid, _ := db.EnsureUser(ctx, pool, "act-old")
	vr := db.NewVehicleResolverFactory(pool)
	ds, cs := drives.NewFactory(pool, vr).For(uid), charges.NewFactory(pool, vr).For(uid)
	march := time.Date(2021, 3, 1, 12, 0, 0, 0, time.UTC)
	if err := cs.Upsert(ctx, charges.Charge{ID: "old-c", VehicleID: "old-rv", StartedAt: march, EndedAt: march.Add(time.Hour), EnergyAddedKWh: 10, FinalState: "charging_complete", Source: "live"}); err != nil {
		t.Fatal(err)
	}
	// 60 charges a year later.
	if _, err := pool.ExecContext(ctx, `
		INSERT INTO charges (user_id, vehicle_id, external_id, started_at, ended_at, energy_added_kwh, final_state, source)
		SELECT user_id, vehicle_id, 'old-c' || g, started_at + interval '1 year' + g * interval '1 day', ended_at + interval '1 year' + g * interval '1 day', 10, final_state, source
		FROM charges, generate_series(1, 60) g WHERE user_id = $1 AND external_id = 'old-c'`, uid); err != nil {
		t.Fatal(err)
	}
	april := time.Date(2021, 4, 1, 12, 0, 0, 0, time.UTC)
	if err := ds.Upsert(ctx, drives.Drive{ID: "old-d", VehicleID: "old-rv", StartedAt: april, EndedAt: april.Add(20 * time.Minute), DistanceMi: 5, Source: "live"}); err != nil {
		t.Fatal(err)
	}
	// April: 40 drives, then 40 newer re-parking rows, which no list shows.
	if _, err := pool.ExecContext(ctx, `
		INSERT INTO drives (user_id, vehicle_id, external_id, started_at, ended_at, distance_mi, start_soc_pct, end_soc_pct, source)
		SELECT user_id, vehicle_id, 'old-d' || g, started_at + g * interval '1 hour', ended_at + g * interval '1 hour', CASE WHEN g < 40 THEN 5 ELSE 0 END, 50, 50, source
		FROM drives, generate_series(1, 79) g WHERE user_id = $1 AND external_id = 'old-d'`, uid); err != nil {
		t.Fatal(err)
	}
	was, oldWas := activityMaxRows, activityOldMaxRows
	activityMaxRows, activityOldMaxRows = 100, 50
	t.Cleanup(func() { activityMaxRows, activityOldMaxRows = was, oldWas })
	get := func(since, until string) (out activityResponse) {
		req := httptest.NewRequest(http.MethodGet, "/api/activity?vehicle_id=old-rv&since="+since+"&until="+until, nil).WithContext(auth.WithUser(ctx, uid))
		w := httptest.NewRecorder()
		handleActivity(ds, cs, settings.NewFactory(pool).For(uid), nil, 200)(w, req)
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &out) != nil {
			t.Fatalf("%s..%s: %d %s", since, until, w.Code, w.Body.String())
		}
		return out
	}
	if out := get("2021-03-01T00:00:00Z", "2021-04-01T00:00:00Z"); len(out.Charges) != 1 {
		t.Errorf("March 2021, 60 charges since: %d charges, want 1", len(out.Charges))
	}
	if out := get("2021-04-01T00:00:00Z", "2021-05-01T00:00:00Z"); len(out.Drives) != 40 || out.OlderLeftOut {
		t.Errorf("April 2021: %d drives (cut %v), want 40", len(out.Drives), out.OlderLeftOut)
	}
	// May: 40 days out and back. Each pair is one row, so all 40 fit a cap of 50; a cut before the pairs are joined would not.
	if _, err := pool.ExecContext(ctx, `
		INSERT INTO drives (user_id, vehicle_id, external_id, started_at, ended_at, distance_mi, start_soc_pct, end_soc_pct, start_lat, start_lon, end_lat, end_lon, source)
		SELECT user_id, vehicle_id, 'may-' || g || '-' || leg, started_at + interval '30 days' + g * interval '12 hours' + leg * interval '30 minutes',
			ended_at + interval '30 days' + g * interval '12 hours' + leg * interval '30 minutes', 5, 60, 50,
			CASE WHEN leg = 0 THEN 30.0 ELSE 30.1 END, -97.0, CASE WHEN leg = 0 THEN 30.1 ELSE 30.0 END, -97.0, source
		FROM drives, generate_series(1, 40) g, generate_series(0, 1) leg WHERE user_id = $1 AND external_id = 'old-d'`, uid); err != nil {
		t.Fatal(err)
	}
	if out := get("2021-05-01T00:00:00Z", "2021-06-01T00:00:00Z"); len(out.Drives) != 40 || out.OlderLeftOut {
		t.Errorf("May 2021: %d rows (cut %v), want 40 round trips", len(out.Drives), out.OlderLeftOut)
	}
	// 5,100 more drives: a full-history build's chart has them all.
	if _, err := pool.ExecContext(ctx, `
		INSERT INTO drives (user_id, vehicle_id, external_id, started_at, ended_at, distance_mi, source)
		SELECT user_id, vehicle_id, 'old-x' || g, started_at + interval '1 year' + g * interval '2 hours', ended_at + interval '1 year' + g * interval '2 hours', 5, source
		FROM drives, generate_series(1, 5100) g WHERE user_id = $1 AND external_id = 'old-d'`, uid); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, "/api/chart-points?vehicle_id=old-rv&since=2020-01-01T00:00:00Z&until=2027-01-01T00:00:00Z", nil).WithContext(auth.WithUser(ctx, uid))
	req.Header.Set(appBuildHeader, "200")
	w := httptest.NewRecorder()
	handleChartPoints(ds, cs, 200)(w, req)
	var chart struct{ Drives []drives.ChartDrive }
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &chart) != nil || len(chart.Drives) != 5220 {
		t.Errorf("chart of all time: %d with %d drives, want 5220", w.Code, len(chart.Drives))
	}
}
