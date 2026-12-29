package trips

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
)

// KeptVersions is how many earlier versions of one trip are kept. More than one: a page that stores something wrong twice must not push the
// good one out.
const KeptVersions = 5

// ErrChanged is returned when the caller changes a trip from another version than the stored one. The stored trip comes with it.
var ErrChanged = errors.New("trips: changed since it was opened")

// Version is what a saved trip held before it was overwritten, without its plan and advice.
type Version struct {
	ID         uuid.UUID       `json:"id"`
	Name       string          `json:"name"`
	Inputs     json.RawMessage `json:"inputs"` // the page names its places, days and departure
	Plan       *PlanSize       `json:"plan,omitempty"`
	SavedAt    time.Time       `json:"saved_at"`
	ReplacedAt time.Time       `json:"replaced_at"`
}

// PlanSize tells two versions between the same places apart: how far the plan drives and how often it charges.
type PlanSize struct {
	Meters        float64 `json:"meters"`
	ChargingStops int     `json:"charging_stops"`
}

// sizeOf reads a stored plan, of one day or by days. Nil when there is none, or none it can read.
func sizeOf(plan []byte) *PlanSize {
	type onePlan struct {
		Routes []struct {
			TotalDriveDistanceMeters float64
			Waypoints                []struct{ WaypointType string }
		}
	}
	var p struct {
		onePlan
		Days []struct {
			Plan onePlan `json:"plan"`
		} `json:"days"`
	}
	if len(plan) == 0 || json.Unmarshal(plan, &p) != nil {
		return nil
	}
	parts := []onePlan{p.onePlan}
	if len(p.Days) > 0 {
		parts = parts[:0]
		for _, d := range p.Days {
			parts = append(parts, d.Plan)
		}
	}
	var out PlanSize
	for _, one := range parts {
		if len(one.Routes) == 0 {
			return nil
		}
		r := one.Routes[0]
		out.Meters += r.TotalDriveDistanceMeters
		for _, w := range r.Waypoints {
			switch strings.ToUpper(w.WaypointType) {
			case "ORIGIN", "DESTINATION", "WAYPOINT", "OTHER": // the last two: a stop the person added (web: isChargingWaypoint)
			default:
				out.ChargingStops++
			}
		}
	}
	return &out
}

// Fingerprint names the content of a trip: name, inputs, plan and advice as Postgres gives them back. It is worked out from the row, so it also
// tells of a write by an image that knows nothing of versions, and storing the same content again leaves it as it was (updated_at moves then).
// Only for a trip read from the store: what a client sent is spelled differently (canonical).
func (t *SavedTrip) Fingerprint() string {
	h := sha256.New()
	part := func(b []byte) {
		var n [8]byte
		binary.BigEndian.PutUint64(n[:], uint64(len(b)))
		h.Write(n[:])
		h.Write(b)
	}
	part([]byte(t.Name))
	for _, j := range []json.RawMessage{t.Inputs, t.Plan, t.Advice} {
		if len(j) == 0 || string(j) == "null" { // no plan, however it is stored
			h.Write([]byte{0})
			continue
		}
		h.Write([]byte{1})
		part(j)
	}
	return hex.EncodeToString(h.Sum(nil)[:16])
}

// lockUser serialises one account's saves to the end of the transaction, and comes before any lock on a trip. The account's row is first: deleting
// the account locks it and then the trips, and a kept version needs it for its foreign key, so a save that held a trip by then would deadlock with
// the delete. ErrNotFound when the account is gone.
func lockUser(ctx context.Context, tx *sql.Tx, userID uuid.UUID) error {
	var one int
	err := tx.QueryRowContext(ctx, `SELECT 1 FROM users WHERE id = $1 FOR KEY SHARE`, userID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('saved_trips:' || $1::text, 0))`, userID)
	return err
}

// canonical is the trip as it would read back from the store.
func canonical(ctx context.Context, tx *sql.Tx, name string, inputs, plan, advice json.RawMessage) (*SavedTrip, error) {
	t := SavedTrip{Name: name}
	var p, a []byte
	err := tx.QueryRowContext(ctx, `SELECT $1::jsonb, $2::jsonb, $3::jsonb`, []byte(inputs), nilIfEmpty(plan), nilIfEmpty(advice)).Scan(&t.Inputs, &p, &a)
	t.Plan, t.Advice = p, a
	return &t, err
}

// keepReplaced stores what the trip held before (was) when now holds something else, and drops the oldest past KeptVersions. It returns the id of
// the version kept, or nil when the content is the same. Runs in the transaction that overwrote the trip.
func keepReplaced(ctx context.Context, tx *sql.Tx, userID uuid.UUID, was, now *SavedTrip) (*uuid.UUID, error) {
	if was.Fingerprint() == now.Fingerprint() {
		return nil, nil
	}
	var id uuid.UUID
	if err := tx.QueryRowContext(ctx, `
		INSERT INTO saved_trip_versions (user_id, trip_id, name, inputs, plan, advice, saved_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7)
		RETURNING id`,
		userID, was.ID, was.Name, []byte(was.Inputs), nilIfEmpty(WithoutOwnCharges(was.Plan)), nilIfEmpty(was.Advice), was.UpdatedAt,
	).Scan(&id); err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, `
		DELETE FROM saved_trip_versions
		 WHERE user_id = $1 AND trip_id = $2
		   AND id NOT IN (SELECT id FROM saved_trip_versions WHERE user_id = $1 AND trip_id = $2 ORDER BY replaced_at DESC, id LIMIT $3)`,
		userID, was.ID, KeptVersions); err != nil {
		return nil, err
	}
	return &id, nil
}

// newestKept is the newest earlier version of a trip, nil when it has none.
func newestKept(ctx context.Context, tx *sql.Tx, userID, tripID uuid.UUID) (*SavedTrip, error) {
	t, err := scanRow(tx.QueryRowContext(ctx, `
		SELECT id, name, inputs, plan, advice, saved_at, saved_at
		  FROM saved_trip_versions WHERE user_id = $1 AND trip_id = $2
		 ORDER BY replaced_at DESC, id LIMIT 1`, userID, tripID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return &t, err
}

// forUpdate reads the trip and holds its row to the end of the transaction, also against an image that takes no lockUser.
func forUpdate(ctx context.Context, tx *sql.Tx, userID, id uuid.UUID) (*SavedTrip, error) {
	t, err := scanRow(tx.QueryRowContext(ctx, `
		SELECT id, name, inputs, plan, advice, created_at, updated_at
		  FROM saved_trips WHERE user_id = $1 AND id = $2 FOR UPDATE`, userID, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return &t, err
}

func overwrite(ctx context.Context, tx *sql.Tx, userID, id uuid.UUID, name string, inputs, plan, advice json.RawMessage) (*SavedTrip, error) {
	t, err := scanRow(tx.QueryRowContext(ctx, `
		UPDATE saved_trips
		   SET name = $3, inputs = $4, plan = $5, advice = $6, updated_at = NOW()
		 WHERE user_id = $1 AND id = $2
		RETURNING id, name, inputs, plan, advice, created_at, updated_at`,
		userID, id, name, []byte(inputs), nilIfEmpty(plan), nilIfEmpty(advice)))
	return &t, err
}

// Update overwrites name + inputs + plan + advice of a trip and keeps what it held before; previous is that version's id, nil when nothing
// changed. base is the Fingerprint of the trip the change was made from: when another one is stored by now, nothing is written and the stored trip
// comes back with ErrChanged. An empty base (the app, a page opened before this) overwrites whatever is there. ErrNotFound when the id is not this
// user's.
func (s *Store) Update(ctx context.Context, id uuid.UUID, base, name string, inputs, plan, advice json.RawMessage) (t *SavedTrip, previous *uuid.UUID, err error) {
	plan = WithoutOwnCharges(plan)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = tx.Rollback() }()
	if err := lockUser(ctx, tx, s.userID); err != nil {
		return nil, nil, err
	}
	was, err := forUpdate(ctx, tx, s.userID, id)
	if err != nil {
		return nil, nil, err
	}
	if base != "" && base != was.Fingerprint() {
		sent, err := canonical(ctx, tx, name, inputs, plan, advice)
		if err != nil {
			return nil, nil, err
		}
		if sent.Fingerprint() != was.Fingerprint() {
			return was, nil, ErrChanged
		}
		// The same content is stored already: a save whose answer got lost, sent again. It can still be undone.
		kept, err := newestKept(ctx, tx, s.userID, id)
		if err != nil {
			return nil, nil, err
		}
		if kept != nil && kept.Fingerprint() == base {
			previous = &kept.ID
		}
		return was, previous, nil
	}
	if t, err = overwrite(ctx, tx, s.userID, id, name, inputs, plan, advice); err != nil {
		return nil, nil, err
	}
	if previous, err = keepReplaced(ctx, tx, s.userID, was, t); err != nil {
		return nil, nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, nil, err
	}
	return t, previous, nil
}

// Restore puts an earlier version of a trip back. What the trip held becomes a version itself (previous), so this can be undone the same way; the
// one put back is no longer an earlier one. base is as in Update, and required. ErrNotFound when the trip or the version is not there.
func (s *Store) Restore(ctx context.Context, id, versionID uuid.UUID, base string) (t *SavedTrip, previous *uuid.UUID, err error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = tx.Rollback() }()
	if err := lockUser(ctx, tx, s.userID); err != nil {
		return nil, nil, err
	}
	was, err := forUpdate(ctx, tx, s.userID, id)
	if err != nil {
		return nil, nil, err
	}
	if base != was.Fingerprint() {
		return was, nil, ErrChanged
	}
	v, err := scanRow(tx.QueryRowContext(ctx, `
		DELETE FROM saved_trip_versions WHERE user_id = $1 AND trip_id = $2 AND id = $3
		RETURNING id, name, inputs, plan, advice, saved_at, saved_at`, s.userID, id, versionID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil, ErrNotFound
	}
	if err != nil {
		return nil, nil, err
	}
	if t, err = overwrite(ctx, tx, s.userID, id, v.Name, v.Inputs, v.Plan, v.Advice); err != nil {
		return nil, nil, err
	}
	if previous, err = keepReplaced(ctx, tx, s.userID, was, t); err != nil {
		return nil, nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, nil, err
	}
	return t, previous, nil
}

// Versions lists the earlier versions of a trip, newest first. ErrNotFound when the trip is not this user's.
func (s *Store) Versions(ctx context.Context, id uuid.UUID) ([]Version, error) {
	if _, err := s.Get(ctx, id); err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, name, inputs, plan, saved_at, replaced_at FROM saved_trip_versions
		 WHERE user_id = $1 AND trip_id = $2 ORDER BY replaced_at DESC, id`, s.userID, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Version{}
	for rows.Next() {
		var v Version
		var in, plan []byte
		if err := rows.Scan(&v.ID, &v.Name, &in, &plan, &v.SavedAt, &v.ReplacedAt); err != nil {
			return nil, err
		}
		v.Inputs, v.Plan = in, sizeOf(plan)
		out = append(out, v)
	}
	return out, rows.Err()
}

// PutFromBackup stores a trip from a backup file under its name. A trip that has the name is overwritten, and what it held is kept.
func (s *Store) PutFromBackup(ctx context.Context, name string, inputs, plan, advice json.RawMessage, createdAt, updatedAt time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	// Not the row alone: with no trip of that name yet there is none to hold, and one created meanwhile would be overwritten with nothing kept.
	if err := lockUser(ctx, tx, s.userID); err != nil {
		return err
	}
	was, err := scanRow(tx.QueryRowContext(ctx, `
		SELECT id, name, inputs, plan, advice, created_at, updated_at
		  FROM saved_trips WHERE user_id = $1 AND name = $2 FOR UPDATE`, s.userID, name))
	had := err == nil
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	now, err := scanRow(tx.QueryRowContext(ctx, `
		INSERT INTO saved_trips (user_id, name, inputs, plan, advice, created_at, updated_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7)
		ON CONFLICT (user_id, name) DO UPDATE SET inputs = EXCLUDED.inputs, plan = EXCLUDED.plan,
		       advice = EXCLUDED.advice, created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at
		RETURNING id, name, inputs, plan, advice, created_at, updated_at`,
		s.userID, name, []byte(inputs), nilIfEmpty(WithoutOwnCharges(plan)), nilIfEmpty(advice), createdAt, updatedAt))
	if err != nil {
		return err
	}
	if had {
		if _, err := keepReplaced(ctx, tx, s.userID, &was, &now); err != nil {
			return err
		}
	}
	return tx.Commit()
}
