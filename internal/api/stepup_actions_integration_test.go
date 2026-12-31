//go:build integration

package api

import (
	"archive/zip"
	"bytes"
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/appauth"
	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/drives"
	"github.com/apohor/rivolt/internal/email"
	"github.com/apohor/rivolt/internal/passkeys"
	"github.com/apohor/rivolt/internal/samples"
	"github.com/apohor/rivolt/internal/sessions"
	"github.com/apohor/rivolt/internal/settings"
)

// mailbox stands in for the mail provider: it keeps every message body and answers as told.
type mailbox struct {
	next   http.RoundTripper
	sent   []string
	status int
}

func (m *mailbox) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.URL.Host != "api.cloudflare.com" {
		return m.next.RoundTrip(r)
	}
	b, _ := io.ReadAll(r.Body)
	m.sent = append(m.sent, string(b))
	return &http.Response{StatusCode: m.status, Header: http.Header{"Content-Type": {"application/json"}}, Request: r,
		Body: io.NopCloser(strings.NewReader(`{"success":true,"errors":[],"messages":[],"result":{}}`))}, nil
}

// newActionsRig's account has not accepted the Terms: taking the data out and deleting the account must work all the same.
func newActionsRig(t *testing.T) (*stepUpRig, *mailbox) {
	t.Helper()
	g := newStepUpRig(t, "one")
	box := &mailbox{next: http.DefaultTransport, status: 200}
	http.DefaultTransport = box
	t.Cleanup(func() { http.DefaultTransport = box.next })
	resolvers := db.NewVehicleResolverFactory(g.pool)
	g.d.DB, g.d.SystemDB = g.pool, nil // the stores on the owner pool; poolOn moves them all at once
	g.d.Charges, g.d.Drives, g.d.Samples = charges.NewFactory(g.pool, resolvers), drives.NewFactory(g.pool, resolvers), samples.NewFactory(g.pool, resolvers)
	g.d.Settings = settings.NewFactory(g.pool)
	g.d.Email = email.New(email.Config{From: "Rivolt <hello@example.com>", CFAccountID: "a", CFAPIToken: "t"})
	g.d = poolOn(t, g.d)
	g.router = New(g.d)
	ctx := context.Background()
	if _, err := g.pool.ExecContext(ctx, `UPDATE users SET email = 'person@example.com' WHERE id = $1`, g.uid); err != nil {
		t.Fatal(err)
	}
	for id, at := range map[string]time.Time{"old": time.Date(2024, 3, 5, 12, 0, 0, 0, time.UTC), "new": time.Now().UTC().Add(-time.Hour)} {
		if err := g.d.Charges.For(g.uid).Upsert(auth.WithUser(ctx, g.uid), charges.Charge{ID: "charge-" + id, VehicleID: "rv-a", StartedAt: at, EndedAt: at.Add(time.Minute), EnergyAddedKWh: 10, Source: "live"}); err != nil {
			t.Fatal(err)
		}
	}
	return g, box
}

func (g *stepUpRig) act(code, method, path, body string) (int, http.Header, []byte) {
	g.t.Helper()
	h := http.Header{"Content-Type": {"application/json"}, stepUpHeader: {code + "." + stepUpVerifier}}
	w := g.do(appCaller(g.uid, g.phone), method, path, body, h)
	return w.Code, w.Header(), w.Body.Bytes()
}

func (box *mailbox) wants(t *testing.T, n int, words ...string) {
	t.Helper()
	if len(box.sent) != n {
		t.Fatalf("%d mails, want %d: %v", len(box.sent), n, box.sent)
	}
	for _, w := range append(words, "person@example.com") {
		if n > 0 && !strings.Contains(box.sent[n-1], w) {
			t.Errorf("the mail lacks %q: %s", w, box.sent[n-1])
		}
	}
}

func TestAppExportOnAStepUp(t *testing.T) {
	g, box := newActionsRig(t)
	code := g.codeFor(appauth.PurposeExport)
	// A bad format is told before the code is spent, and a code for this opens nothing else.
	if st, _, b := g.act(code, "POST", "/api/app/export", `{"format":"csv"}`); st != 400 {
		t.Fatalf("a bad format: %d %s", st, b)
	}
	box.wants(t, 0)
	st, h, b := g.act(code, "POST", "/api/app/export", `{"format":"zip"}`)
	if st != 200 || h.Get("Content-Type") != "application/zip" || h.Get("Cache-Control") != "no-store" {
		t.Fatalf("export: %d %v %.200s", st, h, b)
	}
	z, err := zip.NewReader(bytes.NewReader(b), int64(len(b)))
	if err != nil || len(z.File) == 0 {
		t.Fatalf("not a zip: %v", err)
	}
	box.wants(t, 1, "Your Rivolt data was exported")
	if st, _, b := g.act(code, "POST", "/api/app/export", `{"format":"zip"}`); st != 403 || !strings.Contains(string(b), stepUpInvalid) {
		t.Errorf("the same code again: %d %.100s", st, b)
	}
	st, h, b = g.act(g.codeFor(appauth.PurposeExport), "POST", "/api/app/export", `{"format":"json"}`)
	if st != 200 || h.Get("Content-Type") != "application/json" || !bytes.Contains(b, []byte("charge-old")) {
		t.Errorf("json: %d %v %.200s", st, h, b)
	}
	// The wrong purpose burns the code and does nothing.
	if st, _, b := g.act(g.codeFor(appauth.PurposeExport), "DELETE", "/api/data/account", `{"confirm":"delete my account"}`); st != 403 || !strings.Contains(string(b), stepUpInvalid) {
		t.Fatalf("an export's code on account delete: %d %s", st, b)
	}
	if countRows(context.Background(), t, g.pool, `SELECT count(*) FROM users WHERE id = $1`, g.uid) != 1 {
		t.Fatal("the account is gone")
	}
	// A browser has GET /api/export; this route is not a second door for it.
	web := func(ctx context.Context) context.Context {
		return auth.WithSession(auth.WithUser(ctx, g.uid), auth.SessionRef{ID: uuid.New(), Kind: sessions.KindWeb})
	}
	if w := g.do(web, "POST", "/api/app/export", `{"format":"zip"}`, nil); w.Code != 403 {
		t.Errorf("a web session: %d", w.Code)
	}
}

func TestAppDeletesHistoryOnAStepUp(t *testing.T) {
	g, box := newActionsRig(t)
	ctx := context.Background()
	left := func() int {
		return countRows(ctx, t, g.pool, `SELECT count(*) FROM charges WHERE user_id = $1`, g.uid)
	}
	code := g.codeFor(appauth.PurposeDeleteHistory)
	if st, _, b := g.act(code, "POST", "/api/data/delete-range", `{"before":"2025-01","confirm":true}`); st != 403 || !strings.Contains(string(b), termsRequiredError) {
		t.Errorf("behind on the Terms: %d %s", st, b)
	}
	g.acceptTerms()
	for _, body := range []string{`{"before":"2025-01"}`, `{"before":"soon","confirm":true}`, `{"before":"2999-01","confirm":true}`, `nope`} {
		if st, _, b := g.act(code, "POST", "/api/data/delete-range", body); st != 400 {
			t.Errorf("%s: %d %s", body, st, b)
		}
	}
	if left() != 2 {
		t.Fatal("a refused request deleted something")
	}
	oldest := func() string {
		w := g.do(appCaller(g.uid, g.phone), "GET", "/api/data/oldest", "", nil)
		if w.Code != 200 {
			t.Fatalf("oldest: %d %s", w.Code, w.Body)
		}
		return strings.TrimSpace(w.Body.String())
	}
	if got := oldest(); got != `{"oldest":"2024-03-05T12:00:00Z"}` {
		t.Errorf("before the delete: %s", got)
	}
	// The full copy that thinning keeps of a month: the request role has no rights on it.
	if _, err := g.pool.ExecContext(ctx, `CREATE TABLE vehicle_state_y2024_03_full (user_id uuid, at timestamptz)`); err != nil {
		t.Fatal(err)
	}
	if _, err := g.pool.ExecContext(ctx, `INSERT INTO vehicle_state_y2024_03_full VALUES ($1, '2024-03-05'), ($2, '2024-03-05')`, g.uid, uuid.New()); err != nil {
		t.Fatal(err)
	}
	box.status = 500 // a mail that can't be sent stops nothing
	if st, _, b := g.act(code, "POST", "/api/data/delete-range", `{"before":"2025-01","confirm":true}`); st != 200 || !strings.Contains(string(b), `"charges":1`) {
		t.Fatalf("delete: %d %s", st, b)
	}
	if left() != 1 {
		t.Errorf("%d charges left, want the recent one", left())
	}
	if n := countRows(ctx, t, g.pool, `SELECT count(*) FROM vehicle_state_y2024_03_full WHERE user_id <> $1`, g.uid); n != 1 {
		t.Errorf("another account's rows in the full copy: %d, want 1", n)
	}
	if got := oldest(); got == `{"oldest":null}` || strings.Contains(got, "2024-") {
		t.Errorf("after the delete: %s", got)
	}
	if _, err := g.pool.ExecContext(ctx, `DELETE FROM charges WHERE user_id = $1`, g.uid); err != nil {
		t.Fatal(err)
	}
	if got := oldest(); got != `{"oldest":null}` {
		t.Errorf("with no data: %s", got)
	}
	// A delete that stopped part way can leave any one of these: each alone must show, and the delete must clear it.
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := g.pool.ExecContext(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	at, cutoff := time.Date(2024, 3, 1, 0, 0, 0, 0, time.UTC), time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC)
	exec(`INSERT INTO vehicles (user_id, rivian_vehicle_id) VALUES ($1, 'rv-left') ON CONFLICT DO NOTHING`, g.uid)
	exec(`INSERT INTO saved_trips (user_id, name, inputs) VALUES ($1, 'left', '{}')`, g.uid)
	for table, insert := range map[string]string{
		"rivian_receipts":             `INSERT INTO rivian_receipts (user_id, transaction_id, started_at, ended_at) VALUES ($1, 't', $2, $2)`,
		"charges_deleted_backup":      `INSERT INTO charges_deleted_backup (batch_id, kind, charge_id, user_id, "row") VALUES (gen_random_uuid(), 'charge', gen_random_uuid(), $1, jsonb_build_object('started_at', $2::timestamptz))`,
		"charges_capped_backup":       `INSERT INTO charges_capped_backup (batch_id, charge_id, user_id, "row", capped_to) VALUES (gen_random_uuid(), gen_random_uuid(), $1, jsonb_build_object('started_at', $2::timestamptz), $2)`,
		"trip_plan_links":             `INSERT INTO trip_plan_links (saved_trip_id, user_id, trip_id, status, started_at, ended_at, plan_snapshot) SELECT id, $1, 'x', 'linked', $2::timestamptz, $2, '{}' FROM saved_trips WHERE user_id = $1`,
		"trip_names":                  `INSERT INTO trip_names (user_id, vehicle_id, started_at, ended_at, name) VALUES ($1, 'rv-left', $2::timestamptz, $2::timestamptz + interval '1 day', 'n')`,
		"own_trip_items":              `WITH t AS (INSERT INTO own_trips (user_id, vehicle_id) VALUES ($1, 'rv-left') RETURNING user_id, id) INSERT INTO own_trip_items (user_id, vehicle_id, kind, activity_id, trip_id, started_at, ended_at) SELECT user_id, 'rv-left', 'drive', 'd', id, $2::timestamptz, $2::timestamptz FROM t`,
		"push_notifications":          `INSERT INTO push_notifications (id, user_id, kind, title, body, created_at) VALUES (gen_random_uuid(), $1, 'k', 't', 'b', $2)`,
		"peak_rate_alerts":            `INSERT INTO peak_rate_alerts (user_id, vehicle_id, plugged_after, sent_at) SELECT $1, id, $2::timestamptz, $2 FROM vehicles WHERE user_id = $1 LIMIT 1`,
		"next_stop_alerts":            `INSERT INTO next_stop_alerts (user_id, saved_trip_id, stop_key, short_at) SELECT $1, id, 'k', $2::timestamptz FROM saved_trips WHERE user_id = $1`,
		"trip_tomorrow_alerts":        `INSERT INTO trip_tomorrow_alerts (user_id, saved_trip_id, depart_at, sent_at) SELECT $1, id, $2::timestamptz, $2 FROM saved_trips WHERE user_id = $1`,
		"left_open_alerts":            `INSERT INTO left_open_alerts (user_id, vehicle_id, episode_started_at) SELECT $1, id, $2::timestamptz FROM vehicles WHERE user_id = $1 LIMIT 1`,
		"archive_months":              `INSERT INTO archive_months (user_id, vehicle_id, month, rows, first_at, last_at, sha256_object, bytes) SELECT $1, id, $2::date, 1, $2, $2, 'x', 1 FROM vehicles WHERE user_id = $1 LIMIT 1`,
		"vehicle_state_y2024_03_full": `INSERT INTO vehicle_state_y2024_03_full VALUES ($1, $2)`,
	} {
		exec(insert, g.uid, at)
		if got := oldest(); got != `{"oldest":"2024-03-01T00:00:00Z"}` {
			t.Errorf("only %s left: %s", table, got)
		}
		if err := db.DeleteUserArchiveBefore(ctx, g.pool, g.uid, cutoff); err != nil {
			t.Fatal(err)
		}
		if err := db.DeleteUserHistoryBefore(ctx, g.pool, g.uid, cutoff); err != nil {
			t.Fatal(err)
		}
		if got := oldest(); got != `{"oldest":null}` {
			t.Errorf("%s after its delete: %s", table, got)
		}
	}
	box.wants(t, 1, "January 2025")
}

// The website's full reset, with a thinned month's full copy present: only this account's rows in it go.
func TestWebResetClearsTheFullCopies(t *testing.T) {
	g, _ := newActionsRig(t)
	g.acceptTerms()
	ctx := context.Background()
	other := uuid.New()
	if _, err := g.pool.ExecContext(ctx, `CREATE TABLE vehicle_state_y2024_03_full (user_id uuid, at timestamptz)`); err != nil {
		t.Fatal(err)
	}
	if _, err := g.pool.ExecContext(ctx, `INSERT INTO vehicle_state_y2024_03_full VALUES ($1, '2024-03-05'), ($2, '2024-03-05')`, g.uid, other); err != nil {
		t.Fatal(err)
	}
	web := func(ctx context.Context) context.Context {
		return auth.WithSession(auth.WithUser(ctx, g.uid), auth.SessionRef{ID: uuid.New(), Kind: sessions.KindWeb})
	}
	if w := g.do(web, "DELETE", "/api/data/sessions", "", nil); w.Code != 200 {
		t.Fatalf("reset: %d %s", w.Code, w.Body)
	}
	for uid, want := range map[uuid.UUID]int{g.uid: 0, other: 1} {
		if n := countRows(ctx, t, g.pool, `SELECT count(*) FROM vehicle_state_y2024_03_full WHERE user_id = $1`, uid); n != want {
			t.Errorf("rows left in the full copy: %d, want %d", n, want)
		}
	}
	if n := countRows(ctx, t, g.pool, `SELECT count(*) FROM charges WHERE user_id = $1`, g.uid); n != 0 {
		t.Errorf("%d charges left", n)
	}
}

func TestAppDeletesTheAccountOnAStepUp(t *testing.T) {
	g, box := newActionsRig(t)
	ctx := context.Background()
	const ok = `{"confirm":"delete my account"}`
	gone := func() bool {
		return countRows(ctx, t, g.pool, `SELECT count(*) FROM users WHERE id = $1`, g.uid) == 0
	}
	code := g.codeFor(appauth.PurposeDeleteAccount)
	if st, _, b := g.act(code, "DELETE", "/api/data/account", `{"confirm":"yes"}`); st != 400 || gone() {
		t.Fatalf("the wrong words: %d %s", st, b)
	}
	// The last admin is told before being sent to sign in, and keeps the code.
	if _, err := g.pool.ExecContext(ctx, `UPDATE users SET role = 'admin' WHERE id = $1`, g.uid); err != nil {
		t.Fatal(err)
	}
	w := g.do(appCaller(g.uid, g.phone), "DELETE", "/api/data/account", ok, http.Header{"Content-Type": {"application/json"}})
	if w.Code != http.StatusConflict || gone() {
		t.Errorf("the last admin, no code: %d %s", w.Code, w.Body)
	}
	if _, err := g.pool.ExecContext(ctx, `UPDATE users SET role = 'user' WHERE id = $1`, g.uid); err != nil {
		t.Fatal(err)
	}
	box.wants(t, 0)
	if st, _, b := g.act(code, "DELETE", "/api/data/account", ok); st/100 != 2 || !gone() {
		t.Fatalf("delete: %d %s, gone %v", st, b, gone())
	}
	box.wants(t, 1, "Your Rivolt account was deleted")
	if countRows(ctx, t, g.pool, `SELECT count(*) FROM sessions WHERE id = $1`, g.phone) != 0 {
		t.Error("the phone's session outlived the account")
	}
}

// Removing a passkey and signing out the other devices: each on its own code, on the account's own rows, and the phone stays signed in.
func TestAppRemovesAPasskeyAndSignsOthersOutOnAStepUp(t *testing.T) {
	g, _ := newActionsRig(t)
	ctx := context.Background()
	keys := passkeys.NewPGStore(g.pool)
	svc, err := passkeys.New(passkeys.Config{RPID: "rivolt.test", Origins: []string{"https://rivolt.test"}}, keys)
	if err != nil {
		t.Fatal(err)
	}
	ss, err := sessions.New(g.pool, stepUpTestPepper)
	if err != nil {
		t.Fatal(err)
	}
	g.d.Passkeys = svc
	g.d.Sessions = &SessionsAPI{Store: ss, Current: func(r *http.Request) (uuid.UUID, bool) {
		ref, ok := auth.SessionFromContext(r.Context())
		return ref.ID, ok
	}}
	g.router = New(g.d)
	stranger, err := db.EnsureUser(ctx, g.pool, "stranger")
	if err != nil {
		t.Fatal(err)
	}
	add := func(uid uuid.UUID, cred string) uuid.UUID {
		id := uuid.New()
		if err := keys.Add(ctx, passkeys.Credential{ID: id, UserID: uid, CredentialID: []byte(cred), PublicKey: []byte("pk"), Label: cred, CreatedAt: time.Now()}); err != nil {
			t.Fatal(err)
		}
		return id
	}
	mine, theirs := add(g.uid, "mine"), add(stranger, "theirs")
	left := func() int { return countRows(ctx, t, g.pool, `SELECT count(*) FROM webauthn_credentials`) }
	if st, _, b := g.act(g.codeFor(appauth.PurposeSignOutOthers), "DELETE", passkeysPrefix+mine.String(), ""); st != 403 || !strings.Contains(string(b), stepUpInvalid) || left() != 2 {
		t.Fatalf("another action's code: %d %s, %d passkeys left", st, b, left())
	}
	if st, _, b := g.act(g.codeFor(appauth.PurposePasskeyRemove), "DELETE", passkeysPrefix+theirs.String(), ""); st != 404 || left() != 2 {
		t.Fatalf("another account's passkey: %d %s, %d left", st, b, left())
	}
	code := g.codeFor(appauth.PurposePasskeyRemove)
	if st, _, b := g.act(code, "DELETE", passkeysPrefix+mine.String(), ""); st != 204 || left() != 1 {
		t.Fatalf("remove: %d %s, %d left", st, b, left())
	}
	if st, _, _ := g.act(code, "DELETE", passkeysPrefix+mine.String(), ""); st != 403 {
		t.Errorf("the same code again: %d", st)
	}

	for _, kind := range []string{sessions.KindWeb, sessions.KindApp} {
		if _, _, err := ss.Create(ctx, g.uid, time.Hour, sessions.CreateOpts{Kind: kind}); err != nil {
			t.Fatal(err)
		}
	}
	if _, _, err := ss.Create(ctx, stranger, time.Hour, sessions.CreateOpts{Kind: sessions.KindWeb}); err != nil {
		t.Fatal(err)
	}
	live := func(uid uuid.UUID) int {
		return countRows(ctx, t, g.pool, `SELECT count(*) FROM sessions WHERE user_id = $1 AND revoked_at IS NULL`, uid)
	}
	if live(g.uid) != 3 {
		t.Fatalf("%d live sessions to begin with, want 3", live(g.uid))
	}
	if st, _, b := g.act(g.codeFor(appauth.PurposeSignOutOthers), "POST", signOutOthersPath, "{}"); st != 200 || !strings.Contains(string(b), `"revoked":2`) {
		t.Fatalf("sign out others: %d %s", st, b)
	}
	if live(g.uid) != 1 || live(stranger) != 1 || countRows(ctx, t, g.pool, `SELECT count(*) FROM sessions WHERE id = $1 AND revoked_at IS NULL`, g.phone) != 1 {
		t.Fatalf("left: %d of mine, %d of the stranger's; want this phone and theirs", live(g.uid), live(stranger))
	}
}

// The app's token turns the Rivian receipts on by itself, and off only after a sign-in made for that: off deletes what was stored.
func TestAppTurnsReceiptsOffOnAStepUp(t *testing.T) {
	g, _ := newActionsRig(t)
	ctx := context.Background()
	g.d.Settings = settings.NewFactory(g.pool)
	g.router = New(g.d)
	const path = "/api/settings/rivian-receipts"
	put := func(body string) (int, string) {
		w := g.do(appCaller(g.uid, g.phone), "PUT", path, body, http.Header{"Content-Type": {"application/json"}})
		return w.Code, w.Body.String()
	}
	if st, b := put(`{"opt_in":true}`); st != 200 || !strings.Contains(b, `"opt_in":true`) {
		t.Fatalf("on: %d %s", st, b)
	}
	if _, err := g.pool.Exec(`INSERT INTO rivian_receipts (user_id, transaction_id, started_at, ended_at) VALUES ($1, 'txn-1', now() - interval '1 hour', now())`, g.uid); err != nil {
		t.Fatal(err)
	}
	stored := func() int {
		return countRows(ctx, t, g.pool, `SELECT count(*) FROM rivian_receipts WHERE user_id = $1`, g.uid)
	}
	on := func() bool { return g.d.Settings.RivianReceiptsOptIn(ctx, g.uid) }
	if st, b := put(`{"opt_in":false}`); st != 403 || !strings.Contains(b, stepUpRequired) {
		t.Errorf("off with the token alone: %d %s", st, b)
	}
	for _, body := range []string{`{}`, `{"opt_in":null}`, `{`} {
		if st, b := put(body); st != 400 {
			t.Errorf("%s: %d %s, want 400", body, st, b)
		}
	}
	if st, _, b := g.act(g.codeFor(appauth.PurposeSignOutOthers), "PUT", path, `{"opt_in":false}`); st != 403 || !strings.Contains(string(b), stepUpInvalid) {
		t.Errorf("another action's code: %d %s", st, b)
	}
	if stored() != 1 || !on() {
		t.Fatalf("after refusals: %d receipts, on %v", stored(), on())
	}
	if st, _, b := g.act(g.codeFor(appauth.PurposeReceiptsOff), "PUT", path, `{"opt_in":false}`); st != 200 || !strings.Contains(string(b), `"opt_in":false`) {
		t.Fatalf("off: %d %s", st, b)
	}
	if stored() != 0 || on() {
		t.Errorf("after off: %d receipts, on %v", stored(), on())
	}
}
