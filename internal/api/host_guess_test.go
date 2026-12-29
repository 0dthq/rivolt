package api

import (
	"slices"
	"testing"

	"github.com/apohor/rivolt/internal/chargers"
)

func TestHostGuesses(t *testing.T) {
	at := func(name, kind string, conf, m float64) chargers.NearPOI {
		return chargers.NearPOI{POI: chargers.POI{Name: name, FacilityType: kind, Confidence: conf}, DistM: m}
	}
	got, likely := hostGuesses([]chargers.NearPOI{
		at("Springfield Body Shop", "automotive_service", 0.99, 10), // never offered
		at("Springfield Bank", "bank_or_credit_union", 0.9, 20),
		at("Springfield Motors", "auto_dealer", 0.97, 80),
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
