package api

import (
	"html"
	"net/url"
	"os"
	"regexp"
	"slices"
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

// The iPhone app's sign-in page has one set of buttons for old and new accounts: every provider once, Apple first, and one email button. While
// accounts can be made by email that button opens the page that does both; else the same page, which goes on to the sign-in form at once.
func TestAppChoosePageOneSetOfButtons(t *testing.T) {
	const finish = "?return=%2Fapi%2Fauth%2Fapp%2Ffinish"
	providers := []oidc.ProviderListing{
		{Name: "github", DisplayName: "GitHub", StartURL: "/s/github"}, {Name: "google", DisplayName: "Google", StartURL: "/s/google"},
		{Name: "hydra", DisplayName: "Email", StartURL: "/s/hydra"}, {Name: "apple", DisplayName: "Apple", StartURL: "/s/apple"},
		{Name: "home", DisplayName: "Home", StartURL: "/s/home"},
	}
	button := regexp.MustCompile(`<a class="b[^"]*" href="([^"]*)">`)
	for _, c := range []struct {
		name, disabled string
		d              Deps
		email, heading string
	}{
		{"sign-ups open", "", Deps{SignupRequests: &signuprequests.Store{}}, "/signup?from=app", "Sign in or create your account"},
		{"sign-ups closed", "true", Deps{SignupRequests: &signuprequests.Store{}}, "/signup?from=app&open=signin", "Sign in to Rivolt"},
		{"no sign-up by email", "", Deps{}, "/signup?from=app&open=signin", "Sign in or create your account"},
	} {
		t.Setenv("RIVOLT_SIGNUP_DISABLED", c.disabled)
		var b strings.Builder
		if err := appChooseProvider.Execute(&b, appChooseData(c.d, providers)); err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, m := range button.FindAllStringSubmatch(b.String(), -1) {
			got = append(got, html.UnescapeString(m[1]))
		}
		want := []string{"/s/apple" + finish, "/s/google" + finish, "/s/github" + finish, "/s/home" + finish, c.email}
		if !slices.Equal(got, want) {
			t.Errorf("%s: buttons %q, want %q", c.name, got, want)
		}
		for _, w := range []string{"<h1>" + c.heading + "</h1>", `href="/terms"`, `href="/privacy"`, "Continue with email"} {
			if !strings.Contains(b.String(), w) {
				t.Errorf("%s: page lacks %q", c.name, w)
			}
		}
		if strings.Contains(b.String(), "New here?") != (c.disabled == "") {
			t.Errorf("%s: New here? shown wrongly", c.name)
		}
		if strings.Contains(b.String(), "30 days free") {
			t.Errorf("%s: a server without the trial promises 30 free days", c.name)
		}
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
	if got := appChooseData(Deps{}, email).only(); got != "/signup?from=app&open=signin" {
		t.Errorf("one provider, no sign-ups: %q", got)
	}
	if got := appChooseData(open, chooseProviders[1:2]).only(); got != "/api/auth/oidc/google/start?return=%2Fapi%2Fauth%2Fapp%2Ffinish" {
		t.Errorf("only Google, sign-ups open: %q, want straight to Google", got)
	}
	if got := appChooseData(open, chooseProviders[:2]).EmailHref; got != "" {
		t.Errorf("no Email sign-in: offers an account by email (%q) that could not sign in again", got)
	}
	if got := appChooseData(Deps{}, chooseProviders).only(); got != "" {
		t.Errorf("three providers: skipped to %q", got)
	}
}

// pageAsksOutside finds a script or anything that would be fetched from another server.
var pageAsksOutside = regexp.MustCompile(`(?i)<script|<link|<img[^>]*src="[^d]|@import|\son\w+=|(?:href|src)="(?:https?:)?//|url\(['"]?(?:https?:)?//`)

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
		// No drawing of a truck: the example card's only picture is the charge ring.
		if card, _, _ := strings.Cut(page[strings.Index(page, `<div class="now"`):], `<h1>`); strings.Count(card, "<svg") != 1 || !strings.Contains(card, `<div class="ring"><svg`) {
			t.Errorf("%s: the example card has a picture beside the charge ring", name)
		}
	}
	// The build names the file after this source; renamed, the page would quietly lose the font.
	if _, err := os.Stat("../../web/src/assets/fonts/geist-latin-wght-normal.woff2"); err != nil {
		t.Error(err)
	}
}

// The email page links straight to the sign-in form, without asking the server first: the address in the web code comes back to the app.
func TestAppEmailSignInAddressMatchesTheWebCode(t *testing.T) {
	src, err := os.ReadFile("../../web/src/lib/appSheet.ts")
	if err != nil {
		t.Fatal(err)
	}
	if want := chooseProviders[2].StartURL + "?return=" + url.QueryEscape(appFinishPath); !strings.Contains(string(src), `"`+want+`"`) {
		t.Errorf("web/src/lib/appSheet.ts lacks %q", want)
	}
}
