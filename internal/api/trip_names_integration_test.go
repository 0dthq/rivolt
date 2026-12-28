//go:build integration

package api

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/ledger"
)

// A trip that grew out of two named ones has one name after a rename and none after a clear; another account's names are never touched.
func TestSetTripName(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	pool, err := db.Open(ctx, crossTenantDSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	var users []uuid.UUID
	for _, n := range []string{"trip-name-a", "trip-name-b"} {
		uid, err := db.EnsureUser(ctx, pool, n)
		if err != nil {
			t.Fatal(err)
		}
		users = append(users, uid)
	}
	base := time.Date(2026, 3, 10, 12, 0, 0, 0, time.UTC)
	trip := func(from, to int) ledger.Trip {
		return ledger.Trip{VehicleID: "rv-a", StartedAt: base.AddDate(0, 0, from), EndedAt: base.AddDate(0, 0, to)}
	}
	set := func(uid uuid.UUID, tr ledger.Trip, name string) {
		t.Helper()
		if err := setTripName(ctx, pool, uid, tr, name, base); err != nil {
			t.Fatal(err)
		}
	}
	names := func(uid uuid.UUID) (out []string) {
		t.Helper()
		if err := eachTripName(ctx, pool, uid, func(n tripName) error { out = append(out, n.Name); return nil }); err != nil {
			t.Fatal(err)
		}
		return out
	}
	want := func(why string, uid uuid.UUID, w ...string) {
		t.Helper()
		got := names(uid)
		if len(got) != len(w) {
			t.Fatalf("%s: %q, want %q", why, got, w)
		}
		for i := range w {
			if got[i] != w[i] {
				t.Fatalf("%s: %q, want %q", why, got, w)
			}
		}
	}
	a, b := users[0], users[1]
	set(b, trip(0, 3), "Theirs")
	set(a, trip(0, 3), "Lake")
	set(a, trip(4, 6), "Hills")
	set(a, trip(20, 22), "Coast")
	want("three trips", a, "Lake", "Hills", "Coast")
	// The trip split: its short first part begins when the trip did, and its name must not replace the longer part's.
	set(a, trip(0, 1), "First night")
	want("the first part named too", a, "First night", "Lake", "Hills", "Coast")
	set(a, trip(0, 1), "")
	want("and cleared", a, "Lake", "Hills", "Coast")
	// Two renames at once, as from two pods, leave one name.
	var wg sync.WaitGroup
	for i := range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := setTripName(ctx, pool, a, trip(20, 22+i%2), fmt.Sprint("Coast ", i), base); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	set(a, trip(20, 22), "Coast")
	want("after many at once", a, "Lake", "Hills", "Coast")
	set(a, trip(0, 3), "Lake house")
	want("renamed", a, "Lake house", "Hills", "Coast")
	set(a, trip(0, 6), "Lake and hills")
	want("merged and renamed", a, "Lake and hills", "Coast")
	set(a, trip(-1, 6), "")
	want("cleared after an earlier drive arrived", a, "Coast")
	want("the other account", b, "Theirs")
	if _, err := pool.ExecContext(ctx, `DELETE FROM users WHERE id = $1`, a); err != nil {
		t.Fatal(err)
	}
	want("the account is gone", a)
	want("the other account stays", b, "Theirs")
}
