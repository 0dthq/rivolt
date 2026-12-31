package api

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/email"
	"github.com/apohor/rivolt/internal/hydra"
	"github.com/apohor/rivolt/internal/kratos"
	"github.com/apohor/rivolt/internal/passwordreset"
	"github.com/apohor/rivolt/internal/sessions"
)

// resetLinks is one account's link in memory, with the store's rules.
type resetLinks struct {
	uid   uuid.UUID
	token string
	used  bool
	made  int
}

func (l *resetLinks) Create(_ context.Context, uid uuid.UUID) (string, error) {
	l.made++
	l.uid, l.token, l.used = uid, "tok"+strings.Repeat("x", l.made), false
	return l.token, nil
}
func (l *resetLinks) Lookup(_ context.Context, t string) (uuid.UUID, error) {
	if t == "" || t != l.token || l.used {
		return uuid.Nil, passwordreset.ErrInvalid
	}
	return l.uid, nil
}
func (l *resetLinks) Claim(ctx context.Context, t string) (uuid.UUID, error) {
	uid, err := l.Lookup(ctx, t)
	l.used = l.used || err == nil
	return uid, err
}
func (l *resetLinks) Release(context.Context, string) error { l.used = false; return nil }

// cancelLinks counts the accounts whose pending link was ended.
type cancelLinks struct {
	n    int
	fail bool
}

func (c *cancelLinks) Cancel(context.Context, uuid.UUID) error {
	if c.fail {
		return errors.New("db down")
	}
	c.n++
	return nil
}

// A link mailed before the owner changed the password, or before support secured the account, must not undo that.
func TestAPasswordChangeEndsAPendingResetLink(t *testing.T) {
	for _, fail := range []bool{false, true} {
		want := http.StatusOK
		if fail {
			want = http.StatusBadGateway // said, not skipped
		}
		own, links := newSecEnv(t), &cancelLinks{fail: fail}
		own.api.ResetLinks = links
		if rec := own.post(own.api.change, `{"current":"old-pw","new":"a-better-pw-9"}`, nil); rec.Code != want || links.n == 0 != fail {
			t.Errorf("owner, failing %v: %d %s, ended %d", fail, rec.Code, rec.Body, links.n)
		}
		support, links := newSecureEnv(t), &cancelLinks{fail: fail}
		support.a.ResetLinks = links
		if rec := support.post(uuid.NewString()); rec.Code != want || links.n == 0 != fail || fail && strings.Contains(rec.Body.String(), "temporary_password") {
			t.Errorf("support, failing %v: %d %s, ended %d", fail, rec.Code, rec.Body, links.n)
		}
	}
}

type revokeAll struct {
	n    int
	fail bool
}

func (s *revokeAll) RevokeAll(context.Context, uuid.UUID) (int64, error) {
	if s.fail {
		return 0, errors.New("db down")
	}
	s.n++
	return 2, nil
}

type resetEnv struct {
	api   *passwordResetAPI
	k     *secKratos
	links *resetLinks
	sess  *revokeAll
	rev   *fakeRevoker
	mail  *secMail
	wg    sync.WaitGroup
}

func newResetEnv(t *testing.T) *resetEnv {
	t.Helper()
	k := &secKratos{hasIdent: true}
	srv := httptest.NewServer(http.HandlerFunc(k.handler))
	t.Cleanup(srv.Close)
	kc, err := kratos.New(kratos.Config{AdminURL: srv.URL, PublicURL: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	e := &resetEnv{k: k, links: &resetLinks{}, sess: &revokeAll{}, rev: &fakeRevoker{}, mail: &secMail{}}
	uid := uuid.New()
	e.api = &passwordResetAPI{
		Kratos: kc, Links: e.links, Sessions: e.sess, Remembered: e.rev, Mail: e.mail, BaseURL: "https://rivolt.test", Logger: discardLogger(),
		Account: func(_ context.Context, addr string) (uuid.UUID, bool, error) { return uid, addr == "owner@x.test", nil },
		Address: func(context.Context, uuid.UUID) (string, error) { return "owner@x.test", nil },
		Sent:    newFailLimiter(autoMaxPerEmail, autoWindow), Logins: newFailLimiter(10, 15*time.Minute), wg: &e.wg,
	}
	return e
}

func (e *resetEnv) post(h http.HandlerFunc, body string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	h(rec, httptest.NewRequest(http.MethodPost, "/", bytes.NewBufferString(body)))
	e.wg.Wait()
	return rec
}

const goodReset = "Correct-Horse-9-Battery"

func TestForgotPasswordAnswersTheSameForEveryone(t *testing.T) {
	for name, c := range map[string]struct {
		body     string
		password bool
		subject  string // "": no mail
		text     string
	}{
		"an account with a password":   {`{"email":" Owner@x.test ","from":"app"}`, true, "Reset your Rivolt password", "https://rivolt.test/reset-password?from=app#tokx"},
		"asked on the website":         {`{"email":"owner@x.test","from":"app&x=1"}`, true, "Reset your Rivolt password", "https://rivolt.test/reset-password#tokx"},
		"Google, GitHub or Apple only": {`{"email":"owner@x.test"}`, false, "How to sign in to Rivolt", "has no password"},
		"no account":                   {`{"email":"nobody@x.test"}`, true, "", ""},
	} {
		e := newResetEnv(t)
		e.k.hasIdent = c.password
		rec := e.post(e.api.forgot, c.body)
		if rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != `{"ok":true}` {
			t.Errorf("%s: %d %s", name, rec.Code, rec.Body)
		}
		if c.subject == "" {
			if len(e.mail.sent) != 0 || e.links.made != 0 {
				t.Errorf("%s: mails %v, links %d", name, e.mail.sent, e.links.made)
			}
			continue
		}
		if len(e.mail.sent) != 1 || e.mail.sent[0].To != "owner@x.test" || e.mail.sent[0].Subject != c.subject || !strings.Contains(e.mail.sent[0].Text, c.text) {
			t.Errorf("%s: mails = %+v", name, e.mail.sent)
		}
		if !c.password && e.links.made != 0 {
			t.Errorf("%s: got a reset link", name)
		}
	}
	e0 := newResetEnv(t)
	if rec := e0.post(e0.api.forgot, `{"email":"not an address"}`); rec.Code != 400 {
		t.Errorf("not an address: %d", rec.Code)
	}
}

func TestForgotPasswordThreeMailsADayPerAddress(t *testing.T) {
	e := newResetEnv(t)
	for range 5 {
		if rec := e.post(e.api.forgot, `{"email":"owner@x.test"}`); rec.Code != 200 {
			t.Fatal(rec.Code)
		}
	}
	if len(e.mail.sent) != 3 || e.links.made != 3 {
		t.Errorf("mails %d, links %d, want 3 and 3 (a request over the limit must not end the link already mailed)", len(e.mail.sent), e.links.made)
	}
}

type slowMail struct{ release chan struct{} }

func (m slowMail) Send(context.Context, email.Message) error { <-m.release; return nil }

func TestForgotPasswordAnswersBeforeAnyLookup(t *testing.T) {
	e := newResetEnv(t)
	release := make(chan struct{})
	e.api.Mail = slowMail{release}
	inner := e.api.Account
	e.api.Account = func(ctx context.Context, a string) (uuid.UUID, bool, error) { <-release; return inner(ctx, a) }
	done := make(chan struct{})
	go func() {
		e.api.forgot(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"email":"owner@x.test"}`)))
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Error("the answer waited for the account or the mail: its timing tells who has an account")
	}
	close(release)
	e.wg.Wait()
}

func TestResetPasswordSetsItOnceAndSignsEverythingOut(t *testing.T) {
	e := newResetEnv(t)
	tok, _ := e.links.Create(context.Background(), uuid.New())
	for range 10 {
		e.api.Logins.fail(emailLimitKey("owner@x.test"))
	}
	if rec := e.post(e.api.check, `{"token":"`+tok+`"}`); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"email":"owner@x.test"`) || e.links.used {
		t.Fatalf("check: %d %s used=%v", rec.Code, rec.Body, e.links.used)
	}
	rec := e.post(e.api.reset, `{"token":"`+tok+`","new":"`+goodReset+`"}`)
	if rec.Code != 200 || len(e.k.puts) != 1 || e.sess.n != 1 || e.rev.calls != 1 {
		t.Fatalf("%d %s: puts %d, sessions %d, remembered %d", rec.Code, rec.Body, len(e.k.puts), e.sess.n, e.rev.calls)
	}
	if len(rec.Result().Cookies()) != 0 {
		t.Error("a reset signs nobody in")
	}
	if len(e.mail.sent) != 1 || e.mail.sent[0].Subject != "Your Rivolt password was changed" || !strings.Contains(e.mail.sent[0].Text, "passkey") {
		t.Errorf("notice = %+v", e.mail.sent)
	}
	if e.api.Logins.blocked(emailLimitKey("owner@x.test")) > 0 {
		t.Error("still locked out by the wrong guesses before the reset")
	}
	for _, h := range []http.HandlerFunc{e.api.check, e.api.reset} {
		if rec := e.post(h, `{"token":"`+tok+`","new":"`+goodReset+`"}`); rec.Code != http.StatusGone {
			t.Errorf("used link: %d %s", rec.Code, rec.Body)
		}
	}
	if len(e.k.puts) != 1 {
		t.Error("a used link set the password again")
	}
}

func TestResetPasswordThatDoesNotFinishCanBeRepeated(t *testing.T) {
	for name, c := range map[string]struct {
		pw    string
		spoil func(*resetEnv)
		code  int
	}{
		"weak password":                  {"short", func(*resetEnv) {}, 422},
		"refused by the identity server": {"owner@x.test-A1", func(*resetEnv) {}, 422},
		"sign-out failed":                {goodReset, func(e *resetEnv) { e.sess.fail = true }, 502},
		"remembered sign-in stayed":      {goodReset, func(e *resetEnv) { e.rev.failFirst = 1 }, 502},
	} {
		e := newResetEnv(t)
		tok, _ := e.links.Create(context.Background(), uuid.New())
		c.spoil(e)
		if rec := e.post(e.api.reset, `{"token":"`+tok+`","new":"`+c.pw+`"}`); rec.Code != c.code {
			t.Errorf("%s: %d %s", name, rec.Code, rec.Body)
		}
		if e.links.used {
			t.Errorf("%s: the link is used up", name)
		}
		e.sess.fail = false
		if rec := e.post(e.api.reset, `{"token":"`+tok+`","new":"`+goodReset+`"}`); rec.Code != 200 {
			t.Errorf("%s, again: %d %s", name, rec.Code, rec.Body)
		}
	}
}

// Nobody who resets a password is signed in: through the whole router, with sign-in enforced, the requests must reach the handlers. The
// admin deployment has none of the routes.
func TestPasswordResetRoutesNeedNoSession(t *testing.T) {
	kc, err := kratos.New(kratos.Config{AdminURL: "http://127.0.0.1:1", PublicURL: "http://127.0.0.1:1"})
	if err != nil {
		t.Fatal(err)
	}
	hc, err := hydra.New(hydra.Config{AdminURL: "http://127.0.0.1:1"})
	if err != nil {
		t.Fatal(err)
	}
	as, err := auth.New(auth.Config{UserIDFor: db.UserIDFor})
	if err != nil {
		t.Fatal(err)
	}
	dead := deadDB(t)
	store, err := sessions.New(dead, bytes.Repeat([]byte{1}, 32))
	if err != nil {
		t.Fatal(err)
	}
	for _, admin := range []bool{false, true} {
		router := New(Deps{Auth: as, AuthEnforced: true, AdminOnly: admin, Hydra: hc, Kratos: kc, DB: dead, SystemDB: dead, SessionRevoker: store,
			Email: new(email.Client), Logger: discardLogger()})
		for _, p := range []string{"/request", "/check", ""} {
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/auth/password-reset"+p, strings.NewReader(`{}`)))
			if reached := rec.Code == 400 && strings.Contains(rec.Body.String(), "invalid"); reached == admin {
				t.Errorf("admin site %v, %q: %d %s", admin, p, rec.Code, rec.Body)
			}
		}
	}
}
