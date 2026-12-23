package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/appauth"
	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/email"
)

// What the iPhone app may do with a step-up (stepup_gate.go): take the account's data out, delete old history, delete the
// account, remove a passkey, sign out every other device, disconnect Rivian. The web's
// own routes for these are unchanged.

const (
	appExportPath     = "/api/app/export"
	deleteRangePath   = "/api/data/delete-range"
	accountDeletePath = "/api/data/account"
	signOutOthersPath = "/api/auth/sessions/revoke-others"
	passkeysPrefix    = "/api/auth/passkeys/"
	rivianLogoutPath  = "/api/settings/rivian/logout"
)

// appPasskeyPath reports whether p is exactly /api/auth/passkeys/{id} with {id} a canonical (lower-case, hyphenated) UUID.
func appPasskeyPath(p string) bool {
	id, ok := strings.CutPrefix(p, passkeysPrefix)
	if !ok {
		return false
	}
	u, err := uuid.Parse(id)
	return err == nil && u.String() == id
}

func exactly(want string) func(string) bool { return func(p string) bool { return p == want } }

// stepUpRoutes is the whole table. An action the app may not do yet is not here, and is refused.
var stepUpRoutes = []stepUpRoute{
	{purpose: appauth.PurposeExport, method: http.MethodPost, match: exactly(appExportPath), check: checkAppExport},
	{purpose: appauth.PurposeDeleteHistory, method: http.MethodPost, match: exactly(deleteRangePath), terms: true, check: checkDeleteRange},
	{purpose: appauth.PurposeDeleteAccount, method: http.MethodDelete, match: exactly(accountDeletePath), check: checkAccountDelete},
	{purpose: appauth.PurposePasskeyRemove, method: http.MethodDelete, match: appPasskeyPath},
	{purpose: appauth.PurposeSignOutOthers, method: http.MethodPost, match: exactly(signOutOthersPath)},
	// Recording stops until the person signs in to Rivian again, so a leaked token must not be able to.
	{purpose: appauth.PurposeRivianRemove, method: http.MethodPost, match: exactly(rivianLogoutPath), terms: true},
}

// appExportRequest is the body of POST /api/app/export: "zip" (CSV files) or "json".
type appExportRequest struct {
	Format string `json:"format"`
}

func parseAppExport(body []byte) (string, error) {
	var in appExportRequest
	if err := json.Unmarshal(body, &in); err != nil || in.Format != "zip" && in.Format != "json" {
		return "", errors.New("format must be zip or json")
	}
	return in.Format, nil
}

func checkAppExport(_ Deps, w http.ResponseWriter, _ *http.Request, body []byte) bool {
	if _, err := parseAppExport(body); err != nil {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: err.Error()})
		return false
	}
	return true
}

// handleAppExport serves POST /api/app/export: GET /api/export's file, for the app and only on a step-up. A POST, so that nothing can fetch it
// ahead of the person or keep it.
func handleAppExport(d Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		uid, ok := auth.UserFromContext(r.Context())
		if !ok || uid == uuid.Nil {
			http.Error(w, "unauthenticated", http.StatusUnauthorized)
			return
		}
		if auth.IsImpersonating(r.Context()) || !steppedUp(r.Context(), appauth.PurposeExport) {
			writeJSON(w, http.StatusForbidden, errorBody{Error: stepUpRequired})
			return
		}
		var body bytes.Buffer
		if _, err := body.ReadFrom(http.MaxBytesReader(w, r.Body, stepUpBodyMax)); err != nil {
			http.Error(w, "bad body", http.StatusBadRequest)
			return
		}
		format, err := parseAppExport(body.Bytes())
		if err != nil {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: err.Error()})
			return
		}
		// Told before the first byte goes out: a download that breaks off has still handed data over.
		serveExport(d, w, r, uid, format, func() {
			d.mailAccountAction(r.Context(), d.accountAddress(r.Context(), uid), uid, "Your Rivolt data was exported",
				"A copy of your Rivolt data was just exported from the iPhone app, after a sign-in to your account.")
		})
	}
}

// deleteRangeRequest is the body of POST /api/data/delete-range.
type deleteRangeRequest struct {
	Before  string `json:"before"`
	Confirm bool   `json:"confirm"`
}

// cutoff is the first moment that is kept, or what is wrong with the request.
func (in deleteRangeRequest) cutoff(now time.Time) (time.Time, error) {
	at, err := time.Parse("2006-01", in.Before)
	if err != nil {
		return time.Time{}, errors.New(`"before" must be a month, like 2026-07`)
	}
	now = now.UTC()
	if at.After(time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)) {
		return time.Time{}, errors.New(`"before" cannot be after the current month`)
	}
	if !in.Confirm {
		return time.Time{}, errors.New(`"confirm": true is required`)
	}
	return at, nil
}

func checkDeleteRange(_ Deps, w http.ResponseWriter, _ *http.Request, body []byte) bool {
	var in deleteRangeRequest
	if err := json.Unmarshal(body, &in); err != nil {
		http.Error(w, "bad body", http.StatusBadRequest)
		return false
	}
	if _, err := in.cutoff(time.Now()); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return false
	}
	return true
}

// dataOldestResponse is GET /api/data/oldest: when the oldest thing a delete of older history covers is from, null with none.
type dataOldestResponse struct {
	Oldest *time.Time `json:"oldest"`
}

// handleDataOldest serves GET /api/data/oldest, for a delete of older history whose answer never reached the app.
func handleDataOldest(d Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		uid, ok := auth.UserFromContext(r.Context())
		if !ok || uid == uuid.Nil {
			http.Error(w, "unauthenticated", http.StatusUnauthorized)
			return
		}
		if d.sysDB() == nil {
			http.Error(w, "db unavailable", http.StatusServiceUnavailable)
			return
		}
		// System pool, by user id: like the delete, it reads the full copies thinning keeps.
		at, err := db.OldestHistory(r.Context(), d.sysDB(), uid)
		if err != nil {
			serverError(w, r, "oldest history", err)
			return
		}
		var out dataOldestResponse
		if !at.IsZero() {
			at = at.UTC()
			out.Oldest = &at
		}
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, http.StatusOK, out)
	}
}

func checkAccountDelete(d Deps, w http.ResponseWriter, r *http.Request, body []byte) bool {
	if code, reason := accountDeleteForm(r, bytes.NewReader(body)); code != 0 {
		writeJSON(w, code, map[string]any{"error": reason})
		return false
	}
	uid, _ := auth.UserFromContext(r.Context())
	return lastAdminMayGo(d, w, r, uid)
}

// lastAdminMayGo answers the request and returns false when deleting this account would leave the install with no admin: getting one back needs
// direct database access.
func lastAdminMayGo(d Deps, w http.ResponseWriter, r *http.Request, uid uuid.UUID) bool {
	if d.sysDB() == nil {
		http.Error(w, "db unavailable", http.StatusServiceUnavailable)
		return false
	}
	role, err := db.RoleFor(r.Context(), d.sysDB(), uid)
	if err == nil && role == "admin" {
		var n int
		if n, err = db.CountAdmins(r.Context(), d.sysDB()); err == nil && n <= 1 {
			writeJSON(w, http.StatusConflict, map[string]any{"error": "cannot delete the last admin — promote another user first"})
			return false
		}
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return false
	}
	return true
}

// accountAddress is the account's email, "" when it has none or it can't be read.
func (d Deps) accountAddress(ctx context.Context, uid uuid.UUID) string {
	if d.DB == nil || d.Email == nil {
		return ""
	}
	to, err := db.LookupUserEmail(ctx, d.DB, uid)
	if err != nil {
		slog.WarnContext(ctx, "app step-up: no address for the notice", "class", email.ErrClass(err), "user_id", uid.String())
	}
	return to
}

// mailAccountAction tells the account's address that something was done with a step-up. The action has been decided by then: a mail that can't be
// sent is logged and changes nothing.
func (d Deps) mailAccountAction(ctx context.Context, to string, uid uuid.UUID, subject, what string) {
	if d.Email == nil || to == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
	defer cancel()
	text := what + "\n\nIf this was you, there is nothing to do. If it wasn't, write to support@rivolt.dev right away.\n"
	if err := d.Email.Send(ctx, email.Message{To: to, Subject: subject, Text: text, IdempotencyKey: "account-action-" + uuid.NewString()}); err != nil {
		slog.WarnContext(ctx, "app step-up: notice not sent", "class", email.ErrClass(err), "user_hash", auditUserHash(d.AuditKey, uid))
	}
}
