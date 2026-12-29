package chargers

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/paulmach/orb/maptile"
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
