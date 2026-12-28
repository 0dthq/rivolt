package api

import (
	"context"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/apohor/rivolt/internal/ledger"
)

// Every row that isn't at home says where it was: a fast charge by its charger, the rest by area, looked up once per area.
func TestOwnTripPickNames(t *testing.T) {
	at := func(lat float64) *ledger.LatLon { return &ledger.LatLon{Lat: lat, Lon: -97} }
	list := []pickable{
		{OwnActivity: ledger.OwnActivity{ID: "d1", Kind: ledger.KindDrive, At: at(31)}},
		{OwnActivity: ledger.OwnActivity{ID: "fast", Kind: ledger.KindCharge, Place: "fast", Network: "Example Charging", At: at(31)}},
		{OwnActivity: ledger.OwnActivity{ID: "unlisted", Kind: ledger.KindCharge, Place: "fast", Network: "Example Charging", At: at(33)}},
		{OwnActivity: ledger.OwnActivity{ID: "hotel", Kind: ledger.KindCharge, Place: "away", At: at(31.0001)}},
		{OwnActivity: ledger.OwnActivity{ID: "back", Kind: ledger.KindDrive, Place: "home", At: at(30)}},
		{OwnActivity: ledger.OwnActivity{ID: "blind", Kind: ledger.KindCharge, Place: "fast", Network: "RIVIAN_ADVENTURE"}},
	}
	var asked atomic.Int32
	a := ownTripsAPI{
		charger: func(lat, _ float64, net string) string {
			if lat == 31 {
				return net + " Midway"
			}
			return ""
		},
		area: func(_ context.Context, lat, _ float64) string {
			asked.Add(1)
			if lat < 30.5 {
				t.Error("home was looked up")
			}
			if lat < 32 {
				return "Pine Hollow area"
			}
			return ""
		},
	}
	a.names(t.Context(), list)
	var got []string
	for _, x := range list {
		got = append(got, x.ID+"="+x.Name)
	}
	want := []string{"d1=Pine Hollow area", "fast=Example Charging Midway", "unlisted=Example Charging", "hotel=Pine Hollow area", "back=", "blind=Rivian Adventure Network"}
	if !slices.Equal(got, want) || asked.Load() != 2 {
		t.Errorf("asked %d times, got %s", asked.Load(), strings.Join(got, ", "))
	}
}
