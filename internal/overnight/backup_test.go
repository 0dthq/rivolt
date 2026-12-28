package overnight

import (
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"sort"
	"testing"

	"github.com/paulmach/orb"
	"github.com/paulmach/orb/encoding/mvt"
	"github.com/paulmach/orb/geojson"
	"github.com/paulmach/orb/maptile"
	pm "github.com/protomaps/go-pmtiles/pmtiles"

	"github.com/apohor/rivolt/internal/chargers"
)

// builtArchive is a real charger archive with one fast charger per point ("hotel" has Level 2 too): the search's own limits count here, which a fake hides.
func builtArchive(t *testing.T, pts map[string][2]float64, socket string) *chargers.Archive {
	t.Helper()
	var entries []pm.EntryV3
	var data []byte
	for name, p := range pts {
		tile := maptile.At(orb.Point{p[1], p[0]}, 14)
		f := geojson.NewFeature(orb.Point{p[1], p[0]})
		f.Properties = geojson.Properties{"name": name, "@id": name, "dcfc_count": 4, socket: "yes"}
		if name == "hotel" {
			f.Properties["l2_count"] = 2
		}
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
		entries = append(entries, pm.EntryV3{TileID: pm.ZxyToID(14, tile.X, tile.Y), Offset: uint64(len(data)), Length: uint32(gz.Len()), RunLength: 1})
		data = append(data, gz.Bytes()...)
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].TileID < entries[j].TileID })
	root := pm.SerializeEntries(entries, pm.Gzip)
	h := pm.HeaderV3{SpecVersion: 3, RootOffset: pm.HeaderV3LenBytes, RootLength: uint64(len(root)),
		TileDataOffset: uint64(pm.HeaderV3LenBytes + len(root)), TileDataLength: uint64(len(data)),
		InternalCompression: pm.Gzip, TileCompression: pm.Gzip, TileType: pm.Mvt, MinZoom: 14, MaxZoom: 14}
	file := append(append(pm.SerializeHeader(h), root...), data...)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(file) }))
	t.Cleanup(srv.Close)
	a := chargers.New(srv.URL)
	if err := a.Reload(context.Background()); err != nil {
		t.Fatal(err)
	}
	return a
}

// Everything inside the distance the page names is found, whichever way it lies, and nothing beyond it.
func TestBackupCharger_CoversTheDistanceItNames(t *testing.T) {
	const lat, lon = 41.0, -100.0
	for _, km := range []float64{1, 20, 45, BackupKm - 0.5, BackupKm + 1} {
		for bearing := 0.0; bearing < 360; bearing += 45 {
			r := bearing * math.Pi / 180
			at := [2]float64{lat + km*math.Cos(r)/111.195, lon + km*math.Sin(r)/(111.195*math.Cos(lat*math.Pi/180))}
			fc, err := backupCharger(context.Background(), builtArchive(t, map[string][2]float64{"s": at}, "socket:type1_combo"), lat, lon, false)
			if err != nil || (fc != nil) != (km < BackupKm) {
				t.Errorf("a charger %.1f km away at %.0f degrees: %+v, %v", km, bearing, fc, err)
			}
		}
	}
}

func TestBackupCharger_Connectors(t *testing.T) {
	for _, c := range []struct {
		socket      string
		want, tesla bool
	}{
		{"socket:type1_combo", true, false},
		{"socket:chademo", false, false},
		{"socket:tesla_supercharger", true, true},
	} {
		fc, err := backupCharger(context.Background(), builtArchive(t, map[string][2]float64{"s": {41.1, -100}}, c.socket), 41, -100, false)
		if err != nil || (fc != nil) != c.want || (fc != nil && fc.TeslaOnly != c.tesla) {
			t.Errorf("%s: %+v, %v", c.socket, fc, err)
		}
	}
	if _, err := backupCharger(context.Background(), &fakeArchive{err: errors.New("x")}, 41, -100, false); err == nil {
		t.Error("a listing that couldn't be read is not \"none\"")
	}
}

func TestBackupCharger_NearestOfSeveral(t *testing.T) {
	a := builtArchive(t, map[string][2]float64{"far": {41.3, -100}, "near": {41, -100.1}, "middle": {40.8, -100}}, "socket:type1_combo")
	fc, err := backupCharger(context.Background(), a, 41, -100, false)
	if err != nil || fc == nil || fc.Name != "near" {
		t.Errorf("nearest of three = %+v, %v", fc, err)
	}
}
