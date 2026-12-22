package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/paulmach/orb/encoding/mvt"
	"github.com/paulmach/orb/geojson"
	"github.com/paulmach/orb/maptile"
	pm "github.com/protomaps/go-pmtiles/pmtiles"

	"github.com/apohor/rivolt/internal/chargers"
)

// oneStationArchive serves a chargers archive with a single DC fast station
// and returns it with the station's position.
func oneStationArchive(t *testing.T, props map[string]any) (a *chargers.Archive, lat, lon float64) {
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
	a = chargers.New(srv.URL)
	if err := a.Reload(context.Background()); err != nil {
		t.Fatal(err)
	}
	return a, at.Lat(), at.Lon()
}

// A charge at a station whose network the user has no saved rate for is not
// "no station within range": the reason names the network. Only a charge with
// no station near it gets the no-station reason, with and without --detect.
func TestRepriceSkipReasonNamesTheMissingRate(t *testing.T) {
	a, lat, lon := oneStationArchive(t, map[string]any{
		"@id": "nrel/1", "name": "Mall", "ev_network": "eVgo Network", "dcfc_count": 4,
	})
	price := newDCFCPricer(a, nil)
	detect := newDCFCDetector(a, nil, nil, func() bool { return true })
	for _, tc := range []struct {
		name          string
		lat           float64
		plain, detect string
	}{
		{"at the station", lat, "no saved rate for EVgo", "no saved rate for EVgo"},
		{"about 1 km away", lat + 0.01, "no DCFC station within range", "no network detected"},
	} {
		_, _, n, ok := price(tc.lat, lon)
		if got := repriceNoRateReason(n, "no DCFC station within range"); ok || !strings.Contains(got, tc.plain) {
			t.Errorf("%s: ok=%v reason %q, want %q", tc.name, ok, got, tc.plain)
		}
		v, on := detect(tc.lat, lon, false, 150)
		if got := repriceNoRateReason(v.Network, "no network detected (left for the user)"); !on || v.Priced || !strings.Contains(got, tc.detect) {
			t.Errorf("%s --detect: on=%v priced=%v reason %q, want %q", tc.name, on, v.Priced, got, tc.detect)
		}
	}
}
