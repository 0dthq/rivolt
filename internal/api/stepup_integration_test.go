//go:build integration

package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/appauth"
	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/logging"
	"github.com/apohor/rivolt/internal/oidc"
	"github.com/apohor/rivolt/internal/sessions"
	"github.com/apohor/rivolt/internal/testpg"
)

var stepUpTestPepper = []byte("0123456789abcdef0123456789abcdef")

const stepUpVerifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"

// stepUpRig is the real router on real stores, with two sign-in providers. The provider's own part (the callback, tested in internal/oidc) is stood
// in for by finishing the trip on the store.
type stepUpRig struct {
	t      *testing.T
	d      Deps
	pool   *sql.DB // the system pool
	router http.Handler
	su     *appauth.StepUps
	uid    uuid.UUID
	phone  uuid.UUID
}

// noTrips makes the OIDC service offer step-ups; its callback is not used here.
type noTrips struct{}

func (noTrips) Consume(context.Context, string, string) (oidc.StepUpTrip, error) {
	return oidc.StepUpTrip{}, oidc.ErrStepUpGone
}
func (noTrips) Verified(context.Context, oidc.StepUpTrip, uuid.UUID, string) error {
	return oidc.ErrStepUpGone
}

// withStepUpRoutes puts a table in place for one test.
func withStepUpRoutes(t *testing.T, routes ...stepUpRoute) {
	old := stepUpRoutes
	stepUpRoutes = routes
	t.Cleanup(func() { stepUpRoutes = old })
}

var testStepUpRoute = stepUpRoute{purpose: appauth.PurposeDeleteHistory, method: http.MethodPost, terms: true,
	match: func(p string) bool { return p == "/api/data/delete-range" },
	check: func(_ Deps, w http.ResponseWriter, _ *http.Request, body []byte) bool {
		if strings.Contains(string(body), "typo") {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "typo"})
			return false
		}
		return true
	}}

func newStepUpRig(t *testing.T, providers ...string) *stepUpRig {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	t.Cleanup(cancel)
	pool, err := db.Open(ctx, testpg.DSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	uid, err := db.EnsureUser(ctx, pool, "step-up")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.ExecContext(ctx, `UPDATE users SET role = 'user' WHERE id = $1`, uid); err != nil { // the first user is made the admin
		t.Fatal(err)
	}
	ss, err := sessions.New(pool, stepUpTestPepper)
	if err != nil {
		t.Fatal(err)
	}
	s, _, err := ss.Create(ctx, uid, time.Hour, sessions.CreateOpts{DeviceLabel: "Test iPhone", Kind: sessions.KindApp})
	if err != nil {
		t.Fatal(err)
	}
	store, err := appauth.New(pool, stepUpTestPepper)
	if err != nil {
		t.Fatal(err)
	}
	su, err := appauth.NewStepUps(pool, pool, stepUpTestPepper)
	if err != nil {
		t.Fatal(err)
	}
	var cfgs []oidc.ProviderConfig
	for _, p := range providers {
		cfgs = append(cfgs, oidc.ProviderConfig{Name: p, Kind: "oauth2-github", DisplayName: strings.ToUpper(p), ClientID: "x",
			RedirectURL: "https://rivolt.test/api/auth/oidc/" + p + "/callback"})
	}
	svc, err := oidc.New(ctx, oidc.Config{
		IssueSession: func(http.ResponseWriter, *http.Request, uuid.UUID) error { return nil },
		EnsureUser: func(context.Context, string, string, string, bool) (uuid.UUID, error) {
			return uuid.Nil, nil
		},
		Providers: cfgs, StepUp: noTrips{},
		ExistingUser: func(context.Context, string) (uuid.UUID, bool, error) { return uuid.Nil, false, nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	asvc, err := auth.New(auth.Config{UserIDFor: db.UserIDFor})
	if err != nil {
		t.Fatal(err)
	}
	a := &AppAuth{Store: store, StepUps: su, CallbackURL: "rivolt://auth",
		NewSession: func(context.Context, uuid.UUID, *http.Request, string) (string, time.Time, error) {
			return "", time.Time{}, nil
		}}
	d := poolOn(t, Deps{DB: pool, AppAuth: a, Auth: asvc, OIDC: svc})
	return &stepUpRig{t: t, d: d, pool: pool, router: New(d), su: a.StepUps, uid: uid, phone: s.ID}
}

// caller is who a request comes from; the zero value is a browser signed in to nothing.
type caller func(context.Context) context.Context

func appCaller(uid, session uuid.UUID) caller {
	return func(ctx context.Context) context.Context {
		return logging.WithAuthMethod(auth.WithSession(auth.WithUser(ctx, uid), auth.SessionRef{ID: session, Kind: sessions.KindApp}), logging.AuthBearer)
	}
}

var ipSeq byte

func (g *stepUpRig) do(as caller, method, target, body string, h http.Header, cookies ...*http.Cookie) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "https://rivolt.test"+target, strings.NewReader(body))
	ipSeq++ // the per-address limits are not under test
	r.RemoteAddr = "203.0.113." + string('0'+ipSeq%10) + ":4000"
	for k, v := range h {
		r.Header[k] = v
	}
	for _, c := range cookies {
		r.AddCookie(c)
	}
	if as != nil {
		r = r.WithContext(as(r.Context()))
	}
	w := httptest.NewRecorder()
	g.router.ServeHTTP(w, r)
	return w
}

func (g *stepUpRig) begin(as caller, purpose string) *httptest.ResponseRecorder {
	return g.do(as, "POST", "/api/auth/app/stepup", `{"purpose":"`+purpose+`","code_challenge":"`+appauth.Challenge(stepUpVerifier)+`"}`, nil)
}

func (g *stepUpRig) startURL() string { return g.startURLFor(appauth.PurposeDeleteHistory) }

func (g *stepUpRig) startURLFor(p appauth.Purpose) string {
	g.t.Helper()
	w := g.begin(appCaller(g.uid, g.phone), string(p))
	var resp stepUpResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil || w.Code != 200 || !strings.HasPrefix(resp.StartURL, stepUpStartPath+"?start=") {
		g.t.Fatalf("begin: %d %s", w.Code, w.Body)
	}
	return resp.StartURL
}

func (g *stepUpRig) acceptTerms() {
	g.t.Helper()
	if err := db.AcceptTerms(context.Background(), g.pool, g.uid, currentTermsVersion); err != nil {
		g.t.Fatal(err)
	}
}

func cookieNamed(w *httptest.ResponseRecorder, name string) *http.Cookie {
	for _, c := range w.Result().Cookies() {
		if c.Name == name {
			return c
		}
	}
	return nil
}

// signIn follows the provider link and finishes the trip as uid.
func (g *stepUpRig) signIn(browser *http.Cookie, provider string, uid uuid.UUID) {
	g.t.Helper()
	w := g.do(nil, "GET", stepUpPath+"/provider/"+provider, "", nil, browser)
	u, _ := url.Parse(w.Header().Get("Location"))
	if w.Code != http.StatusFound || u.Query().Get("state") == "" {
		g.t.Fatalf("provider: %d %q", w.Code, w.Header().Get("Location"))
	}
	ctx := context.Background()
	trip, err := g.su.ConsumeTrip(ctx, u.Query().Get("state"), provider)
	if err == nil {
		err = g.su.Verified(ctx, trip, uid, provider)
	}
	if err != nil {
		g.t.Fatal(err)
	}
}

func (g *stepUpRig) confirm(browser *http.Cookie, form url.Values) *httptest.ResponseRecorder {
	return g.do(nil, "POST", stepUpFinishPath, form.Encode(), http.Header{"Content-Type": {"application/x-www-form-urlencoded"}}, browser)
}

func (g *stepUpRig) code() string { return g.codeFor(appauth.PurposeDeleteHistory) }

func (g *stepUpRig) codeFor(p appauth.Purpose) string {
	g.t.Helper()
	browser := cookieNamed(g.do(nil, "GET", g.startURLFor(p), "", nil), stepUpCookie)
	g.signIn(browser, "one", g.uid)
	w := g.confirm(browser, url.Values{"decision": {"allow"}, "consent": {g.su.ConsentToken(browser.Value)}})
	u, _ := url.Parse(w.Header().Get("Location"))
	if w.Code != http.StatusFound || u.Scheme != "rivolt" || u.Query().Get("code") == "" {
		g.t.Fatalf("confirm: %d %q", w.Code, w.Header().Get("Location"))
	}
	return u.Query().Get("code")
}

func TestStepUpPages(t *testing.T) {
	withStepUpRoutes(t, testStepUpRoute)
	g := newStepUpRig(t, "one", "two")
	start := g.startURL()
	w := g.do(nil, "GET", start, "", nil)
	browser := cookieNamed(w, stepUpCookie)
	if w.Code != 200 || browser == nil {
		t.Fatalf("start: %d, cookie %v", w.Code, browser)
	}
	if !browser.HttpOnly || browser.Path != stepUpPath || browser.SameSite != http.SameSiteLaxMode || browser.MaxAge <= 0 {
		t.Errorf("cookie %+v", browser)
	}
	for _, want := range []string{"delete part of your drives and charges", "Only continue if you just asked for this in the app", stepUpPath + "/provider/one", stepUpPath + "/provider/two"} {
		if !strings.Contains(w.Body.String(), want) {
			t.Errorf("the start page lacks %q", want)
		}
	}
	if strings.Contains(w.Body.String(), "step-up") {
		t.Error("the start page names the account before anyone signed in")
	}
	for k, want := range map[string]string{"Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY", "Cache-Control": "no-store"} {
		if got := w.Header().Get(k); got != want {
			t.Errorf("%s = %q, want %q", k, got, want)
		}
	}
	// A reload in this browser works; the same link in another browser does not, and gives it no secret.
	if w := g.do(nil, "GET", start, "", nil, browser); w.Code != 200 {
		t.Errorf("reload: %d", w.Code)
	}
	if w := g.do(nil, "GET", start, "", nil); w.Code != 403 || cookieNamed(w, stepUpCookie) != nil || !strings.Contains(w.Body.String(), "Start again in the app") {
		t.Errorf("a second browser: %d %s", w.Code, w.Body)
	}
	// Nothing past the start page works without the secret.
	for _, p := range []string{stepUpPath + "/provider/one", stepUpFinishPath, stepUpStartPath} {
		if w := g.do(nil, "GET", p, "", nil); w.Code != 403 {
			t.Errorf("%s with no secret: %d", p, w.Code)
		}
	}
	if w := g.do(nil, "GET", stepUpPath+"/provider/nope", "", nil, browser); w.Code != 403 {
		t.Errorf("unknown provider: %d", w.Code)
	}
	// Back with no sign-in: no confirm page, even for a browser signed in to the web as this account.
	web := func(ctx context.Context) context.Context {
		return auth.WithSession(auth.WithUser(ctx, g.uid), auth.SessionRef{ID: uuid.New(), Kind: sessions.KindWeb})
	}
	if w := g.do(web, "GET", stepUpFinishPath, "", nil, browser); w.Code != 403 || strings.Contains(w.Body.String(), `value="allow"`) {
		t.Errorf("finish before the sign-in: %d", w.Code)
	}
	allow := url.Values{"decision": {"allow"}, "consent": {g.su.ConsentToken(browser.Value)}}
	// The callback's codes are told in our words, and an unknown one is not echoed.
	if w := g.do(nil, "GET", stepUpFinishPath+"?error=%3Cscript%3Ex", "", nil, browser); strings.Contains(w.Body.String(), "script") {
		t.Error("the page echoes the error code")
	}
	// Someone else signs in: refused without naming the app's account, with a way to try again.
	g.signIn(browser, "one", uuid.New())
	if w := g.do(nil, "GET", stepUpFinishPath, "", nil, browser); w.Code != 403 || !strings.Contains(w.Body.String(), "the account signed in to the app") ||
		strings.Contains(w.Body.String(), "step-up<") || !strings.Contains(w.Body.String(), stepUpStartPath) {
		t.Errorf("another account: %d %s", w.Code, w.Body)
	}
	// The right one.
	g.signIn(browser, "two", g.uid)
	w = g.do(nil, "GET", stepUpFinishPath, "", nil, browser)
	for _, want := range []string{"step-up", "Test iPhone", "delete part of your drives and charges", `value="allow"`, "cancel"} {
		if !strings.Contains(w.Body.String(), want) {
			t.Errorf("the confirm page lacks %q", want)
		}
	}
	if w.Code != 200 || w.Header().Get("Location") != "" {
		t.Errorf("the confirm page: %d to %q", w.Code, w.Header().Get("Location"))
	}
	if w := g.confirm(browser, url.Values{"decision": {"allow"}}); w.Code != 403 {
		t.Errorf("POST without the consent token: %d", w.Code)
	}
	if w := g.do(nil, "POST", stepUpFinishPath, allow.Encode(), http.Header{"Content-Type": {"application/x-www-form-urlencoded"}}); w.Code != 403 {
		t.Errorf("POST without the cookie: %d", w.Code)
	}
	w = g.confirm(browser, allow)
	if loc := w.Header().Get("Location"); !strings.HasPrefix(loc, "rivolt://auth?code=") {
		t.Fatalf("confirm went to %q", loc)
	}
	if c := cookieNamed(w, stepUpCookie); c == nil || c.MaxAge >= 0 {
		t.Error("the secret outlives the code")
	}
	if w := g.confirm(browser, allow); strings.Contains(w.Header().Get("Location"), "code=") {
		t.Error("a second code from one request")
	}
	// Cancel.
	browser = cookieNamed(g.do(nil, "GET", g.startURL(), "", nil), stepUpCookie)
	g.signIn(browser, "one", g.uid)
	if w := g.confirm(browser, url.Values{"decision": {"deny"}, "consent": {g.su.ConsentToken(browser.Value)}}); w.Header().Get("Location") != "rivolt://auth?error=access_denied" {
		t.Errorf("cancel went to %q", w.Header().Get("Location"))
	}
	// Cancel ends the request: the same secret and token make no code afterwards.
	if w := g.confirm(browser, url.Values{"decision": {"allow"}, "consent": {g.su.ConsentToken(browser.Value)}}); strings.Contains(w.Header().Get("Location"), "code=") || w.Code != 403 {
		t.Errorf("allow after cancel: %d to %q", w.Code, w.Header().Get("Location"))
	}
}

func TestStepUpWithOneProviderGoesStraightOn(t *testing.T) {
	withStepUpRoutes(t, testStepUpRoute)
	g := newStepUpRig(t, "one")
	if w := g.do(nil, "GET", g.startURL(), "", nil); w.Code != 302 || w.Header().Get("Location") != stepUpPath+"/provider/one" || cookieNamed(w, stepUpCookie) == nil {
		t.Errorf("%d to %q", w.Code, w.Header().Get("Location"))
	}
}

func TestStepUpBeginIsForTheAppOnly(t *testing.T) {
	withStepUpRoutes(t, testStepUpRoute)
	g := newStepUpRig(t, "one")
	user := func(ctx context.Context) context.Context { return auth.WithUser(ctx, g.uid) } // a bypass or header user: no session
	for name, as := range map[string]caller{
		"nobody": nil,
		"bypass": user,
		"web cookie": func(ctx context.Context) context.Context {
			return auth.WithSession(user(ctx), auth.SessionRef{ID: uuid.New(), Kind: sessions.KindWeb})
		},
		"app session not from a bearer token": func(ctx context.Context) context.Context {
			return auth.WithSession(user(ctx), auth.SessionRef{ID: g.phone, Kind: sessions.KindApp})
		},
		"viewing as": func(ctx context.Context) context.Context {
			return auth.WithImpersonation(appCaller(g.uid, g.phone)(ctx), uuid.New(), g.uid)
		},
	} {
		if w := g.begin(as, "delete_history"); w.Code == 200 || strings.Contains(w.Body.String(), "start_url") {
			t.Errorf("%s: %d %s", name, w.Code, w.Body)
		}
	}
	app := appCaller(g.uid, g.phone)
	for _, body := range []string{
		`{"purpose":"export","code_challenge":"` + appauth.Challenge(stepUpVerifier) + `"}`, // not in the table
		`{"purpose":"delete_history","code_challenge":"short"}`,
		`{"purpose":"delete_history","code_challenge":"` + appauth.Challenge(stepUpVerifier) + `","email":"a@example.com"}`,
	} {
		if w := g.do(app, "POST", "/api/auth/app/stepup", body, nil); w.Code != 400 {
			t.Errorf("%s: %d", body, w.Code)
		}
	}
	// 5 in 10 minutes per app session: three were used above.
	g.begin(app, "delete_history")
	g.begin(app, "delete_history")
	if w := g.begin(app, "delete_history"); w.Code != http.StatusTooManyRequests {
		t.Errorf("the sixth: %d", w.Code)
	}
}

func TestStepUpGate(t *testing.T) {
	withStepUpRoutes(t, testStepUpRoute)
	g := newStepUpRig(t, "one")
	other, err := db.EnsureUser(context.Background(), g.pool, "step-up-other")
	if err != nil {
		t.Fatal(err)
	}
	behind := false
	g.d.TermsLookup = func(context.Context, uuid.UUID) (db.Terms, error) {
		if behind {
			return db.Terms{CreatedAt: time.Now()}, nil
		}
		return db.Terms{}, nil
	}
	ran := ""
	newGate := func() http.Handler {
		return appWriteAllowlist(g.d.stepUpGate())(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			b, _ := io.ReadAll(r.Body)
			ran = string(b)
			if !steppedUp(r.Context(), appauth.PurposeDeleteHistory) || steppedUp(r.Context(), appauth.PurposeExport) {
				t.Error("the handler was not told which step-up it runs on")
			}
			w.WriteHeader(http.StatusNoContent)
		}))
	}
	h := newGate()
	send := func(as caller, header, body string) *httptest.ResponseRecorder {
		ran = ""
		r := httptest.NewRequest("POST", "https://rivolt.test/api/data/delete-range", strings.NewReader(body))
		if header != "" {
			r.Header.Set(stepUpHeader, header)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r.WithContext(as(r.Context())))
		return w
	}
	refused := func(what string, w *httptest.ResponseRecorder, want string) {
		t.Helper()
		if ran != "" || !strings.Contains(w.Body.String(), want) {
			t.Errorf("%s: %d %s (ran %q), want %s", what, w.Code, w.Body, ran, want)
		}
	}
	app := appCaller(g.uid, g.phone)
	const body = `{"from":"x"}`
	refused("no code", send(app, "", body), stepUpRequired)
	refused("a made-up code", send(app, "nope."+stepUpVerifier, body), stepUpInvalid)
	refused("no verifier", send(app, g.code(), body), stepUpInvalid)

	good := g.code() + "." + stepUpVerifier
	refused("another user", send(appCaller(other, uuid.New()), good, body), stepUpInvalid)
	refused("a typo is told first", send(app, good, `{"typo":1}`), "typo")
	refused("a large body", send(app, good, strings.Repeat("x", stepUpBodyMax+1)), "too large")
	behind = true
	h = newGate()
	refused("behind on the Terms", send(app, good, body), termsRequiredError)
	behind = false
	h = newGate()
	refused("viewing as", send(func(ctx context.Context) context.Context { return auth.WithImpersonation(app(ctx), uuid.New(), g.uid) }, good, body), appWriteDenied)
	if w := send(app, good, body); w.Code != http.StatusNoContent || ran != body {
		t.Errorf("none of those should spend the code: %d %s, body %q", w.Code, w.Body, ran)
	}
	refused("replay", send(app, good, body), stepUpInvalid)

	// A browser session is not this gate's business: the web asks its own questions.
	w := httptest.NewRecorder()
	r := httptest.NewRequest("GET", "https://rivolt.test/api/vehicles", nil)
	appWriteAllowlist(g.d.stepUpGate())(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) })).ServeHTTP(w, r)
	if w.Code != 204 {
		t.Errorf("a read: %d", w.Code)
	}
}

// The whole router, as it ships: the app's token alone gets none of these. The three the app can confirm say what is missing, the others are
// refused, and the app is told which are which.
func TestStepUpRoutesNeedACode(t *testing.T) {
	g := newStepUpRig(t, "one")
	g.acceptTerms()
	app := appCaller(g.uid, g.phone)
	for _, c := range []struct{ method, path, body, want string }{
		{"POST", "/api/app/export", `{"format":"zip"}`, stepUpRequired},
		{"POST", "/api/data/delete-range", `{"before":"2020-01","confirm":true}`, stepUpRequired},
		{"DELETE", "/api/data/account", `{"confirm":"delete my account"}`, stepUpRequired},
		{"POST", "/api/auth/sessions/revoke-others", "{}", stepUpRequired},
		{"DELETE", "/api/auth/passkeys/" + uuid.NewString(), "{}", stepUpRequired},
		{"DELETE", "/api/auth/passkeys/" + strings.ToUpper(uuid.NewString()), "{}", appWriteDenied},
		{"PATCH", "/api/auth/passkeys/" + uuid.NewString(), `{"label":"x"}`, appWriteDenied},
		{"GET", "/api/export", "", appWriteDenied},
		{"GET", "/api/data/backup", "", appWriteDenied},
	} {
		h := http.Header{"Content-Type": {"application/json"}}
		if w := g.do(app, c.method, c.path, c.body, h); w.Code != 403 || !strings.Contains(w.Body.String(), c.want) {
			t.Errorf("%s %s: %d %s, want 403 %s", c.method, c.path, w.Code, w.Body, c.want)
		}
		if c.want != stepUpRequired {
			continue
		}
		h[stepUpHeader] = []string{"made-up." + stepUpVerifier}
		if w := g.do(app, c.method, c.path, c.body, h); w.Code != 403 || !strings.Contains(w.Body.String(), stepUpInvalid) {
			t.Errorf("%s %s with a made-up code: %d %s", c.method, c.path, w.Code, w.Body)
		}
	}
	if countRows(context.Background(), t, g.pool, `SELECT count(*) FROM users WHERE id = $1`, g.uid) != 1 {
		t.Fatal("the account is gone")
	}
	if w := g.begin(app, "passkey_rename"); w.Code != 400 {
		t.Errorf("begin for an action the app may not do: %d %s", w.Code, w.Body)
	}
	w := g.do(nil, "GET", "/api/app/config", "", nil)
	var cfg struct {
		StepUp []string `json:"step_up"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &cfg); err != nil || strings.Join(cfg.StepUp, ",") != "export,delete_history,delete_account,passkey_remove,signout_others,rivian_replace" {
		t.Errorf("config: %d %v (%v)", w.Code, cfg.StepUp, err)
	}
}
