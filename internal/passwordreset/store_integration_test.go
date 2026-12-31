//go:build integration

package passwordreset

import (
	"context"
	"database/sql"
	"errors"
	"sync"
	"testing"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/testpg"

	_ "github.com/jackc/pgx/v5/stdlib"
)

func TestResetLinks(t *testing.T) {
	ctx := context.Background()
	d, err := sql.Open("pgx", testpg.DSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	uid := uuid.New()
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := d.ExecContext(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO users (id, username) VALUES ($1, 'reset@example.com')`, uid)
	s := New(d)
	create := func() string {
		t.Helper()
		tok, err := s.Create(ctx, uid)
		if err != nil {
			t.Fatal(err)
		}
		return tok
	}
	works := func(tok string) bool {
		t.Helper()
		got, err := s.Lookup(ctx, tok)
		if err != nil && !errors.Is(err, ErrInvalid) {
			t.Fatal(err)
		}
		return err == nil && got == uid
	}

	old := create()
	tok := create()
	if works(old) || !works(tok) || !works(tok) || works("") {
		t.Error("only the newest link works, and looking at it uses nothing up")
	}
	var plain bool
	if err := d.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM password_resets p WHERE p::text LIKE '%' || $1 || '%')`, tok).Scan(&plain); err != nil || plain {
		t.Errorf("the token itself is stored: %v %v", plain, err)
	}

	// Two at once: one gets it.
	var wg sync.WaitGroup
	var mu sync.Mutex
	won := 0
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := s.Claim(ctx, tok); err == nil {
				mu.Lock()
				won++
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if won != 1 || works(tok) {
		t.Errorf("%d claims won, want 1", won)
	}
	if err := s.Release(ctx, tok); err != nil || !works(tok) {
		t.Errorf("a released link works again: %v", err)
	}

	exec(`UPDATE password_resets SET expires_at = now() - interval '1 second'`)
	if _, err := s.Claim(ctx, tok); !errors.Is(err, ErrInvalid) || works(tok) {
		t.Errorf("an expired link: %v", err)
	}
	if n, err := s.Purge(ctx); n != 0 || err != nil {
		t.Errorf("purged %d %v within the day", n, err)
	}
	exec(`UPDATE password_resets SET expires_at = now() - interval '25 hours'`)
	if n, err := s.Purge(ctx); n != 1 || err != nil {
		t.Errorf("purged %d %v, want 1", n, err)
	}
	tok = create()
	if err := s.Cancel(ctx, uid); err != nil || works(tok) {
		t.Errorf("a cancelled link works: %v", err)
	}
	create()
	exec(`DELETE FROM users WHERE id = $1`, uid)
	var left int
	if err := d.QueryRowContext(ctx, `SELECT count(*) FROM password_resets`).Scan(&left); err != nil || left != 0 {
		t.Errorf("%d links left after the account went: %v", left, err)
	}
}
