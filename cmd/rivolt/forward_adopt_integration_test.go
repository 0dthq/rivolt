//go:build integration

package main

import (
	"context"
	"io"
	"log/slog"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/crypto"
	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/rivian"
	"github.com/apohor/rivolt/internal/secrets"
	"github.com/apohor/rivolt/internal/testpg"
)

// The owner's monitor moves to the session another pod just stored: a monitor on the replaced session is restarted, one on the same session is not.
func TestAdoptMovesTheMonitorToTheStoredSession(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	pool, err := db.Open(ctx, testpg.DSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	uid, err := db.EnsureUser(ctx, pool, "adopt-"+uuid.NewString()[:8])
	if err != nil {
		t.Fatal(err)
	}
	store := secrets.New(pool, crypto.NoopSealer{})
	accounts := rivian.NewLiveAccountRegistry(func(uuid.UUID) *rivian.LiveClient { return rivian.NewLive().WithEndpoint("http://127.0.0.1:1") })
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	mons := rivian.NewMonitorRegistry(pool, accounts, nil, nil, nil, nil, logger)
	mons.SetParent(ctx)
	r := &forwardRunner{secrets: store, accounts: accounts, monitors: mons, db: pool, logger: logger}

	adopt := func(token string) *rivian.StateMonitor {
		t.Helper()
		sess := rivian.Session{Email: "a@x.test", CSRFToken: "c", AppSessionToken: "a", UserSessionToken: token, AuthenticatedAt: time.Now()}
		if _, err := secrets.SaveRivianSignIn(auth.WithUser(ctx, uid), store, uid, sess, nil); err != nil {
			t.Fatal(err)
		}
		if res, err := r.adoptSession(ctx, uid.String(), false); err != nil || res.Status != 200 {
			t.Fatalf("adopt: %+v %v", res, err)
		}
		if got := accounts.For(uid).Snapshot().UserSessionToken; got != token {
			t.Fatalf("the client is on %q, want %q", got, token)
		}
		return mons.For(uid)
	}
	first := adopt("one")
	if first == nil {
		t.Fatal("no monitor")
	}
	if adopt("one") != first {
		t.Error("the same session restarted the monitor")
	}
	if second := adopt("two"); second == nil || second == first {
		t.Errorf("the monitor of the replaced session still runs (none: %v)", second == nil)
	}
}
