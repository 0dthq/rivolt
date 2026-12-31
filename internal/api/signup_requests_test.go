package api

import (
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/signuprequests"
)

// The admin list shows that a link was issued, never the token.
func TestAdminRowNeverCarriesTheToken(t *testing.T) {
	tok := "SOMETOKENSOMETOKENSOMETOKE"
	row := toSignupRequestRow(signuprequests.Request{ID: uuid.New(), Email: "a@x.test", Status: "approved", SignupToken: &tok})
	if row.SignupToken == nil || *row.SignupToken == tok || strings.Contains(*row.SignupToken, "TOKEN") {
		t.Errorf("token in the admin row: %v", row.SignupToken)
	}
	none := toSignupRequestRow(signuprequests.Request{ID: uuid.New(), Email: "b@x.test", Status: "pending"})
	if none.SignupToken != nil {
		t.Errorf("pending row has a token marker: %v", none.SignupToken)
	}
}

// The mailed link says the request came from the iPhone app only for the one word the page sends; nothing a caller writes reaches the mail.
func TestSignupLinkFromApp(t *testing.T) {
	for from, want := range map[string]string{
		"app":                     "https://rivolt.test/signup?token=T1&from=app",
		"":                        "https://rivolt.test/signup?token=T1",
		"App":                     "https://rivolt.test/signup?token=T1",
		"app&next=//evil.example": "https://rivolt.test/signup?token=T1",
		"https://evil.example":    "https://rivolt.test/signup?token=T1",
	} {
		if got := signupLink("https://rivolt.test", "T1", from); got != want {
			t.Errorf("from %q: link %q, want %q", from, got, want)
		}
	}
	if got := signupLink("", "T1", "app"); got != "/signup?token=T1&from=app" {
		t.Errorf("no base URL: %q", got)
	}
}
