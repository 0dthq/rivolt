//go:build integration

package api

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/idp"
	"github.com/apohor/rivolt/internal/signuprequests"
	"github.com/apohor/rivolt/internal/signupsource"
)

// refusingIdP refuses account creation while refuse is set.
type refusingIdP struct{ refuse bool }

func (p *refusingIdP) Enabled() bool { return true }
func (p *refusingIdP) CreateUser(context.Context, idp.CreateRequest) error {
	if p.refuse {
		return errors.New("password rejected")
	}
	return nil
}
func (p *refusingIdP) CreateUserGeneratePassword(context.Context, idp.CreateRequest) (string, error) {
	return "", errors.New("unused")
}
func (p *refusingIdP) DeleteUser(context.Context, string) error { return nil }

// A token sign-up is counted once, after the IdP account exists: a refused IdP create removes the row and leaves the token for a retry,
// and those tries count nothing. The counted signup carries the client and source the row stored.
func TestTokenSignupCountedOnceAfterIdP(t *testing.T) {
	ctx, pool := openGateDB(t)
	cleanUsers(t, ctx, pool)
	if _, err := pool.ExecContext(ctx, `DELETE FROM signup_requests`); err != nil {
		t.Fatal(err)
	}
	var seen []signupsource.Info
	db.SignupObserver = func(_ context.Context, _ uuid.UUID, i signupsource.Info) { seen = append(seen, i) }
	defer func() { db.SignupObserver = nil }()

	store := signuprequests.New(pool)
	req, err := store.Create(ctx, "retry@example.com", "")
	if err != nil {
		t.Fatal(err)
	}
	row, err := store.ApproveWithToken(ctx, req.ID, uuid.Nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	p := &refusingIdP{refuse: true}
	h := handleSignup(pool, store, p, nil, nil, nil, func(context.Context) (bool, error) { return true, nil })
	call := func() int {
		r := httptest.NewRequest("POST", "/api/signup", strings.NewReader(`{"signup_token":"`+*row.SignupToken+`","password":"Correct-Horse-9-Battery!"}`))
		r.Header.Set("User-Agent", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148")
		r.AddCookie(&http.Cookie{Name: signupsource.CookieName, Value: "reddit"})
		rec := httptest.NewRecorder()
		h(rec, r)
		return rec.Code
	}
	for i := 0; i < 2; i++ {
		if code := call(); code != http.StatusBadGateway {
			t.Fatalf("refused try %d = %d, want 502", i, code)
		}
	}
	if len(seen) != 0 {
		t.Fatalf("refused tries counted: %+v", seen)
	}
	p.refuse = false
	if code := call(); code != http.StatusCreated {
		t.Fatalf("signup = %d, want 201", code)
	}
	want := signupsource.Info{Client: signupsource.ClientWebMobile, Source: "reddit"}
	if len(seen) != 1 || seen[0] != want {
		t.Errorf("counted %+v, want once %+v", seen, want)
	}
}

// An account made from a link asked for in the iPhone app counts as the app's, like Apple or Google sign-in there. Any other word is the
// browser's own class: from is a label for the count and changes nothing else.
func TestTokenSignupFromAppIsCountedAsTheApp(t *testing.T) {
	ctx, pool := openGateDB(t)
	cleanUsers(t, ctx, pool)
	if _, err := pool.ExecContext(ctx, `DELETE FROM signup_requests`); err != nil {
		t.Fatal(err)
	}
	// The first user of an empty install becomes its admin (migration 0015): make that one here, so the accounts below are ordinary ones.
	if _, err := db.EnsureUser(ctx, pool, "first@example.com"); err != nil {
		t.Fatal(err)
	}
	store := signuprequests.New(pool)
	h := handleSignup(pool, store, &refusingIdP{}, nil, nil, nil, func(context.Context) (bool, error) { return true, nil })
	web := signupsource.Info{Client: signupsource.ClientWebMobile, Source: signupsource.Unknown}
	for _, c := range []struct {
		from string
		want signupsource.Info
	}{{"app", signupsource.Info{Client: signupsource.ClientIOSApp, Source: "app_store"}}, {"", web}, {"ios_app", web}} {
		from, want := c.from, c.want
		email := "from-" + from + "@example.com"
		req, err := store.Create(ctx, email, "")
		if err != nil {
			t.Fatal(err)
		}
		row, err := store.ApproveWithToken(ctx, req.ID, uuid.Nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest("POST", "/api/signup", strings.NewReader(`{"signup_token":"`+*row.SignupToken+`","password":"Correct-Horse-9-Battery!","from":"`+from+`"}`))
		r.Header.Set("User-Agent", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148")
		rec := httptest.NewRecorder()
		if h(rec, r); rec.Code != http.StatusCreated {
			t.Fatalf("from %q: %d %s", from, rec.Code, rec.Body)
		}
		var got signupsource.Info
		var role string
		if err := pool.QueryRowContext(ctx, `SELECT signup_client, signup_source, role FROM users WHERE username = $1`, email).Scan(&got.Client, &got.Source, &role); err != nil {
			t.Fatal(err)
		}
		if got != want || role != "user" {
			t.Errorf("from %q: stored %+v role %q, want %+v", from, got, role, want)
		}
	}
}
