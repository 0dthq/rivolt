package api

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/apohor/rivolt/internal/rivian"
)

// SimRunner is the preview's simulated drive and charge, as the admin API uses it (rivian.SimControl).
type SimRunner interface {
	Start(ctx context.Context, kind rivian.SimKind, opts rivian.SimOpts) (rivian.SimRun, error)
	Active(ctx context.Context) (*rivian.SimRun, error)
	SetTire(ctx context.Context, wheel, word string, age time.Duration) (rivian.SimTire, error)
}

// handleAdminSimGet serves GET /api/admin/sim: the run that has not finished, or null.
func handleAdminSimGet(s SimRunner) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		run, err := s.Active(r.Context())
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "could not read the simulated run"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"active": run})
	}
}

// handleAdminSimStart serves POST /api/admin/sim/drive and /charge: books one simulated run of kind that begins in a few seconds (?short=1: the quick variant; ?queue=1: after the run under way, one at most). 409 while
// another is under way or when the sample truck cannot take one now (the reason is in the body).
func handleAdminSimStart(s SimRunner, kind rivian.SimKind) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		run, err := s.Start(r.Context(), kind, rivian.SimOpts{Short: q.Get("short") == "1", Queue: q.Get("queue") == "1"})
		var refusal *rivian.SimRefusal
		switch {
		case errors.Is(err, rivian.ErrSimBusy):
			writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error()})
		case errors.As(err, &refusal):
			body := map[string]any{"error": refusal.Reason}
			if !refusal.FreeAt.IsZero() {
				body["free_at"] = refusal.FreeAt.UTC().Format(time.RFC3339)
			}
			writeJSON(w, http.StatusConflict, body)
		case err != nil:
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "could not book the simulated run"})
		default:
			writeJSON(w, http.StatusOK, map[string]any{"active": run})
		}
	}
}

// handleAdminSimTire serves POST /api/admin/sim/tire?wheel=fl&status=warning_soft[&age_hours=13]: the word the sample truck reports for that
// wheel from now on (status=OK ends a warning); age_hours makes the truck's time for it that old.
func handleAdminSimTire(s SimRunner) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		hours := 0
		if v := q.Get("age_hours"); v != "" {
			n, err := strconv.Atoi(v)
			if err != nil || n < 0 || n > 720 {
				writeJSON(w, http.StatusBadRequest, map[string]any{"error": "age_hours is a whole number from 0 to 720"})
				return
			}
			hours = n
		}
		tire, err := s.SetTire(r.Context(), q.Get("wheel"), q.Get("status"), time.Duration(hours)*time.Hour)
		var refusal *rivian.SimRefusal
		switch {
		case errors.As(err, &refusal):
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": refusal.Reason})
		case err != nil:
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "could not set the simulated tire"})
		default:
			writeJSON(w, http.StatusOK, map[string]any{"tire": tire})
		}
	}
}
