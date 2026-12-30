package nextstop

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/fence"
	"github.com/apohor/rivolt/internal/rivian"
)

// Once per stop per charge: a stop alerted this recently is the same charge.
const sameCharge = 12 * time.Hour

// LatestFunc reads a vehicle's newest state from the monitor this pod runs (nil state: not this pod's).
type LatestFunc func(uid uuid.UUID, rivianID string) (*rivian.State, time.Time)

// Store is the switch per saved trip and the record of what was sent.
type Store struct{ db *sql.DB }

// NewStore wraps the pool.
func NewStore(db *sql.DB) *Store { return &Store{db: db} }

// Switched says whether the user's trip has the switch on.
func (s *Store) Switched(ctx context.Context, uid, tripID uuid.UUID) (time.Time, bool, error) {
	var at time.Time
	err := s.db.QueryRowContext(ctx, `SELECT enabled_at FROM next_stop_switches WHERE user_id = $1 AND saved_trip_id = $2`, uid, tripID).Scan(&at)
	if errors.Is(err, sql.ErrNoRows) {
		return time.Time{}, false, nil
	}
	return at, err == nil, err
}

// Set turns the switch of the user's own trip on (from now) or off.
func (s *Store) Set(ctx context.Context, uid, tripID uuid.UUID, on bool) error {
	if !on {
		_, err := s.db.ExecContext(ctx, `DELETE FROM next_stop_switches WHERE user_id = $1 AND saved_trip_id = $2`, uid, tripID)
		return err
	}
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO next_stop_switches (saved_trip_id, user_id)
		SELECT id, user_id FROM saved_trips WHERE user_id = $1 AND id = $2
		ON CONFLICT (saved_trip_id) DO UPDATE SET enabled_at = now()`, uid, tripID)
	return err
}

type pgSource struct {
	*Store
	latest LatestFunc
	skip   uuid.UUID // the demo account: never evaluated
}

// NewSource reads watches and records claims in Postgres.
func NewSource(db *sql.DB, latest LatestFunc, skip uuid.UUID) Source {
	return &pgSource{Store: NewStore(db), latest: latest, skip: skip}
}

func (s *pgSource) Watches(ctx context.Context) ([]Watch, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT w.user_id, w.saved_trip_id, v.id, v.rivian_vehicle_id, t.plan, w.enabled_at
		  FROM next_stop_switches w
		  JOIN users u ON u.id = w.user_id AND NOT u.disabled
		  JOIN saved_trips t ON t.id = w.saved_trip_id AND t.user_id = w.user_id AND t.plan IS NOT NULL
		  JOIN vehicles v ON v.user_id = w.user_id AND v.rivian_vehicle_id <> ''
		 WHERE w.user_id <> $1`, s.skip)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Watch
	for rows.Next() {
		var w Watch
		if err := rows.Scan(&w.UserID, &w.TripID, &w.VehicleID, &w.RivianID, &w.Plan, &w.EnabledAt); err != nil {
			return nil, err
		}
		out = append(out, w)
	}
	return out, rows.Err()
}

func (s *pgSource) Latest(uid uuid.UUID, rivianID string) (*rivian.State, time.Time) {
	return s.latest(uid, rivianID)
}

func (s *pgSource) Drop(ctx context.Context, uid, tripID uuid.UUID, enabledAt time.Time) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM next_stop_switches WHERE user_id = $1 AND saved_trip_id = $2 AND enabled_at = $3`, uid, tripID, enabledAt)
	return err
}

func (s *pgSource) Short(ctx context.Context, uid, tripID uuid.UUID, stopKey string) error {
	_, err := fence.Exec(ctx, s.db, `
		INSERT INTO next_stop_alerts (user_id, saved_trip_id, stop_key, short_at)
		SELECT $1, $2, $3, now() WHERE `+fence.OK+`
		ON CONFLICT (saved_trip_id, stop_key) DO UPDATE SET short_at = now()`, uid, tripID, stopKey)
	return err
}

func (s *pgSource) Claim(ctx context.Context, uid, tripID uuid.UUID, stopKey string) (bool, error) {
	n, err := fence.Exec(ctx, s.db, `
		UPDATE next_stop_alerts SET sent_at = now()
		 WHERE user_id = $1 AND saved_trip_id = $2 AND stop_key = $3 AND `+fence.OK+`
		   AND short_at > now() - make_interval(secs => $4)
		   AND (sent_at IS NULL OR sent_at < now() - make_interval(secs => $4))`, uid, tripID, stopKey, sameCharge.Seconds())
	if err != nil {
		return false, err
	}
	return n == 1, nil
}
