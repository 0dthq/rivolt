package charges

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"time"

	"github.com/google/uuid"
)

// Fast chargers a person named themselves. Nothing here leaves the account: the names and positions are read back only to their owner.

const (
	// OwnChargerM is how near a charge must be to a charger the person named to be the same one.
	OwnChargerM = 150.0
	// OwnChargerMinKW is the peak from which a charge counts as a fast charge worth a name (the site memory's own floor).
	OwnChargerMinKW = 50.0
	// ownChargersMax bounds one account's list.
	ownChargersMax = 300
)

// OwnCharger is one charger a person named. MaxPowerKW is the most seen there, so "at least".
type OwnCharger struct {
	ID         string    `json:"id"`
	Name       string    `json:"name"`
	Network    string    `json:"network,omitempty"`
	Lat        float64   `json:"lat"`
	Lon        float64   `json:"lon"`
	MaxPowerKW float64   `json:"max_power_kw,omitempty"`
	CreatedAt  time.Time `json:"created_at"`
	// Charges carry this name; Filled of them got it from "name the earlier ones too".
	Charges int `json:"charges"`
	Filled  int `json:"filled"`
}

// ChargerLink says which of the person's chargers a charge belongs to, or that they don't want to be asked about it.
type ChargerLink struct {
	OwnID string
	Skip  bool
	// Auto: the row holds no link; the name applies because the charge came after the person named a charger at this spot.
	Auto bool
}

// unnamedFast selects the charges a name may be put on: a fast charge away from home with a position and no name, network or billed place.
// $1 is the user, $2 the floor in kW.
const unnamedFast = `c.user_id = $1 AND c.own_charger_id IS NULL AND NOT c.own_charger_skip
		  AND COALESCE(c.max_power_kw, 0) >= $2 AND COALESCE(c.place, '') <> 'home'
		  AND COALESCE(rr.charger_name, '') = '' AND COALESCE(rr.vendor, '') = ''
		  AND c.lat IS NOT NULL AND c.lon IS NOT NULL AND (c.lat <> 0 OR c.lon <> 0)`

var (
	ErrNoCharge        = errors.New("charge not found")
	ErrNoOwnCharger    = errors.New("charger not found")
	ErrNoPosition      = errors.New("this charge has no position")
	ErrTooManyChargers = errors.New("too many named chargers")
)

// MetersBetween is the great-circle distance in metres.
func MetersBetween(lat1, lon1, lat2, lon2 float64) float64 {
	const r = 6371000.0
	rad := math.Pi / 180
	dLat, dLon := (lat2-lat1)*rad, (lon2-lon1)*rad
	a := math.Sin(dLat/2)*math.Sin(dLat/2) + math.Cos(lat1*rad)*math.Cos(lat2*rad)*math.Sin(dLon/2)*math.Sin(dLon/2)
	return 2 * r * math.Asin(math.Min(1, math.Sqrt(a)))
}

// ChargerLinks maps external id to the person's charger on it (held by the row, or Auto) or to "don't ask". "" for externalID means every
// charge. The list, the charge page, the counts and the export all read this, so they agree.
func (s *Store) ChargerLinks(ctx context.Context, externalID string) (map[string]ChargerLink, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT external_id, COALESCE(own_charger_id::text, ''), own_charger_skip
		FROM charges
		WHERE user_id = $1 AND ($2 = '' OR external_id = $2) AND (own_charger_id IS NOT NULL OR own_charger_skip)`, s.userID, externalID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]ChargerLink{}
	for rows.Next() {
		var id string
		var l ChargerLink
		if err := rows.Scan(&id, &l.OwnID, &l.Skip); err != nil {
			return nil, err
		}
		out[id] = l
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, s.autoLinks(ctx, externalID, out)
}

// autoLinks adds the charges made after the person named a charger at their spot, the nearest one winning. A charge with a network of its
// own only counts when it is the charger's.
func (s *Store) autoLinks(ctx context.Context, externalID string, out map[string]ChargerLink) error {
	rows, err := s.db.QueryContext(ctx, `
		SELECT c.external_id, o.id::text, c.lat, c.lon, o.lat, o.lon
		FROM charges c
		LEFT JOIN rivian_receipts rr ON rr.user_id = c.user_id AND rr.transaction_id = c.receipt_txn_id
		JOIN own_chargers o ON o.user_id = c.user_id AND c.started_at >= o.created_at
		  AND (COALESCE(c.network, '') = '' OR lower(c.network) = lower(o.network))
		  AND abs(o.lat - c.lat) < 0.01
		WHERE `+unnamedFast+` AND ($3 = '' OR c.external_id = $3)`, s.userID, OwnChargerMinKW, externalID)
	if err != nil {
		return err
	}
	defer rows.Close()
	best := map[string]float64{}
	for rows.Next() {
		var id, own string
		var la, lo, ola, olo float64
		if err := rows.Scan(&id, &own, &la, &lo, &ola, &olo); err != nil {
			return err
		}
		d := MetersBetween(la, lo, ola, olo)
		if prev, ok := best[id]; d > OwnChargerM || (ok && prev <= d) {
			continue
		}
		best[id], out[id] = d, ChargerLink{OwnID: own, Auto: true}
	}
	return rows.Err()
}

// OwnChargers lists the person's chargers with how many charges carry each name.
func (s *Store) OwnChargers(ctx context.Context) ([]OwnCharger, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT o.id::text, o.name, o.network, o.lat, o.lon, o.max_power_kw, o.created_at,
		       count(c.external_id), count(c.external_id) FILTER (WHERE c.own_charger_filled)
		FROM own_chargers o
		LEFT JOIN charges c ON c.user_id = o.user_id AND c.own_charger_id = o.id
		WHERE o.user_id = $1
		GROUP BY o.user_id, o.id
		ORDER BY lower(o.name), o.id`, s.userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []OwnCharger{}
	for rows.Next() {
		var o OwnCharger
		if err := rows.Scan(&o.ID, &o.Name, &o.Network, &o.Lat, &o.Lon, &o.MaxPowerKW, &o.CreatedAt, &o.Charges, &o.Filled); err != nil {
			return nil, err
		}
		out = append(out, o)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	auto := map[string]ChargerLink{}
	if err := s.autoLinks(ctx, "", auto); err != nil {
		return nil, err
	}
	for _, l := range auto {
		for i := range out {
			if out[i].ID == l.OwnID {
				out[i].Charges++
			}
		}
	}
	return out, nil
}

// NameRequest names the charger one charge used: an existing one of theirs (OwnID) or a new one (Name, Network).
type NameRequest struct {
	OwnID       string
	Name        string
	Network     string
	FillEarlier bool
}

// NameCharger puts the name on the charge and, when asked, on the earlier unnamed fast charges at the same spot. It never changes a price, a
// network already there, or a name already given. It returns the charger's id and how many earlier charges got the name.
func (s *Store) NameCharger(ctx context.Context, externalID string, req NameRequest) (string, int, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", 0, err
	}
	defer func() { _ = tx.Rollback() }()

	var lat, lon, kw float64
	var known string // the network the charge already has
	err = tx.QueryRowContext(ctx, `SELECT COALESCE(lat, 0), COALESCE(lon, 0), COALESCE(max_power_kw, 0), COALESCE(network, '') FROM charges
		WHERE user_id = $1 AND external_id = $2 FOR UPDATE`, s.userID, externalID).Scan(&lat, &lon, &kw, &known)
	if errors.Is(err, sql.ErrNoRows) {
		return "", 0, ErrNoCharge
	}
	if err != nil {
		return "", 0, err
	}
	if lat == 0 && lon == 0 {
		return "", 0, ErrNoPosition
	}

	id, network := req.OwnID, req.Network
	if id != "" {
		if _, err := uuid.Parse(id); err != nil {
			return "", 0, ErrNoOwnCharger
		}
		err = tx.QueryRowContext(ctx, `UPDATE own_chargers SET max_power_kw = GREATEST(max_power_kw, $3)
			WHERE user_id = $1 AND id = $2 RETURNING network`, s.userID, id, kw).Scan(&network)
		if errors.Is(err, sql.ErrNoRows) {
			return "", 0, ErrNoOwnCharger
		}
		if err != nil {
			return "", 0, err
		}
	} else {
		// A new charger takes the charge's network along, so later charges there with that network carry the name.
		if network == "" {
			network = known
		}
		var n int
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM own_chargers WHERE user_id = $1`, s.userID).Scan(&n); err != nil {
			return "", 0, err
		}
		if n >= ownChargersMax {
			return "", 0, ErrTooManyChargers
		}
		err = tx.QueryRowContext(ctx, `INSERT INTO own_chargers (user_id, name, network, lat, lon, max_power_kw)
			VALUES ($1, $2, $3, $4, $5, $6) RETURNING id::text`, s.userID, req.Name, network, lat, lon, kw).Scan(&id)
		if err != nil {
			return "", 0, err
		}
	}

	if err := s.linkCharge(ctx, tx, externalID, id, network, false); err != nil {
		return "", 0, err
	}
	filled := 0
	if req.FillEarlier {
		ids, err := s.earlierUnnamed(ctx, tx, externalID, lat, lon, "FOR UPDATE OF c")
		if err != nil {
			return "", 0, err
		}
		for _, other := range ids {
			if err := s.linkCharge(ctx, tx, other, id, network, true); err != nil {
				return "", 0, err
			}
		}
		filled = len(ids)
	}
	return id, filled, tx.Commit()
}

// linkCharge puts the charger on one charge. The network is filled only where the charge has none (or still holds what naming put there,
// which then goes with the name), and then the "which network?" question that was open for it is answered too.
func (s *Store) linkCharge(ctx context.Context, tx *sql.Tx, externalID, id, network string, filled bool) error {
	_, err := tx.ExecContext(ctx, `
		UPDATE charges
		SET own_charger_id = $3,
		    own_charger_skip = FALSE,
		    own_charger_filled = $5,
		    own_charger_set_network = (own_charger_set_network OR COALESCE(network, '') = '') AND $4 <> '',
		    own_charger_was_asking = own_charger_was_asking OR (COALESCE(network, '') = '' AND $4 <> '' AND COALESCE(network_state, '') = 'needs_confirmation'),
		    network_state = CASE WHEN COALESCE(network, '') = '' AND $4 <> '' AND network_state = 'needs_confirmation' THEN NULL ELSE network_state END,
		    network = CASE WHEN own_charger_set_network OR COALESCE(network, '') = '' THEN NULLIF($4, '') ELSE network END,
		    updated_at = NOW()
		WHERE user_id = $1 AND external_id = $2`, s.userID, externalID, id, network, filled)
	return err
}

type querier interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

// EarlierUnnamed counts the older fast charges at this charge's spot that have no name yet: what "name the earlier ones too" would fill.
func (s *Store) EarlierUnnamed(ctx context.Context, externalID string, lat, lon float64) (int, error) {
	ids, err := s.earlierUnnamed(ctx, s.db, externalID, lat, lon, "")
	return len(ids), err
}

// earlierUnnamed reads them; lock is the row lock clause, for the fill only.
func (s *Store) earlierUnnamed(ctx context.Context, q querier, externalID string, lat, lon float64, lock string) ([]string, error) {
	rows, err := q.QueryContext(ctx, `
		SELECT c.external_id, c.lat, c.lon
		FROM charges c
		LEFT JOIN rivian_receipts rr ON rr.user_id = c.user_id AND rr.transaction_id = c.receipt_txn_id
		WHERE `+unnamedFast+` AND COALESCE(c.network, '') = '' AND c.external_id <> $3
		  AND c.started_at < (SELECT started_at FROM charges WHERE user_id = $1 AND external_id = $3)
		`+lock, s.userID, OwnChargerMinKW, externalID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id string
		var la, lo float64
		if err := rows.Scan(&id, &la, &lo); err != nil {
			return nil, err
		}
		if MetersBetween(lat, lon, la, lo) <= OwnChargerM {
			out = append(out, id)
		}
	}
	return out, rows.Err()
}

// SkipChargerQuestion records that the person does not want to be asked about this charge again.
func (s *Store) SkipChargerQuestion(ctx context.Context, externalID string) error {
	res, err := s.db.ExecContext(ctx, `UPDATE charges SET own_charger_skip = TRUE, updated_at = NOW()
		WHERE user_id = $1 AND external_id = $2`, s.userID, externalID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNoCharge
	}
	return nil
}

// EditOwnCharger renames a charger. A new network also replaces the one naming had filled in, never one the person set on a charge.
func (s *Store) EditOwnCharger(ctx context.Context, id, name, network string) error {
	return s.ownChargerTx(ctx, id, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `UPDATE own_chargers SET name = $3, network = $4 WHERE user_id = $1 AND id = $2`, s.userID, id, name, network); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `UPDATE charges SET network = NULLIF($3, ''), own_charger_set_network = ($3 <> ''), updated_at = NOW()
			WHERE user_id = $1 AND own_charger_id = $2 AND own_charger_set_network`, s.userID, id, network)
		return err
	})
}

// UnfillOwnCharger takes the name off the charges "name the earlier ones too" filled, and returns how many.
func (s *Store) UnfillOwnCharger(ctx context.Context, id string) (int, error) {
	n := 0
	err := s.ownChargerTx(ctx, id, func(tx *sql.Tx) error {
		var err error
		n, err = s.unlink(ctx, tx, id, true)
		return err
	})
	return n, err
}

// DeleteOwnCharger forgets a charger and takes its name off every charge.
func (s *Store) DeleteOwnCharger(ctx context.Context, id string) error {
	return s.ownChargerTx(ctx, id, func(tx *sql.Tx) error {
		if _, err := s.unlink(ctx, tx, id, false); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM own_chargers WHERE user_id = $1 AND id = $2`, s.userID, id)
		return err
	})
}

func (s *Store) unlink(ctx context.Context, tx *sql.Tx, id string, filledOnly bool) (int, error) {
	res, err := tx.ExecContext(ctx, `
		UPDATE charges
		SET own_charger_id = NULL,
		    own_charger_filled = FALSE,
		    network = CASE WHEN own_charger_set_network THEN NULL ELSE network END,
		    -- The "which network?" question naming answered opens again only if the charge is left without a network, and the person or
		    -- a bill has not priced it since.
		    network_state = CASE WHEN own_charger_was_asking AND (own_charger_set_network OR COALESCE(network, '') = '') AND network_state IS NULL
		                              AND COALESCE(cost_source, '') NOT IN ('user', 'rivian') AND COALESCE(receipt_txn_id, '') = ''
		                         THEN 'needs_confirmation' ELSE network_state END,
		    own_charger_set_network = FALSE,
		    own_charger_was_asking = FALSE,
		    updated_at = NOW()
		WHERE user_id = $1 AND own_charger_id = $2 AND (NOT $3 OR own_charger_filled)`, s.userID, id, filledOnly)
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	return int(n), nil
}

// ownChargerTx runs f in a transaction that holds the person's charger.
func (s *Store) ownChargerTx(ctx context.Context, id string, f func(*sql.Tx) error) error {
	if _, err := uuid.Parse(id); err != nil {
		return ErrNoOwnCharger
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	var one int
	err = tx.QueryRowContext(ctx, `SELECT 1 FROM own_chargers WHERE user_id = $1 AND id = $2 FOR UPDATE`, s.userID, id).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNoOwnCharger
	}
	if err != nil {
		return err
	}
	if err := f(tx); err != nil {
		return err
	}
	return tx.Commit()
}
