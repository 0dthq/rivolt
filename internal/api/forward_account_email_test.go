package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/forward"
	"github.com/apohor/rivolt/internal/rivian"
)

type oneState struct{ version time.Time }

func (s oneState) States(_ context.Context, uids []uuid.UUID) (map[uuid.UUID]rivian.AccountDBState, error) {
	out := map[uuid.UUID]rivian.AccountDBState{}
	for _, u := range uids {
		out[u] = rivian.AccountDBState{SessionVersion: s.version}
	}
	return out, nil
}
func (oneState) Session(context.Context, uuid.UUID) (rivian.Session, error) {
	return rivian.Session{}, nil
}

// A pod that holds no tokens for the account names the connected account from the owner's answer, asked once per stored session.
func TestStatusAsksOwnerForAccountEmail(t *testing.T) {
	body, _ := json.Marshal(accountEmailWire{Email: "driver@example.com"})
	fw := &primeFake{res: forward.Result{Status: http.StatusOK, Body: body}}
	emails := &accountEmails{fw: fw, groupOf: func(context.Context, string) (string, bool, error) { return "g1", true, nil }}

	reg := rivian.NewLiveAccountRegistry(func(uuid.UUID) *rivian.LiveClient { return rivian.NewLive() })
	reg.(interface {
		SetNoStandingTokens(func(context.Context, uuid.UUID) (bool, bool), func(uuid.UUID) *rivian.LiveClient)
	}).SetNoStandingTokens(func(context.Context, uuid.UUID) (bool, bool) { return false, true }, func(uuid.UUID) *rivian.LiveClient { return rivian.NewLive() })
	reg.(interface{ AttachSyncer(*rivian.AccountSyncer) }).AttachSyncer(
		rivian.NewAccountSyncer(oneState{time.Unix(1_800_000_000, 0)}, func(uuid.UUID) rivian.Account { return nil }, nil))

	h := withAccountEmails(emails)(handleRivianStatus(reg, nil, nil, nil, nil, nil))
	uid := uuid.New()
	for range 2 {
		req := httptest.NewRequest(http.MethodGet, "/api/settings/rivian/", nil)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req.WithContext(auth.WithUser(req.Context(), uid)))
		var dto rivianStatusDTO
		if err := json.Unmarshal(w.Body.Bytes(), &dto); err != nil {
			t.Fatal(err)
		}
		if !dto.Authenticated || dto.Email != "driver@example.com" {
			t.Fatalf("status %d %+v", w.Code, dto)
		}
	}
	if len(fw.calls) != 1 || fw.calls[0].Kind != forward.KindAccountEmail || fw.calls[0].Group != "g1" || fw.calls[0].User != uid.String() {
		t.Errorf("calls %+v, want one account_email to the user's group", fw.calls)
	}
}

// An owner that doesn't answer leaves the email out and isn't asked again by the next poll; a new sign-in asks at once.
func TestAccountEmailUnanswered(t *testing.T) {
	fw := &primeFake{res: forward.Result{Status: http.StatusServiceUnavailable}}
	emails := &accountEmails{fw: fw, groupOf: func(context.Context, string) (string, bool, error) { return "g1", true, nil }}
	uid, first := uuid.New(), time.Unix(1_800_000_000, 0)
	for _, v := range []time.Time{first, first, first.Add(time.Hour)} {
		if got := emails.of(context.Background(), uid, v); got != "" {
			t.Errorf("email %q", got)
		}
	}
	if len(fw.calls) != 2 {
		t.Errorf("%d calls, want 2", len(fw.calls))
	}
}

// A held answer is asked again after a while.
func TestAccountEmailExpires(t *testing.T) {
	body, _ := json.Marshal(accountEmailWire{Email: "new@example.com"})
	fw := &primeFake{res: forward.Result{Status: http.StatusOK, Body: body}}
	uid, session := uuid.New(), time.Unix(1_800_000_000, 0)
	emails := &accountEmails{fw: fw, groupOf: func(context.Context, string) (string, bool, error) { return "g1", true, nil },
		held: map[uuid.UUID]heldAccountEmail{uid: {session: session, asked: time.Now().Add(-accountEmailFor), email: "old@example.com"}}}
	if got := emails.of(context.Background(), uid, session); got != "new@example.com" {
		t.Errorf("email %q", got)
	}
}
