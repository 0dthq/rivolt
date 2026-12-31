package api

import (
	"regexp"
	"strings"
	"testing"
)

// The sign-up mail: the button and the page it opens use the same words, and no sentence breaks in the middle (a single line break stays one
// in the HTML part, which on a phone reads as a torn line).
func TestApprovalMailText(t *testing.T) {
	const link = "https://rivolt.test/signup?token=abc&from=app"
	m := approvalMail("new@example.com", link)
	if m.To != "new@example.com" || m.Subject != "Your link to create your Rivolt account" {
		t.Errorf("to %q, subject %q", m.To, m.Subject)
	}
	for _, w := range []string{link, "14 days", "If you didn't ask for this, you can ignore this email."} {
		if !strings.Contains(m.Text, w) {
			t.Errorf("no %q in:\n%s", w, m.Text)
		}
	}
	if !strings.Contains(m.HTML, ">Set your password</a>") {
		t.Errorf("no button Set your password in:\n%s", m.HTML)
	}
	if torn := regexp.MustCompile(`[^\n]\n[^\n]`).FindString(strings.TrimSpace(m.Text)); torn != "" {
		t.Errorf("a line break inside a paragraph, at %q:\n%s", torn, m.Text)
	}
}
