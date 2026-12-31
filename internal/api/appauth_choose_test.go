package api

import (
	"os"
	"regexp"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/apohor/rivolt/internal/entitlements"
	"github.com/apohor/rivolt/internal/oidc"
	"github.com/apohor/rivolt/internal/signuprequests"
)

var chooseProviders = []oidc.ProviderListing{
	{Name: "apple", DisplayName: "Apple", StartURL: "/api/auth/oidc/apple/start"},
	{Name: "google", DisplayName: "Google", StartURL: "/api/auth/oidc/google/start"},
	{Name: "hydra", DisplayName: "Email", StartURL: "/api/auth/oidc/hydra/start"},
}

func choosePage(t *testing.T, d Deps) string {
	t.Helper()
	var b strings.Builder
	if err := appChooseProvider.Execute(&b, appChooseData(d, chooseProviders)); err != nil {
		t.Fatal(err)
	}
	return b.String()
}

// The iPhone app's sign-in page is where a new person arrives too. While sign-ups are open it offers an account by email (the Email button
// is a sign-in form with no way to create one) and links the Terms and Privacy pages.
func TestAppChoosePageOffersAnAccountByEmail(t *testing.T) {
	const create = `href="/signup?from=app">Create an account with email</a>`
	open := Deps{SignupRequests: &signuprequests.Store{}}

	page := choosePage(t, open)
	for _, want := range []string{create, "New here?", "Continuing with Apple or Google creates your account.", `href="/terms"`, `href="/privacy"`, "Continue with Apple", "Continue with Email",
		"/api/auth/oidc/apple/start?return=%2Fapi%2Fauth%2Fapp%2Ffinish"} {
		if !strings.Contains(page, want) {
			t.Errorf("sign-ups open: page lacks %q", want)
		}
	}
	if strings.Contains(page, "30 days free") {
		t.Error("a server without the trial promises 30 free days")
	}

	t.Setenv("RIVOLT_SIGNUP_DISABLED", "true")
	page = choosePage(t, open)
	if strings.Contains(page, "/signup") || strings.Contains(page, "New here?") {
		t.Error("sign-ups closed: the page still offers an account")
	}
	if !strings.Contains(page, `href="/terms"`) || !strings.Contains(page, "Continue with Email") {
		t.Error("sign-ups closed: the sign-in itself or the Terms link is gone")
	}

	t.Setenv("RIVOLT_SIGNUP_DISABLED", "")
	if page = choosePage(t, Deps{}); strings.Contains(page, "/signup") {
		t.Error("a server without the sign-up form links to it")
	}
}

// "30 days free, no card" is the hosted trial: said only where new accounts really get it, with the length the server uses.
func TestAppChoosePageNamesTheTrialOnlyWhereItExists(t *testing.T) {
	on := entitlements.Policy{From: time.Now().Add(-time.Hour), Trial: 30 * 24 * time.Hour}
	for _, c := range []struct {
		name string
		p    entitlements.Policy
		want string
	}{
		{"model on", on, "30 days free, no card."},
		{"model off", entitlements.Policy{Trial: on.Trial}, ""},
		{"not started yet", entitlements.Policy{From: time.Now().Add(time.Hour), Trial: on.Trial}, ""},
	} {
		if got := appTrialLine(c.p, time.Now()); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}

// Same as the consent page: in the sheet's dark appearance the page states its own colours.
func TestAppChoosePageHasLightAndDarkColours(t *testing.T) {
	page := choosePage(t, Deps{})
	for _, want := range []string{`<meta name="color-scheme" content="light dark">`, "@media (prefers-color-scheme:dark)"} {
		if !strings.Contains(page, want) {
			t.Errorf("page lacks %q", want)
		}
	}
}

// A server with one provider sends the app straight to it, unless a new person can create an account: then the page is shown.
func TestAppChooseSkipsThePageOnlyWithNothingToChoose(t *testing.T) {
	email := chooseProviders[2:]
	t.Setenv("RIVOLT_SIGNUP_DISABLED", "")
	open := Deps{SignupRequests: &signuprequests.Store{}}
	if got := appChooseData(open, email).only(); got != "" {
		t.Errorf("sign-ups open: skipped to %q, a new person never sees Create an account", got)
	}
	if got := appChooseData(Deps{}, email).only(); got != "/api/auth/oidc/hydra/start?return=%2Fapi%2Fauth%2Fapp%2Ffinish" {
		t.Errorf("one provider, no sign-ups: %q", got)
	}
	if got := appChooseData(open, chooseProviders[1:2]).only(); got != "/api/auth/oidc/google/start?return=%2Fapi%2Fauth%2Fapp%2Ffinish" {
		t.Errorf("only Google, sign-ups open: %q, want straight to Google", got)
	}
	if got := appChooseData(open, chooseProviders[:2]).CreateHref; got != "" {
		t.Errorf("no Email sign-in: offers an account by email (%q) that could not sign in again", got)
	}
	if got := appChooseData(Deps{}, chooseProviders).only(); got != "" {
		t.Errorf("three providers: skipped to %q", got)
	}
}

// pageAsksOutside finds a script or anything that would be fetched from another server.
var pageAsksOutside = regexp.MustCompile(`(?i)<script|<link|<img|@import|\son\w+=|(?:href|src)="(?:https?:)?//|url\(['"]?(?:https?:)?//`)

// The page is the first one a new person sees: it carries the logo, and the site's font from this server's own build. It must not run a
// script or ask another server for anything; a build without the web app gets the system font.
func TestAppChoosePageLooksLikeTheSite(t *testing.T) {
	const font = "assets/geist-latin-wght-normal-Ab_1-x9Z.woff2"
	built := choosePage(t, Deps{SignupRequests: &signuprequests.Store{}, WebFS: fstest.MapFS{
		font: {}, "assets/geist-mono-latin-wght-normal-XN7g48iV.woff2": {}, "assets/index-AAAA.js": {},
	}})
	if !strings.Contains(built, "url('/"+font+"')") {
		t.Errorf("the page doesn't use the build's Geist file")
	}
	bare := choosePage(t, Deps{})
	if strings.Contains(bare, "@font-face") {
		t.Error("no web build: the page still asks for a font file")
	}
	for name, page := range map[string]string{"built": built, "bare": bare} {
		if !strings.Contains(page, `<svg class="logo"`) || !strings.Contains(page, "system-ui") {
			t.Errorf("%s: no logo or no system font to fall back to", name)
		}
		if m := pageAsksOutside.FindString(page); m != "" {
			t.Errorf("%s: the page has %q", name, m)
		}
	}
	// The build names the file after this source; renamed, the page would quietly lose the font.
	if _, err := os.Stat("../../web/src/assets/fonts/geist-latin-wght-normal.woff2"); err != nil {
		t.Error(err)
	}
}
