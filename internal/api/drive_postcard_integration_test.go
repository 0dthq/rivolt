//go:build integration

package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/drives"
	"github.com/apohor/rivolt/internal/histwin"
	"github.com/apohor/rivolt/internal/maps"
	"github.com/apohor/rivolt/internal/settings"
	"github.com/apohor/rivolt/internal/tripshare"
)

// GET /api/drives/{id}/postcard: the route is cut on the server, the answer holds the whole-mile distance, the rounded ends and the
// trimmed line and nothing else, a drive with no route or too short a route is refused, and another account's drive is not found.
func TestDrivePostcard(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	pool, err := db.Open(ctx, crossTenantDSN(ctx, t))
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	u, _ := db.EnsureUser(ctx, pool, "pc-user")
	other, _ := db.EnsureUser(ctx, pool, "pc-other")
	resolvers := db.NewVehicleResolverFactory(pool)
	df := drives.NewFactory(pool, resolvers)
	sf := settings.NewFactory(pool)

	// A 59 km road east of the public sample point; the first and last points are the private ends.
	var line [][2]float64
	for i := 0; i < 60; i++ {
		line = append(line, [2]float64{34.161, -118.168 + float64(i)*0.0108})
	}
	start := time.Date(2026, 3, 5, 9, 41, 0, 0, time.UTC)
	n := 0
	put := func(id, poly string, mi float64) {
		t.Helper()
		st := start.Add(time.Duration(n) * 3 * time.Hour)
		n++
		if err := df.For(u).Upsert(ctx, drives.Drive{ID: id, VehicleID: "pc-rv-secret", StartedAt: st, EndedAt: st.Add(time.Hour), DistanceMi: mi,
			StartLat: line[0][0], StartLon: line[0][1], EndLat: line[59][0], EndLon: line[59][1], EnergyUsedKWh: 17, StartSoCPct: 80, EndSoCPct: 50,
			RoutePolyline: poly, Source: "live"}); err != nil {
			t.Fatal(err)
		}
	}
	put("pc-ok", drives.EncodeRoute(line), 36.64)
	put("pc-noroute", "", 36.64)
	put("pc-short", drives.EncodeRoute(line[:4]), 2)

	var looked [][2]float64
	names := func(_ context.Context, lat, lon float64) string {
		looked = append(looked, [2]float64{lat, lon})
		if lon < -117.9 {
			return "Pasadena area"
		}
		return "Azusa area"
	}
	call := func(id string, asOther bool, query ...string) (int, string) {
		uid := u
		if asOther {
			uid = other
		}
		rt := chi.NewRouter()
		rt.Get("/drives/{id}/postcard", handleDrivePostcard(df.For(uid), sf.For(uid), names, uid.String()))
		req := httptest.NewRequest(http.MethodGet, "/drives/"+id+"/postcard"+strings.Join(query, ""), nil).WithContext(auth.WithUser(ctx, uid))
		w := httptest.NewRecorder()
		rt.ServeHTTP(w, req)
		return w.Code, w.Body.String()
	}
	code, body := call("pc-ok", false)
	if code != http.StatusOK {
		t.Fatalf("%d %s", code, body)
	}
	for _, bad := range []string{"pc-rv-secret", "pc-ok", "cost", "kwh", "vehicle", "soc", "34.161"} {
		if strings.Contains(strings.ToLower(body), bad) {
			t.Errorf("postcard carries %q: %s", bad, body)
		}
	}
	var pc drivePostcard
	if err := json.Unmarshal([]byte(body), &pc); err != nil {
		t.Fatal(err)
	}
	if pc.DistanceMi != 37 || pc.Version != 1 || strings.Contains(body, "date") || strings.Contains(body, "2026") {
		t.Errorf("figures: %+v", pc)
	}
	if pc.Start.Lat == line[0][0] || pc.End.Lon == line[59][1] {
		t.Errorf("ends are not rounded: %+v %+v", pc.Start, pc.End)
	}
	// Not asked for places: no name is looked up, so none can be in the answer. A query that isn't places=1 asks for none either.
	for _, q := range []string{"", "?places=0"} {
		if _, b := call("pc-ok", false, q); strings.Contains(b, "Pasadena") || strings.Contains(b, "Azusa") || len(looked) != 0 {
			t.Fatalf("postcard%s named a place: %s, %d lookups", q, b, len(looked))
		}
	}
	code, named := call("pc-ok", false, "?places=1")
	var pn drivePostcard
	if err := json.Unmarshal([]byte(named), &pn); err != nil || code != http.StatusOK {
		t.Fatalf("%d %v %s", code, err, named)
	}
	if pn.Start.Label != "Pasadena area" || pn.End.Label != "Azusa area" {
		t.Errorf("places: %+v %+v", pn.Start, pn.End)
	}
	// The lookup gets the rounded point, never the drive's own end.
	if len(looked) != 2 || looked[0] == line[0] || looked[1] == line[59] {
		t.Errorf("looked up %v", looked)
	}
	cut := postcardCut(u.String(), "pc-ok")
	for _, seg := range pc.Route.Segments {
		for _, p := range maps.DecodePolyline6(seg) {
			if tripshare.DistM(p[0], p[1], line[0][0], line[0][1]) < cut-1 || tripshare.DistM(p[0], p[1], line[59][0], line[59][1]) < cut-1 {
				t.Fatalf("a kept point lies inside the cut of %.0f m", cut)
			}
		}
	}
	if _, again := call("pc-ok", false); again != body {
		t.Error("the same drive gave a different cut the second time")
	}
	if c, b := call("pc-noroute", false); c != http.StatusConflict || !strings.Contains(b, "no_route") {
		t.Errorf("no route: %d %s", c, b)
	}
	if c, b := call("pc-short", false); c != http.StatusUnprocessableEntity || !strings.Contains(b, "too_short") {
		t.Errorf("short: %d %s", c, b)
	}
	if c, _ := call("pc-ok", true); c != http.StatusNotFound {
		t.Errorf("another account's drive: %d", c)
	}

	// A merged round trip is cut as one: start and end O, errands A to the west and B to the east, the middle leg passing O again.
	// Each leg cut alone would draw the middle one straight through O.
	back := func(l [][2]float64) [][2]float64 { r := slices.Clone(l); slices.Reverse(r); return r }
	for i, l := range [][][2]float64{back(line[:31]), line, back(line[30:]), line[:4]} {
		id := fmt.Sprintf("pc-leg%d", i)
		st := start.Add(time.Duration(100+i) * time.Hour)
		if err := df.For(u).Upsert(ctx, drives.Drive{ID: id, VehicleID: "pc-rv-secret", StartedAt: st, EndedAt: st.Add(30 * time.Minute), DistanceMi: 18,
			StartLat: l[0][0], StartLon: l[0][1], EndLat: l[len(l)-1][0], EndLon: l[len(l)-1][1], RoutePolyline: drives.EncodeRoute(l), Source: "live"}); err != nil {
			t.Fatal(err)
		}
	}
	looked = nil
	code, body = call("pc-leg0", false, "?legs=pc-leg0,pc-leg1,pc-leg2,pc-leg3&places=1")
	var lp legsPostcard
	if err := json.Unmarshal([]byte(body), &lp); err != nil || code != http.StatusOK {
		t.Fatalf("legs: %d %v %s", code, err, body)
	}
	if len(lp.Route.Segments) == 0 || len(lp.Of) != len(lp.Route.Segments) || len(looked) != 0 {
		t.Fatalf("legs: %+v, %d lookups", lp, len(looked))
	}
	for i, seg := range lp.Route.Segments {
		if lp.Of[i] < 0 || lp.Of[i] > 2 { // the short errand (leg 3) is cut away, not an error
			t.Errorf("segment %d is from leg %d", i, lp.Of[i])
		}
		for _, p := range maps.DecodePolyline6(seg) {
			for _, private := range [][2]float64{line[30], line[0], line[59]} {
				if d := tripshare.DistM(p[0], p[1], private[0], private[1]); d < tripshare.MinCutM-1 {
					t.Fatalf("leg %d is drawn %.0f m from a place the truck stood", lp.Of[i], d)
				}
			}
		}
	}
	if c, _ := call("pc-leg0", true, "?legs=pc-leg0,pc-leg1"); c != http.StatusNotFound {
		t.Errorf("another account's legs: %d", c)
	}
	if c, _ := call("pc-leg0", false, "?legs=pc-leg1,pc-leg2"); c != http.StatusBadRequest {
		t.Errorf("legs not starting with the drive asked for: %d", c)
	}
	// Every leg is held to the first one's truck (the vehicle limit was checked on it) and to the history window.
	for id, d := range map[string]struct {
		vehicle string
		at      time.Time
	}{"pc-truck2": {"pc-rv-two", start.Add(200 * time.Hour)}, "pc-old": {"pc-rv-secret", start.AddDate(-2, 0, 0)}} {
		if err := df.For(u).Upsert(ctx, drives.Drive{ID: id, VehicleID: d.vehicle, StartedAt: d.at, EndedAt: d.at.Add(time.Hour), DistanceMi: 18,
			RoutePolyline: drives.EncodeRoute(line), Source: "live"}); err != nil {
			t.Fatal(err)
		}
	}
	if c, _ := call("pc-leg0", false, "?legs=pc-leg0,pc-truck2"); c != http.StatusNotFound {
		t.Errorf("a leg of another truck: %d", c)
	}
	free := ctx
	ctx = histwin.With(ctx, histwin.W{Since: start})
	if c, b := call("pc-leg0", false, "?legs=pc-leg0,pc-old"); c != http.StatusPaymentRequired {
		t.Errorf("a leg older than the free window: %d %s", c, b)
	}
	ctx = free
}
