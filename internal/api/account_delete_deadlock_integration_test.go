//go:build integration

package api

import (
	"context"
	"database/sql"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/stripebill"
)

// Deleting an account while its trips are being saved: whoever is first, the other waits; no side is ever a deadlock's victim. The delete here is
// the bare statement, without DeleteUserAccount's second try, so a wrong lock order shows.
func TestSavingTripsWhileTheAccountIsDeletedNeverDeadlocks(t *testing.T) {
	ctx := context.Background()
	b := newTripBench(ctx, t)
	for round := 0; round < 40; round++ {
		u := b.user(ctx, "racing-"+uuid.NewString()[:8])
		made := b.do(u, 201, "POST", "/s", `{"name":"Lake","inputs":{"o":1}}`)
		start := make(chan struct{})
		var wg sync.WaitGroup
		for s := 0; s < 4; s++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				<-start
				for i := 0; i < 6; i++ {
					rec := b.raw(u, "PUT", "/s/"+made.ID, `{"name":"Lake","inputs":{"o":`+string(rune('2'+i))+`,"s":`+string(rune('0'+s))+`}}`)
					if rec.Code != 200 && rec.Code != 404 {
						t.Errorf("round %d: a save beside the delete: %d %s", round, rec.Code, rec.Body)
					}
				}
			}()
		}
		close(start)
		time.Sleep(time.Duration(round%8) * time.Millisecond)
		if _, err := b.owner.ExecContext(ctx, `DELETE FROM users WHERE id = $1`, u); err != nil {
			t.Errorf("round %d: the delete: %v", round, err)
		}
		wg.Wait()
		if b.kept(made.ID) != 0 {
			t.Fatalf("round %d: versions left of a deleted account", round)
		}
		// A session that outlived it by a moment cannot save a new one either.
		if rec := b.raw(u, "POST", "/s", `{"name":"Lake","inputs":{"o":1}}`); rec.Code != http.StatusUnauthorized {
			t.Fatalf("round %d: a new trip on a deleted account: %d %s", round, rec.Code, rec.Body)
		}
	}
}

// Some other writer may still take the locks the other way round: the delete is rolled back by the database and goes through on its next try.
func TestAnAccountDeleteThatDeadlocksRunsAgain(t *testing.T) {
	ctx := context.Background()
	b := newTripBench(ctx, t)
	for name, del := range map[string]func(context.Context, *sql.DB, uuid.UUID) error{"DeleteUserAccount": db.DeleteUserAccount, "DeleteUser": db.DeleteUser} {
		t.Run(name, func(t *testing.T) {
			u := b.user(ctx, "victim-"+uuid.NewString()[:8])
			made := b.do(u, 201, "POST", "/s", `{"name":"Lake","inputs":{"o":1}}`)
			tx, err := b.owner.BeginTx(ctx, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer tx.Rollback() //nolint:errcheck // no-op after Commit
			// This side never looks for a deadlock itself, so the delete is the one that does and is rolled back.
			if _, err := tx.ExecContext(ctx, `SET LOCAL deadlock_timeout = '60s'`); err != nil {
				t.Fatal(err)
			}
			if _, err := tx.ExecContext(ctx, `SELECT 1 FROM saved_trips WHERE id = $1 FOR UPDATE`, made.ID); err != nil {
				t.Fatal(err)
			}
			before := deadlocks(ctx, t, b.owner)
			done := make(chan error, 1)
			go func() { done <- del(ctx, b.owner, u) }()
			for i := 0; ; i++ {
				var waiting int
				if err := b.owner.QueryRowContext(ctx, `SELECT count(*) FROM pg_locks WHERE NOT granted`).Scan(&waiting); err != nil {
					t.Fatal(err)
				}
				if waiting > 0 {
					break
				}
				if i == 500 {
					t.Fatal("the delete never waited for the trip")
				}
				time.Sleep(5 * time.Millisecond)
			}
			if _, err := tx.ExecContext(ctx, `SELECT 1 FROM users WHERE id = $1 FOR KEY SHARE`, u); err != nil {
				t.Fatalf("the other side was the victim, so this proves nothing: %v", err)
			}
			if err := tx.Commit(); err != nil {
				t.Fatal(err)
			}
			if err := <-done; err != nil {
				t.Fatalf("the delete: %v", err)
			}
			for i := 0; deadlocks(ctx, t, b.owner) == before; i++ {
				if i == 200 {
					t.Fatal("no deadlock happened, so this proves nothing")
				}
				time.Sleep(50 * time.Millisecond)
			}
			var left int
			if err := b.owner.QueryRowContext(ctx, `SELECT count(*) FROM users WHERE id = $1`, u).Scan(&left); err != nil || left != 0 {
				t.Fatalf("the account is still there: %d, %v", left, err)
			}
		})
	}
}

func deadlocks(ctx context.Context, t *testing.T, d *sql.DB) (n int64) {
	t.Helper()
	if err := d.QueryRowContext(ctx, `SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// The delete itself fails for good after Apple's token was revoked and the Stripe customer closed: the account is whole, the person is told so in
// plain words, and the next try passes both steps again and deletes it, with nothing left waiting in the retry queue.
func TestAnAccountDeleteThatFailedAfterAppleAndStripeCanBeTriedAgain(t *testing.T) {
	ctx := context.Background()
	b := newTripBench(ctx, t)
	b.user(ctx, "first-is-admin")
	u := b.user(ctx, "again-"+uuid.NewString()[:8])
	made := b.do(u, 201, "POST", "/s", `{"name":"Lake","inputs":{"o":1}}`)
	cust := "cus_" + strings.ReplaceAll(u.String(), "-", "")
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := b.owner.ExecContext(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO billing_customers (user_id, stripe_customer_id) VALUES ($1, $2)`, u, cust)

	customerDeletes, gone := 0, false
	stripe := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case gone:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"error":{"type":"invalid_request_error","code":"resource_missing","message":"No such customer"}}`))
		case r.Method == http.MethodDelete && r.URL.Path == "/v1/customers/"+cust:
			customerDeletes, gone = customerDeletes+1, true
			_, _ = w.Write([]byte(`{"id":"` + cust + `","deleted":true}`))
		default:
			_, _ = w.Write([]byte(`{"object":"list","data":[],"has_more":false}`))
		}
	}))
	t.Cleanup(stripe.Close)
	revokes := 0
	d := b.d
	d.AppleRevocation = &AppleRevocation{DB: b.owner,
		Token:  func(context.Context, uuid.UUID) (string, error) { return "kept", nil },
		Revoke: func(context.Context, string) error { revokes++; return nil }}
	d.StripeClosure = &stripebill.AccountClosure{DB: b.owner, Client: &stripebill.Client{BaseURL: stripe.URL, SecretKey: "sk_test_x"}}
	h := handleDataAccountDelete(d)
	send := func() *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodDelete, "https://rivolt.dev/api/data/account", strings.NewReader(`{"confirm":"delete my account"}`))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req.WithContext(auth.WithSession(auth.WithUser(ctx, u), auth.SessionRef{ID: uuid.New(), Kind: "web"})))
		return rec
	}
	count := func(q string, arg any) (n int) {
		t.Helper()
		if err := b.owner.QueryRowContext(ctx, q, arg).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	exec(`CREATE FUNCTION test_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'secret detail of the database'; END $$`)
	exec(`CREATE TRIGGER test_no_delete BEFORE DELETE ON users FOR EACH ROW EXECUTE FUNCTION test_no_delete()`)
	rec := send()
	if rec.Code != http.StatusInternalServerError || !strings.Contains(rec.Body.String(), "your account was not deleted; please try again") || strings.Contains(rec.Body.String(), "secret") {
		t.Fatalf("the failed delete: %d %s", rec.Code, rec.Body)
	}
	if revokes != 1 || customerDeletes != 1 || count(`SELECT count(*) FROM users WHERE id = $1`, u) != 1 || count(`SELECT count(*) FROM saved_trips WHERE id = $1`, made.ID) != 1 {
		t.Fatalf("after the failed delete: %d revokes, %d customers closed, or the account is not whole", revokes, customerDeletes)
	}

	// The admin's delete of an account says it the same way.
	req := httptest.NewRequest(http.MethodDelete, "/api/admin/users/"+u.String(), nil)
	rc := chi.NewRouteContext()
	rc.URLParams.Add("id", u.String())
	req = req.WithContext(context.WithValue(auth.WithUser(ctx, uuid.New()), chi.RouteCtxKey, rc))
	adm := httptest.NewRecorder()
	handleAdminUserDelete(b.owner, nil, nil, nil, nil)(adm, req)
	if adm.Code != http.StatusInternalServerError || !strings.Contains(adm.Body.String(), "the account was not deleted; please try again") || strings.Contains(adm.Body.String(), "secret") {
		t.Errorf("the admin's failed delete: %d %s", adm.Code, adm.Body)
	}

	exec(`DROP TRIGGER test_no_delete ON users`)
	if rec := send(); rec.Code != http.StatusOK {
		t.Fatalf("the second try: %d %s", rec.Code, rec.Body)
	}
	if revokes != 2 || customerDeletes != 1 {
		t.Errorf("the second try: %d revokes, %d customers closed; want both steps passed again", revokes, customerDeletes)
	}
	if n := count(`SELECT count(*) FROM users WHERE id = $1`, u) + count(`SELECT count(*) FROM saved_trips WHERE id = $1`, made.ID); n != 0 {
		t.Errorf("%d rows left", n)
	}
	if n := count(`SELECT count(*) FROM idp_delete_failures WHERE username LIKE '%' || $1`, cust); n != 0 {
		t.Errorf("%d steps left in the retry queue", n)
	}
}
