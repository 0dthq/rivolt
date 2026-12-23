package api

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/appauth"
	"github.com/apohor/rivolt/internal/flags"
	"github.com/apohor/rivolt/internal/receipts"
	"github.com/apohor/rivolt/internal/settings"
)

// Reading Rivian charging receipts (what Rivian billed) is the user's
// choice, off by default. The rivian_receipts flag stays the operator's kill
// switch: both must allow it. Turning it off deletes what was stored.

func handleRivianReceiptsGet(f *flags.Store, sf *settings.Factory) func(uuid.UUID, http.ResponseWriter, *http.Request) {
	return func(uid uuid.UUID, w http.ResponseWriter, r *http.Request) {
		on := false
		if store := sf.For(uid); store != nil {
			var err error
			if on, err = settings.ReadRivianReceiptsOptIn(r.Context(), store); err != nil {
				slog.WarnContext(r.Context(), "could not read the receipts setting", "user_id", uid.String(), "err", err)
				http.Error(w, "settings unavailable", http.StatusServiceUnavailable)
				return
			}
		}
		writeJSON(w, http.StatusOK, map[string]bool{
			"opt_in":    on,
			"available": f != nil && f.RivianReceipts().Enabled(uid.String()),
		})
	}
}

// confirmReceiptsOff lets the iPhone app's token turn the receipts on, and off only with a step-up: off deletes what was stored. The web is not asked.
func (d Deps) confirmReceiptsOff(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !fromAppSession(r) {
			next.ServeHTTP(w, r)
			return
		}
		raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, stepUpBodyMax))
		var body struct {
			OptIn *bool `json:"opt_in"`
		}
		if err != nil || json.Unmarshal(raw, &body) != nil || body.OptIn == nil {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid_request"})
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(raw))
		if !*body.OptIn {
			uid, session, ok := appSession(r)
			if !ok || d.AppAuth == nil || d.AppAuth.StepUps == nil {
				writeJSON(w, http.StatusForbidden, errorBody{Error: appWriteDenied})
				return
			}
			ctx, refusal := d.AppAuth.spendStepUp(r, uid, session, appauth.PurposeReceiptsOff)
			if refusal != "" {
				code := http.StatusForbidden
				if refusal == "server_error" {
					code = http.StatusInternalServerError
				}
				writeJSON(w, code, errorBody{Error: refusal})
				return
			}
			r = r.WithContext(ctx)
		}
		next.ServeHTTP(w, r)
	})
}

func handleRivianReceiptsPut(f *flags.Store, sf *settings.Factory, st *receipts.Store, syncNow func(uuid.UUID)) func(uuid.UUID, http.ResponseWriter, *http.Request) {
	return func(uid uuid.UUID, w http.ResponseWriter, r *http.Request) {
		var body struct {
			OptIn bool `json:"opt_in"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&body); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		store := sf.For(uid)
		if store == nil {
			http.Error(w, "settings unavailable", http.StatusServiceUnavailable)
			return
		}
		if err := settings.SetRivianReceiptsOptIn(r.Context(), store, body.OptIn); err != nil {
			http.Error(w, "save failed", http.StatusInternalServerError)
			return
		}
		if !body.OptIn && st != nil {
			if err := st.Purge(r.Context(), uid); err != nil {
				http.Error(w, "could not delete stored receipts", http.StatusInternalServerError)
				return
			}
		}
		// First screen: ask the owner for one summaries pass now. The hook only queues work (the syncer re-checks the operator flag and the
		// opt-in before it asks Rivian); the handler never calls Rivian.
		if body.OptIn && syncNow != nil {
			syncNow(uid)
		}
		writeJSON(w, http.StatusOK, map[string]bool{
			"opt_in":    body.OptIn,
			"available": f != nil && f.RivianReceipts().Enabled(uid.String()),
		})
	}
}
