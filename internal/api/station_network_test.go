package api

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

// stationArchive serves a chargers archive with one DC fast station, and returns a route that passes it mid-way.
func stationArchive(t *testing.T, props map[string]any) (*chargers.Archive, [][2]float64) {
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
	a := chargers.New(srv.URL)
	if err := a.Reload(context.Background()); err != nil {
		t.Fatal(err)
	}
	var route [][2]float64
	for i := -100; i <= 100; i++ {
		route = append(route, [2]float64{at.Lat() + float64(i)*0.005, at.Lon()})
	}
	return a, route
}

// The maps' popups show the station's network field as it comes: never the archive's code.
func TestStationListsNameTheNetworkInWords(t *testing.T) {
	a, route := stationArchive(t, map[string]any{"name": "Some Plaza", "network": "FORD_CHARGE", "dcfc_count": 4})
	for name, rec := range map[string]*httptest.ResponseRecorder{
		"chargers-along":  postAlong(handleChargersAlong(a), map[string]any{"path": route, "filter": "dcfc"}),
		"corridor-layers": postLayers(handleCorridorLayers(a), map[string]any{"path": route, "kinds": []string{"dcfc"}}),
	} {
		if body := rec.Body.String(); !strings.Contains(body, `"evNetwork":"Ford Charge"`) || strings.Contains(body, "FORD_CHARGE") {
			t.Errorf("%s: %d %s", name, rec.Code, body)
		}
	}
}
