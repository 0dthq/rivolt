// Package passwordreset keeps the single-use links of "Forgot password?" (table password_resets, one row per account).
package passwordreset

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
)

// TTL is how long a link works.
const TTL = 30 * time.Minute

// ErrInvalid: no such link, or it was used, replaced by a newer one, or has expired. The caller tells nobody which.
var ErrInvalid = errors.New("passwordreset: invalid link")

// Store reads and writes on the system pool: whoever asks for or follows a link is not signed in.
type Store struct{ db *sql.DB }

func New(db *sql.DB) *Store { return &Store{db: db} }

func hash(token string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(token)))
	return hex.EncodeToString(sum[:])
}

// Create makes a new link for the account; the one before it, if any, stops working. The token is 256 random bits and is not stored.
func (s *Store) Create(ctx context.Context, uid uuid.UUID) (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	token := base64.RawURLEncoding.EncodeToString(b)
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO password_resets (user_id, token_hash, created_at, expires_at, used_at)
		VALUES ($1, $2, now(), now() + $3 * interval '1 second', NULL)
		ON CONFLICT (user_id) DO UPDATE
		   SET token_hash = EXCLUDED.token_hash, created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at, used_at = NULL`,
		uid, hash(token), int(TTL.Seconds()))
	if err != nil {
		return "", fmt.Errorf("passwordreset: create: %w", err)
	}
	return token, nil
}

const live = `token_hash = $1 AND used_at IS NULL AND expires_at > now()`

func (s *Store) one(ctx context.Context, q, token string) (uuid.UUID, error) {
	var uid uuid.UUID
	err := s.db.QueryRowContext(ctx, q, hash(token)).Scan(&uid)
	if errors.Is(err, sql.ErrNoRows) {
		return uuid.Nil, ErrInvalid
	}
	return uid, err
}

// Lookup returns the link's account and uses nothing up.
func (s *Store) Lookup(ctx context.Context, token string) (uuid.UUID, error) {
	return s.one(ctx, `SELECT user_id FROM password_resets WHERE `+live, token)
}

// Claim uses the link up: of two at once, one gets the account and the other ErrInvalid.
func (s *Store) Claim(ctx context.Context, token string) (uuid.UUID, error) {
	return s.one(ctx, `UPDATE password_resets SET used_at = now() WHERE `+live+` RETURNING user_id`, token)
}

// Release gives a claimed link back when the reset did not finish, so the person can press the button again. Its lifetime does not change,
// and a link that a newer one replaced stays gone.
func (s *Store) Release(ctx context.Context, token string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE password_resets SET used_at = NULL WHERE token_hash = $1`, hash(token))
	return err
}

// Cancel ends the account's pending link, if any: its password was just changed another way.
func (s *Store) Cancel(ctx context.Context, uid uuid.UUID) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM password_resets WHERE user_id = $1`, uid)
	return err
}

// Purge deletes the rows a day after they expired and returns how many.
func (s *Store) Purge(ctx context.Context) (int64, error) {
	res, err := s.db.ExecContext(ctx, `DELETE FROM password_resets WHERE expires_at < now() - interval '1 day'`)
	if err != nil {
		return 0, fmt.Errorf("passwordreset: purge: %w", err)
	}
	return res.RowsAffected()
}
