package triptomorrow

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"github.com/google/uuid"
)

type pgSource struct {
	db        *sql.DB
	skip      uuid.UUID // the demo account: never evaluated
	defaultOn string    // SQL TRUE or FALSE: a device that never touched the switch
}

// NewSource reads trips and trucks and records claims in Postgres.
func NewSource(db *sql.DB, skip uuid.UUID, defaultOn string) Source {
	return &pgSource{db: db, skip: skip, defaultOn: defaultOn}
}

func (s *pgSource) Trips(ctx context.Context, now time.Time) ([]Trip, error) {
	// The window is on the date as written; Due decides on the start's clock.
	from, to := now.UTC().AddDate(0, 0, -1).Format(time.DateOnly), now.UTC().AddDate(0, 0, 2).Format(time.DateOnly)
	rows, err := s.db.QueryContext(ctx, fmt.Sprintf(`
		SELECT t.user_id, t.id, t.inputs, t.plan
		  FROM saved_trips t
		  JOIN users u ON u.id = t.user_id AND NOT u.disabled
		 WHERE t.user_id <> $1 AND t.plan IS NOT NULL
		   AND left(COALESCE(NULLIF(t.inputs->>'departure_local', ''), t.inputs->>'departure_at'), 10) BETWEEN $2 AND $3
		   AND (EXISTS (SELECT 1 FROM push_subscriptions p WHERE p.user_id = t.user_id AND COALESCE(p.on_trip_tomorrow, %[1]s))
		     OR EXISTS (SELECT 1 FROM push_apns_devices d WHERE d.user_id = t.user_id AND COALESCE(d.on_trip_tomorrow, %[1]s)))`,
		s.defaultOn), s.skip, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Trip
	for rows.Next() {
		var t Trip
		if err := rows.Scan(&t.UserID, &t.TripID, &t.Inputs, &t.Plan); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// Trucks is one row per vehicle: its newest recorded state of the last day, and its newest position of the last month.
func (s *pgSource) Trucks(ctx context.Context, uid uuid.UUID) ([]Truck, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT r.at, COALESCE(r.battery_level_pct, 0), COALESCE(r.charge_limit_pct, 0),
		       COALESCE(r.charger_status LIKE 'chrgr_sts_connected%'
		         OR r.charging_state IN ('charging_active', 'charging_connecting', 'charging_scheduled')
		         -- A finished session says the cable is in only without a charger status, and never on an R2 (api nowStateCase).
		         OR (COALESCE(r.charger_status, '') = '' AND upper(COALESCE(v.model, '')) <> 'R2' AND r.charging_state = 'charging_complete'), FALSE),
		       p.lat, p.lon
		  FROM vehicles v
		  LEFT JOIN LATERAL (SELECT at, battery_level_pct, charge_limit_pct, charger_status, charging_state FROM vehicle_state
		                      WHERE user_id = v.user_id AND vehicle_id = v.id AND battery_level_pct > 0 AND at > now() - interval '24 hours'
		                      ORDER BY at DESC LIMIT 1) r ON TRUE
		  LEFT JOIN LATERAL (SELECT lat, lon FROM vehicle_state
		                      WHERE user_id = v.user_id AND vehicle_id = v.id AND (lat <> 0 OR lon <> 0) AND at > now() - interval '30 days'
		                      ORDER BY at DESC LIMIT 1) p ON TRUE
		 WHERE v.user_id = $1 AND v.rivian_vehicle_id <> ''`, uid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Truck
	for rows.Next() {
		var at sql.NullTime
		var lat, lon sql.NullFloat64
		var t Truck
		if err := rows.Scan(&at, &t.BatteryPct, &t.LimitPct, &t.PluggedIn, &lat, &lon); err != nil {
			return nil, err
		}
		t.At, t.Lat, t.Lon, t.HasPos = at.Time, lat.Float64, lon.Float64, lat.Valid && lon.Valid
		out = append(out, t)
	}
	return out, rows.Err()
}

// Claim is atomic across pods: the first insert for a departure wins.
func (s *pgSource) Claim(ctx context.Context, uid, tripID uuid.UUID, departAt time.Time) (bool, error) {
	res, err := s.db.ExecContext(ctx, `
		INSERT INTO trip_tomorrow_alerts (user_id, saved_trip_id, depart_at) VALUES ($1, $2, $3)
		ON CONFLICT (saved_trip_id, depart_at) DO NOTHING`, uid, tripID, departAt.UTC())
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

func (s *pgSource) Prune(ctx context.Context, before time.Time) (int64, error) {
	res, err := s.db.ExecContext(ctx, `DELETE FROM trip_tomorrow_alerts WHERE sent_at < $1`, before.UTC())
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}
