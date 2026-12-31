//go:build integration

package api

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/logging"
	"github.com/apohor/rivolt/internal/signupsource"
	"github.com/apohor/rivolt/internal/testpg"
)

// Apple is asked once, only for a new account made in the app, and only the three values are kept.
func TestAdSourceOnce(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	pool, err := db.Open(ctx, testpg.DSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	user := func(name string, client string) uuid.UUID {
		uid, err := db.EnsureUser(signupsource.With(ctx, signupsource.Info{Client: client, Source: "app_store"}), pool, name)
		if err != nil {
			t.Fatal(err)
		}
		return uid
	}
	fresh := user("ad-new", signupsource.ClientIOSApp)
	web := user("ad-web", signupsource.ClientWebMobile)
	old := user("ad-old", signupsource.ClientIOSApp)
	if _, err := pool.ExecContext(ctx, `UPDATE users SET created_at = now() - interval '25 hours' WHERE id = $1`, old); err != nil {
		t.Fatal(err)
	}

	var calls atomic.Int32
	apple := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		_, _ = io.WriteString(w, `{"attribution":true,"campaignId":42,"keywordId":99,"countryOrRegion":"US"}`)
	}))
	defer apple.Close()
	saved := make(chan struct{}, 8)
	a := appleAds{url: apple.URL, wait: time.Millisecond, done: func() { saved <- struct{}{} }}
	post := func(uid uuid.UUID) int {
		r := httptest.NewRequest(http.MethodPost, "/api/app/ad-source", strings.NewReader(`{"token":"tok"}`))
		r = r.WithContext(auth.WithUser(r.Context(), uid))
		w := httptest.NewRecorder()
		a.handle(pool)(w, r)
		return w.Code
	}

	for uid, want := range map[uuid.UUID]bool{fresh: true, web: false, old: false} {
		if got := db.AdSourceWanted(ctx, pool, uid); got != want {
			t.Fatalf("wanted %v, want %v", got, want)
		}
	}
	// The app learns it from /api/auth/me; a browser session is never told.
	me := func(uid uuid.UUID, method string) bool {
		r := httptest.NewRequest(http.MethodGet, "/api/auth/me", nil)
		r = r.WithContext(logging.WithAuthMethod(auth.WithUser(r.Context(), uid), method))
		w := httptest.NewRecorder()
		handleMeEnrichedPlan(newMeAuth(t), pool, false, nil, false, nil, false, 0, nil)(w, r)
		var out struct {
			Wanted bool `json:"ad_source_wanted"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatalf("me %d %s", w.Code, w.Body.String())
		}
		return out.Wanted
	}
	if !me(fresh, logging.AuthBearer) || me(fresh, logging.AuthCookie) {
		t.Fatal("me says ad_source_wanted to the app, and only to the app")
	}
	for _, uid := range []uuid.UUID{web, old, fresh, fresh} {
		if code := post(uid); code != http.StatusNoContent {
			t.Fatalf("status %d", code)
		}
	}
	select {
	case <-saved:
	case <-ctx.Done():
		t.Fatal("never saved")
	}
	if n := calls.Load(); n != 1 {
		t.Fatalf("Apple asked %d times", n)
	}
	if db.AdSourceWanted(ctx, pool, fresh) {
		t.Fatal("still wanted after asking")
	}
	// An answer of "not from an ad" keeps nothing.
	organic := user("ad-organic", signupsource.ClientIOSApp)
	if err := db.SaveAdSource(ctx, pool, organic, db.AdSource{}); err != nil {
		t.Fatal(err)
	}
	if got, err := db.AdSourceFor(ctx, pool, organic); err != nil || got != nil {
		t.Fatalf("not from an ad stored %+v %v", got, err)
	}
	// An account that exists when the migration runs is never asked about, however new.
	if _, err := pool.ExecContext(ctx, `ALTER TABLE users DROP COLUMN ad_askable`); err != nil {
		t.Fatal(err)
	}
	before := user("ad-before", signupsource.ClientIOSApp)
	migration, err := os.ReadFile("../db/migrations/0157_ad_source.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.ExecContext(ctx, string(migration)); err != nil {
		t.Fatal(err)
	}
	if db.AdSourceWanted(ctx, pool, before) || !db.AdSourceWanted(ctx, pool, user("ad-after", signupsource.ClientIOSApp)) {
		t.Fatal("only accounts made after the migration are asked about")
	}

	got, err := db.AdSourceFor(ctx, pool, fresh)
	if err != nil || got == nil || !got.FromAd || got.CampaignID == nil || *got.CampaignID != 42 || got.KeywordID == nil || *got.KeywordID != 99 {
		t.Fatalf("stored %+v %v", got, err)
	}
	if got, err := db.AdSourceFor(ctx, pool, web); err != nil || got != nil {
		t.Fatalf("web account stored %+v %v", got, err)
	}
}
