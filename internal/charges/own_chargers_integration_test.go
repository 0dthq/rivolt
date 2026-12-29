//go:build integration

package charges_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/db"
)

// Naming fills only what is empty, never a price, can be undone, is per user and goes with the data. Made-up places.
func TestOwnChargers(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	pool, err := db.Open(ctx, pgDSN(ctx, t))
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	uid, err := db.EnsureUser(ctx, pool, "own-a")
	if err != nil {
		t.Fatal(err)
	}
	other, err := db.EnsureUser(ctx, pool, "own-b")
	if err != nil {
		t.Fatal(err)
	}
	f := charges.NewFactory(pool, db.NewVehicleResolverFactory(pool))
	store, theirs := f.For(uid), f.For(other)
	base := time.Now().UTC().Add(-96 * time.Hour).Truncate(time.Second)
	made := 0
	add := func(id string, day int, lat, kw float64, network string) {
		t.Helper()
		made++ // live charges of one vehicle cannot overlap
		c := sampleCharge(id, "own-rv", base.Add(time.Duration(day)*24*time.Hour-time.Duration(40-made)*time.Hour), "charging_complete")
		c.Lat, c.Lon, c.MaxPowerKW, c.Place, c.Network = lat, -100, kw, "away", network
		c.Cost, c.Currency, c.PricePerKWh, c.CostSource = 12.5, "USD", 0.4, "user"
		if network != "" {
			c.CostSource = "user"
		}
		if err := store.Upsert(ctx, c); err != nil {
			t.Fatal(err)
		}
	}
	add("old-bare", 0, 30.0001, 90, "")
	add("old-network", 1, 30.0002, 90, "Other Net")
	add("old-slow", 1, 30.0001, 11, "")
	add("old-far", 1, 30.01, 90, "")
	add("old-named", 1, 30.0001, 90, "")
	if _, _, err := store.NameCharger(ctx, "old-named", charges.NameRequest{Name: "Already"}); err != nil {
		t.Fatal(err)
	}
	add("asked", 2, 30, 90, "")
	add("newer", 3, 30, 90, "")
	get := func(id string) *charges.Charge {
		t.Helper()
		c, err := store.GetByExternalID(ctx, id)
		if err != nil || c == nil {
			t.Fatalf("get %s: %v %v", id, c, err)
		}
		return c
	}

	if n, err := store.EarlierUnnamed(ctx, "asked", 30, -100); err != nil || n != 1 {
		t.Fatalf("earlier = %d %v", n, err)
	}
	if _, _, err := theirs.NameCharger(ctx, "asked", charges.NameRequest{Name: "x"}); !errors.Is(err, charges.ErrNoCharge) {
		t.Fatalf("another user's name: %v", err)
	}
	id, filled, err := store.NameCharger(ctx, "asked", charges.NameRequest{Name: "Springfield Motors", Network: "Volta", FillEarlier: true})
	if err != nil || filled != 1 {
		t.Fatalf("name: %d %v", filled, err)
	}
	for charge, network := range map[string]string{"asked": "Volta", "old-bare": "Volta", "old-network": "Other Net", "old-named": "", "old-slow": "", "old-far": "", "newer": ""} {
		c := get(charge)
		if c.Network != network || c.Cost != 12.5 || c.PricePerKWh != 0.4 || c.CostSource != "user" {
			t.Errorf("%s: network %q cost %v %q", charge, c.Network, c.Cost, c.CostSource)
		}
	}
	// A re-recorded row keeps the network naming filled.
	again := *get("asked")
	again.Network = ""
	if err := store.Upsert(ctx, again); err != nil {
		t.Fatal(err)
	}
	if c := get("asked"); c.Network != "Volta" {
		t.Errorf("after upsert network %q", c.Network)
	}
	// Another user sees and changes nothing.
	if own, err := theirs.OwnChargers(ctx); err != nil || len(own) != 0 {
		t.Errorf("their list = %v %v", own, err)
	}
	if err := theirs.DeleteOwnCharger(ctx, id); !errors.Is(err, charges.ErrNoOwnCharger) {
		t.Errorf("their delete: %v", err)
	}

	if err := store.EditOwnCharger(ctx, id, "Springfield Ford", "Flo"); err != nil {
		t.Fatal(err)
	}
	if get("asked").Network != "Flo" || get("old-network").Network != "Other Net" {
		t.Errorf("after edit: %q %q", get("asked").Network, get("old-network").Network)
	}
	if n, err := store.UnfillOwnCharger(ctx, id); err != nil || n != 1 {
		t.Fatalf("unfill: %d %v", n, err)
	}
	if get("old-bare").Network != "" || get("old-network").Network != "Other Net" || get("asked").Network != "Flo" {
		t.Error("unfill touched what it should not")
	}
	// Charges made after naming carry the name without a tap, unless they have another network, are slow, far or skipped; the count agrees.
	add("later", 200, 30, 90, "")
	add("later-same-net", 201, 30, 90, "Flo")
	add("later-other-net", 202, 30, 90, "Other Net")
	add("later-slow", 203, 30, 11, "")
	links, err := store.ChargerLinks(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	for charge, want := range map[string]bool{"later": true, "later-same-net": true, "later-other-net": false, "later-slow": false, "newer": false, "old-network": false} {
		if got := links[charge].OwnID == id; got != want {
			t.Errorf("%s: linked %v, want %v", charge, got, want)
		}
	}
	all, err := store.OwnChargers(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var own []charges.OwnCharger
	for _, o := range all {
		if o.ID == id {
			own = append(own, o)
		}
	}
	if len(own) != 1 || own[0].Name != "Springfield Ford" || own[0].Charges != 3 || own[0].Filled != 0 {
		t.Fatalf("list = %+v %v", own, err)
	}

	// A network the person set afterwards stays when the charger is deleted.
	if _, err := store.SetNetworkPrice(ctx, "asked", "Mine", "USD", 0.5); err != nil {
		t.Fatal(err)
	}
	if err := store.DeleteOwnCharger(ctx, id); err != nil {
		t.Fatal(err)
	}
	if c := get("asked"); c.Network != "Mine" {
		t.Errorf("after delete network %q", c.Network)
	}
	// No link to the deleted one stays. The charger named first at this spot still has its charge, and the later charge there now shows it.
	links, err = store.ChargerLinks(ctx, "")
	first := links["old-named"].OwnID
	if err != nil || len(links) != 2 || first == "" || first == id || links["later"].OwnID != first || !links["later"].Auto {
		t.Errorf("links = %v %v", links, err)
	}

	if err := store.SkipChargerQuestion(ctx, "newer"); err != nil {
		t.Fatal(err)
	}
	if links, err := store.ChargerLinks(ctx, "newer"); err != nil || !links["newer"].Skip {
		t.Errorf("skip = %v %v", links, err)
	}

	// Undo leaves what the person changed after the fill: a price and network they saved, and a name they corrected.
	add("fill-priced", 4, 31, 90, "")
	add("fill-renamed", 5, 31, 90, "")
	add("fill-untouched", 6, 31, 90, "")
	add("fill-asked", 7, 31, 90, "")
	spot, n, err := store.NameCharger(ctx, "fill-asked", charges.NameRequest{Name: "Corner", Network: "Volta", FillEarlier: true})
	if err != nil || n != 3 {
		t.Fatalf("fill: %d %v", n, err)
	}
	if _, err := store.SetNetworkPrice(ctx, "fill-priced", "Mine", "USD", 0.6); err != nil {
		t.Fatal(err)
	}
	priced := *get("fill-priced")
	corrected, _, err := store.NameCharger(ctx, "fill-renamed", charges.NameRequest{Name: "Next door"})
	if err != nil {
		t.Fatal(err)
	}
	if c := get("fill-renamed"); c.Network != "" {
		t.Errorf("the old charger's network stayed: %q", c.Network)
	}
	if n, err := store.UnfillOwnCharger(ctx, spot); err != nil || n != 2 {
		t.Fatalf("unfill after changes: %d %v", n, err)
	}
	if c := get("fill-priced"); c.Network != "Mine" || c.Cost != priced.Cost || c.PricePerKWh != priced.PricePerKWh || c.CostSource != priced.CostSource {
		t.Errorf("priced: %q %v %v %q", c.Network, c.Cost, c.PricePerKWh, c.CostSource)
	}
	if c := get("fill-untouched"); c.Network != "" || c.Cost != 12.5 {
		t.Errorf("untouched: %q %v", c.Network, c.Cost)
	}
	if links, err := store.ChargerLinks(ctx, "fill-renamed"); err != nil || links["fill-renamed"].OwnID != corrected {
		t.Errorf("corrected name: %v %v", links, err)
	}

	// Deleting history takes the charger with its last charge.
	if _, _, err := store.NameCharger(ctx, "asked", charges.NameRequest{Name: "Again"}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Reset(ctx); err != nil {
		t.Fatal(err)
	}
	if err := db.DeleteUserHistoryBefore(ctx, pool, uid, time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if own, err := store.OwnChargers(ctx); err != nil || len(own) != 0 {
		t.Errorf("after reset = %v %v", own, err)
	}
}

// Naming answers the open "which network?" question; Undo opens it again, and Rivian's bill beats the typed network.
func TestOwnChargersQuestionAndBill(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	pool, err := db.Open(ctx, pgDSN(ctx, t))
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	uid, err := db.EnsureUser(ctx, pool, "own-q")
	if err != nil {
		t.Fatal(err)
	}
	store := charges.NewFactory(pool, db.NewVehicleResolverFactory(pool)).For(uid)
	at := time.Now().UTC().Add(-48 * time.Hour).Truncate(time.Second)
	c := sampleCharge("asking", "own-rv", at, "charging_complete")
	c.Lat, c.Lon, c.MaxPowerKW, c.Place, c.Network, c.NetworkState = 32, -100, 90, "away", "", "needs_confirmation"
	c.CostSource = ""
	if err := store.Upsert(ctx, c); err != nil {
		t.Fatal(err)
	}
	get := func() *charges.Charge {
		t.Helper()
		got, err := store.GetByExternalID(ctx, "asking")
		if err != nil || got == nil {
			t.Fatalf("get: %v %v", got, err)
		}
		return got
	}
	id, _, err := store.NameCharger(ctx, "asking", charges.NameRequest{Name: "Corner", Network: "Volta"})
	if err != nil {
		t.Fatal(err)
	}
	if got := get(); got.NetworkState != "" || got.Network != "Volta" {
		t.Fatalf("after naming: %q %q", got.NetworkState, got.Network)
	}
	if err := store.DeleteOwnCharger(ctx, id); err != nil {
		t.Fatal(err)
	}
	if got := get(); got.NetworkState != "needs_confirmation" || got.Network != "" {
		t.Errorf("after delete: %q %q", got.NetworkState, got.Network)
	}
	if _, _, err := store.NameCharger(ctx, "asking", charges.NameRequest{Name: "Corner", Network: "Volta"}); err != nil {
		t.Fatal(err)
	}
	billed := *get()
	billed.Network, billed.CostSource, billed.Cost = "Rivian Adventure Network", "rivian", 9
	if err := store.Upsert(ctx, billed); err != nil {
		t.Fatal(err)
	}
	if got := get(); got.Network != "Rivian Adventure Network" {
		t.Errorf("the bill lost: %q", got.Network)
	}

	// A network nobody has a rate for, typed while naming, is not site memory.
	quiet := sampleCharge("quiet", "own-rv", at.Add(time.Hour), "charging_complete")
	quiet.Lat, quiet.Lon, quiet.MaxPowerKW, quiet.Place, quiet.Network = 33, -100, 90, "away", ""
	quiet.CostSource = ""
	if err := store.Upsert(ctx, quiet); err != nil {
		t.Fatal(err)
	}
	corner, _, err := store.NameCharger(ctx, "quiet", charges.NameRequest{Name: "Elsewhere", Network: "Zzz Net"})
	if err != nil {
		t.Fatal(err)
	}
	if v, ok, err := store.NearestVerifiedNetwork(ctx, 33, -100, 150, func(string) bool { return false }); err != nil || ok {
		t.Errorf("site memory = %+v %v %v", v, ok, err)
	}

	// Deleting older history keeps a charger that a later charge at its spot still shows.
	later := quiet
	later.ID, later.StartedAt, later.EndedAt = "later", time.Now().UTC().Add(time.Hour).Truncate(time.Second), time.Now().UTC().Add(2*time.Hour).Truncate(time.Second)
	if err := store.Upsert(ctx, later); err != nil {
		t.Fatal(err)
	}
	cutoff := time.Now().UTC()
	if _, err := store.DeleteBefore(ctx, cutoff); err != nil {
		t.Fatal(err)
	}
	if err := db.DeleteUserHistoryBefore(ctx, pool, uid, cutoff); err != nil {
		t.Fatal(err)
	}
	if links, err := store.ChargerLinks(ctx, "later"); err != nil || links["later"].OwnID != corner {
		t.Errorf("after partial delete: %v %v", links, err)
	}
}

// Undo asks "which network?" again only when the charge is left as the question found it.
func TestOwnChargersUndoAndTheOpenQuestion(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	pool, err := db.Open(ctx, pgDSN(ctx, t))
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	uid, err := db.EnsureUser(ctx, pool, "own-undo")
	if err != nil {
		t.Fatal(err)
	}
	store := charges.NewFactory(pool, db.NewVehicleResolverFactory(pool)).For(uid)
	made := 0
	at := func(id string, lat float64, ago time.Duration) {
		t.Helper()
		made++ // live charges of one vehicle cannot overlap
		start := time.Now().UTC().Add(-ago + time.Duration(made)*time.Hour).Truncate(time.Second)
		c := sampleCharge(id, "own-rv", start, "charging_complete")
		c.Lat, c.Lon, c.MaxPowerKW, c.Place, c.Network, c.NetworkState, c.CostSource = lat, -100, 90, "away", "", "needs_confirmation", ""
		if err := store.Upsert(ctx, c); err != nil {
			t.Fatal(err)
		}
	}
	state := func(id string) (string, string) {
		t.Helper()
		c, err := store.GetByExternalID(ctx, id)
		if err != nil || c == nil {
			t.Fatal(c, err)
		}
		return c.Network, c.NetworkState
	}
	fill := func(lat float64, earlier, later string) string {
		t.Helper()
		at(earlier, lat, 48*time.Hour)
		at(later, lat, 24*time.Hour)
		own, n, err := store.NameCharger(ctx, later, charges.NameRequest{Name: "Springfield " + earlier, Network: "EVgo", FillEarlier: true})
		if err != nil || n != 1 {
			t.Fatal(own, n, err)
		}
		return own
	}
	undo := func(own string) {
		t.Helper()
		if n, err := store.UnfillOwnCharger(ctx, own); err != nil || n != 1 {
			t.Fatal(n, err)
		}
	}

	own := fill(33, "priced", "p2")
	if _, err := store.UpdatePricing(ctx, "priced", 12.5, "USD", 0.31); err != nil {
		t.Fatal(err)
	}
	undo(own)
	if network, st := state("priced"); network != "" || st != "" {
		t.Errorf("after a typed price, undo = %q %q", network, st)
	}
	if c, _ := store.GetByExternalID(ctx, "priced"); c.Cost != 12.5 || c.CostSource != "user" {
		t.Errorf("price = %v %q", c.Cost, c.CostSource)
	}

	if _, ok, err := store.StoredHostGuess(ctx, "priced"); ok || err != nil {
		t.Errorf("before a lookup = %v %v", ok, err)
	}
	want := charges.HostGuess{Names: []string{"Springfield Motors"}, Likely: true}
	if err := store.SaveHostGuess(ctx, "priced", want); err != nil {
		t.Fatal(err)
	}
	if got, ok, err := store.StoredHostGuess(ctx, "priced"); !ok || err != nil || !got.Likely || len(got.Names) != 1 || got.Names[0] != want.Names[0] {
		t.Errorf("stored = %+v %v %v", got, ok, err)
	}

	own = fill(34, "cleared", "c2")
	if err := store.EditOwnCharger(ctx, own, "Springfield Fuel", ""); err != nil {
		t.Fatal(err)
	}
	undo(own)
	if network, st := state("cleared"); network != "" || st != "needs_confirmation" {
		t.Errorf("after the network was cleared, undo = %q %q", network, st)
	}
}
