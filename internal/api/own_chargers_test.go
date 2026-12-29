package api

import (
	"testing"
	"time"

	"github.com/apohor/rivolt/internal/chargers"
	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/ledger"
)

// Made-up places throughout.
const olat, olon = 30.0, -100.0

func fastCharge(at time.Time, lat float64) chargeResponse {
	return chargeResponse{Charge: charges.Charge{ID: "c", Lat: lat, Lon: olon, MaxPowerKW: 90, StartedAt: at}}
}

func TestNameCharge(t *testing.T) {
	named := time.Date(2026, 5, 1, 12, 0, 0, 0, time.UTC)
	own := []charges.OwnCharger{{ID: "o1", Name: "Springfield Motors", Lat: olat, Lon: olon, CreatedAt: named}}
	later, earlier := named.Add(time.Hour), named.Add(-time.Hour)

	// The linked charge shows the name whatever else is true of it.
	r := fastCharge(earlier, olat)
	nameCharge(&r, own, charges.ChargerLink{OwnID: "o1"})
	if r.ChargerName != "Springfield Motors" || r.ChargerID != "o1" || r.ChargerAsk {
		t.Errorf("linked = %+v", r)
	}
	// The store links a later charge at the spot itself (Auto); it shows, except where the ledger calls the charge home.
	r = fastCharge(later, olat)
	nameCharge(&r, own, charges.ChargerLink{OwnID: "o1", Auto: true})
	if r.ChargerName != "Springfield Motors" || r.ChargerAsk {
		t.Errorf("later = %+v", r)
	}
	r = fastCharge(later, olat)
	r.Classification = &ledger.Classification{Place: "home"}
	nameCharge(&r, own, charges.ChargerLink{OwnID: "o1", Auto: true})
	if r.ChargerName != "" || r.ChargerAsk {
		t.Errorf("auto at home = %+v", r)
	}
	// No link: ask.
	r = fastCharge(earlier, olat)
	nameCharge(&r, own, charges.ChargerLink{})
	if r.ChargerName != "" || !r.ChargerAsk {
		t.Errorf("unlinked = %+v", r)
	}
	// Never asked: skipped, at home (either way the place is known), slow, billed with a name, or no position.
	home := fastCharge(later, olat+0.01)
	home.Charge.Place = "home"
	homeClass := fastCharge(later, olat+0.01)
	homeClass.Classification = &ledger.Classification{Place: "home"}
	slow := fastCharge(later, olat+0.01)
	slow.MaxPowerKW = 11
	billed := fastCharge(later, olat+0.01)
	billed.BilledCharger = "Mall lot"
	nowhere := fastCharge(later, 0)
	nowhere.Lon = 0
	skipped := fastCharge(later, olat)
	for i, c := range []chargeResponse{home, homeClass, slow, billed, nowhere, skipped} {
		link := charges.ChargerLink{Skip: i == 5}
		nameCharge(&c, own, link)
		if c.ChargerAsk || c.ChargerName != "" || c.ChargerSkipped != link.Skip {
			t.Errorf("case %d = %+v", i, c)
		}
	}
}

func TestChargerChoices(t *testing.T) {
	own := []charges.OwnCharger{
		{ID: "o1", Name: "Springfield Motors", Lat: olat, Lon: olon},
		{ID: "far", Name: "Other town", Lat: olat + 1, Lon: olon},
	}
	listed := []chargers.NearPOI{
		{POI: chargers.POI{Name: "springfield motors"}},
		{POI: chargers.POI{Name: "Mall lot\u202e", EVNetwork: "RIVIAN_ADVENTURE", MaxPowerKW: 200}},
		{POI: chargers.POI{Name: ""}},
	}
	got := chargerChoices(olat, olon, own, listed)
	if len(got) != 2 || got[0].OwnID != "o1" || got[1].Name != "Mall lot" || got[1].Network != "Rivian Adventure Network" {
		t.Errorf("choices = %+v", got)
	}
}
