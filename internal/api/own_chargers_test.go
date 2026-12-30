package api

import (
	"context"
	"testing"
	"time"

	"github.com/apohor/rivolt/internal/chargers"
	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/ledger"
)

// Made-up places throughout.
const olat, olon = 30.0, -100.0

func fastCharge(at time.Time, lat float64) chargeResponse {
	return chargeResponse{Charge: charges.Charge{ID: "c", Lat: lat, Lon: olon, MaxPowerKW: 90, StartedAt: at, EnergyAddedKWh: 30}}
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

type fakeOwnReader struct{}

func (fakeOwnReader) OwnChargers(context.Context) ([]charges.OwnCharger, error) { return nil, nil }
func (fakeOwnReader) ChargerLinks(context.Context, string) (map[string]charges.ChargerLink, error) {
	return nil, nil
}

func TestChargerQuestionOnlyWhenNothingIsKnown(t *testing.T) {
	at := time.Date(2026, 5, 1, 12, 0, 0, 0, time.UTC)
	dist := 40.0
	listed := func(float64, float64) []chargers.NearPOI {
		return []chargers.NearPOI{{POI: chargers.POI{Name: "Mall lot"}, DistM: dist}}
	}
	decor := ownChargerNames(fakeOwnReader{}, listed)
	one := func(id string, c chargeResponse) chargeResponse {
		rows := []chargeResponse{c}
		decor(context.Background(), id, rows)
		return rows[0]
	}
	priced := fastCharge(at, olat)
	priced.Charge.Cost, priced.Charge.CostSource = 12, "user"
	network := fastCharge(at, olat)
	network.Network = "EVgo"
	vendor := fastCharge(at, olat)
	vendor.BilledVendor = "EVgo"
	billed := fastCharge(at, olat)
	billed.BilledCharger = "Mall lot"
	for name, want := range map[string]struct {
		c     chargeResponse
		offer string
	}{"network": {network, "network"}, "vendor": {vendor, "network"}, "billed": {billed, "billed"}} {
		if got := one("c", want.c); got.ChargerAsk || got.ChargerOffer != want.offer || got.ChargerListed != "" {
			t.Errorf("%s = %+v", name, got)
		}
	}
	if got := one("c", priced); got.ChargerListed != "Mall lot" || got.ChargerAsk {
		t.Errorf("listed = %+v", got)
	}
	// A failed try (nothing went in) isn't asked about, but stays nameable by hand. A gain in percent alone counts as a charge.
	failed := fastCharge(at, olat)
	failed.EnergyAddedKWh, failed.StartSoCPct, failed.EndSoCPct = 0, 41, 41
	dist = 500
	if got := one("c", failed); got.ChargerAsk || got.ChargerOffer != "failed" {
		t.Errorf("failed try = %+v", got)
	}
	// The same rule as the charge page's "No energy added": a crumb is a failed try too.
	crumb := failed
	crumb.EnergyAddedKWh = 0.03
	if got := one("c", crumb); got.ChargerAsk || got.ChargerOffer != "failed" {
		t.Errorf("crumb of 0.03 kWh = %+v", got)
	}
	// Where the list knows the charger, a failed try shows its name.
	dist = 40
	if got := one("c", failed); got.ChargerListed != "Mall lot" || got.ChargerOffer != "" || got.ChargerAsk {
		t.Errorf("failed try at a listed charger = %+v", got)
	}
	dist = 500
	failed.EndSoCPct = 60
	if got := one("c", failed); !got.ChargerAsk {
		t.Errorf("energy unrecorded but the battery filled = %+v", got)
	}
	dist = 40
	// The list is read for one charge's page only, and only a charger at the spot counts.
	if got := one("", priced); got.ChargerListed != "" || !got.ChargerAsk {
		t.Errorf("in the list page = %+v", got)
	}
	dist = 120
	if got := one("c", priced); got.ChargerListed != "" || !got.ChargerAsk {
		t.Errorf("a charger 120 m off = %+v", got)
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
		{POI: chargers.POI{Name: "Outlet Row", EVNetwork: "FORD_CHARGE"}},
	}
	got := chargerChoices(olat, olon, own, listed)
	if len(got) != 3 || got[0].OwnID != "o1" || got[1].Name != "Mall lot" || got[1].Network != "Rivian Adventure Network" || got[2].Network != "Ford Charge" {
		t.Errorf("choices = %+v", got)
	}
}
