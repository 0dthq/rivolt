package api

import (
	"context"
	"log/slog"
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
	// The file sits on a disk that is sometimes slow; the question does not wait long for its names.
	hostGuessTimeout = 2 * time.Second
)

// hostWeights: how likely a business of the type is to host a fast charger. A type not named here is never offered: the places file is
// for the business a charger stands at, never a charger list of its own.
var hostWeights = map[string]float64{
	"auto_dealer": 0.9, "vehicle_dealer": 0.7, "gas_station": 0.8, "fueling_station": 0.8, "rest_stop": 0.8,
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

// A first guess is stated ("Probably at X") only when it is this near and of a type that usually has the charger. Measured on the public
// fast chargers of half the states and checked on the other half: right 8 times in 10, for about one station in four.
const hostLikelyM = 40.0

var hostLikelyTypes = map[string]bool{
	"auto_dealer": true, "vehicle_dealer": true, "gas_station": true, "convenience_store": true, "food_and_beverage_store": true,
	"department_store": true, "shopping_mall": true, "hotel": true, "parking": true, "government_office": true, "library": true,
	"bank_or_credit_union": true,
}

// hostGuesses names up to three likely hosts, best first, and says whether the first is near and plain enough to be called probable.
func hostGuesses(near []chargers.NearPOI) (names []string, likely bool) {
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
	names = []string{}
	for _, p := range near {
		name := cleanText(p.Name, ownChargerNameMax)
		if name != "" && !slices.ContainsFunc(names, func(s string) bool { return strings.EqualFold(s, name) }) {
			if len(names) == 0 {
				likely = p.DistM <= hostLikelyM && hostLikelyTypes[p.FacilityType]
			}
			names = append(names, name)
		}
		if len(names) == hostGuessMax {
			break
		}
	}
	return names, likely
}

// hostPlaces reads the businesses near a point; ok=false when the places file did not answer.
type hostPlaces func(ctx context.Context, lat, lon float64) ([]chargers.NearPOI, bool)

// hostPlacesAround reads the places near a point from the file in pieces.
func hostPlacesAround(a *chargers.Ranged) hostPlaces {
	return func(ctx context.Context, lat, lon float64) ([]chargers.NearPOI, bool) {
		if a == nil {
			return nil, false
		}
		near, err := a.Within(ctx, lat, lon, hostGuessM)
		if err != nil {
			slog.WarnContext(ctx, "host places", "err", err.Error())
			return nil, false
		}
		return near, true
	}
}
