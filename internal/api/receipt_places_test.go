package api

import (
	"context"
	"errors"
	"testing"

	"github.com/apohor/rivolt/internal/charges"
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
	// A failed read leaves the charges as they were.
	bare := []chargeResponse{{Charge: charges.Charge{ID: "a"}}}
	addReceiptPlaces(context.Background(), fakePlacer{err: errors.New("down")}, "", bare)
	if bare[0].BilledCharger != "" {
		t.Errorf("row = %+v", bare[0])
	}
}
