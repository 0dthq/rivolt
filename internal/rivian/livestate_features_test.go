package rivian

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"
)

const featuresBody = `{"data":{"currentUser":{"vehicles":[
  {"id":"veh-a","vehicle":{"vehicleState":{"supportedFeatures":[{"name":"VEHICLE_CONNECTIVITY_PARALLAX","status":"AVAILABLE"}]}}},
  {"id":"veh-b","vehicle":{"vehicleState":{"supportedFeatures":[{"name":"VEHICLE_CONNECTIVITY_PARALLAX","status":"UNAVAILABLE"}]}}}]}}}`

// pod builds a monitor ("a pod") against a fake gateway that answers SupportedFeatures once gate (if any) is closed, and counts the calls.
func featuresPod(t *testing.T, hits *atomic.Int32, gate <-chan struct{}, store LiveStateStore, fast bool) *StateMonitor {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		if gate != nil {
			<-gate
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, featuresBody)
	}))
	t.Cleanup(srv.Close)
	c := NewLive()
	c.userSessionToken = "u"
	c.endpoint = srv.URL + "/gateway"
	m := NewStateMonitor(c, slog.Default())
	m.fastTakeover = fast
	m.SetLiveStateStore(store)
	return m
}

// The first pod probes Rivian and leaves the map for every vehicle of the account; the next owner uses it at once, and Rivian is asked again in
// the background. With the flag off the call is on the path, as before.
func TestSupportedFeaturesAreSharedBetweenPods(t *testing.T) {
	store := newMemLiveStateStore()
	var hitsA, hitsB atomic.Int32
	a := featuresPod(t, &hitsA, nil, store, true)
	got, err := a.supportedFeaturesFor(context.Background(), "veh-a", false)
	if err != nil || got[FeatureConnectivityParallax] != FeatureStatusAvailable || hitsA.Load() != 1 {
		t.Fatalf("first pod: %v %v hits %d, want a probe", got, err, hitsA.Load())
	}
	if f, _, ok, _ := store.GetFeatures(context.Background(), "veh-b"); !ok || f[FeatureConnectivityParallax] != "UNAVAILABLE" {
		t.Errorf("the other vehicle of the account was not stored: %v %v", f, ok)
	}

	b := featuresPod(t, &hitsB, nil, store, true)
	got, err = b.supportedFeaturesFor(context.Background(), "veh-a", false)
	if err != nil || got[FeatureConnectivityParallax] != FeatureStatusAvailable {
		t.Fatalf("second pod: %v %v", got, err)
	}
	time.Sleep(300 * time.Millisecond)
	if hitsB.Load() != 0 {
		t.Errorf("a fresh cached map made %d Rivian calls, want none", hitsB.Load())
	}

	// An entry older than featuresRefreshAge is used at once and re-asked once in the background; the answer replaces it.
	store.mu.Lock()
	e := store.feats["veh-a"]
	e.at = time.Now().Add(-featuresRefreshAge - time.Hour)
	store.feats["veh-a"] = e
	store.mu.Unlock()
	var hitsOld atomic.Int32
	// The gateway answers nothing until the start has its map, so a start that waits for it never returns.
	gate := make(chan struct{})
	old := featuresPod(t, &hitsOld, gate, store, true)
	open := sync.OnceFunc(func() { close(gate) })
	t.Cleanup(open) // before the server closes: it waits for its handlers
	if got, err = old.supportedFeaturesFor(context.Background(), "veh-a", false); err != nil || got[FeatureConnectivityParallax] != FeatureStatusAvailable {
		t.Fatalf("old entry: %v %v", got, err)
	}
	open()
	// Only a refresh that runs behind the start is answered: one the start waited for would have timed out before the gate opened.
	for dl := time.Now().Add(time.Minute); time.Now().Before(dl); time.Sleep(5 * time.Millisecond) {
		if _, at, _, _ := store.GetFeatures(context.Background(), "veh-a"); time.Since(at) < featuresRefreshAge {
			break
		}
	}
	if _, at, _, _ := store.GetFeatures(context.Background(), "veh-a"); hitsOld.Load() != 1 || time.Since(at) >= featuresRefreshAge {
		t.Errorf("%d refreshes of an old entry, fresh %v; want 1 that stores its answer", hitsOld.Load(), time.Since(at) < featuresRefreshAge)
	}

	var hitsC atomic.Int32
	c := featuresPod(t, &hitsC, nil, store, false) // flag off: always the call
	if _, err := c.supportedFeaturesFor(context.Background(), "veh-a", false); err != nil || hitsC.Load() != 1 {
		t.Errorf("flag off: err %v hits %d, want the call", err, hitsC.Load())
	}
}

// A failed probe is an error for the caller, who stays on the vehicleState GPS, and nothing is stored.
func TestSupportedFeaturesProbeFailureStoresNothing(t *testing.T) {
	store := newMemLiveStateStore()
	var hits atomic.Int32
	m := featuresPod(t, &hits, nil, store, true)
	m.client.userSessionToken = "" // not authenticated: the call fails before the network
	if _, err := m.supportedFeaturesFor(context.Background(), "veh-a", false); err == nil {
		t.Fatal("want an error")
	}
	if _, _, ok, _ := store.GetFeatures(context.Background(), "veh-a"); ok {
		t.Error("a failed probe left a map behind")
	}
}

// Through Redis (and the gated wrapper the app uses): a map round-trips under the user's live-state keys, so the account purge removes it with
// the rest, and it carries an expiry.
func TestFeaturesRoundTripThroughRedisAndTheGate(t *testing.T) {
	mr := miniredis.RunT(t)
	rdb := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { _ = rdb.Close() })
	store := NewGatedLiveStateStore(NewRedisLiveStateStore(rdb, "uid-1", "rivolt"), nil)
	ctx := context.Background()
	if _, _, ok, err := store.GetFeatures(ctx, "veh-a"); ok || err != nil {
		t.Fatalf("empty: %v %v", ok, err)
	}
	want := map[string]string{FeatureConnectivityParallax: FeatureStatusAvailable}
	if err := store.PutFeatures(ctx, "veh-a", want, featuresTTL); err != nil {
		t.Fatal(err)
	}
	got, at, ok, err := store.GetFeatures(ctx, "veh-a")
	if err != nil || !ok || time.Since(at) > time.Minute || got[FeatureConnectivityParallax] != FeatureStatusAvailable {
		t.Fatalf("round trip: %v %v %v", got, ok, err)
	}
	if ttl := mr.TTL("rivolt:livestate:uid-1:veh-a:features"); ttl <= 0 {
		t.Errorf("no expiry on the features key (%v)", ttl)
	}
	if n, err := (&LiveStatePurger{Rdb: rdb, Prefix: "rivolt"}).PurgeNow(ctx, "uid-1"); err != nil || n != 1 {
		t.Errorf("the account purge removed %d keys (%v), want the features key", n, err)
	}
}

// A background refresh that fails keeps the stored map for the next start.
func TestFailedFeaturesRefreshKeepsTheStoredMap(t *testing.T) {
	store := newMemLiveStateStore()
	_ = store.PutFeatures(context.Background(), "veh-a", map[string]string{FeatureConnectivityParallax: FeatureStatusAvailable}, featuresTTL)
	store.mu.Lock()
	e := store.feats["veh-a"]
	e.at = time.Now().Add(-featuresRefreshAge - time.Hour)
	store.feats["veh-a"] = e
	store.mu.Unlock()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { http.Error(w, "boom", http.StatusBadGateway) }))
	t.Cleanup(srv.Close)
	c := NewLive()
	c.userSessionToken = "u"
	c.endpoint = srv.URL + "/gateway"
	m := NewStateMonitor(c, slog.Default())
	m.fastTakeover = true
	m.SetLiveStateStore(store)
	got, err := m.supportedFeaturesFor(context.Background(), "veh-a", false)
	if err != nil || got[FeatureConnectivityParallax] != FeatureStatusAvailable {
		t.Fatalf("%v %v", got, err)
	}
	time.Sleep(500 * time.Millisecond) // the background refresh has failed by now
	f, at, ok, _ := store.GetFeatures(context.Background(), "veh-a")
	if !ok || f[FeatureConnectivityParallax] != FeatureStatusAvailable || time.Since(at) < featuresRefreshAge {
		t.Errorf("the stored map changed after a failed refresh: %v %v %v", f, at, ok)
	}
}
