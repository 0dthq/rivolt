package elevation

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// zoomServer serves tiles for the zooms in heights (meters by zoom), 404 for any other zoom, and counts requests by zoom.
type zoomServer struct {
	mu   sync.Mutex
	hits map[string]int
	fail map[string]int // status to answer instead, by zoom
}

func newZoomServer(t *testing.T, heights map[string]int) (*zoomServer, string) {
	t.Helper()
	z := &zoomServer{hits: map[string]int{}, fail: map[string]int{}}
	pngs := map[string][]byte{}
	for zoom, m := range heights {
		pngs[zoom] = makeTerrariumPNG(t, m)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		zoom := strings.Split(strings.TrimPrefix(r.URL.Path, "/"), "/")[0]
		z.mu.Lock()
		z.hits[zoom]++
		status := z.fail[zoom]
		z.mu.Unlock()
		if status != 0 {
			w.WriteHeader(status)
			return
		}
		body, ok := pngs[zoom]
		if !ok {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write(body)
	}))
	t.Cleanup(srv.Close)
	return z, srv.URL + "/{z}/{x}/{y}.png"
}

func (z *zoomServer) count(zoom string) int {
	z.mu.Lock()
	defer z.mu.Unlock()
	return z.hits[zoom]
}

const testLat, testLon = 39.7, -105.0

func TestFallbackZoomWhereTheSourceHasNoDetailedTile(t *testing.T) {
	srv, url := newZoomServer(t, map[string]int{"10": 1600})
	r := New(Config{TileURL: url, FallbackZoom: 10})
	var got float64
	waitFor(t, func() bool {
		v, ok := r.Lookup(testLat, testLon)
		got = v
		return ok
	}, "the zoom 10 altitude")
	if got != 1600 {
		t.Fatalf("altitude = %v, want 1600", got)
	}
	for i := 0; i < 50; i++ {
		if _, ok := r.Lookup(testLat, testLon); !ok {
			t.Fatal("a warm fallback tile did not answer")
		}
	}
	if n := srv.count("12"); n != 1 {
		t.Errorf("asked for the missing zoom 12 tile %d times, want once", n)
	}
	if n := srv.count("10"); n != 1 {
		t.Errorf("asked for the zoom 10 tile %d times, want once", n)
	}
}

func TestDetailedTileWinsWhereItExists(t *testing.T) {
	srv, url := newZoomServer(t, map[string]int{"12": 1605, "10": 1600})
	r := New(Config{TileURL: url, FallbackZoom: 10})
	var got float64
	waitFor(t, func() bool {
		v, ok := r.Lookup(testLat, testLon)
		got = v
		return ok
	}, "the zoom 12 altitude")
	if got != 1605 || srv.count("10") != 0 {
		t.Fatalf("altitude = %v with %d zoom 10 requests, want 1605 and none", got, srv.count("10"))
	}
}

func TestMissingTileIsAskedForAgainLater(t *testing.T) {
	srv, url := newZoomServer(t, map[string]int{"10": 1600})
	r := New(Config{TileURL: url, FallbackZoom: 10})
	var mu sync.Mutex
	now := time.Now()
	r.now = func() time.Time { mu.Lock(); defer mu.Unlock(); return now }
	if _, ok := r.LookupBlocking(context.Background(), testLat, testLon); !ok {
		t.Fatal("no altitude from the fallback")
	}
	mu.Lock()
	now = now.Add(missingTTL + time.Minute)
	mu.Unlock()
	r.Lookup(testLat, testLon)
	waitFor(t, func() bool { return srv.count("12") == 2 }, "a second request for the zoom 12 tile")
}

// A server that fails to answer is not a source without the tile: nothing is remembered and nothing coarser is read.
func TestFailedFetchIsNotAMissingTile(t *testing.T) {
	srv, url := newZoomServer(t, map[string]int{"12": 1605, "10": 1600})
	srv.fail["12"] = http.StatusBadGateway
	r := New(Config{TileURL: url, FallbackZoom: 10})
	if _, ok := r.LookupBlocking(context.Background(), testLat, testLon); ok {
		t.Fatal("an altitude while zoom 12 was failing")
	}
	waitFor(t, func() bool { return !r.fetching(testLat, testLon) }, "the retry to finish")
	srv.mu.Lock()
	delete(srv.fail, "12")
	srv.mu.Unlock()
	if v, ok := r.LookupBlocking(context.Background(), testLat, testLon); !ok || v != 1605 {
		t.Fatalf("altitude = %v %v after zoom 12 came back, want 1605", v, ok)
	}
	if n := srv.count("10"); n != 0 {
		t.Errorf("%d zoom 10 requests, want none", n)
	}
}

func TestWithoutAFallbackAMissingTileIsAskedForOnce(t *testing.T) {
	srv, url := newZoomServer(t, nil)
	r := New(Config{TileURL: url})
	for i := 0; i < 3; i++ {
		if _, ok := r.LookupBlocking(context.Background(), testLat, testLon); ok {
			t.Fatal("an altitude from a source with no tiles")
		}
	}
	if n := srv.count("12"); n != 1 {
		t.Errorf("asked %d times, want once", n)
	}
}
