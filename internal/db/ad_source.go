package db

import (
	"context"
	"database/sql"
	"errors"

	"github.com/google/uuid"
)

// AdSource is what is kept about an Apple ad for an account (migration 0157).
type AdSource struct {
	FromAd     bool
	CampaignID *int64
	KeywordID  *int64
}

// An account is asked about once: made in the iPhone app within the last day. A signup under Do Not Track has client unknown, so
// it is never asked.
const adSourceOpen = `id = $1 AND signup_client = 'ios_app' AND created_at > now() - interval '24 hours' AND ad_askable AND ad_asked_at IS NULL AND NOT disabled`

// AdSourceWanted reports whether the app should send Apple's token for this account. A failed read is no.
func AdSourceWanted(ctx context.Context, d *sql.DB, uid uuid.UUID) bool {
	var one int
	return d != nil && d.QueryRowContext(ctx, `SELECT 1 FROM users WHERE `+adSourceOpen, uid).Scan(&one) == nil
}

// ClaimAdSource marks the account as asked, and reports whether this call did: the one that may ask Apple.
func ClaimAdSource(ctx context.Context, d *sql.DB, uid uuid.UUID) (bool, error) {
	res, err := d.ExecContext(ctx, `UPDATE users SET ad_asked_at = now() WHERE `+adSourceOpen, uid)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

// SaveAdSource stores Apple's answer when an ad brought the account; otherwise nothing is kept.
func SaveAdSource(ctx context.Context, d *sql.DB, uid uuid.UUID, a AdSource) error {
	if !a.FromAd {
		return nil
	}
	_, err := d.ExecContext(ctx, `UPDATE users SET ad_from_apple = $2, ad_campaign_id = $3, ad_keyword_id = $4 WHERE id = $1`,
		uid, a.FromAd, a.CampaignID, a.KeywordID)
	return err
}

// AdSourceFor is what the account has stored (for the data export), nil when nothing.
func AdSourceFor(ctx context.Context, d *sql.DB, uid uuid.UUID) (*AdSource, error) {
	if d == nil || uid == uuid.Nil {
		return nil, nil
	}
	var from sql.NullBool
	a := AdSource{}
	err := d.QueryRowContext(ctx, `SELECT ad_from_apple, ad_campaign_id, ad_keyword_id FROM users WHERE id = $1`, uid).Scan(&from, &a.CampaignID, &a.KeywordID)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && !from.Valid) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	a.FromAd = from.Bool
	return &a, nil
}
