package api

import (
	"context"
	"database/sql"
	"log/slog"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/overnight"
	"github.com/apohor/rivolt/internal/rivian"
)

// The signed-in account's own past fast charges as a backup for an overnight stop (design key hotel_backup): a charger that no public listing
// has, but where this account's truck did charge. Private to the account: see overnight.OwnCharge.

type ownChargesKey struct{}

// withOwnCharges lets the overnight suggestions and the multi-day plan of this request look at the account's own fast charges. An admin who
// views another account gets none.
func withOwnCharges(ctx context.Context, d Deps, uid uuid.UUID) context.Context {
	if !designPreviewOn(d, hotelBackupKey) || auth.IsImpersonating(ctx) {
		return ctx
	}
	return context.WithValue(ctx, ownChargesKey{}, func(ctx context.Context) ([]overnight.OwnCharge, error) {
		return queryOwnCharges(ctx, d.SystemDB, uid) // system pool: it must see whether another account holds the truck
	})
}

// ownChargesFrom reads them; none when they are off or can't be read (the listed backup stands on its own).
func ownChargesFrom(ctx context.Context) []overnight.OwnCharge {
	load, _ := ctx.Value(ownChargesKey{}).(func(context.Context) ([]overnight.OwnCharge, error))
	if load == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	own, err := load(ctx)
	if err != nil {
		slog.WarnContext(ctx, "overnight backup: own fast charges not read", "err", err)
		return nil
	}
	return own
}

// queryOwnCharges lists the DC fast charges of one account that added real energy, latest first, at most 2000.
//
// It is empty for an account that holds a truck another account holds too: such a charge may be the other person's, and nothing recorded says
// who was driving. An import can sit under a made-up vehicle id, so the whole account counts, not the one vehicle.
//
// system must be the system pool. On the request pool the tenant policy hides the other holder's row and the truck would look unshared.
func queryOwnCharges(ctx context.Context, system *sql.DB, userID uuid.UUID) ([]overnight.OwnCharge, error) {
	if system == nil || userID == uuid.Nil {
		return nil, nil
	}
	rows, err := system.QueryContext(ctx, `
		SELECT c.lat, c.lon, c.started_at, c.max_power_kw, c.energy_added_kwh, COALESCE(c.active_seconds,0)::float8,
		       EXTRACT(EPOCH FROM c.ended_at - c.started_at)::float8
		FROM charges c
		WHERE c.user_id = $1
		  AND c.lat IS NOT NULL AND c.lon IS NOT NULL AND NOT (c.lat = 0 AND c.lon = 0)
		  AND c.max_power_kw >= $2 AND c.energy_added_kwh >= $3
		  AND COALESCE(c.metadata->>'energy_estimated', '') <> 'true'
		  AND NOT COALESCE(c.metadata ? 'shared_backfill', false) -- a repair copied it from another holder of the truck
		  AND NOT EXISTS (
		      SELECT 1 FROM vehicles mine
		      JOIN vehicles other ON other.rivian_vehicle_id = mine.rivian_vehicle_id AND other.user_id <> mine.user_id
		      WHERE mine.user_id = $1 AND mine.rivian_vehicle_id <> '')
		ORDER BY c.started_at DESC
		LIMIT 2000`, userID, rivian.DCFCMinKW, rivian.DCFCMinKWh)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []overnight.OwnCharge
	for rows.Next() {
		var c overnight.OwnCharge
		var kwh, active, span float64
		if err := rows.Scan(&c.Lat, &c.Lon, &c.At, &c.MaxPowerKW, &kwh, &active, &span); err != nil {
			return nil, err
		}
		if rivian.IsDCFCSession(c.MaxPowerKW, kwh, active, time.Duration(span*float64(time.Second))) {
			out = append(out, c)
		}
	}
	return out, rows.Err()
}
