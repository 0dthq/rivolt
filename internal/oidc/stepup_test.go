package oidc

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	jose "github.com/go-jose/go-jose/v4"
	"github.com/google/uuid"
)

var stepUpUser = uuid.MustParse("00000000-0000-0000-0000-0000000000c1")

// fakeTrips is StepUpTrips over a map, single use, provider checked.
type fakeTrips struct {
	m        map[string]string // state -> provider
	started  time.Time
	consumed int
	verified []uuid.UUID
}

func (f *fakeTrips) Consume(_ context.Context, state, provider string) (StepUpTrip, error) {
	f.consumed++
	p, ok := f.m[state]
	delete(f.m, state)
	if !ok || p != provider {
		return StepUpTrip{}, ErrStepUpGone
	}
	return StepUpTrip{Request: uuid.New(), StartedAt: f.started}, nil
}

func (f *fakeTrips) Verified(_ context.Context, _ StepUpTrip, uid uuid.UUID, _ string) error {
	f.verified = append(f.verified, uid)
	return nil
}

// stepUpHarness is a Service with two OIDC providers on one fake issuer: Rivolt's own ("hydra") and a self-hoster's ("corp"). Everything a sign-in
// does (an account, a session, the sign-up cap) is recorded, and must stay untouched.
type stepUpHarness struct {
	t      *testing.T
	svc    *Service
	router chi.Router
	trips  *fakeTrips
	claims map[string]any
	nonce  string
	signIn int // sign-in side effects seen
}

func newStepUpHarness(t *testing.T) *stepUpHarness {
	t.Helper()
	h := &stepUpHarness{t: t, trips: &fakeTrips{m: map[string]string{}, started: time.Now()}}
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"issuer": srv.URL, "authorization_endpoint": srv.URL + "/auth", "token_endpoint": srv.URL + "/token",
			"jwks_uri": srv.URL + "/keys", "id_token_signing_alg_values_supported": []string{"RS256"}})
	})
	mux.HandleFunc("/keys", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: &key.PublicKey, KeyID: "k", Algorithm: "RS256", Use: "sig"}}})
	})
	mux.HandleFunc("/token", func(w http.ResponseWriter, _ *http.Request) {
		c := map[string]any{"iss": srv.URL, "aud": "cid", "sub": "s-1", "nonce": h.nonce, "iat": time.Now().Unix(), "exp": time.Now().Add(time.Hour).Unix()}
		for k, v := range h.claims {
			c[k] = v
		}
		body, _ := json.Marshal(c)
		enc := base64.RawURLEncoding.EncodeToString
		in := enc([]byte(`{"alg":"RS256","kid":"k"}`)) + "." + enc(body)
		sum := sha256.Sum256([]byte(in))
		sig, _ := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, sum[:])
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"access_token": "a", "token_type": "Bearer", "id_token": in + "." + enc(sig)})
	})
	prov := func(name string) ProviderConfig {
		return ProviderConfig{Name: name, IssuerURL: srv.URL, ClientID: "cid", RedirectURL: "https://rivolt.test/api/auth/oidc/" + name + "/callback"}
	}
	h.svc, err = New(context.Background(), Config{
		IssueSession: func(http.ResponseWriter, *http.Request, uuid.UUID) error { h.signIn++; return nil },
		EnsureUser: func(context.Context, string, string, string, bool) (uuid.UUID, error) {
			h.signIn++
			return uuid.New(), nil
		},
		CapGuard:   func(context.Context, string, string, bool) error { h.signIn++; return nil },
		UserExists: func(context.Context, string) (bool, error) { return false, nil },
		Providers:  []ProviderConfig{prov("hydra"), prov("corp")},
		StepUp:     h.trips,
		ExistingUser: func(_ context.Context, username string) (uuid.UUID, bool, error) {
			return stepUpUser, username == "owner@example.com", nil
		},
	})
	if err != nil || len(h.svc.providers) != 2 {
		t.Fatalf("service: %v, %d providers", err, len(h.svc.providers))
	}
	h.router = chi.NewRouter()
	h.router.Route("/api/auth", h.svc.Mount)
	h.claims = map[string]any{"email": "owner@example.com", "email_verified": true, "auth_time": time.Now().Unix()}
	return h
}

// begin starts a trip and returns the state cookie and the authorize URL's query.
func (h *stepUpHarness) begin(provider string) (*http.Cookie, url.Values) {
	h.t.Helper()
	rec := httptest.NewRecorder()
	target, err := h.svc.BeginStepUp(rec, provider, func(state string) error { h.trips.m[state] = provider; return nil })
	if err != nil {
		h.t.Fatal(err)
	}
	u, _ := url.Parse(target)
	h.nonce = u.Query().Get("nonce")
	return rec.Result().Cookies()[0], u.Query()
}

func (h *stepUpHarness) callback(provider string, c *http.Cookie, state string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, "/api/auth/oidc/"+provider+"/callback?code=x&state="+url.QueryEscape(state), nil)
	if c != nil {
		req.AddCookie(c)
	}
	rec := httptest.NewRecorder()
	h.router.ServeHTTP(rec, req)
	return rec
}

func (h *stepUpHarness) wantRefused(rec *httptest.ResponseRecorder, code string) {
	h.t.Helper()
	if got := rec.Header().Get("Location"); got != StepUpFinishPath+"?error="+code {
		h.t.Errorf("ended at %q, want the finish page with %s", got, code)
	}
	if len(h.trips.verified) != 0 {
		h.t.Error("a refused trip was recorded as verified")
	}
	if h.signIn != 0 {
		h.t.Error("a step-up trip ran sign-in code")
	}
}

func TestStepUpVerifiesAnExistingAccountAndSignsNobodyIn(t *testing.T) {
	for _, provider := range []string{"hydra", "corp"} {
		h := newStepUpHarness(t)
		c, q := h.begin(provider)
		if q.Get("prompt") != "login" || q.Get("max_age") != "0" {
			t.Errorf("%s: authorize asks %q, want a fresh login", provider, q.Encode())
		}
		rec := h.callback(provider, c, q.Get("state"))
		if rec.Code != http.StatusFound || rec.Header().Get("Location") != StepUpFinishPath {
			t.Fatalf("%s: callback %d to %q", provider, rec.Code, rec.Header().Get("Location"))
		}
		if len(h.trips.verified) != 1 || h.trips.verified[0] != stepUpUser {
			t.Errorf("%s: verified %v", provider, h.trips.verified)
		}
		if h.signIn != 0 {
			t.Errorf("%s: a step-up created an account, asked the sign-up cap or issued a session", provider)
		}
		for _, c := range rec.Result().Cookies() {
			if c.MaxAge >= 0 {
				t.Errorf("%s: the callback set a cookie: %s", provider, c.Name)
			}
		}
	}
}

func TestStepUpNeedsTheStateCookieBeforeAnythingIsLookedUp(t *testing.T) {
	h := newStepUpHarness(t)
	_, q := h.begin("hydra")
	// The link passed on to another browser: no cookie. It reads as a broken sign-in and touches no trip.
	if rec := h.callback("hydra", nil, q.Get("state")); !strings.Contains(rec.Header().Get("Location"), "error=session_expired") {
		t.Errorf("no cookie: %q", rec.Header().Get("Location"))
	}
	// Another trip's cookie with this trip's state.
	other, _ := h.begin("hydra")
	h.wantRefused(h.callback("hydra", other, q.Get("state")), "session_expired")
	if h.trips.consumed != 0 || h.signIn != 0 {
		t.Errorf("consumed %d trips, %d sign-in calls; want none", h.trips.consumed, h.signIn)
	}
}

func TestStepUpTripIsSingleUseAndForItsProvider(t *testing.T) {
	h := newStepUpHarness(t)
	c, q := h.begin("hydra")
	delete(h.trips.m, q.Get("state")) // spent or expired on the server
	h.wantRefused(h.callback("hydra", c, q.Get("state")), "session_expired")

	h = newStepUpHarness(t)
	c, q = h.begin("hydra")
	h.trips.m[q.Get("state")] = "corp"
	h.wantRefused(h.callback("hydra", c, q.Get("state")), "session_expired")

	h = newStepUpHarness(t)
	c, q = h.begin("hydra")
	h.wantRefused(h.callback("corp", c, q.Get("state")), "session_expired")
}

func TestStepUpFreshness(t *testing.T) {
	old := time.Now().Add(-10 * time.Minute).Unix()
	for _, tc := range []struct {
		name, provider string
		authTime       any // nil: not sent
		refused        string
	}{
		{"own, fresh", "hydra", time.Now().Unix(), ""},
		{"own, just before the trip by the clock", "hydra", time.Now().Add(-30 * time.Second).Unix(), ""},
		{"own, old", "hydra", old, "not_fresh"},
		{"own, missing", "hydra", nil, "not_fresh"},
		{"own, not a number", "hydra", "soon", "verification_failed"},
		{"other, old", "corp", old, "not_fresh"},
		{"other, missing", "corp", nil, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := newStepUpHarness(t)
			delete(h.claims, "auth_time")
			if tc.authTime != nil {
				h.claims["auth_time"] = tc.authTime
			}
			c, q := h.begin(tc.provider)
			rec := h.callback(tc.provider, c, q.Get("state"))
			if tc.refused != "" {
				h.wantRefused(rec, tc.refused)
			} else if len(h.trips.verified) != 1 {
				t.Errorf("not verified: %q", rec.Header().Get("Location"))
			}
		})
	}
}

func TestStepUpUnknownIdentityCreatesNothing(t *testing.T) {
	h := newStepUpHarness(t)
	h.claims["email"] = "stranger@example.com"
	c, q := h.begin("hydra")
	h.wantRefused(h.callback("hydra", c, q.Get("state")), "wrong_account")
	// An email the provider did not verify is not the account either.
	h = newStepUpHarness(t)
	h.claims["email_verified"] = false
	c, q = h.begin("hydra")
	h.wantRefused(h.callback("hydra", c, q.Get("state")), "wrong_account")
}

// A sign-in never touches step-up trips, even with one open under its own state.
func TestASignInNeverFinishesAStepUp(t *testing.T) {
	h := newStepUpHarness(t)
	rec := httptest.NewRecorder()
	h.router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/auth/oidc/hydra/start?return="+url.QueryEscape(StepUpFinishPath), nil))
	u, _ := url.Parse(rec.Header().Get("Location"))
	if u.Query().Get("prompt") != "" || u.Query().Get("max_age") != "" {
		t.Errorf("an ordinary sign-in asks for a fresh login: %s", u)
	}
	h.nonce = u.Query().Get("nonce")
	h.trips.m[u.Query().Get("state")] = "hydra"
	h.callback("hydra", rec.Result().Cookies()[0], u.Query().Get("state"))
	if h.trips.consumed != 0 || len(h.trips.verified) != 0 {
		t.Error("a sign-in consumed a step-up trip")
	}
}

func TestBeginStepUpKeepsNoCookieWhenTheTripIsRefused(t *testing.T) {
	h := newStepUpHarness(t)
	rec := httptest.NewRecorder()
	if _, err := h.svc.BeginStepUp(rec, "hydra", func(string) error { return ErrStepUpGone }); !errors.Is(err, ErrStepUpGone) || len(rec.Result().Cookies()) != 0 {
		t.Errorf("err %v, cookies %v", err, rec.Result().Cookies())
	}
	if _, err := h.svc.BeginStepUp(rec, "nope", func(string) error { return nil }); !errors.Is(err, ErrStepUpGone) {
		t.Errorf("unknown provider: %v", err)
	}
}

// Apple: the form POST and its own cookie, no parameters, and only an identity already linked counts. Nothing is linked.
func TestStepUpWithApple(t *testing.T) {
	run := func(linked bool) (*appleHarness, *fakeTrips, string) {
		h := newAppleHarness(t)
		trips := &fakeTrips{m: map[string]string{}, started: time.Now()}
		h.svc.stepUp = trips
		h.svc.existingUser = func(_ context.Context, u string) (uuid.UUID, bool, error) {
			return stepUpUser, u == "owner@example.com", nil
		}
		if linked {
			h.links.bySub[testAppleSub] = "owner@example.com"
		}
		rec := httptest.NewRecorder()
		target, err := h.svc.BeginStepUp(rec, "apple", func(state string) error { trips.m[state] = "apple"; return nil })
		if err != nil {
			t.Fatal(err)
		}
		u, _ := url.Parse(target)
		if q := u.Query(); q.Has("prompt") || q.Has("max_age") || q.Get("response_mode") != "form_post" {
			t.Errorf("Apple authorize: %s", u.RawQuery)
		}
		h.fa.nonce, h.fa.challenge = u.Query().Get("nonce"), u.Query().Get("code_challenge")
		h.fa.claims = map[string]any{"sub": testAppleSub, "email": "owner@example.com", "email_verified": "true"}
		res := h.callback(rec.Result().Cookies()[0], url.Values{"code": {"the-code"}, "state": {u.Query().Get("state")}})
		if len(h.ensured) != 0 || len(h.issued) != 0 || len(h.intents.m) != 0 {
			t.Error("a step-up with Apple ran sign-in code")
		}
		return h, trips, res.Header().Get("Location")
	}
	if _, trips, loc := run(true); loc != StepUpFinishPath || len(trips.verified) != 1 {
		t.Errorf("linked: %q, verified %v", loc, trips.verified)
	}
	h, trips, loc := run(false)
	if loc != StepUpFinishPath+"?error=wrong_account" || len(trips.verified) != 0 {
		t.Errorf("not linked: %q, verified %v", loc, trips.verified)
	}
	if len(h.links.bySub) != 0 {
		t.Error("a step-up linked an Apple identity")
	}
}

func TestStepUpAsksGoogleAndGitHubForTheAccount(t *testing.T) {
	for _, cfg := range []ProviderConfig{{Name: "google", IssuerURL: "https://accounts.google.com"}, {Name: "gh", Kind: "oauth2-github"}} {
		f := (&provider{cfg: cfg}).freshness()
		if f.params["prompt"] != "select_account" || f.needAuthTime || len(f.params) != 1 {
			t.Errorf("%s: %+v", cfg.Name, f)
		}
	}
}
