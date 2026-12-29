package api

import (
	"context"
	"errors"
	"testing"

	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/ledger"
)

type fakePlacer struct {
	places map[string]charges.ReceiptPlace
	err    error
}

func (f fakePlacer) ReceiptPlaces(context.Context, string) (map[string]charges.ReceiptPlace, error) {
	return f.places, f.err
}

func TestAddReceiptPlaces(t *testing.T) {
	rows := []chargeResponse{{Charge: charges.Charge{ID: "a"}}, {Charge: charges.Charge{ID: "b"}}}
	addReceiptPlaces(context.Background(), fakePlacer{places: map[string]charges.ReceiptPlace{"a": {Vendor: "Electrify America", Charger: "Mall lot", City: "Springfield"}}}, "", rows)
	if rows[0].BilledVendor != "Electrify America" || rows[0].BilledCharger != "Mall lot" || rows[0].BilledCity != "Springfield" || rows[1].BilledCharger != "" {
		t.Errorf("rows = %+v", rows)
	}
	// A home charge says nothing, whether or not the receipt's detail has been read.
	places := fakePlacer{places: map[string]charges.ReceiptPlace{"a": {Vendor: "Rivian", City: "Springfield"}, "b": {Vendor: "Rivian", City: "Springfield"}}}
	home := []chargeResponse{
		{Charge: charges.Charge{ID: "a", Place: "home"}},
		{Charge: charges.Charge{ID: "b"}, Classification: &ledger.Classification{Place: "home"}},
	}
	addReceiptPlaces(context.Background(), places, "", home)
	if home[0].BilledCity != "" || home[1].BilledCity != "" {
		t.Errorf("home = %+v", home)
	}
	// A failed read leaves the charges as they were.
	bare := []chargeResponse{{Charge: charges.Charge{ID: "a"}}}
	addReceiptPlaces(context.Background(), fakePlacer{err: errors.New("down")}, "", bare)
	if bare[0].BilledCharger != "" {
		t.Errorf("row = %+v", bare[0])
	}
}
