package charges

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

// HostGuess is what was found around a charge's spot: up to a few business names, best first, and whether the first is near enough to be
// called probable.
type HostGuess struct {
	Names  []string `json:"names"`
	Likely bool     `json:"likely,omitempty"`
}

// StoredHostGuess reads the answer of an earlier lookup; ok=false when there was none.
func (s *Store) StoredHostGuess(ctx context.Context, externalID string) (HostGuess, bool, error) {
	var raw []byte
	err := s.db.QueryRowContext(ctx, `SELECT own_charger_hosts FROM charges WHERE user_id = $1 AND external_id = $2`, s.userID, externalID).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && raw == nil) {
		return HostGuess{}, false, nil
	}
	if err != nil {
		return HostGuess{}, false, err
	}
	var g HostGuess
	if err := json.Unmarshal(raw, &g); err != nil {
		return HostGuess{}, false, nil // unreadable: look again
	}
	return g, true, nil
}

// SaveHostGuess keeps a lookup's answer with the charge.
func (s *Store) SaveHostGuess(ctx context.Context, externalID string, g HostGuess) error {
	raw, err := json.Marshal(g)
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, `UPDATE charges SET own_charger_hosts = $3::jsonb WHERE user_id = $1 AND external_id = $2`, s.userID, externalID, string(raw))
	return err
}
