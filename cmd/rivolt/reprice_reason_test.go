package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"database/sql"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/paulmach/orb/encoding/mvt"
	"github.com/paulmach/orb/geojson"
	"github.com/paulmach/orb/maptile"
	pm "github.com/protomaps/go-pmtiles/pmtiles"

	"github.com/apohor/rivolt/internal/chargers"
	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/dcfcrates"
	"github.com/apohor/rivolt/internal/rivian"
	"github.com/apohor/rivolt/internal/settings"
)

// serveOneStation serves a chargers archive with a single DC fast station, at
// any path, and returns the server's URL with the station's position.
func serveOneStation(t *testing.T, props map[string]any) (url string, lat, lon float64) {
	t.Helper()
	tile := maptile.New(3500, 6000, 14)
	at := tile.Bound().Center()
	f := geojson.NewFeature(at)
	f.Properties = geojson.Properties(props)
	layer := &mvt.Layer{Name: "chargers", Version: 2, Extent: 4096, Features: []*geojson.Feature{f}}
	layer.ProjectToTile(tile)
	raw, err := mvt.Marshal(mvt.Layers{layer})
	if err != nil {
		t.Fatal(err)
	}
	return serveTile(t, tile, raw), at.Lat(), at.Lon()
}

// oneDamagedTile is an archive whose only tile can't be decoded, with a
// position inside it.
func oneDamagedTile(t *testing.T) (a *chargers.Archive, lat, lon float64) {
	t.Helper()
	tile := maptile.New(3500, 6000, 14)
	at := tile.Bound().Center()
	return openArchive(t, serveTile(t, tile, []byte{0xff, 0xff, 0xff})), at.Lat(), at.Lon()
}

func serveTile(t *testing.T, tile maptile.Tile, raw []byte) (url string) {
	t.Helper()
	var gz bytes.Buffer
	zw := gzip.NewWriter(&gz)
	_, _ = zw.Write(raw)
	_ = zw.Close()
	root := pm.SerializeEntries([]pm.EntryV3{{TileID: pm.ZxyToID(14, tile.X, tile.Y), Length: uint32(gz.Len()), RunLength: 1}}, pm.Gzip)
	h := pm.HeaderV3{
		SpecVersion: 3, RootOffset: pm.HeaderV3LenBytes, RootLength: uint64(len(root)),
		TileDataOffset: uint64(pm.HeaderV3LenBytes + len(root)), TileDataLength: uint64(gz.Len()),
		InternalCompression: pm.Gzip, TileCompression: pm.Gzip, TileType: pm.Mvt, MinZoom: 14, MaxZoom: 14,
	}
	file := append(append(pm.SerializeHeader(h), root...), gz.Bytes()...)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(file) }))
	t.Cleanup(srv.Close)
	return srv.URL
}

func oneStationArchive(t *testing.T, props map[string]any) (a *chargers.Archive, lat, lon float64) {
	t.Helper()
	url, lat, lon := serveOneStation(t, props)
	return openArchive(t, url), lat, lon
}

func openArchive(t *testing.T, url string) *chargers.Archive {
	t.Helper()
	a := chargers.New(url)
	if err := a.Reload(context.Background()); err != nil {
		t.Fatal(err)
	}
	return a
}

// A charge at a station whose network the user has no saved rate for is not
// "no station within range": the reason names the network. Only a charge with
// no station near it gets the no-station reason, with and without --detect.
func TestRepriceSkipReason(t *testing.T) {
	const none = "no DCFC station within range"
	always := func() bool { return true }
	for _, tc := range []struct {
		name, network, want string
		away                float64 // degrees north of the station
		station             string
	}{
		{"at the station", "eVgo Network", "no saved rate for EVgo", 0, "Mall"},
		{"at an operator we don't know", "HYPERFUEL", "network not recognised, and no saved rate matches it", 0, "Mall"},
		{"at a station named like a network code", "", "network not recognised, and no saved rate matches it", 0, "Plaza [OAK_MOTEL]"},
		{"about 1 km away", "eVgo Network", none, 0.01, "Mall"},
	} {
		a, lat, lon := oneStationArchive(t, map[string]any{"@id": "nrel/1", "name": tc.station, "ev_network": tc.network, "dcfc_count": 4})
		_, _, n, ok := newDCFCPricer(a, nil, nil)(lat+tc.away, lon)
		if got := repriceNoRateReason(n, none); ok || got != tc.want {
			t.Errorf("%s: ok=%v reason %q, want %q", tc.name, ok, got, tc.want)
		}
		v, on := newDCFCDetector(a, nil, nil, always, nil)(lat+tc.away, lon, false, 150)
		if got := repriceNoRateReason(repriceVerdictNetwork(v), none); !on || v.Priced || got != tc.want {
			t.Errorf("%s --detect: on=%v priced=%v reason %q, want %q", tc.name, on, v.Priced, got, tc.want)
		}
	}
}

// Site memory hands back the network name of the user's earlier charge, which
// can be anything they typed: it never reaches the reason.
func TestRepriceSkipReasonHidesTypedNetwork(t *testing.T) {
	d := dcfcrates.Detect(dcfcrates.DetectInput{Site: &dcfcrates.SiteMemory{Network: "12 Example Street\nback door", DistM: 5}}, "open")
	v := rivian.DCFCVerdict{Network: d.Network, Slug: dcfcrates.ResolveRate(d.Query, nil).Slug}
	if d.Network == "" {
		t.Fatal("site memory gave no network: the test covers nothing")
	}
	if got := repriceNoRateReason(repriceVerdictNetwork(v), "none"); got != "network not recognised, and no saved rate matches it" {
		t.Errorf("reason %q", got)
	}
}

// A failed read of the user's rates or earlier charges is reported, so
// reprice stops instead of calling it a missing rate.
func TestDCFCLookupsReportFailedReads(t *testing.T) {
	a, lat, lon := oneStationArchive(t, map[string]any{"@id": "nrel/1", "name": "Mall", "ev_network": "eVgo Network", "dcfc_count": 4})
	pool, err := sql.Open("pgx", "postgres://closed.invalid/x")
	if err != nil {
		t.Fatal(err)
	}
	_ = pool.Close() // every query now fails
	uid := uuid.New()
	ss := settings.NewFactory(pool).For(uid)
	store := charges.NewFactory(pool, db.NewVehicleResolverFactory(pool)).For(uid)
	if ss == nil || store == nil {
		t.Fatal("no store to fail")
	}
	n := 0
	onErr := func(error) { n++ }
	newDCFCPricer(a, ss, onErr)(lat, lon)
	if n != 1 {
		t.Errorf("pricer reported %d failed reads, want 1", n)
	}
	n = 0
	newDCFCDetector(a, ss, store, func() bool { return true }, onErr)(lat, lon, false, 150)
	if n != 2 {
		t.Errorf("detector reported %d failed reads, want 2 (earlier charges, rates)", n)
	}
	n = 0
	newDCFCEstimator(a, ss, onErr)("evgo", lat, lon, time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC))
	if n != 2 {
		t.Errorf("estimator reported %d failed reads, want 2 (currency, rates)", n)
	}
	// The recorder passes no callback.
	newDCFCPricer(a, ss, nil)(lat, lon)
}

// An archive error names the map tile, about where the charge was: what
// reprice prints does not.
func TestDCFCLookupsHideTheTile(t *testing.T) {
	a, lat, lon := oneDamagedTile(t)
	if _, _, err := a.Nearest(lat, lon, dcfcMatchRadiusM, chargers.FilterDCFC); err == nil {
		t.Fatal("the damaged tile was read: the test covers nothing")
	}
	var got []error
	onErr := func(err error) { got = append(got, err) }
	newDCFCPricer(a, nil, onErr)(lat, lon)
	newDCFCDetector(a, nil, nil, func() bool { return true }, onErr)(lat, lon, false, 150)
	newDCFCEstimator(a, nil, onErr)("", lat, lon, time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC))
	if len(got) != 3 {
		t.Fatalf("%d errors reported, want 3", len(got))
	}
	for _, err := range got {
		if err.Error() != "the charger archive can't be read" {
			t.Errorf("reported %q", err)
		}
	}
}
