package api

import (
	"context"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// An address with an account that asks for a sign-up link gets a mail with the way back in, three a day at most, and the answer never
// tells: with room it is a new address's answer; over the cap the request goes the same way as a new address's (try returns false).
func TestSignupRequestForAnExistingAccountMailsTheWayBackIn(t *testing.T) {
	for name, room := range map[string]bool{"room": true, "over the cap": false} {
		t.Run(name, func(t *testing.T) {
			var mu sync.Mutex
			var told []string
			var wg sync.WaitGroup
			a := &autoApprove{
				capOK:      func(context.Context) (bool, error) { return room, nil },
				userExists: func(_ context.Context, e string) (bool, error) { return e != "new@example.com", nil },
				send: func(context.Context, string, string) error {
					t.Error("a sign-up link for an address with an account")
					return nil
				},
				tellExisting: func(_ context.Context, to, from string) error {
					mu.Lock()
					told = append(told, to+" "+from)
					mu.Unlock()
					return nil
				},
				existingSent: newFailLimiter(autoMaxPerEmail, autoWindow),
				wg:           &wg,
			}
			for range 5 {
				rec := httptest.NewRecorder()
				handled := a.try(rec, httptest.NewRequest("POST", "/api/signup/request", nil), nil, nil, "old@example.com", "", "app")
				if handled != room || (room && (rec.Code != 201 || strings.TrimSpace(rec.Body.String()) != `{"auto_approved":true,"ok":true}`)) {
					t.Fatalf("handled %v, %d %s", handled, rec.Code, rec.Body)
				}
				wg.Wait()
			}
			if len(told) != 3 || told[0] != "old@example.com app" {
				t.Errorf("mails = %v, want 3 to old@example.com", told)
			}
			if !room {
				a.try(httptest.NewRecorder(), httptest.NewRequest("POST", "/api/signup/request", nil), nil, nil, "new@example.com", "", "")
				wg.Wait()
				if len(told) != 3 {
					t.Errorf("a new address was told it has an account: %v", told)
				}
			}
		})
	}
}

// The answer does not wait for the mail: how long it takes would tell that there is an account.
func TestSignupRequestAnswersBeforeTheExistingAccountMail(t *testing.T) {
	release := make(chan struct{})
	var wg sync.WaitGroup
	a := &autoApprove{
		capOK:        func(context.Context) (bool, error) { return true, nil },
		userExists:   func(context.Context, string) (bool, error) { return true, nil },
		tellExisting: func(context.Context, string, string) error { <-release; return nil },
		existingSent: newFailLimiter(autoMaxPerEmail, autoWindow),
		wg:           &wg,
	}
	done := make(chan bool, 1)
	go func() {
		done <- a.try(httptest.NewRecorder(), httptest.NewRequest("POST", "/api/signup/request", nil), nil, nil, "old@example.com", "", "")
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Error("the answer waited for the mail")
	}
	close(release)
	wg.Wait()
}

func TestAccountExistsMailText(t *testing.T) {
	for _, c := range []struct {
		name, from string
		way        signInWay
		want       []string
		not        []string
	}{
		{"password, app", "app", signInPassword, []string{"Open the Rivolt app and sign in with this email address and your password.", "support@rivolt.dev"}, []string{"https://", "Google"}},
		{"password, website", "", signInPassword, []string{"Sign in at https://rivolt.test/login with this email address and your password.", "support@rivolt.dev"}, []string{"Google"}},
		{"no password", "app", signInProvider, []string{"Open the Rivolt app and sign in the way you did before: with Google, GitHub or Apple.", "has no password"}, []string{"Forgot"}},
		{"unknown", "", signInUnknown, []string{"Sign in at https://rivolt.test/login the way you did before."}, []string{"has no password", "Forgot"}},
	} {
		m := accountExistsMail("https://rivolt.test", "old@example.com", c.from, c.way)
		if m.To != "old@example.com" || m.Subject != "You already have a Rivolt account" || !strings.Contains(m.Text, "If you didn't ask for this, you can ignore this email.") {
			t.Errorf("%s: %+v", c.name, m)
		}
		for _, w := range c.want {
			if !strings.Contains(m.Text, w) {
				t.Errorf("%s: no %q in:\n%s", c.name, w, m.Text)
			}
		}
		for _, w := range c.not {
			if strings.Contains(m.Text, w) {
				t.Errorf("%s: %q in:\n%s", c.name, w, m.Text)
			}
		}
	}
}
