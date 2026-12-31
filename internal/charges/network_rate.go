package charges

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"math"

	"github.com/google/uuid"
)

// ErrRateSetChanged: the sessions, their figures or the rate are no longer the ones the person was shown.
var ErrRateSetChanged = errors.New("the sessions changed since they were shown")

// RateGroup sums one kind of session a rate would change: how many, what they cost now and what they would cost.
type RateGroup struct {
	Count  int     `json:"count"`
	Before float64 `json:"before"`
	After  float64 `json:"after"`
}

// RatePreview is what a network's saved rate would change. Typical and Unpriced are priced on a yes; Earlier (at the
// person's own earlier rate) only when they ask for those too. EarlierPrice is 0 when they were priced at more than one.
// Token names exactly this set, for ApplyNetworkRate.
type RatePreview struct {
	Typical      RateGroup `json:"typical"`
	Unpriced     RateGroup `json:"unpriced"`
	Earlier      RateGroup `json:"earlier"`
	EarlierPrice float64   `json:"earlier_price"`
	Token        string    `json:"token"`
}

// RateChoice is the person's answer. An empty Token applies without comparing (app versions that never showed a preview).
type RateChoice struct {
	Token   string
	Earlier bool
}

type rateRow struct {
	id, kind, source     string
	price, before, after float64
}

// rateRows is the one rule for which sessions a rate reaches; the preview and the update both read it. Never a price the
// person entered (free included), a Rivian bill, a receipt, a home charge or a session still being recorded (it ended
// within the last 30 minutes). Typical: priced from a typical public price for this network. Unpriced: a fast charge the
// detection put at it (slug is the first network with a slug in network_evidence, as the ledger's rate_slug). Earlier:
// priced at a rate of the person's own that is not this one.
func rateRows(ctx context.Context, tx *sql.Tx, userID uuid.UUID, slug, network string, price float64, lock string) ([]rateRow, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT id::text,
		       CASE cost_source WHEN 'observed_estimate' THEN 'typical' WHEN 'network_estimate' THEN 'earlier' ELSE 'unpriced' END,
		       COALESCE(cost_source, ''), COALESCE(price_per_kwh, 0)::float8, COALESCE(cost, 0)::float8,
		       round($4::numeric * energy_added_kwh::numeric, 4)::float8
		FROM charges
		WHERE user_id = $1
		  AND COALESCE(energy_added_kwh, 0) > 0
		  AND receipt_txn_id IS NULL
		  AND ended_at < NOW() - interval '30 minutes'
		  AND (
		        (cost_source = 'observed_estimate' AND network = $3)
		     OR (cost_source = 'network_estimate' AND network = $3 AND ABS(COALESCE(price_per_kwh, 0) - $4::numeric) >= 0.000001)
		     OR (COALESCE(cost_source, '') NOT IN ('user', 'rivian', 'home_rate', 'network_estimate', 'observed_estimate')
		         AND COALESCE(cost, 0) = 0
		         AND COALESCE(max_power_kw, 0) >= 50
		         AND energy_added_kwh >= 1
		         AND energy_added_kwh / (GREATEST(COALESCE(NULLIF(active_seconds, 0), EXTRACT(EPOCH FROM ended_at - started_at)), 1) / 3600.0) >= 20
		         AND (SELECT e->>'slug'
		                FROM jsonb_array_elements(COALESCE(network_evidence->'candidates', '[]'::jsonb)) WITH ORDINALITY AS t(e, i)
		               WHERE COALESCE(e->>'slug', '') <> ''
		               ORDER BY i LIMIT 1) = $2)
		      )
		ORDER BY id `+lock, userID, slug, network, price)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []rateRow
	for rows.Next() {
		var r rateRow
		if err := rows.Scan(&r.id, &r.kind, &r.source, &r.price, &r.before, &r.after); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func previewOf(set []rateRow, price float64) RatePreview {
	var p RatePreview
	h := sha256.New()
	fmt.Fprintf(h, "%.6f\n", price)
	prices := map[float64]bool{}
	for _, r := range set {
		fmt.Fprintf(h, "%s %s %.6f %.4f %.4f\n", r.id, r.kind, r.price, r.before, r.after)
		g := &p.Typical
		switch r.kind {
		case "unpriced":
			g = &p.Unpriced
		case "earlier":
			g = &p.Earlier
			prices[r.price] = true
			p.EarlierPrice = r.price
		}
		g.Count++
		g.Before = math.Round((g.Before+r.before)*1e4) / 1e4
		g.After = math.Round((g.After+r.after)*1e4) / 1e4
	}
	if len(prices) > 1 {
		p.EarlierPrice = 0
	}
	p.Token = hex.EncodeToString(h.Sum(nil)[:16])
	return p
}

// PreviewNetworkRate says what ApplyNetworkRate would change, and changes nothing.
func (s *Store) PreviewNetworkRate(ctx context.Context, slug, network string, pricePerKWh float64) (RatePreview, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return RatePreview{}, err
	}
	defer tx.Rollback() //nolint:errcheck // read only
	set, err := rateRows(ctx, tx, s.userID, slug, network, pricePerKWh, "")
	if err != nil {
		return RatePreview{}, err
	}
	return previewOf(set, pricePerKWh), nil
}

// ApplyNetworkRate prices the sessions of rateRows at the person's own rate: cost_source becomes network_estimate, the
// estimate's report is cleared, network_state stays as the detection set it ('estimated' when it set none). All or none: with a token that no longer
// names the set, ErrRateSetChanged and nothing is written. Each row notes what it held, so UndoNetworkRate can put it
// back. batch is "" when nothing was priced.
func (s *Store) ApplyNetworkRate(ctx context.Context, slug, network, currency string, pricePerKWh float64, choice RateChoice) (batch string, priced int64, err error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", 0, err
	}
	defer tx.Rollback() //nolint:errcheck // no-op after Commit
	set, err := rateRows(ctx, tx, s.userID, slug, network, pricePerKWh, "FOR UPDATE")
	if err != nil {
		return "", 0, err
	}
	if choice.Token != "" && choice.Token != previewOf(set, pricePerKWh).Token {
		return "", 0, ErrRateSetChanged
	}
	ids := make([]string, 0, len(set))
	for _, r := range set {
		if r.kind != "earlier" || choice.Earlier {
			ids = append(ids, r.id)
		}
	}
	if len(ids) == 0 {
		return "", 0, nil
	}
	batch = uuid.NewString()
	res, err := tx.ExecContext(ctx, `
		UPDATE charges
		SET network_evidence = COALESCE(network_evidence, '{}'::jsonb) || jsonb_build_object('rate', jsonb_build_object(
		        'batch', $5::text, 'to', $3::numeric, 'price', price_per_kwh, 'cost', cost, 'currency', currency, 'source', cost_source,
		        'network', network, 'state', network_state, 'month', estimate_month, 'url', estimate_url, 'legacy_cost', legacy_cost,
		        'legacy_price', legacy_price_per_kwh, 'own', own_charger_set_network)),
		    price_per_kwh = $3::numeric,
		    cost = round($3::numeric * energy_added_kwh::numeric, 4),
		    currency = $4,
		    network = $2,
		    own_charger_set_network = FALSE,
		    cost_source = 'network_estimate',
		    -- Never left empty: it is an estimate the person can confirm.
		    network_state = COALESCE(network_state, 'estimated'),
		    estimate_month = NULL,
		    estimate_url = NULL,
		    legacy_cost = NULL,
		    legacy_price_per_kwh = NULL,
		    updated_at = NOW()
		WHERE user_id = $1 AND id = ANY($6::uuid[])`, s.userID, network, pricePerKWh, currency, batch, ids)
	if err != nil {
		return "", 0, err
	}
	priced, _ = res.RowsAffected()
	return batch, priced, tx.Commit()
}

// UndoNetworkRate puts back what the sessions of one ApplyNetworkRate held. A session the person has since priced or
// confirmed, or Rivian has billed, is left as it is and counted. Both counts are 0 for a batch that is unknown or already undone.
func (s *Store) UndoNetworkRate(ctx context.Context, batch string) (undone, left int64, err error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, 0, err
	}
	defer tx.Rollback() //nolint:errcheck // no-op after Commit
	res, err := tx.ExecContext(ctx, `
		UPDATE charges
		SET price_per_kwh = (network_evidence->'rate'->>'price')::numeric,
		    cost = (network_evidence->'rate'->>'cost')::numeric,
		    currency = network_evidence->'rate'->>'currency',
		    cost_source = network_evidence->'rate'->>'source',
		    network_state = network_evidence->'rate'->>'state',
		    network = network_evidence->'rate'->>'network',
		    estimate_month = network_evidence->'rate'->>'month',
		    estimate_url = network_evidence->'rate'->>'url',
		    legacy_cost = (network_evidence->'rate'->>'legacy_cost')::numeric,
		    legacy_price_per_kwh = (network_evidence->'rate'->>'legacy_price')::numeric,
		    own_charger_set_network = COALESCE((network_evidence->'rate'->>'own')::boolean, FALSE),
		    network_evidence = NULLIF(network_evidence - 'rate', '{}'::jsonb),
		    updated_at = NOW()
		WHERE user_id = $1 AND network_evidence->'rate'->>'batch' = $2
		  AND cost_source = 'network_estimate'
		  AND network_state = COALESCE(network_evidence->'rate'->>'state', 'estimated')
		  AND receipt_txn_id IS NULL
		  AND ABS(price_per_kwh - (network_evidence->'rate'->>'to')::numeric) < 0.000001`, s.userID, batch)
	if err != nil {
		return 0, 0, err
	}
	undone, _ = res.RowsAffected()
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM charges WHERE user_id = $1 AND network_evidence->'rate'->>'batch' = $2`, s.userID, batch).Scan(&left); err != nil {
		return 0, 0, err
	}
	return undone, left, tx.Commit()
}
