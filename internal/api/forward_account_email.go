package api

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/forward"
)

// A pod that keeps no tokens for an account (single-owner M4-5) doesn't have the session's email, which the Settings panel names the
// connected Rivian account with. The owner of the user's group does: this asks it. The email is held in memory per stored session, so the
// panel's polling asks once; it is never logged.

// accountEmailRetry is how long an unanswered or empty question waits before it is asked again, accountEmailFor how long an answer is held: an
// owner that has not yet taken up a new sign-in answers with the old account.
const (
	accountEmailRetry = time.Minute
	accountEmailFor   = 10 * time.Minute
)

type accountEmailWire struct {
	Email string `json:"email"`
}

// ServeAccountEmail is the owner's answer to a forwarded account_email. The reply is sealed by the forwarder.
func ServeAccountEmail(email string) forward.Result {
	raw, _ := json.Marshal(accountEmailWire{Email: email})
	return forward.Result{Status: http.StatusOK, Body: raw}
}

type heldAccountEmail struct {
	session, asked time.Time
	email          string
}

type accountEmails struct {
	fw      StateForwarder
	groupOf func(ctx context.Context, uid string) (group string, ok bool, err error)

	mu   sync.Mutex
	held map[uuid.UUID]heldAccountEmail
}

// of is the email of uid's stored session, "" when the owner has none or did not answer.
func (a *accountEmails) of(ctx context.Context, uid uuid.UUID, session time.Time) string {
	if a == nil || a.fw == nil || a.groupOf == nil {
		return ""
	}
	a.mu.Lock()
	h, ok := a.held[uid]
	a.mu.Unlock()
	keep := accountEmailRetry
	if h.email != "" {
		keep = accountEmailFor
	}
	if ok && h.session.Equal(session) && time.Since(h.asked) < keep {
		return h.email
	}
	group, ok, err := a.groupOf(ctx, uid.String())
	if err != nil || !ok {
		return ""
	}
	email := ""
	res, _, err := a.fw.Do(ctx, forward.Call{Kind: forward.KindAccountEmail, User: uid.String(), Group: group, Args: forward.AccountEmailArgs{}},
		func(context.Context) (forward.Result, error) {
			return forward.Result{}, errOwnerUnavailable
		})
	var w accountEmailWire
	if err == nil && res.Status == http.StatusOK && json.Unmarshal(res.Body, &w) == nil {
		email = w.Email
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.held == nil {
		a.held = map[uuid.UUID]heldAccountEmail{}
	}
	a.held[uid] = heldAccountEmail{session: session, asked: time.Now(), email: email}
	return email
}

type accountEmailsKey struct{}

func withAccountEmails(a *accountEmails) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), accountEmailsKey{}, a)))
		})
	}
}

func accountEmailsFrom(ctx context.Context) *accountEmails {
	a, _ := ctx.Value(accountEmailsKey{}).(*accountEmails)
	return a
}
