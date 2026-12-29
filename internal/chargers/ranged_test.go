package chargers

import (
	"bytes"
	"context"
	"encoding/binary"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/paulmach/orb/maptile"
	pm "github.com/protomaps/go-pmtiles/pmtiles"
)

func TestRangedWithin(t *testing.T) {
	const x, y = 3000, 6000
	at := maptile.New(x, y, 14).Bound().Center()
	var file atomic.Value
	var version, ranged atomic.Int32
	set := func(name string) {
		file.Store(archiveAt(t, []station{{x: x, y: y, props: map[string]any{"name": name, "facility_type": "gas_station", "confidence": 0.9}}}))
		version.Add(1)
	}
	set("Springfield Fuel")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Range") == "" {
			t.Error("asked for the whole file")
		}
		ranged.Add(1)
		w.Header().Set("ETag", fmt.Sprintf(`"%d"`, version.Load()))
		http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(file.Load().([]byte)))
	}))
	defer srv.Close()

	r := NewRanged(srv.URL)
	name := func() string {
		t.Helper()
		got, err := r.Within(context.Background(), at.Lat(), at.Lon(), 200)
		if err != nil {
			t.Fatal(err)
		}
		if len(got) != 1 || got[0].Confidence != 0.9 || got[0].FacilityType != "gas_station" {
			t.Fatalf("got %+v", got)
		}
		return got[0].Name
	}
	if n := name(); n != "Springfield Fuel" {
		t.Errorf("name %q", n)
	}
	before := ranged.Load()
	name()
	if d := ranged.Load() - before; d != 1 {
		t.Errorf("a second lookup made %d requests, want the tile only", d)
	}
	// A new build of the file is picked up.
	set("Springfield Motors")
	if n := name(); n != "Springfield Motors" {
		t.Errorf("after rebuild %q", n)
	}
	// Far away: nothing.
	if got, err := r.Within(context.Background(), at.Lat()+1, at.Lon(), 200); err != nil || len(got) != 0 {
		t.Errorf("far = %v %v", got, err)
	}
}

// A damaged or made-up file gives an error, never a panic or a runaway loop, and a missing one is not asked for on every question.
func TestRangedDamagedFiles(t *testing.T) {
	const x, y = 3000, 6000
	at := maptile.New(x, y, 14).Bound().Center()
	good := archiveAt(t, []station{{x: x, y: y, props: map[string]any{"name": "a", "facility_type": "gas_station"}}})
	with := func(change func(b []byte)) []byte {
		b := bytes.Clone(good)
		change(b)
		return b
	}
	root := binary.LittleEndian.Uint64(good[8:])
	for name, file := range map[string][]byte{
		"damaged directory":   with(func(b []byte) { b[root], b[root+1] = 0, 0 }),
		"unknown compression": with(func(b []byte) { b[97] = 99 }),
		"huge count": with(func(b []byte) {
			b[97] = byte(pm.NoCompression)
			copy(b[root:], []byte{0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x0f})
		}),
		"offset that wraps": with(func(b []byte) { binary.LittleEndian.PutUint64(b[8:], math.MaxUint64-4) }),
		"not a file":        []byte("<html>"),
	} {
		var asked atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			asked.Add(1)
			http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(file))
		}))
		r := NewRanged(srv.URL)
		for range 3 {
			if _, err := r.Within(context.Background(), at.Lat(), at.Lon(), 200); err == nil {
				t.Errorf("%s: no error", name)
			}
		}
		if n := asked.Load(); n != 1 {
			t.Errorf("%s: asked %d times", name, n)
		}
		for _, lat := range []float64{89.999, 90, -90, math.NaN()} {
			if got, err := r.Within(context.Background(), lat, 0, 200); err != nil || got != nil {
				t.Errorf("off the map at %v: %v %v", lat, got, err)
			}
		}
		srv.Close()
	}
}
