//go:build integration

package appauth_test

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/appauth"
	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/sessions"
	"github.com/apohor/rivolt/internal/testpg"
)

func TestStepUpStore(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	pool, err := db.Open(ctx, testpg.DSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	pepper := []byte("0123456789abcdef0123456789abcdef")
	ss, err := sessions.New(pool, pepper)
	if err != nil {
		t.Fatal(err)
	}
	account := func(name string) (uid, session uuid.UUID) {
		uid, err := db.EnsureUser(ctx, pool, name)
		if err != nil {
			t.Fatal(err)
		}
		s, _, err := ss.Create(ctx, uid, time.Hour, sessions.CreateOpts{DeviceLabel: "Test iPhone", Kind: sessions.KindApp})
		if err != nil {
			t.Fatal(err)
		}
		return uid, s.ID
	}
	owner, phone := account("owner")
	other, otherPhone := account("other")
	// Two stores: two replicas.
	a, err := appauth.NewStepUps(pool, pool, pepper)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := appauth.NewStepUps(pool, pool, pepper)
	challenge := appauth.Challenge(verifier)
	const purpose = appauth.PurposeDeleteAccount
	invalid := func(t *testing.T, what string, err error) {
		t.Helper()
		if !errors.Is(err, appauth.ErrInvalid) {
			t.Errorf("%s: %v, want ErrInvalid", what, err)
		}
	}
	must := func(t *testing.T, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	open := func(t *testing.T) string {
		t.Helper()
		start, err := a.Begin(ctx, owner, phone, purpose, challenge, nil)
		must(t, err)
		browser, err := b.Open(ctx, start)
		must(t, err)
		return browser
	}
	trip := func(t *testing.T, browser string, as uuid.UUID) {
		t.Helper()
		st := "state-" + uuid.NewString()
		must(t, a.StartTrip(ctx, browser, "hydra", st))
		tr, err := b.ConsumeTrip(ctx, st, "hydra")
		must(t, err)
		must(t, a.Verified(ctx, tr, as, "hydra"))
	}
	code := func(t *testing.T) string {
		t.Helper()
		browser := open(t)
		trip(t, browser, owner)
		c, err := b.Confirm(ctx, browser)
		must(t, err)
		return c
	}

	t.Run("round trip, once", func(t *testing.T) {
		c := code(t)
		_, err := a.Spend(ctx, owner, phone, purpose, c, verifier)
		must(t, err)
		_, err = b.Spend(ctx, owner, phone, purpose, c, verifier)
		invalid(t, "replay", err)
	})
	t.Run("cancel after the code was made ends the code too", func(t *testing.T) {
		browser := open(t)
		trip(t, browser, owner)
		c, err := b.Confirm(ctx, browser)
		must(t, err)
		must(t, a.Cancel(ctx, browser))
		_, err = b.Spend(ctx, owner, phone, purpose, c, verifier)
		invalid(t, "a cancelled code", err)
	})
	t.Run("two replicas spending one code: one wins", func(t *testing.T) {
		c := code(t)
		var won atomic.Int32
		var wg sync.WaitGroup
		for i := 0; i < 20; i++ {
			s := a
			if i%2 == 1 {
				s = b
			}
			wg.Add(1)
			go func() {
				defer wg.Done()
				if _, err := s.Spend(ctx, owner, phone, purpose, c, verifier); err == nil {
					won.Add(1)
				}
			}()
		}
		wg.Wait()
		if won.Load() != 1 {
			t.Fatalf("%d spends won", won.Load())
		}
	})
	t.Run("a mismatch is refused and burns the code", func(t *testing.T) {
		wrongVerifier := "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
		for name, spend := range map[string]func(c string) error{
			"purpose": func(c string) error {
				_, err := a.Spend(ctx, owner, phone, appauth.PurposeExport, c, verifier)
				return err
			},
			"session":  func(c string) error { _, err := a.Spend(ctx, owner, uuid.New(), purpose, c, verifier); return err },
			"verifier": func(c string) error { _, err := a.Spend(ctx, owner, phone, purpose, c, wrongVerifier); return err },
		} {
			c := code(t)
			invalid(t, "wrong "+name, spend(c))
			_, err := a.Spend(ctx, owner, phone, purpose, c, verifier)
			invalid(t, "after a wrong "+name, err)
		}
	})
	t.Run("another user's attempt burns nothing", func(t *testing.T) {
		c := code(t)
		_, err := a.Spend(ctx, other, otherPhone, purpose, c, verifier)
		invalid(t, "another user", err)
		_, err = a.Spend(ctx, owner, phone, purpose, c, verifier)
		must(t, err)
	})
	t.Run("the first browser owns the link", func(t *testing.T) {
		start, err := a.Begin(ctx, owner, phone, purpose, challenge, nil)
		must(t, err)
		first, err := a.Open(ctx, start)
		must(t, err)
		_, err = b.Open(ctx, start)
		invalid(t, "a second open", err)
		if _, err := a.View(ctx, first, start); err != nil {
			t.Errorf("a reload in the first browser: %v", err)
		}
		_, err = a.View(ctx, first, "another-start")
		invalid(t, "another link in this browser", err)
		_, err = a.View(ctx, "", start)
		invalid(t, "no secret", err)
		invalid(t, "a trip with no secret", a.StartTrip(ctx, "guess", "hydra", "s"))
	})
	t.Run("the account the app is signed in to", func(t *testing.T) {
		browser := open(t)
		_, err := a.Confirm(ctx, browser)
		invalid(t, "confirm before any sign-in", err)
		trip(t, browser, other)
		v, err := a.View(ctx, browser, "")
		must(t, err)
		if !v.SignedIn || v.RightAccount || v.Device != "Test iPhone" || v.Purpose != purpose {
			t.Errorf("view %+v", v)
		}
		_, err = a.Confirm(ctx, browser)
		invalid(t, "confirm as another account", err)
		trip(t, browser, owner)
		if _, err := a.Confirm(ctx, browser); err != nil {
			t.Errorf("after signing in as the owner: %v", err)
		}
		_, err = a.Confirm(ctx, browser)
		invalid(t, "a second code", err)
		invalid(t, "a trip after the code", a.StartTrip(ctx, browser, "hydra", "late"))
	})
	t.Run("a new trip forgets the last one", func(t *testing.T) {
		browser := open(t)
		must(t, a.StartTrip(ctx, browser, "hydra", "first-"+browser))
		early, err := a.ConsumeTrip(ctx, "first-"+browser, "hydra")
		must(t, err)
		must(t, a.StartTrip(ctx, browser, "hydra", "second-"+browser))
		invalid(t, "an earlier trip that comes back late", a.Verified(ctx, early, owner, "hydra"))
		_, err = a.Confirm(ctx, browser)
		invalid(t, "confirm on it", err)
	})
	t.Run("a trip is single use, for its provider, and bounded", func(t *testing.T) {
		browser := open(t)
		must(t, a.StartTrip(ctx, browser, "hydra", "one-"+browser))
		_, err := a.ConsumeTrip(ctx, "one-"+browser, "hydra")
		must(t, err)
		_, err = b.ConsumeTrip(ctx, "one-"+browser, "hydra")
		invalid(t, "a trip twice", err)
		must(t, a.StartTrip(ctx, browser, "hydra", "two-"+browser))
		_, err = a.ConsumeTrip(ctx, "two-"+browser, "google")
		invalid(t, "another provider", err)
		for i := 0; i < 8; i++ {
			must(t, a.StartTrip(ctx, browser, "hydra", uuid.NewString()))
		}
		invalid(t, "the eleventh trip", a.StartTrip(ctx, browser, "hydra", uuid.NewString()))
	})
	t.Run("expiry", func(t *testing.T) {
		clock := time.Now()
		late, _ := appauth.NewStepUps(pool, pool, pepper)
		appauth.SetStepUpNow(late, func() time.Time { return clock })
		c := code(t)
		clock = clock.Add(appauth.CodeTTL + 5*time.Second)
		_, err := late.Spend(ctx, owner, phone, purpose, c, verifier)
		invalid(t, "an old code", err)
		start, err := a.Begin(ctx, owner, phone, purpose, challenge, nil)
		must(t, err)
		browser := open(t)
		clock = time.Now().Add(appauth.StartTTL + 5*time.Second)
		_, err = late.Open(ctx, start)
		invalid(t, "an old link", err)
		_, err = late.View(ctx, browser, "")
		invalid(t, "an old request", err)
		clock = time.Now().Add(48 * time.Hour)
		if n, err := late.Purge(ctx); err != nil || n < 2 {
			t.Errorf("purge: %d, %v", n, err)
		}
	})
	t.Run("a signed-out phone gets no code", func(t *testing.T) {
		uid, session := account("signed-out")
		start, err := a.Begin(ctx, uid, session, purpose, challenge, nil)
		must(t, err)
		browser, err := a.Open(ctx, start)
		must(t, err)
		trip(t, browser, uid)
		must(t, ss.Revoke(ctx, session))
		_, err = a.Confirm(ctx, browser)
		invalid(t, "confirm after sign-out", err)
	})
	t.Run("sign-in codes and step-up codes don't mix", func(t *testing.T) {
		signIn, err := appauth.New(pool, pepper)
		must(t, err)
		_, err = signIn.Redeem(ctx, code(t), verifier)
		invalid(t, "a step-up code at sign-in", err)
		st, err := signIn.Begin(ctx, challenge)
		must(t, err)
		c, err := signIn.Finish(ctx, st, owner)
		must(t, err)
		_, err = a.Spend(ctx, owner, phone, purpose, c, verifier)
		invalid(t, "a sign-in code at a step-up", err)
	})
	t.Run("the Rivian email travels as its hash", func(t *testing.T) {
		start, err := a.Begin(ctx, owner, phone, appauth.PurposeRivianReplace, challenge, a.EmailHash(" Truck@Example.com "))
		must(t, err)
		browser, err := a.Open(ctx, start)
		must(t, err)
		trip(t, browser, owner)
		c, err := a.Confirm(ctx, browser)
		must(t, err)
		got, err := a.Spend(ctx, owner, phone, appauth.PurposeRivianReplace, c, verifier)
		must(t, err)
		if string(got) != string(a.EmailHash("truck@example.com")) {
			t.Error("the code's email hash is not the one it was made for")
		}
	})
}
