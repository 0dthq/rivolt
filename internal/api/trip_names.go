package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/ledger"
)

// maxTripName is the longest road trip name, in characters.
const maxTripName = 80

// tripName is a user's name for a road trip, with the truck and the time the trip covered when it was named. Trips are worked out on every read
// and a trip's id follows its first drive, so a name is matched by time, never by id.
type tripName struct {
	VehicleID string    `json:"vehicle_id"`
	StartedAt time.Time `json:"started_at"`
	EndedAt   time.Time `json:"ended_at"`
	Name      string    `json:"name"`
	UpdatedAt time.Time `json:"updated_at"`
}

// covered is how much of the name's time the trip covers, and whether that is more than half: when a trip is split, at most one part keeps the
// name, whatever other trips are in view.
func (n tripName) covered(t ledger.Trip) (time.Duration, bool) {
	if n.VehicleID != t.VehicleID {
		return 0, false
	}
	from, to := n.StartedAt, n.EndedAt
	if t.StartedAt.After(from) {
		from = t.StartedAt
	}
	if t.EndedAt.Before(to) {
		to = t.EndedAt
	}
	d := to.Sub(from)
	return d, d > 0 && 2*d > n.EndedAt.Sub(n.StartedAt)
}

// nameOf is the trip's name, empty when it has none. When two named trips became one, the name that covered more of it wins, then the later one.
func nameOf(t ledger.Trip, names []tripName) string {
	var best tripName
	var most time.Duration
	for _, n := range names {
		if d, ok := n.covered(t); ok && (d > most || d == most && n.UpdatedAt.After(best.UpdatedAt)) {
			best, most = n, d
		}
	}
	return best.Name
}

// cleanTripName is the name on one line without outer or doubled spaces; false when it is too long or holds something unprintable.
func cleanTripName(s string) (string, bool) {
	s = strings.Join(strings.Fields(s), " ")
	if !utf8.ValidString(s) || utf8.RuneCountInString(s) > maxTripName {
		return "", false
	}
	for _, r := range s {
		// Format characters are kept only where emoji need them (the joiner): the others can hide or reorder text.
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) && r != '\u200d' {
			return "", false
		}
	}
	return s, true
}

func eachTripName(ctx context.Context, d *sql.DB, uid uuid.UUID, fn func(tripName) error) error {
	return queryTripNames(ctx, d, fn, `SELECT vehicle_id, started_at, ended_at, name, updated_at FROM trip_names WHERE user_id = $1 ORDER BY started_at, ended_at, vehicle_id`, uid)
}

// tripNamesIn lists the names whose time overlaps [from, to].
func tripNamesIn(ctx context.Context, d rowQuerier, uid uuid.UUID, from, to time.Time) (out []tripName, err error) {
	err = queryTripNames(ctx, d, func(n tripName) error { out = append(out, n); return nil },
		`SELECT vehicle_id, started_at, ended_at, name, updated_at FROM trip_names WHERE user_id = $1 AND started_at < $3 AND ended_at > $2`, uid, from, to)
	return out, err
}

// rowQuerier is a *sql.DB or a *sql.Tx.
type rowQuerier interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

func queryTripNames(ctx context.Context, d rowQuerier, fn func(tripName) error, q string, args ...any) error {
	rows, err := d.QueryContext(ctx, q, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var n tripName
		if err := rows.Scan(&n.VehicleID, &n.StartedAt, &n.EndedAt, &n.Name, &n.UpdatedAt); err != nil {
			return err
		}
		n.StartedAt, n.EndedAt, n.UpdatedAt = n.StartedAt.UTC(), n.EndedAt.UTC(), n.UpdatedAt.UTC()
		if err := fn(n); err != nil {
			return err
		}
	}
	return rows.Err()
}

const upsertTripNameSQL = `
	INSERT INTO trip_names (user_id, vehicle_id, started_at, ended_at, name, updated_at) VALUES ($1,$2,$3,$4,$5,$6)
	ON CONFLICT (user_id, vehicle_id, started_at, ended_at) DO UPDATE SET name = EXCLUDED.name, updated_at = EXCLUDED.updated_at`

// upsertTripName is the restore side.
func upsertTripName(ctx context.Context, d *sql.DB, uid uuid.UUID, n tripName) error {
	_, err := d.ExecContext(ctx, upsertTripNameSQL, uid, n.VehicleID, n.StartedAt, n.EndedAt, n.Name, n.UpdatedAt)
	return err
}

// setTripName replaces every name the trip has, a merged trip's several included, with this one. Empty takes them away.
func setTripName(ctx context.Context, d *sql.DB, uid uuid.UUID, t ledger.Trip, name string, now time.Time) error {
	tx, err := d.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck // no-op after Commit
	// One rename at a time per account, whichever pod it is on: two at once must not leave two names.
	if _, err := tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('trip_name:' || $1::text, 0))`, uid); err != nil {
		return err
	}
	had, err := tripNamesIn(ctx, tx, uid, t.StartedAt, t.EndedAt)
	if err != nil {
		return err
	}
	for _, n := range had {
		if _, ok := n.covered(t); !ok {
			continue
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM trip_names WHERE user_id = $1 AND vehicle_id = $2 AND started_at = $3 AND ended_at = $4`, uid, n.VehicleID, n.StartedAt, n.EndedAt); err != nil {
			return err
		}
	}
	if name != "" {
		if _, err := tx.ExecContext(ctx, upsertTripNameSQL, uid, t.VehicleID, t.StartedAt, t.EndedAt, name, now); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// tripNameRequest is the body of a rename; the name must be there, and empty takes it away.
type tripNameRequest struct {
	Name *string `json:"name"`
}

// rename serves PUT /api/ledger/trips/{id}/name {"name": "..."}: the trip's name in the caller's account. An empty name brings the dates back.
func (a *wholeTripAPI) rename(uid uuid.UUID, w http.ResponseWriter, r *http.Request) {
	if auth.IsImpersonating(r.Context()) {
		http.Error(w, "not available while viewing as another user", http.StatusForbidden)
		return
	}
	var body tripNameRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&body); err != nil || body.Name == nil {
		http.Error(w, "invalid json", http.StatusBadRequest)
		return
	}
	name, ok := cleanTripName(*body.Name)
	if !ok {
		http.Error(w, "a trip name is at most 80 characters of plain text", http.StatusBadRequest)
		return
	}
	trip, _, _, ok := a.find(uid, w, r)
	if !ok {
		return
	}
	if err := a.setName(r.Context(), uid, trip.Trip, name); err != nil {
		a.fail(w, r, "name", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"name": name})
}
