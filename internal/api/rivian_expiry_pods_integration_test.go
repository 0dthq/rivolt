//go:build integration

package api

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/crypto"
	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/rivian"
	"github.com/apohor/rivolt/internal/secrets"
)

// noOpen fails the test when a session is opened: a pod that does not hold the account must not read its tokens.
type noOpen struct {
	crypto.Sealer
	t *testing.T
}

func (n noOpen) Open(context.Context, uuid.UUID, []byte) ([]byte, error) {
	n.t.Error("the pod that does not hold the account opened a stored secret")
	return nil, context.Canceled
}

// The days left of the Rivian sign-in are the same whichever pod answers: the one that holds the account's session, or one that holds nothing
// and reads the stored sign-in time (no session opened, no client, so no call to Rivian).
func TestRivianExpiryIsTheSameOnAPodThatDoesNotHoldTheAccount(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	pool, err := db.Open(ctx, crossTenantDSN(ctx, t))
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	store := secrets.New(pool, crypto.NoopSealer{})
	uid, err := db.EnsureUser(ctx, pool, freshName("expiry-pods"))
	if err != nil {
		t.Fatal(err)
	}
	save := func(s rivian.Session) {
		t.Helper()
		if err := secrets.SaveRivianSession(ctx, store, uid, s); err != nil {
			t.Fatal(err)
		}
	}
	lifetime := rivian.ConfiguredSessionLifetime
	save(rivian.Session{UserSessionToken: "t", AuthenticatedAt: time.Now().Add(-lifetime + 119*24*time.Hour + time.Hour)})

	owner := newRivianPod(ctx, pool, store)
	other := newRivianPod(ctx, pool, secrets.New(pool, noOpen{crypto.NoopSealer{}, t}))
	other.reg.(interface {
		SetNoStandingTokens(func(context.Context, uuid.UUID) (bool, bool), func(uuid.UUID) *rivian.LiveClient)
	}).SetNoStandingTokens(func(context.Context, uuid.UUID) (bool, bool) { return false, true }, func(uuid.UUID) *rivian.LiveClient { return rivian.NewLive() })

	held, unheld := owner.get(ctx, t, uid), other.get(ctx, t, uid)
	if held.SessionDaysLeft == nil || *held.SessionDaysLeft != 120 || held.SessionExpiresAt == nil {
		t.Fatalf("the pod that holds the account: %+v, want 120 days left", held)
	}
	if unheld.SessionDaysLeft == nil || unheld.SessionExpiresAt == nil {
		t.Fatalf("the pod that does not hold it answers without the days left: %+v", unheld)
	}
	if *unheld.SessionDaysLeft != *held.SessionDaysLeft || !unheld.SessionExpiresAt.Equal(*held.SessionExpiresAt) {
		t.Fatalf("days left %d until %v, want %d until %v as on the pod that holds the account",
			*unheld.SessionDaysLeft, unheld.SessionExpiresAt, *held.SessionDaysLeft, held.SessionExpiresAt)
	}

	// Left out, as on the holding pod: a refused session, one with no known sign-in time, and none at all.
	if _, err := pool.ExecContext(ctx, `UPDATE users SET needs_reauth = TRUE, needs_reauth_reason = 'session expired' WHERE id = $1`, uid); err != nil {
		t.Fatal(err)
	}
	if got := other.get(ctx, t, uid); got.SessionDaysLeft != nil || !got.NeedsReauth {
		t.Fatalf("a refused session: %+v, want no days left", got)
	}
	save(rivian.Session{UserSessionToken: "t"})
	if _, err := pool.ExecContext(ctx, `UPDATE users SET rivian_signed_in_at = $2 WHERE id = $1`, uid, secrets.RivianSignedInUnknown); err != nil {
		t.Fatal(err)
	}
	if got := other.get(ctx, t, uid); got.SessionDaysLeft != nil || !got.Authenticated {
		t.Fatalf("a session with no sign-in time: %+v, want signed in without days left", got)
	}
}
