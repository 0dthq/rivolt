package api

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/charges"
)

// allConfirmer is the slice of *charges.Store the confirm-all handlers use.
type allConfirmer interface {
	ConfirmAll(ctx context.Context, shown []charges.Shown) (string, []string, error)
	UndoConfirmAll(ctx context.Context, batch string) (int64, int64, error)
}

// handleConfirmAllCharges serves POST /api/charges/confirm-all {charges:[{id,price_per_kwh}]}: the detected price of each is
// confirmed, all or nothing. 200 {"batch","done"}; 409 {"refused":[id]} and nothing written.
func handleConfirmAllCharges(store allConfirmer) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Charges []charges.Shown `json:"charges"`
		}
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<10))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&b); err != nil {
			http.Error(w, "invalid json", http.StatusBadRequest)
			return
		}
		seen := map[string]bool{}
		for _, c := range b.Charges {
			if strings.TrimSpace(c.ID) == "" || seen[c.ID] || c.PricePerKWh <= 0 {
				http.Error(w, "each charge needs its own id and the price shown", http.StatusBadRequest)
				return
			}
			seen[c.ID] = true
		}
		if len(b.Charges) == 0 || len(b.Charges) > charges.MaxConfirmAll {
			http.Error(w, "send 1 to 200 charges", http.StatusBadRequest)
			return
		}
		batch, refused, err := store.ConfirmAll(r.Context(), b.Charges)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		if len(refused) > 0 {
			writeJSON(w, http.StatusConflict, map[string]any{"refused": refused})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"batch": batch, "done": len(b.Charges)})
	}
}

// handleUndoConfirmAllCharges serves POST /api/charges/confirm-all/undo {batch}: 200 {"undone","left"}.
func handleUndoConfirmAllCharges(store allConfirmer) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Batch string `json:"batch"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&b); err != nil {
			http.Error(w, "invalid json", http.StatusBadRequest)
			return
		}
		if _, err := uuid.Parse(b.Batch); err != nil {
			http.Error(w, "invalid batch", http.StatusBadRequest)
			return
		}
		undone, left, err := store.UndoConfirmAll(r.Context(), b.Batch)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"undone": undone, "left": left})
	}
}
