package api

import (
	"net/http/httptest"
	"strings"
	"testing"
)

// Cloudflare's Email Address Obfuscation rewrites addresses in HTML to
// "[email protected]" unless they sit between email_off markers, and the
// consent page's CSP blocks its decode script. The page must carry the
// markers (html/template would drop them if written in the template) and
// still escape the name.
func TestConsentPageKeepsTheEmailVisible(t *testing.T) {
	for name, want := range map[string]string{
		"sam@example.com":      "<strong><!--email_off-->sam@example.com<!--/email_off--></strong>",
		"<b>x</b>@example.com": "<strong><!--email_off-->&lt;b&gt;x&lt;/b&gt;@example.com<!--/email_off--></strong>",
		"a--><script>@x.io":    "<strong><!--email_off-->a--&gt;&lt;script&gt;@x.io<!--/email_off--></strong>",
	} {
		var b strings.Builder
		if err := appConsentPage.Execute(&b, appConsent{Username: emailOff(name), Action: appFinishPath, Token: "t"}); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(b.String(), want) {
			t.Errorf("%q: page lacks %q:\n%s", name, want, b.String())
		}
	}
}

// The Cancel button had no text colour of its own: in the iOS sign-in sheet in dark appearance a button takes the system's light
// text, which on this page's white background is invisible. Every button states its colour in both appearances, and the page says
// it supports both so the sheet does not mix them.
func TestConsentPageButtonsAreReadableInLightAndDark(t *testing.T) {
	var b strings.Builder
	if err := appConsentPage.Execute(&b, appConsent{Username: emailOff("sam@example.com"), Action: appFinishPath, Token: "t"}); err != nil {
		t.Fatal(err)
	}
	page := b.String()
	for _, want := range []string{
		`<meta name="color-scheme" content="light dark">`,
		"--ink:#171717;--soft:#525252;", // Cancel in light: dark text, no fill
		"@media (prefers-color-scheme:dark){:root{--bg:oklch(13.5% .009 262);",
		"--ink:#f5f5f5;--soft:#a1a1a1;", // Cancel in dark: light text
		".quiet{background:transparent;color:var(--ink)}",
		".main{background:oklch(52% .135 163.2);border-color:transparent;color:#fff;",
		`<button class="b quiet" type="submit" name="decision" value="deny">`,
		`<button class="b main" type="submit" name="decision" value="allow">Continue</button>`,
	} {
		if !strings.Contains(page, want) {
			t.Errorf("consent page lacks %q", want)
		}
	}
	// No name of an app button: it differs between app versions.
	if !strings.Contains(page, "Only continue if you just started signing in from the Rivolt app. If a link or message sent you here, cancel.") {
		t.Error("the warning about a link from someone else is gone")
	}
	if !strings.Contains(page, `value="deny">Cancel</button>`) {
		t.Error("the Cancel button is gone")
	}
}

// The page after signing in looks like the one before it, and its strict policy lets in nothing more than this server's own font file.
func TestConsentPageLoadsOnlyTheFont(t *testing.T) {
	var b strings.Builder
	if err := appConsentPage.Execute(&b, appConsent{Username: emailOff("sam@example.com"), Action: appFinishPath, Token: "t", Font: "/assets/geist-latin-wght-normal-Ab1.woff2"}); err != nil {
		t.Fatal(err)
	}
	page := b.String()
	if !strings.Contains(page, "url('/assets/geist-latin-wght-normal-Ab1.woff2')") || !strings.Contains(page, `<svg class="logo"`) {
		t.Error("no font or no logo")
	}
	if m := pageAsksOutside.FindString(page); m != "" {
		t.Errorf("the page has %q", m)
	}
	// One look for the whole way: the same style as the first page, whose example card is only there.
	if first := choosePage(t, Deps{}); !strings.Contains(first, `class="now"`) || strings.Contains(page, `class="now"`) {
		t.Error("the example card belongs on the first page only")
	} else if glow := "radial-gradient(120% 30rem at 50% -4rem,var(--glow)"; !strings.Contains(first, glow) || !strings.Contains(page, glow) {
		t.Error("the two pages have different backgrounds")
	}
	w := httptest.NewRecorder()
	consentPageHeaders(w)
	if got, want := w.Header().Get("Content-Security-Policy"), "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; font-src 'self'"; got != want {
		t.Errorf("policy %q, want %q", got, want)
	}
	if w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("X-Frame-Options") != "DENY" {
		t.Error("the page may be cached or framed")
	}
}
