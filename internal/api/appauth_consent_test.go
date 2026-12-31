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
		":root{color-scheme:light dark;--bg:#fafafa;",
		"--box:#f5f5f5;--ink:#171717;", // Cancel in light: dark text on the light button
		"@media (prefers-color-scheme:dark){:root{--bg:oklch(13.5% .009 262);",
		"--box:oklch(17.5% .011 262);--ink:#f5f5f5;", // Cancel in dark: light text on the dark button
		"background:var(--box);color:var(--ink);",
		".main{background:oklch(52% .135 163.2);border-color:transparent;color:#fff;",
		`<button class="choice" type="submit" name="decision" value="deny">`,
		`<button class="choice main" type="submit" name="decision" value="allow">Continue</button>`,
	} {
		if !strings.Contains(page, want) {
			t.Errorf("consent page lacks %q", want)
		}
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
	w := httptest.NewRecorder()
	consentPageHeaders(w)
	if got, want := w.Header().Get("Content-Security-Policy"), "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; font-src 'self'"; got != want {
		t.Errorf("policy %q, want %q", got, want)
	}
	if w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("X-Frame-Options") != "DENY" {
		t.Error("the page may be cached or framed")
	}
}
