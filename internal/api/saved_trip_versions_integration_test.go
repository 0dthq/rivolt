//go:build integration

package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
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
	"github.com/apohor/rivolt/internal/testpg"
	"github.com/apohor/rivolt/internal/trips"
)

type tripAnswer struct {
	ID, Name, Version, Error, Class string
	Inputs, Plan, Advice            json.RawMessage
	UpdatedAt                       time.Time `json:"updated_at"`
	PreviousID                      string    `json:"previous_id"`
	Trip                            *tripAnswer
}

// tripBench is the saved-trip routes on a real database, on the request role when CI asks for it (poolOn).
type tripBench struct {
	t     *testing.T
	owner *sql.DB
	d     Deps
	rt    chi.Router
}

func newTripBench(ctx context.Context, t *testing.T) *tripBench {
	t.Helper()
	pool, err := db.Open(ctx, testpg.DSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	d := poolOn(t, Deps{DB: pool, Trips: trips.NewFactory(pool)})
	b := &tripBench{t: t, owner: pool, d: d, rt: chi.NewRouter()}
	b.rt.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			next.ServeHTTP(w, r.WithContext(auth.WithUser(r.Context(), uuid.MustParse(r.Header.Get("X-Test-User")))))
		})
	})
	as := func(f func(s *trips.Store) http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			u, _ := auth.UserFromContext(r.Context())
			f(d.Trips.For(u))(w, r)
		}
	}
	b.rt.Get("/s", as(func(s *trips.Store) http.HandlerFunc { return handleSavedTripsList(s, nil, uuid.Nil) }))
	b.rt.Post("/s", as(func(s *trips.Store) http.HandlerFunc { return handleSavedTripCreate(s, nil, uuid.Nil) }))
	b.rt.Put("/s/{id}", as(func(s *trips.Store) http.HandlerFunc { return handleSavedTripUpdate(s, nil, uuid.Nil) }))
	b.rt.Delete("/s/{id}", as(handleSavedTripDelete))
	b.rt.Get("/s/{id}/versions", as(handleSavedTripVersions))
	b.rt.Post("/s/{id}/restore", as(func(s *trips.Store) http.HandlerFunc { return handleSavedTripRestore(s, nil, uuid.Nil) }))
	return b
}

func (b *tripBench) user(ctx context.Context, name string) uuid.UUID {
	b.t.Helper()
	u, err := db.EnsureUser(ctx, b.owner, name)
	if err != nil {
		b.t.Fatal(err)
	}
	return u
}

func (b *tripBench) raw(u uuid.UUID, method, path, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("X-Test-User", u.String())
	rec := httptest.NewRecorder()
	b.rt.ServeHTTP(rec, req)
	return rec
}

func (b *tripBench) do(u uuid.UUID, want int, method, path, body string) tripAnswer {
	b.t.Helper()
	rec := b.raw(u, method, path, body)
	if rec.Code != want {
		b.t.Fatalf("%s %s %s: %d %s, want %d", method, path, body, rec.Code, rec.Body, want)
	}
	var out tripAnswer
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return out
}

func (b *tripBench) versions(u uuid.UUID, id string) []trips.Version {
	b.t.Helper()
	rec := b.raw(u, "GET", "/s/"+id+"/versions", "")
	var out []trips.Version
	if err := json.Unmarshal(rec.Body.Bytes(), &out); rec.Code != 200 || err != nil {
		b.t.Fatalf("versions: %d %s", rec.Code, rec.Body)
	}
	return out
}

func (b *tripBench) kept(id string) int {
	b.t.Helper()
	var n int
	if err := b.owner.QueryRow(`SELECT count(*) FROM saved_trip_versions WHERE trip_id = $1`, id).Scan(&n); err != nil {
		b.t.Fatal(err)
	}
	return n
}

// stored is the trip as the list gives it.
func (b *tripBench) stored(u uuid.UUID, id string) tripAnswer {
	b.t.Helper()
	var l []tripAnswer
	_ = json.Unmarshal(b.raw(u, "GET", "/s", "").Body.Bytes(), &l)
	for _, t := range l {
		if t.ID == id {
			return t
		}
	}
	b.t.Fatalf("trip %s is not in the list", id)
	return tripAnswer{}
}

func content(t tripAnswer) string {
	return fmt.Sprint(t.Name, string(t.Inputs), string(t.Plan), string(t.Advice))
}

func TestSavedTripKeepsWhatAnUpdateOverwrites(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	b := newTripBench(ctx, t)
	u, other := b.user(ctx, "versions-a"), b.user(ctx, "versions-b")
	restore := func(id, version string) string { return fmt.Sprintf(`{"id":%q,"version":%q}`, id, version) }

	made := b.do(u, 201, "POST", "/s", `{"name":"Lake","inputs":{"o":1.0},"plan":{"p":1},"advice":{"a":1}}`)
	path := "/s/" + made.ID
	if made.Version == "" || made.Version != b.stored(u, made.ID).Version {
		t.Fatalf("version of a new trip %q, in the list %q", made.Version, b.stored(u, made.ID).Version)
	}

	// The app's save: no version, no advice. It is stored as before, and what was there comes back whole.
	app := b.do(u, 200, "PUT", path, `{"name":"Lake","inputs":{"o":2},"plan":{"p":2}}`)
	if app.PreviousID == "" || app.Version == made.Version || len(app.Advice) != 0 || string(app.Plan) != `{"p":2}` {
		t.Fatalf("update without a version: %+v", app)
	}
	if v := b.versions(u, made.ID); len(v) != 1 || v[0].ID.String() != app.PreviousID || v[0].Name != "Lake" || string(v[0].Inputs) != `{"o":1.0}` || !v[0].SavedAt.Equal(made.UpdatedAt) {
		t.Fatalf("versions after an update: %+v", v)
	}
	undone := b.do(u, 200, "POST", path+"/restore", restore(app.PreviousID, app.Version))
	if content(undone) != content(made) || undone.Version != made.Version {
		t.Fatalf("undo gave %+v, want %+v", undone, made)
	}
	// The undo can be undone, and neither step leaves a version behind that is the trip itself.
	redone := b.do(u, 200, "POST", path+"/restore", restore(undone.PreviousID, undone.Version))
	if content(redone) != content(app) || b.kept(made.ID) != 1 {
		t.Fatalf("undo of the undo gave %+v with %d versions", redone, b.kept(made.ID))
	}

	// The same content again: nothing kept, the version stays, updated_at moves as before.
	again := b.do(u, 200, "PUT", path, `{"name":"Lake","inputs":{"o":2},"plan":{"p":2},"advice":null}`)
	if again.PreviousID != "" || again.Version != redone.Version || b.kept(made.ID) != 1 || !again.UpdatedAt.After(redone.UpdatedAt) {
		t.Errorf("unchanged update: %+v, %d versions", again, b.kept(made.ID))
	}

	// Made from an older version: refused, nothing written, and the stored trip is in the answer.
	before := b.stored(u, made.ID)
	no := b.do(u, 409, "PUT", path, `{"name":"Old page","inputs":{"o":3},"version":"`+made.Version+`"}`)
	if no.Class != "changed" || no.Error == "" || no.Trip == nil || content(*no.Trip) != content(before) || no.Trip.Version != before.Version {
		t.Errorf("update from an older version: %+v", no)
	}
	if no = b.do(u, 409, "POST", path+"/restore", restore(b.versions(u, made.ID)[0].ID.String(), made.Version)); no.Class != "changed" || no.Trip == nil {
		t.Errorf("restore from an older version: %+v", no)
	}
	if now := b.stored(u, made.ID); content(now) != content(before) || !now.UpdatedAt.Equal(before.UpdatedAt) || b.kept(made.ID) != 1 {
		t.Errorf("a refused change was stored: %+v", now)
	}

	// A save whose answer got lost, sent again: done, and still undoable. 1.0 for 1.00 is another spelling, so another content.
	sent := `{"name":"Lake 2","inputs":{"o":1.00},"plan":{"overnight_backup":{"charger":{"own":{"at":"x"},"n":1}}},"version":"` + before.Version + `"}`
	first, second := b.do(u, 200, "PUT", path, sent), b.do(u, 200, "PUT", path, sent)
	if first.PreviousID == "" || second.PreviousID != first.PreviousID || second.Version != first.Version || b.kept(made.ID) != 2 {
		t.Errorf("retried save: %+v then %+v, %d versions", first, second, b.kept(made.ID))
	}
	// Sent from yet another version it is stored as well, but what is kept is not what that page had: nothing to undo to.
	if other := b.do(u, 200, "PUT", path, strings.Replace(sent, before.Version, made.Version, 1)); other.PreviousID != "" || other.Version != first.Version || b.kept(made.ID) != 2 {
		t.Errorf("the same content from another version: %+v, %d versions", other, b.kept(made.ID))
	}
	if x := b.do(u, 200, "PUT", path, `{"name":"Lake 2","inputs":{"o":1.0},"plan":{"overnight_backup":{"charger":{"n":1}}},"version":"`+first.Version+`"}`); x.PreviousID == "" || x.Version == first.Version {
		t.Errorf("1.0 for 1.00 keeps the version %q but not what was there: %+v", first.Version, x)
	}

	// The newest five stay.
	for i := 0; i < trips.KeptVersions+2; i++ {
		b.do(u, 200, "PUT", path, fmt.Sprintf(`{"name":"n%d","inputs":{}}`, i))
	}
	v := b.versions(u, made.ID)
	if len(v) != trips.KeptVersions || v[0].Name != "n5" || v[len(v)-1].Name != "n1" {
		t.Errorf("versions after many updates: %+v", v)
	}

	// A name taken since: nothing changes, and the version is still there to be used.
	now := b.stored(u, made.ID)
	b.do(u, 201, "POST", "/s", `{"name":"n5","inputs":{}}`)
	if no = b.do(u, 409, "POST", path+"/restore", restore(v[0].ID.String(), now.Version)); no.Class != "name_taken" || len(b.versions(u, made.ID)) != trips.KeptVersions {
		t.Errorf("restore under a taken name: %+v", no)
	}

	// Bad asks, and another account.
	b.do(u, 400, "POST", path+"/restore", `{"id":"`+v[0].ID.String()+`"}`)
	b.do(u, 400, "POST", path+"/restore", `{"version":"`+now.Version+`"}`)
	b.do(u, 404, "POST", path+"/restore", restore(uuid.NewString(), now.Version))
	b.do(other, 404, "GET", path+"/versions", "")
	b.do(other, 404, "POST", path+"/restore", restore(v[0].ID.String(), now.Version))
	b.do(other, 404, "PUT", path, `{"name":"theirs","inputs":{}}`)
	mine := b.do(other, 201, "POST", "/s", `{"name":"mine","inputs":{}}`)
	b.do(other, 404, "POST", "/s/"+mine.ID+"/restore", restore(v[0].ID.String(), mine.Version)) // someone else's version onto one's own trip
	if content(b.stored(u, made.ID)) != content(now) {
		t.Error("a refused call changed the trip")
	}

	// Gone with the trip, and with the account.
	b.do(u, 204, "DELETE", path, "")
	if b.kept(made.ID) != 0 {
		t.Error("versions outlive their trip")
	}
	b.do(other, 200, "PUT", "/s/"+mine.ID, `{"name":"mine","inputs":{"x":1}}`)
	if b.kept(mine.ID) != 1 {
		t.Fatal("no version to delete")
	}
	if err := db.DeleteUser(ctx, b.owner, other); err != nil {
		t.Fatal(err)
	}
	if b.kept(mine.ID) != 0 {
		t.Error("versions outlive their account")
	}
}

// Two pages change the trip from the same version at once: one is stored, the other is told.
func TestSavedTripOneOfTwoUpdatesFromTheSameVersionWins(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	b := newTripBench(ctx, t)
	u := b.user(ctx, "versions-race")
	made := b.do(u, 201, "POST", "/s", `{"name":"Race","inputs":{}}`)
	for round := 0; round < 10; round++ {
		base := b.stored(u, made.ID).Version
		codes := make([]int, 4)
		var wg sync.WaitGroup
		for i := range codes {
			wg.Add(1)
			go func() {
				defer wg.Done()
				codes[i] = b.raw(u, "PUT", "/s/"+made.ID, fmt.Sprintf(`{"name":"Race","inputs":{"r":%d,"i":%d},"version":%q}`, round, i, base)).Code
			}()
		}
		wg.Wait()
		n := map[int]int{}
		for _, c := range codes {
			n[c]++
		}
		if n[200] != 1 || n[409] != 3 {
			t.Fatalf("round %d: %v, want one 200 and three 409", round, codes)
		}
	}
}

// A backup file put back over a trip of the same name keeps what the trip held; put back twice, it keeps nothing more. A trip saved under that
// name while the file is read is not lost either.
func TestSavedTripRestoredFromABackupKeepsWhatItOverwrites(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	b := newTripBench(ctx, t)
	u := b.user(ctx, "versions-backup")
	uctx := auth.WithUser(ctx, u)
	at := time.Date(2026, 5, 1, 8, 0, 0, 0, time.UTC)
	row := func(name string) savedTripRow {
		return savedTripRow{Name: name, Inputs: json.RawMessage(`{"from":"file"}`), Plan: json.RawMessage(`null`), CreatedAt: at, UpdatedAt: at}
	}
	made := b.do(u, 201, "POST", "/s", `{"name":"Lake","inputs":{"from":"page"},"plan":{"p":1}}`)
	for i := 0; i < 2; i++ {
		if err := upsertSavedTrip(uctx, b.d.DB, u, row("Lake")); err != nil {
			t.Fatal(err)
		}
	}
	v := b.versions(u, made.ID)
	now := b.stored(u, made.ID)
	if len(v) != 1 || string(now.Inputs) != `{"from":"file"}` || !now.UpdatedAt.Equal(at) {
		t.Fatalf("after the backup: %+v, versions %+v", now, v)
	}
	if back := b.do(u, 200, "POST", "/s/"+made.ID+"/restore", fmt.Sprintf(`{"id":%q,"version":%q}`, v[0].ID, now.Version)); content(back) != content(made) {
		t.Errorf("brought back %+v, want %+v", back, made)
	}

	for i := 0; i < 20; i++ {
		name := fmt.Sprintf("Race %d", i)
		var wg sync.WaitGroup
		var code int
		var err error
		wg.Add(2)
		go func() {
			defer wg.Done()
			code = b.raw(u, "POST", "/s", fmt.Sprintf(`{"name":%q,"inputs":{"from":"page"}}`, name)).Code
		}()
		go func() { defer wg.Done(); err = upsertSavedTrip(uctx, b.d.DB, u, row(name)) }()
		wg.Wait()
		if err != nil || (code != 201 && code != 409) {
			t.Fatalf("race %d: save %d, backup %v", i, code, err)
		}
		var id string
		if err := b.owner.QueryRow(`SELECT id FROM saved_trips WHERE user_id = $1 AND name = $2`, u, name).Scan(&id); err != nil {
			t.Fatal(err)
		}
		if want := map[int]int{201: 1, 409: 0}[code]; b.kept(id) != want {
			t.Errorf("race %d: the page's save answered %d, %d versions kept, want %d", i, code, b.kept(id), want)
		}
	}
}
