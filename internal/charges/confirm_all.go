package charges

import (
	"context"

	"github.com/google/uuid"
)

// MaxConfirmAll is the most charges one request confirms.
const MaxConfirmAll = 200

// Shown is a charge as the person saw it when they asked for it to be confirmed.
type Shown struct {
	ID          string  `json:"id"`
	PricePerKWh float64 `json:"price_per_kwh"`
}

// ConfirmAll confirms every charge or none, as ConfirmNetwork does one. A charge is refused when it is no longer an open
// estimate at the price shown; with any refusal nothing is written and batch is "". batch is what UndoConfirmAll takes.
func (s *Store) ConfirmAll(ctx context.Context, shown []Shown) (batch string, refused []string, err error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", nil, err
	}
	defer tx.Rollback() //nolint:errcheck // no-op after Commit
	batch = uuid.NewString()
	for _, c := range shown {
		// "bulk" notes the batch and the state the row had, for UndoConfirmAll.
		res, err := tx.ExecContext(ctx, `
			UPDATE charges
			SET network_state = 'confirmed',
			    own_charger_set_network = FALSE,
			    network_evidence = COALESCE(network_evidence, '{}'::jsonb)
			        || CASE WHEN own_charger_set_network THEN '{"named_charger_network": true}'::jsonb ELSE '{}'::jsonb END
			        || jsonb_build_object('bulk', jsonb_build_object('id', $3::text, 'state', network_state)),
			    updated_at = NOW()
			WHERE user_id = $1 AND external_id = $2
			  AND cost_source IN ('network_estimate', 'observed_estimate')
			  AND (network_state IN ('estimated', 'needs_confirmation') OR (network_state IS NULL AND cost_source = 'network_estimate'))
			  AND `+NotInProgressSQL+`
			  AND ABS(price_per_kwh::numeric - $4::numeric) < 0.000001`, s.userID, c.ID, batch, c.PricePerKWh)
		if err != nil {
			return "", nil, err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			refused = append(refused, c.ID)
		}
	}
	if len(refused) > 0 {
		return "", refused, nil
	}
	return batch, nil, tx.Commit()
}

// UndoConfirmAll opens the charges of one ConfirmAll again, each in the state it had. A charge the person has since given
// their own price (or Rivian's bill has priced) is left as it is and counted; one they undid themselves has left the batch.
// The server's other writes to a row do not count. Both counts are 0 for a batch that is unknown or already undone.
func (s *Store) UndoConfirmAll(ctx context.Context, batch string) (undone, left int64, err error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, 0, err
	}
	defer tx.Rollback() //nolint:errcheck // no-op after Commit
	res, err := tx.ExecContext(ctx, `
		UPDATE charges
		SET network_state = network_evidence->'bulk'->>'state',
		    own_charger_set_network = COALESCE((network_evidence->>'named_charger_network')::boolean, FALSE),
		    network_evidence = NULLIF(network_evidence - 'bulk' - 'named_charger_network', '{}'::jsonb),
		    updated_at = NOW()
		WHERE user_id = $1 AND network_evidence->'bulk'->>'id' = $2
		  AND network_state = 'confirmed'
		  AND cost_source IN ('network_estimate', 'observed_estimate')`, s.userID, batch)
	if err != nil {
		return 0, 0, err
	}
	undone, _ = res.RowsAffected()
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM charges WHERE user_id = $1 AND network_evidence->'bulk'->>'id' = $2`, s.userID, batch).Scan(&left); err != nil {
		return 0, 0, err
	}
	return undone, left, tx.Commit()
}
