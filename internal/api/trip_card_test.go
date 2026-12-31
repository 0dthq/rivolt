package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/chargers"
	"github.com/apohor/rivolt/internal/drives"
	"github.com/apohor/rivolt/internal/histwin"
	"github.com/apohor/rivolt/internal/ledger"
	"github.com/apohor/rivolt/internal/tripshare"
)

// A made-up trip straight north along one meridian: home (30) to a fast charger (31.5) to a cabin (33), a charge there, and back past both.
func cardFixture() *wholeTripAPI {
	a, _ := wholeTripFixture()
	f := func(v float64) *float64 { return &v }
	at := func(s string) time.Time { t, _ := time.Parse(time.RFC3339, s); return t }
	drive := func(id, start string, from, to float64) ledger.Drive {
		return ledger.Drive{ID: id, VehicleID: "veh-1", StartedAt: at(start), EndedAt: at(start).Add(2 * time.Hour), Source: "live",
			DistanceMi: f(100), EnergyKWh: f(40), StartLat: f(from), StartLon: f(-97), EndLat: f(to), EndLon: f(-97), StartSoC: f(80), EndSoC: f(40)}
	}
	charge := func(id, start string, lat, kw float64, net string) ledger.Charge {
		return ledger.Charge{ID: id, VehicleID: "veh-1", StartedAt: at(start), EndedAt: at(start).Add(40 * time.Minute),
			EnergyKWh: f(kw / 3), PeakKW: f(kw), FinalState: "charging_complete", Source: "live", Lat: f(lat), Lon: f(-97), Network: net}
	}
	ds := []ledger.Drive{drive("d1", "2026-10-03T14:00:00Z", 30, 31.5), drive("d2", "2026-10-03T17:00:00Z", 31.5, 33), drive("d3", "2026-10-05T14:00:00Z", 33, 30)}
	cs := []ledger.Charge{charge("fast", "2026-10-03T16:10:00Z", 31.5, 180, "Example Charging"), charge("cabin", "2026-10-03T20:00:00Z", 33, 9, ""), charge("town", "2026-10-04T20:00:00Z", 33.01, 180, "Example Charging")}
	a.ledger.load = func(context.Context, uuid.UUID, string, time.Time, time.Time) ([]ledger.Charge, []ledger.Drive, error) {
		return cs, ds, nil
	}
	a.routes = func(context.Context, uuid.UUID, []string) (map[string]string, error) {
		out := map[string]string{}
		for _, d := range ds {
			var line [][2]float64
			for i := range 301 {
				line = append(line, [2]float64{*d.StartLat + (*d.EndLat-*d.StartLat)*float64(i)/300, -97})
			}
			out[d.ID] = drives.EncodeRoute(line)
		}
		return out, nil
	}
	a.area = func(_ context.Context, lat, _ float64) string {
		return map[float64]string{30: "Pine Hollow area", 33: "Lake Foo area"}[float64(int(lat*100+0.5))/100]
	}
	a.stop = func(lat, _ float64, net string) string { return net + " Midway" }
	return a
}

func getCard(t *testing.T, a *wholeTripAPI, uid uuid.UUID, ctx context.Context) (int, tripCard) {
	t.Helper()
	r := chi.NewRouter()
	r.Get("/api/ledger/trips/{id}/card", func(w http.ResponseWriter, r *http.Request) { a.card(uid, w, r) })
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest("GET", "/api/ledger/trips/trip_d1/card", nil).WithContext(ctx))
	var out tripCard
	if rec.Code == 200 {
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
	}
	return rec.Code, out
}

func TestTripCard_PlacesAndCutRoute(t *testing.T) {
	a := cardFixture()
	uid := uuid.New()
	code, got := getCard(t, a, uid, context.Background())
	if code != 200 {
		t.Fatal(code)
	}
	if got.Start != "Pine Hollow area" || got.End != "Lake Foo area" {
		t.Errorf("from %q to %q", got.Start, got.End)
	}
	if !got.Back {
		t.Error("the trip came back to where it began")
	}
	// The public charger by name; the one at the cabin, and the fast one beside it, only as the area.
	want := []tripCardStop{{"fast", "Example Charging Midway"}, {"cabin", "Lake Foo area"}, {"town", "Lake Foo area"}}
	if !slices.Equal(got.Stops, want) {
		t.Errorf("stops %+v", got.Stops)
	}
	if len(got.Segments) == 0 {
		t.Fatal("no route")
	}
	// One way per segment that is left, in the segments' order: d1 and d2 there, d3 back.
	if len(got.Ways) != len(got.Segments) || got.Ways[0] != "out" || got.Ways[len(got.Ways)-1] != "back" {
		t.Errorf("ways %v for %d segments", got.Ways, len(got.Segments))
	}
	nearest := map[string]float64{"home": 1e9, "charger": 1e9, "cabin": 1e9}
	for _, s := range got.Segments {
		for _, p := range decodePolyline6(s) {
			for k, lat := range map[string]float64{"home": 30, "charger": 31.5, "cabin": 33} {
				nearest[k] = min(nearest[k], tripshare.DistM(p[0], p[1], lat, -97))
			}
		}
	}
	if nearest["home"] < tripshare.MinCutM || nearest["cabin"] < tripshare.MinCutM {
		t.Errorf("the line comes this near, in metres: %v", nearest)
	}
	if nearest["charger"] > 1000 {
		t.Errorf("the line is cut at a public charger: %v", nearest)
	}
	// Asked again, the cut is the same: two answers can't be laid over each other.
	if _, again := getCard(t, a, uid, context.Background()); !slices.Equal(again.Segments, got.Segments) {
		t.Error("a second answer is cut elsewhere")
	}
}

// An own trip with a drive left out has no known way there and back: it still says the furthest place the truck stayed. A charging stop isn't one.
func TestTripCard_OneWayHasNoWays(t *testing.T) {
	a := cardFixture()
	load := a.ledger.load
	a.ledger.load = func(ctx context.Context, uid uuid.UUID, veh string, from, to time.Time) ([]ledger.Charge, []ledger.Drive, error) {
		cs, ds, err := load(ctx, uid, veh, from, to)
		return cs[:1], ds[:2], err
	}
	code, got := getCard(t, a, uuid.New(), context.Background())
	if code != 200 || len(got.Segments) == 0 || got.Ways != nil {
		t.Errorf("code %d, %d segments, ways %v", code, len(got.Segments), got.Ways)
	}
}

func TestTripCard_OwnRoundTripSaysWhereItWent(t *testing.T) {
	// Left out: a short drive at the far end, then the leg that got there. The way there and back is told in both.
	for _, skip := range []string{"local", "d2"} {
		t.Run(skip, func(t *testing.T) { ownRoundTripCard(t, skip) })
	}
}

func ownRoundTripCard(t *testing.T, skip string) {
	a := cardFixture()
	load := a.ledger.load
	a.ledger.load = func(ctx context.Context, u uuid.UUID, v string, from, to time.Time) ([]ledger.Charge, []ledger.Drive, error) {
		cs, ds, err := load(ctx, u, v, from, to)
		out := ds[1]
		out.ID, out.StartedAt, out.EndedAt, out.StartLat, out.EndLat = "local", out.StartedAt.Add(24*time.Hour), out.EndedAt.Add(24*time.Hour), ds[1].EndLat, ds[1].EndLat
		return cs, []ledger.Drive{ds[0], ds[1], out, ds[2]}, err
	}
	id := uuid.New()
	_, ds, _ := a.ledger.load(context.Background(), id, "", time.Time{}, time.Time{})
	own := ledger.OwnTrip{ID: id.String(), VehicleID: "veh-1"}
	for _, d := range ds {
		if d.ID != skip {
			own.Items = append(own.Items, ledger.OwnItem{Kind: ledger.KindDrive, ID: d.ID, StartedAt: d.StartedAt, EndedAt: d.EndedAt})
		}
	}
	a.own = func(context.Context, uuid.UUID, uuid.UUID) (ledger.OwnTrip, error) { return own, nil }
	r := chi.NewRouter()
	r.Get("/api/ledger/trips/{id}/card", func(w http.ResponseWriter, r *http.Request) { a.card(uuid.New(), w, r) })
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest("GET", "/api/ledger/trips/own_"+id.String()+"/card", nil))
	var got tripCard
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Start != "Pine Hollow area" || got.End != "Lake Foo area" || !got.Back {
		t.Errorf("from %q to %q, back %v", got.Start, got.End, got.Back)
	}
}

func TestFurthestStay(t *testing.T) {
	at := func(h float64) time.Time {
		return time.Date(2026, 10, 3, 0, 0, 0, 0, time.UTC).Add(time.Duration(h * float64(time.Hour)))
	}
	drive := func(id string, from, to float64) ledger.Drive {
		return ledger.Drive{ID: id, VehicleID: "veh-1", StartedAt: at(from), EndedAt: at(to)}
	}
	p := func(lat float64) [][2]float64 { return [][2]float64{{lat, -97}} }
	// Home (30) to a one-hour stop (32), a drive left out from there to a night at 31.8, and home from there.
	all := []ledger.Drive{drive("a", 8, 10), drive("left", 11, 12), drive("b", 36, 40)}
	ends := [][][2]float64{p(30), p(32), p(31.8), p(30)}
	if got, ok := furthestStay([]string{"a", "b"}, ends, all, nil); !ok || got[0] != 31.8 {
		t.Errorf("%v %v: the one-hour stop isn't a stay, the night before the way back is", got, ok)
	}
	if _, ok := furthestStay([]string{"a", "b"}, ends, all, &tripshare.Circle{Lat: 31.8, Lon: -97, RadiusM: 300}); ok {
		t.Error("a night at home isn't where the trip went")
	}
}

func TestTripCard_HomeIsCutWhereverTheTripPassesIt(t *testing.T) {
	a := cardFixture()
	cfg := a.ledger.config
	a.ledger.config = func(ctx context.Context, u uuid.UUID) (ledger.Config, error) {
		c, err := cfg(ctx, u)
		c.Home = &ledger.LatLon{Lat: 30.7, Lon: -97.01} // about a kilometre off the road
		return c, err
	}
	_, got := getCard(t, a, uuid.New(), context.Background())
	for _, s := range got.Segments {
		for _, p := range decodePolyline6(s) {
			if d := tripshare.DistM(p[0], p[1], 30.7, -97.01); d < tripshare.MinCutM {
				t.Fatalf("the line passes home at %.0f m", d)
			}
		}
	}
}

// The night was in a house 400 m from the fast charger the truck had just used: the house is cut, and the charger beside it isn't named.
func TestTripCard_AHouseBesideTheChargerIsCut(t *testing.T) {
	a := cardFixture()
	load, routes := a.ledger.load, a.routes
	f := func(v float64) *float64 { return &v }
	const house = 31.5036
	a.ledger.load = func(ctx context.Context, u uuid.UUID, v string, from, to time.Time) ([]ledger.Charge, []ledger.Drive, error) {
		cs, ds, err := load(ctx, u, v, from, to)
		hop := ds[1]
		hop.ID, hop.StartedAt, hop.EndedAt, hop.EndLat = "hop", ds[1].StartedAt, ds[1].StartedAt.Add(5*time.Minute), f(house)
		on := ds[1]
		on.StartedAt, on.EndedAt, on.StartLat = on.StartedAt.Add(14*time.Hour), on.EndedAt.Add(14*time.Hour), f(house)
		return cs[:1], []ledger.Drive{ds[0], hop, on, ds[2]}, err
	}
	a.routes = func(ctx context.Context, u uuid.UUID, ids []string) (map[string]string, error) {
		out, err := routes(ctx, u, ids)
		out["hop"] = drives.EncodeRoute([][2]float64{{31.5, -97}, {house, -97}})
		return out, err
	}
	code, got := getCard(t, a, uuid.New(), context.Background())
	if code != 200 || len(got.Segments) == 0 {
		t.Fatal(code, len(got.Segments))
	}
	for _, s := range got.Segments {
		for _, p := range decodePolyline6(s) {
			if d := tripshare.DistM(p[0], p[1], house, -97); d < tripshare.MinCutM {
				t.Fatalf("the line comes within %.0f m of the house", d)
			}
		}
	}
	for _, s := range got.Stops {
		if s.Name == "Example Charging Midway" {
			t.Error("the charger beside the house is named")
		}
	}
}

func TestTripCard_Refusals(t *testing.T) {
	a := cardFixture()
	if code, _ := getCard(t, a, uuid.New(), histwin.With(context.Background(), histwin.W{Since: time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC), Days: 90})); code != http.StatusForbidden && code != http.StatusPaymentRequired {
		t.Errorf("outside the history window: %d", code)
	}
	// Home unknown because its read failed: no route rather than an uncut one.
	a.ledger.config = func(context.Context, uuid.UUID) (ledger.Config, error) { return ledger.Config{}, errors.New("x") }
	if code, _ := getCard(t, a, uuid.New(), context.Background()); code != http.StatusInternalServerError {
		t.Errorf("home not readable: %d", code)
	}
	a = cardFixture()
	a.area, a.stop, a.routes = nil, nil, nil
	if code, got := getCard(t, a, uuid.New(), context.Background()); code != 200 || got.Start != "" || len(got.Segments) != 0 || len(got.Stops) != 1 || got.Stops[0].Name != "Example Charging" {
		t.Errorf("nothing to look names up with: %d %+v", code, got)
	}
}

func TestStationName(t *testing.T) {
	near := []chargers.NearPOI{{POI: chargers.POI{Name: "Alpha Plaza", EVNetwork: "Alpha"}}, {POI: chargers.POI{Name: "Beta Plaza", EVNetwork: "Beta Network"}}, {POI: chargers.POI{Name: "Gorge Outpost", EVNetwork: "RIVIAN_ADVENTURE"}}}
	for net, want := range map[string]string{"": "Alpha Plaza", "Beta": "Beta Plaza", "Rivian Adventure Network": "Gorge Outpost", "Gamma": ""} {
		if got := stationName(stationOf(near, net)); got != want {
			t.Errorf("%q: %q, want %q", net, got, want)
		}
	}
}

func TestCardStopName(t *testing.T) {
	for want, p := range map[string]chargers.POI{
		"Lake Foo, NM · Tesla Supercharger":        {Name: "Example Mart – Tesla Supercharger", EVNetwork: "Tesla", City: "Lake Foo", State: "NM"},
		"Pine Hollow, CO · Tesla Supercharger":     {Name: "Pine Hollow, CO - Main Street - Tesla Supercharger", EVNetwork: "Tesla"},
		"Mid Foo, CO · Tesla Supercharger":         {Name: "Tesla Supercharger Mid Foo, CO", EVNetwork: "Tesla", City: "Mid Foo", State: "CO"},
		"Some Town, CO · Rivian Adventure Network": {Name: "Rivian Adventure Network - Some Town", EVNetwork: "RIVIAN_ADVENTURE", City: "Some Town", State: "CO"},
		// A town or a network the listing doesn't say isn't made up.
		"Example Mart – Tesla Supercharger": {Name: "Example Mart – Tesla Supercharger", EVNetwork: "Tesla"},
		"Example Plaza":                     {Name: "Example Plaza", EVNetwork: "Zz Unheard", City: "Lake Foo", State: "NM"},
		// The archive writes some networks as codes, and lists no town for these: the listed name, then the network.
		"Gorge Town, CO · Shell Recharge":          {Name: "Gorge Fuel Stop", EVNetwork: "SHELL_RECHARGE", City: "Gorge Town", State: "CO"},
		"Gorge Outpost · Rivian Adventure Network": {Name: "Gorge Outpost", EVNetwork: "RIVIAN_ADVENTURE"},
		"Gorge Fuel Stop · Shell Recharge":         {Name: "Gorge Fuel Stop", EVNetwork: "SHELL_RECHARGE"},
		"Example Market · Electrify America":       {Name: "Example Market", EVNetwork: "Electrify America"},
		"Electrify America - Example Market":       {Name: "Electrify America - Example Market", EVNetwork: "Electrify America"},
		"Rivian Adventure Network":                 {EVNetwork: "RIVIAN_ADVENTURE"},
	} {
		if got := cardStopName(&chargers.NearPOI{POI: p}); got != want {
			t.Errorf("%q, want %q", got, want)
		}
	}
	if cardStopName(nil) != "" {
		t.Error("no listed charger has no name")
	}
}

// decodePolyline6 decodes Valhalla's precision-6 encoded polyline.
func decodePolyline6(s string) [][2]float64 {
	var out [][2]float64
	var lat, lon int
	for i := 0; i < len(s); {
		var v [2]int
		for k := 0; k < 2; k++ {
			shift, res := 0, 0
			for i < len(s) {
				b := int(s[i]) - 63
				i++
				res |= (b & 0x1f) << shift
				shift += 5
				if b < 0x20 {
					break
				}
			}
			if res&1 != 0 {
				v[k] = ^(res >> 1)
			} else {
				v[k] = res >> 1
			}
		}
		lat += v[0]
		lon += v[1]
		out = append(out, [2]float64{float64(lat) / 1e6, float64(lon) / 1e6})
	}
	return out
}

// An own trip that leaves out a short drive from the charger to a house: the house isn't part of the charging stop, so the line stays away from it
// and the charger beside it isn't named.
func TestTripCardOwnTripWithAGap(t *testing.T) {
	const house = 31.5036
	f := func(v float64) *float64 { return &v }
	card := func(pick ...string) (near float64, stops []tripCardStop) {
		a := cardFixture()
		load, routes := a.ledger.load, a.routes
		a.ledger.load = func(ctx context.Context, u uuid.UUID, v string, from, to time.Time) ([]ledger.Charge, []ledger.Drive, error) {
			cs, ds, err := load(ctx, u, v, from, to)
			hop, on := ds[1], ds[1]
			hop.ID, hop.EndedAt, hop.EndLat = "hop", hop.StartedAt.Add(5*time.Minute), f(house)
			on.StartedAt, on.EndedAt, on.StartLat = on.StartedAt.Add(90*time.Minute), on.EndedAt.Add(90*time.Minute), f(house)
			return cs[:1], []ledger.Drive{ds[0], hop, on, ds[2]}, err
		}
		a.routes = func(ctx context.Context, u uuid.UUID, ids []string) (map[string]string, error) {
			out, err := routes(ctx, u, ids)
			var line [][2]float64
			for i := range 301 {
				line = append(line, [2]float64{house + (33-house)*float64(i)/300, -97})
			}
			out["hop"], out["d2"] = drives.EncodeRoute([][2]float64{{31.5, -97}, {house, -97}}), drives.EncodeRoute(line)
			return out, err
		}
		id := uuid.New()
		cs, ds, _ := a.ledger.load(context.Background(), id, "", time.Time{}, time.Time{})
		own := ledger.OwnTrip{ID: id.String(), VehicleID: "veh-1", Items: []ledger.OwnItem{{Kind: ledger.KindCharge, ID: cs[0].ID, StartedAt: cs[0].StartedAt, EndedAt: cs[0].EndedAt}}}
		for _, d := range ds {
			if slices.Contains(pick, d.ID) {
				own.Items = append(own.Items, ledger.OwnItem{Kind: ledger.KindDrive, ID: d.ID, StartedAt: d.StartedAt, EndedAt: d.EndedAt})
			}
		}
		a.own = func(context.Context, uuid.UUID, uuid.UUID) (ledger.OwnTrip, error) { return own, nil }
		r := chi.NewRouter()
		r.Get("/api/ledger/trips/{id}/card", func(w http.ResponseWriter, r *http.Request) { a.card(uuid.New(), w, r) })
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest("GET", "/api/ledger/trips/own_"+id.String()+"/card", nil))
		var out tripCard
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || len(out.Segments) == 0 {
			t.Fatalf("%v: %d %s", pick, rec.Code, rec.Body)
		}
		near = 1e9
		for _, s := range out.Segments {
			for _, p := range decodePolyline6(s) {
				near = min(near, tripshare.DistM(p[0], p[1], house, -97))
			}
		}
		return near, out.Stops
	}
	for _, pick := range [][]string{{"d1", "hop", "d2", "d3"}, {"d1", "d2", "d3"}} {
		near, stops := card(pick...)
		if near < tripshare.MinCutM {
			t.Errorf("%v: the line comes within %.0f m of the house", pick, near)
		}
		for _, s := range stops {
			if strings.Contains(s.Name, "Midway") {
				t.Errorf("%v: the charger beside the house is named: %+v", pick, stops)
			}
		}
	}
}

// A network typed while naming a charger is the person's own words: the card says the area instead, and no network at all when they can't be read.
func TestTripCard_TypedNetworkStaysPrivate(t *testing.T) {
	a := cardFixture()
	a.stop = func(float64, float64, string) string { return "" }
	stop := func() string {
		_, got := getCard(t, a, uuid.New(), context.Background())
		return got.Stops[0].Name
	}
	if got := stop(); got != "Example Charging" {
		t.Fatalf("a network nobody typed: %q", got)
	}
	for _, typed := range []func(context.Context, uuid.UUID) (map[string]bool, error){
		func(context.Context, uuid.UUID) (map[string]bool, error) {
			return map[string]bool{"example charging": true}, nil
		},
		func(context.Context, uuid.UUID) (map[string]bool, error) { return nil, errors.New("down") },
	} {
		a.typed = typed
		if got := stop(); strings.Contains(got, "Example") {
			t.Errorf("stop = %q", got)
		}
	}
}
