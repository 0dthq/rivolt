package push

import (
	"fmt"
	"math"
	"strings"

	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/ledger"
)

// GasCompare is the user's gas price and comparison MPG (Settings), and the truck's own miles per kWh over recent drives (the Money tab's
// driving figures). Any of them at 0 leaves the comparison out.
type GasCompare struct {
	PricePerGallon float64
	MPG            float64
	MiPerKWh       float64
}

// ChargeCostPayload is the "charge finished" notification: what the session
// cost, by the same rules as the Money tab. ok is false when Money has no cost
// for it: then nothing is sent (the Rivian app already says a charge ended).
func ChargeCostPayload(c charges.Charge, cfg ledger.Config, gas GasCompare) (Payload, bool) {
	cl := ledger.Classify(ledger.FromCharge(c), cfg)
	if !cl.CountsInSpend || c.Cost <= 0 {
		return Payload{}, false
	}
	where := "added"
	switch {
	case cl.Place == "home":
		where = "at home"
	case c.Network != "":
		where = "at " + c.Network
	}
	body := fmt.Sprintf("%.1f kWh %s.", c.EnergyAddedKWh, where)
	switch {
	case cl.CostSource == ledger.SourceNetworkEstimate, cl.CostSource == ledger.SourceObservedEstimate,
		cl.CostSource == ledger.SourceHomeRate && cfg.HomeRateEstimated:
		body += " Price is estimated."
	}
	// The gas price is per US gallon in dollars, so only dollar costs are compared.
	// The miles are this session's energy at the truck's own efficiency: the stored range added is Rivian's running total for the whole
	// plug-in, and is missing on home charging.
	if miles := c.EnergyAddedKWh * gas.MiPerKWh; usd(cfg.Currency) && usd(c.Currency) && miles > 0 && gas.PricePerGallon > 0 && gas.MPG > 0 {
		if saved := math.Round(miles/gas.MPG*gas.PricePerGallon - c.Cost); saved >= 1 {
			body += fmt.Sprintf(" $%.0f less than gas for the same miles.", saved)
		}
	}
	cur := c.Currency
	if cur == "" {
		cur = cfg.Currency
	}
	return Payload{
		Title: "Charge cost " + ledger.FormatCost(c.Cost, cur),
		Body:  body,
		Tag:   "rivolt-charging-done",
		URL:   "/charges/" + c.ID,
		Kind:  "charging_done",
	}, true
}

func usd(currency string) bool { return currency == "" || strings.EqualFold(currency, "USD") }
