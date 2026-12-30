package api

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/nextstop"
	"github.com/apohor/rivolt/internal/trips"
)

// nextStopSwitch is a saved trip's "Enough to drive on" switch. Stops is how many charge stops the saved plan has: none, and
// there is nothing to switch on.
type nextStopSwitch struct {
	On    bool `json:"on"`
	Stops int  `json:"stops"`
}

// handleTripNextStop serves GET and PUT /api/trips/saved/{id}/next-stop.
func handleTripNextStop(tf *trips.Factory, pool *sql.DB) func(uuid.UUID, http.ResponseWriter, *http.Request) {
	return func(uid uuid.UUID, w http.ResponseWriter, r *http.Request) {
		id, err := uuid.Parse(chi.URLParam(r, "id"))
		if err != nil {
			planError(w, http.StatusNotFound, "trip not found")
			return
		}
		st, err := tf.For(uid).Get(r.Context(), id)
		if errors.Is(err, trips.ErrNotFound) {
			planError(w, http.StatusNotFound, "trip not found")
			return
		}
		if err != nil {
			planError(w, http.StatusInternalServerError, "trip lookup failed")
			return
		}
		store := nextstop.NewStore(pool)
		if r.Method == http.MethodPut {
			var body struct {
				On *bool `json:"on"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.On == nil {
				badRequest(w, "on must be true or false")
				return
			}
			if err := store.Set(r.Context(), uid, id, *body.On); err != nil {
				planError(w, http.StatusInternalServerError, "switch not saved")
				return
			}
		}
		at, on, err := store.Switched(r.Context(), uid, id)
		if err != nil {
			planError(w, http.StatusInternalServerError, "trip lookup failed")
			return
		}
		from := at
		if !on {
			from = time.Now()
		}
		stops, ends := nextstop.Trip(st.Plan, from)
		writeJSON(w, http.StatusOK, nextStopSwitch{On: on && time.Now().Before(ends), Stops: len(stops)})
	}
}
