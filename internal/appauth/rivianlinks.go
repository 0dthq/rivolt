package appauth

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
)

// RivianApprovalTTL is how long a spent rivian_replace step-up lets its app session connect the account it named.
const RivianApprovalTTL = 10 * time.Minute

// RivianLinks remembers which Rivian account a user last connected (a keyed hash of its email) and the approvals to connect another from the
// iPhone app. Every method runs as the context's user (row-level security).
type RivianLinks struct {
	user, system *sql.DB
	pepper       []byte
}

// NewRivianLinks returns a RivianLinks. pepper is the session-token HMAC key; system is for Purge only.
func NewRivianLinks(user, system *sql.DB, pepper []byte) (*RivianLinks, error) {
	if user == nil || system == nil {
		return nil, errors.New("appauth: rivian links: nil db")
	}
	if len(pepper) < 32 {
		return nil, errors.New("appauth: rivian links: pepper must be at least 32 bytes")
	}
	return &RivianLinks{user: user, system: system, pepper: pepper}, nil
}

// EmailHash is the hash a mark, an approval and a rivian_replace step-up (StepUps.EmailHash) all keep of an email.
func (l *RivianLinks) EmailHash(email string) []byte { return rivianEmailHash(l.pepper, email) }

// Trusted reports whether the user may connect the account with this email hash with no step-up: it is the one last connected, or the user has
// never had one (no mark, no stored session, no vehicle). A user with a session or a vehicle and no mark is not trusted: which account it was is
// not known.
func (l *RivianLinks) Trusted(ctx context.Context, uid uuid.UUID, email []byte) (bool, error) {
	var mark []byte
	var known bool
	err := l.user.QueryRowContext(ctx, `
		SELECT (SELECT email_hash FROM rivian_account_marks WHERE user_id = $1),
		       EXISTS (SELECT 1 FROM user_secrets WHERE user_id = $1 AND name = 'rivian.session')
		       OR EXISTS (SELECT 1 FROM vehicles WHERE user_id = $1)`, uid).Scan(&mark, &known)
	if err != nil {
		return false, fmt.Errorf("appauth: rivian links: read: %w", err)
	}
	if mark != nil {
		return subtle.ConstantTimeCompare(mark, email) == 1, nil
	}
	return !known, nil
}

// Approve records that a step-up was spent for uid's app session to connect the account with this email hash. It replaces an earlier approval.
func (l *RivianLinks) Approve(ctx context.Context, uid, session uuid.UUID, email []byte) error {
	if _, err := l.user.ExecContext(ctx, `
		INSERT INTO app_rivian_approvals (user_id, app_session_id, email_hash, expires_at)
		VALUES ($1, $2, $3, now() + make_interval(secs => $4))
		ON CONFLICT (user_id, app_session_id) DO UPDATE SET email_hash = EXCLUDED.email_hash, expires_at = EXCLUDED.expires_at`,
		uid, session, email, RivianApprovalTTL.Seconds()); err != nil {
		return fmt.Errorf("appauth: rivian links: approve: %w", err)
	}
	return nil
}

// Approved reports whether uid's app session holds a live approval for this email hash.
func (l *RivianLinks) Approved(ctx context.Context, uid, session uuid.UUID, email []byte) (bool, error) {
	var ok bool
	if err := l.user.QueryRowContext(ctx, `
		SELECT EXISTS (SELECT 1 FROM app_rivian_approvals
		 WHERE user_id = $1 AND app_session_id = $2 AND email_hash = $3 AND expires_at > now())`, uid, session, email).Scan(&ok); err != nil {
		return false, fmt.Errorf("appauth: rivian links: approved: %w", err)
	}
	return ok, nil
}

// Connected marks the account just connected and removes the user's approvals, in the transaction that stores the session.
func (l *RivianLinks) Connected(ctx context.Context, tx *sql.Tx, uid uuid.UUID, email []byte) error {
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO rivian_account_marks (user_id, email_hash, updated_at) VALUES ($1, $2, now())
		ON CONFLICT (user_id) DO UPDATE SET email_hash = EXCLUDED.email_hash, updated_at = EXCLUDED.updated_at`, uid, email); err != nil {
		return fmt.Errorf("appauth: rivian links: mark: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM app_rivian_approvals WHERE user_id = $1`, uid); err != nil {
		return fmt.Errorf("appauth: rivian links: clear approvals: %w", err)
	}
	return nil
}

// Disconnected forgets which account it was, in the transaction that removes the session: nothing of the Rivian account stays. While the user has
// vehicles, Trusted then asks for a step-up for any account.
func (l *RivianLinks) Disconnected(ctx context.Context, tx *sql.Tx, uid uuid.UUID) error {
	if _, err := tx.ExecContext(ctx, `DELETE FROM rivian_account_marks WHERE user_id = $1`, uid); err != nil {
		return fmt.Errorf("appauth: rivian links: remove mark: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM app_rivian_approvals WHERE user_id = $1`, uid); err != nil {
		return fmt.Errorf("appauth: rivian links: clear approvals: %w", err)
	}
	return nil
}

// Purge deletes approvals that have expired (the retention job).
func (l *RivianLinks) Purge(ctx context.Context) (int64, error) {
	res, err := l.system.ExecContext(ctx, `DELETE FROM app_rivian_approvals WHERE expires_at < now()`)
	if err != nil {
		return 0, fmt.Errorf("appauth: rivian links: purge: %w", err)
	}
	return res.RowsAffected()
}
