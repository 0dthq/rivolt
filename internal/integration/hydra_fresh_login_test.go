//go:build integration

package integration_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/apohor/rivolt/internal/hydra"
)

// authorizeFresh is an authorization request that asks for a fresh login, as the app's step-up does.
func (b *hydraBrowser) authorizeFresh(ctx context.Context) string {
	b.t.Helper()
	q := url.Values{"client_id": {hydraClientID}, "response_type": {"code"}, "scope": {"openid"}, "redirect_uri": {hydraRedirectURI},
		"state": {"state-0123456789"}, "prompt": {"login"}, "max_age": {"0"}}
	ch := b.hop(ctx, b.public+"/oauth2/auth?"+q.Encode()).Query().Get("login_challenge")
	if ch == "" {
		b.t.Fatal("no login challenge")
	}
	return ch
}

// authTime finishes the flow at the login verifier and returns the id_token's auth_time.
func (b *hydraBrowser) authTime(ctx context.Context, h *hydra.Client, verifierURL string) int64 {
	b.t.Helper()
	cc := b.hop(ctx, verifierURL).Query().Get("consent_challenge")
	r, err := h.AcceptConsentRequest(ctx, cc, hydra.AcceptConsentRequest{GrantScope: []string{"openid"}, Remember: true, RememberFor: hydraRemember})
	if err != nil {
		b.t.Fatalf("accept consent: %v", err)
	}
	end := b.hop(ctx, r.RedirectTo)
	if end.Query().Get("code") == "" {
		b.t.Fatalf("ended at %s, want a code", end)
	}
	resp, err := http.PostForm(b.public+"/oauth2/token", url.Values{"grant_type": {"authorization_code"}, "client_id": {hydraClientID},
		"redirect_uri": {hydraRedirectURI}, "code": {end.Query().Get("code")}})
	if err != nil {
		b.t.Fatal(err)
	}
	defer resp.Body.Close()
	var tok struct {
		IDToken string `json:"id_token"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&tok)
	parts := strings.Split(tok.IDToken, ".")
	if len(parts) != 3 {
		b.t.Fatalf("token endpoint: status %d, no id_token", resp.StatusCode)
	}
	raw, _ := base64.RawURLEncoding.DecodeString(parts[1])
	var claims struct {
		AuthTime int64 `json:"auth_time"`
	}
	if err := json.Unmarshal(raw, &claims); err != nil || claims.AuthTime == 0 {
		b.t.Fatalf("no auth_time in %s", raw)
	}
	return claims.AuthTime
}

// The app's step-up rests on what the deployed Hydra does with prompt=login in a browser that has a remembered login.
func TestHydraFreshLogin(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()
	public, admin := startHydra(ctx, t)
	createHydraClient(ctx, t, admin)
	h, err := hydra.New(hydra.Config{AdminURL: admin})
	if err != nil {
		t.Fatal(err)
	}
	const alice = "11111111-1111-1111-1111-111111111111"
	b := newHydraBrowser(t, public)
	b.signIn(ctx, h, alice)
	time.Sleep(2 * time.Second) // auth_time is in whole seconds: tell the old login from the new one

	// Control: an ordinary request is skipped, and carries the old auth_time.
	lr := b.nextLogin(ctx, h)
	if !lr.Skip || lr.FreshLogin() {
		t.Fatalf("control: skip=%v fresh=%v, want a remembered, ordinary login", lr.Skip, lr.FreshLogin())
	}
	r, err := h.AcceptLoginRequest(ctx, lr.Challenge, hydra.AcceptLoginRequest{Subject: alice, Remember: true, RememberFor: hydraRemember})
	if err != nil {
		t.Fatal(err)
	}
	old := b.authTime(ctx, h, r.RedirectTo)

	asked := time.Now().Unix()
	if old >= asked {
		t.Fatalf("control: the remembered login's auth_time %d is not before %d", old, asked)
	}
	lr, err = h.GetLoginRequest(ctx, b.authorizeFresh(ctx))
	if err != nil {
		t.Fatal(err)
	}
	if lr.Skip {
		t.Fatal("Hydra offered to skip a login that was asked to be fresh")
	}
	if !lr.FreshLogin() {
		t.Fatalf("the bridge cannot tell this request asks for a fresh login: %q", lr.RequestURL)
	}
	r, err = h.AcceptLoginRequest(ctx, lr.Challenge, hydra.AcceptLoginRequest{Subject: alice, Remember: false})
	if err != nil {
		t.Fatal(err)
	}
	if got := b.authTime(ctx, h, r.RedirectTo); got < asked-1 {
		t.Errorf("auth_time %d after a fresh login asked at %d", got, asked)
	}
	lr = b.nextLogin(ctx, h)
	t.Logf("after a fresh login with remember=false, this browser's earlier remembered login: skip=%v", lr.Skip)

	// A browser with no remembered login does not get one from a step-up.
	clean := newHydraBrowser(t, public)
	lr, err = h.GetLoginRequest(ctx, clean.authorizeFresh(ctx))
	if err != nil {
		t.Fatal(err)
	}
	r, err = h.AcceptLoginRequest(ctx, lr.Challenge, hydra.AcceptLoginRequest{Subject: alice, Remember: false})
	if err != nil {
		t.Fatal(err)
	}
	clean.authTime(ctx, h, r.RedirectTo)
	if clean.nextLogin(ctx, h).Skip {
		t.Error("a step-up left a remembered login behind")
	}
}
