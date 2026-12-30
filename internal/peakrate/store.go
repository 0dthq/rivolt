package peakrate

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/fence"
	"github.com/apohor/rivolt/internal/rivian"
)

// LatestFunc reads a vehicle's newest state from the monitor this pod runs (nil state: not this pod's).
type LatestFunc func(uid uuid.UUID, rivianID string) (*rivian.State, time.Time)

// PlanFunc reads an account's electricity settings.
type PlanFunc func(ctx context.Context, uid uuid.UUID) (Plan, bool, error)

type pgSource struct {
	db     *sql.DB
	latest LatestFunc
	plan   PlanFunc
	skip   uuid.UUID // the demo account: never evaluated
}

// NewSource reads candidates and records claims in Postgres.
func NewSource(db *sql.DB, latest LatestFunc, plan PlanFunc, skip uuid.UUID) Source {
	return &pgSource{db: db, latest: latest, plan: plan, skip: skip}
}

func (s *pgSource) Vehicles(ctx context.Context) ([]Vehicle, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT v.user_id, v.id, v.rivian_vehicle_id, COALESCE(v.pack_kwh, 0)
		  FROM vehicles v
		  JOIN users u ON u.id = v.user_id AND NOT u.disabled
		 WHERE v.user_id <> $1
		   AND v.rivian_vehicle_id <> ''
		   AND (EXISTS (SELECT 1 FROM push_subscriptions p WHERE p.user_id = v.user_id AND p.on_peak_rate)
		     OR EXISTS (SELECT 1 FROM push_apns_devices d WHERE d.user_id = v.user_id AND d.on_peak_rate))`, s.skip)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Vehicle
	for rows.Next() {
		var v Vehicle
		if err := rows.Scan(&v.UserID, &v.VehicleID, &v.RivianID, &v.PackKWh); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

func (s *pgSource) Plan(ctx context.Context, uid uuid.UUID) (Plan, bool, error) {
	return s.plan(ctx, uid)
}

func (s *pgSource) Latest(uid uuid.UUID, rivianID string) (*rivian.State, time.Time) {
	return s.latest(uid, rivianID)
}

func (s *pgSource) PluggedSince(ctx context.Context, uid, vehicleID uuid.UUID) (time.Time, bool, error) {
	var at time.Time
	err := s.db.QueryRowContext(ctx, `
		SELECT at FROM vehicle_state
		 WHERE user_id = $1 AND vehicle_id = $2 AND at > now() - interval '7 days'
		   AND NOT COALESCE(charger_status LIKE 'chrgr\_sts\_connected%' OR charging_state LIKE 'charging\_%', FALSE)
		 ORDER BY at DESC LIMIT 1`, uid, vehicleID).Scan(&at)
	if errors.Is(err, sql.ErrNoRows) {
		return time.Time{}, false, nil
	}
	if err != nil {
		return time.Time{}, false, err
	}
	return at, true, nil
}

func (s *pgSource) Claim(ctx context.Context, uid, vehicleID uuid.UUID, plugIn time.Time) (bool, error) {
	n, err := fence.Exec(ctx, s.db, `
		INSERT INTO peak_rate_alerts (user_id, vehicle_id, plugged_after)
		SELECT $1, $2, $3 WHERE `+fence.OK+`
		ON CONFLICT (vehicle_id, plugged_after) DO NOTHING`, uid, vehicleID, plugIn.UTC())
	if err != nil {
		return false, err
	}
	return n == 1, nil
}

func (s *pgSource) Prune(ctx context.Context, before time.Time) (int64, error) {
	res, err := s.db.ExecContext(ctx, `DELETE FROM peak_rate_alerts WHERE sent_at < $1`, before.UTC())
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}
