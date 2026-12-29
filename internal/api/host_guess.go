package api

import (
	"context"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/apohor/rivolt/internal/chargers"
)

// The guess at which business a charger nobody lists stands at. It is only ever a question ("Probably at X. Is that right?"): nothing is
// saved without the person's yes. It reads a places file this server downloads; no position leaves it.

const (
	hostGuessM    = 200.0
	hostGuessMax  = 3
	hostDistanceM = 100.0 // the score falls by 1/e over this distance
)

// hostWeights: how likely a business of the type is to host a fast charger. A type not named here is never offered.
var hostWeights = map[string]float64{
	"ev_charging_station": 1.0,
	"auto_dealer":         0.9, "vehicle_dealer": 0.7, "gas_station": 0.8, "fueling_station": 0.8, "rest_stop": 0.8,
	"convenience_store": 0.6, "warehouse_club_store": 0.7, "superstore": 0.7, "department_store": 0.55, "shopping_mall": 0.7,
	"food_and_beverage_store": 0.6, "discount_store": 0.35,
	"hotel": 0.5, "lodging": 0.3, "resort": 0.45, "casino": 0.5, "airport": 0.4,
	"restaurant": 0.3, "casual_eatery": 0.25, "fast_food_restaurant": 0.3, "coffee_shop": 0.2, "cafe": 0.2,
	"parking": 0.6, "parking_lot": 0.6, "parking_garage": 0.6,
	"bank_or_credit_union": 0.2, "government_office": 0.2, "community_and_government": 0.2, "courthouse": 0.2, "library": 0.25,
}

func hostScore(p chargers.NearPOI) float64 {
	c := p.Confidence
	if c <= 0 {
		c = 0.5
	}
	return hostWeights[p.FacilityType] * c * math.Exp(-p.DistM/hostDistanceM)
}

// hostGuesses names up to three likely hosts, best first.
func hostGuesses(near []chargers.NearPOI) []string {
	near = slices.DeleteFunc(slices.Clone(near), func(p chargers.NearPOI) bool { return hostScore(p) == 0 })
	slices.SortStableFunc(near, func(a, b chargers.NearPOI) int {
		switch x, y := hostScore(a), hostScore(b); {
		case x > y:
			return -1
		case x < y:
			return 1
		}
		return 0
	})
	out := []string{}
	for _, p := range near {
		name := cleanText(p.Name, ownChargerNameMax)
		if name != "" && !slices.ContainsFunc(out, func(s string) bool { return strings.EqualFold(s, name) }) {
			out = append(out, name)
		}
		if len(out) == hostGuessMax {
			break
		}
	}
	return out
}

// hostPlacesAround reads the places near a point, loading the file on first use. Anything missing means no suggestion.
func hostPlacesAround(ctx context.Context, a *chargers.Archive) listedChargers {
	return func(lat, lon float64) []chargers.NearPOI {
		if a == nil {
			return nil
		}
		if a.LoadedAt().IsZero() {
			ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
			defer cancel()
			if a.Reload(ctx) != nil {
				return nil
			}
		}
		near, err := a.Within(lat, lon, hostGuessM, "")
		if err != nil {
			return nil
		}
		return near
	}
}
