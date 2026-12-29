package charges

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
)

// OwnChargerBackup is one named charger in a backup file, with the charges that carry it by their link (not the later ones it names by
// place, which need none).
type OwnChargerBackup struct {
	ID         string              `json:"id"`
	Name       string              `json:"name"`
	Network    string              `json:"network,omitempty"`
	Lat        float64             `json:"lat"`
	Lon        float64             `json:"lon"`
	MaxPowerKW float64             `json:"max_power_kw,omitempty"`
	CreatedAt  time.Time           `json:"created_at"`
	Links      []OwnChargerLinkRow `json:"links"`
}

// OwnChargerLinkRow is one charge that carries the name, and what naming changed on it.
type OwnChargerLinkRow struct {
	ChargeID   string `json:"charge_id"`
	Filled     bool   `json:"filled,omitempty"`
	SetNetwork bool   `json:"set_network,omitempty"`
	WasAsking  bool   `json:"was_asking,omitempty"`
}

// BackupOwnChargers reads the person's named chargers with their links, and the charges they asked not to be asked about.
func (s *Store) BackupOwnChargers(ctx context.Context) ([]OwnChargerBackup, []string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id::text, name, network, lat, lon, max_power_kw, created_at FROM own_chargers
		WHERE user_id = $1 ORDER BY created_at, id`, s.userID)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	out := []OwnChargerBackup{}
	at := map[string]int{}
	for rows.Next() {
		o := OwnChargerBackup{Links: []OwnChargerLinkRow{}}
		if err := rows.Scan(&o.ID, &o.Name, &o.Network, &o.Lat, &o.Lon, &o.MaxPowerKW, &o.CreatedAt); err != nil {
			return nil, nil, err
		}
		at[o.ID] = len(out)
		out = append(out, o)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	links, err := s.db.QueryContext(ctx, `SELECT external_id, COALESCE(own_charger_id::text, ''), own_charger_filled, own_charger_set_network,
		own_charger_was_asking, own_charger_skip FROM charges WHERE user_id = $1 AND (own_charger_id IS NOT NULL OR own_charger_skip) ORDER BY started_at, external_id`, s.userID)
	if err != nil {
		return nil, nil, err
	}
	defer links.Close()
	skips := []string{}
	for links.Next() {
		var l OwnChargerLinkRow
		var own string
		var skip bool
		if err := links.Scan(&l.ChargeID, &own, &l.Filled, &l.SetNetwork, &l.WasAsking, &skip); err != nil {
			return nil, nil, err
		}
		if i, ok := at[own]; ok {
			out[i].Links = append(out[i].Links, l)
		}
		if skip {
			skips = append(skips, l.ChargeID)
		}
	}
	return out, skips, links.Err()
}

// RestoreOwnCharger puts a charger from a backup back and links its charges again; a charge that has a charger by now keeps it. The
// charges themselves must be there already.
func (s *Store) RestoreOwnCharger(ctx context.Context, o OwnChargerBackup) error {
	if _, err := uuid.Parse(o.ID); err != nil {
		return ErrNoOwnCharger
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	var n int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM own_chargers WHERE user_id = $1 AND id <> $2`, s.userID, o.ID).Scan(&n); err != nil {
		return err
	}
	if n >= ownChargersMax {
		return ErrTooManyChargers
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO own_chargers (user_id, id, name, network, lat, lon, max_power_kw, created_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		ON CONFLICT (user_id, id) DO UPDATE SET name = EXCLUDED.name, network = EXCLUDED.network, lat = EXCLUDED.lat, lon = EXCLUDED.lon,
			max_power_kw = EXCLUDED.max_power_kw, created_at = EXCLUDED.created_at`,
		s.userID, o.ID, o.Name, o.Network, o.Lat, o.Lon, o.MaxPowerKW, o.CreatedAt)
	if err != nil {
		return err
	}
	for _, l := range o.Links {
		if _, err := tx.ExecContext(ctx, `UPDATE charges SET own_charger_id = $3, own_charger_filled = $4, own_charger_set_network = $5,
			own_charger_was_asking = $6, own_charger_skip = FALSE, updated_at = NOW()
			WHERE user_id = $1 AND external_id = $2 AND own_charger_id IS NULL`,
			s.userID, l.ChargeID, o.ID, l.Filled, l.SetNetwork, l.WasAsking); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// RestoreSkip is SkipChargerQuestion for a backup: a charge that is not there is left alone.
func (s *Store) RestoreSkip(ctx context.Context, externalID string) error {
	if err := s.SkipChargerQuestion(ctx, externalID); err != nil && !errors.Is(err, ErrNoCharge) {
		return err
	}
	return nil
}
