package push

import (
	"testing"

	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/ledger"
)

func TestChargeCostPayload(t *testing.T) {
	cfg := ledger.Config{Currency: "USD", HomeRate: 0.12}
	gas := GasCompare{PricePerGallon: 4, MPG: 20, MiPerKWh: 2.3}
	home := charges.Charge{ID: "live_rv-test-1_c_1", EnergyAddedKWh: 44.5, Cost: 5.34, Currency: "USD",
		PricePerKWh: 0.12, CostSource: "home_rate", Place: "home"}
	with := func(f func(*charges.Charge)) charges.Charge { c := home; f(&c); return c }

	for _, tc := range []struct {
		name        string
		c           charges.Charge
		cfg         ledger.Config
		gas         GasCompare
		title, body string // empty title: nothing is sent
	}{
		{"home", home, cfg, gas, "Charge cost $5.34", "44.5 kWh at home. $15 less than gas for the same miles."},
		{"no price", with(func(c *charges.Charge) { c.Cost, c.CostSource, c.PricePerKWh = 0, "", 0 }), cfg, gas, "", ""},
		{"away AC at the home rate is unpriced on Money", with(func(c *charges.Charge) { c.Place = "away" }), cfg, gas, "", ""},
		{"other currency than the statement", with(func(c *charges.Charge) { c.Currency = "EUR" }), cfg, gas, "", ""},
		{"no driving figure yet", home, cfg, GasCompare{PricePerGallon: 4, MPG: 20}, "Charge cost $5.34", "44.5 kWh at home."},
		// The range added is the plug-in's running total; a short top-up must not claim the whole of it.
		{"restart on the same plug", with(func(c *charges.Charge) { c.EnergyAddedKWh, c.MilesAdded, c.Cost = 7, 93, 0.84 }), cfg, gas,
			"Charge cost $0.84", "7.0 kWh at home. $2 less than gas for the same miles."},
		{"comparison hidden", home, cfg, GasCompare{PricePerGallon: 4, MiPerKWh: 2.3}, "Charge cost $5.34", "44.5 kWh at home."},
		{"gas cheaper", with(func(c *charges.Charge) { c.Cost = 21 }), cfg, gas, "Charge cost $21.00", "44.5 kWh at home."},
		{"estimated fast charge", with(func(c *charges.Charge) {
			c.Cost, c.CostSource, c.Place, c.Network = 27.4, "network_estimate", "away", "Electrify America"
		}), cfg, gas, "Charge cost $27.40", "44.5 kWh at Electrify America. Price is estimated."},
		{"billed, place unknown", with(func(c *charges.Charge) { c.CostSource, c.Place = "rivian", "" }), cfg, GasCompare{},
			"Charge cost $5.34", "44.5 kWh added."},
		{"state average home rate", home, ledger.Config{Currency: "USD", HomeRate: 0.12, HomeRateEstimated: true}, GasCompare{},
			"Charge cost $5.34", "44.5 kWh at home. Price is estimated."},
		{"euro has no gas comparison", with(func(c *charges.Charge) { c.Currency = "EUR" }), ledger.Config{Currency: "EUR"}, gas,
			"Charge cost €5.34", "44.5 kWh at home."},
	} {
		p, ok := ChargeCostPayload(tc.c, tc.cfg, tc.gas)
		if ok != (tc.title != "") || p.Title != tc.title || p.Body != tc.body {
			t.Errorf("%s: %v %q %q; want %q %q", tc.name, ok, p.Title, p.Body, tc.title, tc.body)
		}
		if ok && (p.Kind != "charging_done" || p.URL != "/charges/live_rv-test-1_c_1" || p.Tag != "rivolt-charging-done") {
			t.Errorf("%s: kind %q url %q tag %q", tc.name, p.Kind, p.URL, p.Tag)
		}
	}
}

func TestPlugInReminderPayload(t *testing.T) {
	p := PlugInReminderPayload(32, 40)
	if p.Title != "Plug in tonight?" || p.Body != "Battery at 32%. Below your 40% reminder level." || p.Kind != "plug_in_reminder" || p.URL != "/" {
		t.Errorf("payload %+v", p)
	}
}
