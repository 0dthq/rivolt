package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"github.com/apohor/rivolt/internal/chargers"
	"github.com/apohor/rivolt/internal/charges"
)

func TestHostGuesses(t *testing.T) {
	at := func(name, kind string, conf, m float64) chargers.NearPOI {
		return chargers.NearPOI{POI: chargers.POI{Name: name, FacilityType: kind, Confidence: conf}, DistM: m}
	}
	got, likely := hostGuesses([]chargers.NearPOI{
		at("Springfield Body Shop", "automotive_service", 0.99, 10), // never offered
		at("Springfield Bank", "bank_or_credit_union", 0.9, 20),
		at("Springfield Motors", "auto_dealer", 0.97, 81),
		at("springfield motors", "auto_dealer", 0.6, 90),
		at("Springfield Fuel", "gas_station", 0.9, 120),
		at("Springfield Diner", "restaurant", 0.9, 40),
	})
	if want := []string{"Springfield Motors", "Springfield Fuel", "Springfield Diner"}; !slices.Equal(got, want) {
		t.Errorf("guesses = %v, want %v", got, want)
	}
	// The dealer is 80 m off: offered, not claimed.
	if likely {
		t.Error("80 m is not probably")
	}
	if _, likely := hostGuesses([]chargers.NearPOI{at("Springfield Motors", "auto_dealer", 0.97, 30)}); !likely {
		t.Error("a dealer at 30 m is probable")
	}
	if _, likely := hostGuesses([]chargers.NearPOI{at("Springfield Diner", "restaurant", 0.97, 10)}); likely {
		t.Error("a restaurant is never claimed")
	}
	if got, _ := hostGuesses(nil); len(got) != 0 {
		t.Errorf("nothing near: %v", got)
	}
}

type hostStore struct {
	ownChargerStore
	stored *charges.HostGuess
	saves  int
}

func (h *hostStore) StoredHostGuess(context.Context, string) (charges.HostGuess, bool, error) {
	if h.stored == nil {
		return charges.HostGuess{}, false, nil
	}
	return *h.stored, true, nil
}

func (h *hostStore) SaveHostGuess(_ context.Context, _ string, g charges.HostGuess) error {
	h.stored, h.saves = &g, h.saves+1
	return nil
}

// A file server that never answers costs the short time limit once, keeps nothing, and others do not wait behind it.
func TestHostGuessWithAHangingFileServer(t *testing.T) {
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer srv.Close()
	defer close(release)
	places := hostPlacesAround(chargers.NewRanged(srv.URL))
	store := &hostStore{}

	done := make(chan charges.HostGuess)
	start := time.Now()
	go func() { done <- hostGuessFor(context.Background(), store, places, "c", 33, -100) }()
	time.Sleep(200 * time.Millisecond)
	second := time.Now()
	if g := hostGuessFor(context.Background(), store, places, "d", 33, -100); len(g.Names) != 0 || time.Since(second) > time.Second {
		t.Errorf("second = %v after %v", g, time.Since(second))
	}
	if g := <-done; len(g.Names) != 0 || time.Since(start) > hostGuessTimeout+time.Second {
		t.Errorf("first = %v after %v", g, time.Since(start))
	}
	if store.saves != 0 {
		t.Error("a failed lookup was kept")
	}
}

// One lookup per charge: the answer, also an empty one, is read back and the file is not read again.
func TestHostGuessIsLookedUpOnce(t *testing.T) {
	reads := 0
	places := func(context.Context, float64, float64) ([]chargers.NearPOI, bool) { reads++; return nil, true }
	store := &hostStore{}
	for range 3 {
		if g := hostGuessFor(context.Background(), store, places, "c", 33, -100); len(g.Names) != 0 {
			t.Errorf("guess = %v", g)
		}
	}
	if reads != 1 || store.saves != 1 {
		t.Errorf("reads %d, saves %d", reads, store.saves)
	}
}
