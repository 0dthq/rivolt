package api

import (
	"context"
	"database/sql"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"

	"github.com/apohor/rivolt/internal/bg"
	"github.com/apohor/rivolt/internal/kratos"
	"github.com/apohor/rivolt/internal/signuprequests"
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
				mailed: newFailLimiter(autoMaxPerEmail, autoWindow),
				wg:     &wg,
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
		mailed:       newFailLimiter(autoMaxPerEmail, autoWindow),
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
	if bg.Default.Wait(50 * time.Millisecond) {
		t.Error("shutdown does not wait for a mail that is still going out")
	}
	close(release)
	wg.Wait()
}

// meet holds the first five limiter calls after their first step on Redis until all five have done it: the moment at which a limit that is
// checked first and counted later lets everyone through.
type meet struct {
	wg   sync.WaitGroup
	seen atomic.Int32
}

func (m *meet) DialHook(next redis.DialHook) redis.DialHook          { return next }
func (m *meet) ProcessHook(next redis.ProcessHook) redis.ProcessHook { return next }
func (m *meet) ProcessPipelineHook(next redis.ProcessPipelineHook) redis.ProcessPipelineHook {
	return func(ctx context.Context, cmds []redis.Cmder) error {
		ours := slices.ContainsFunc(cmds, func(c redis.Cmder) bool { return c.Name() == "zcard" }) // not the client's own greeting
		err := next(ctx, cmds)
		if ours && m.seen.Add(1) <= 5 {
			m.wg.Done()
			m.wg.Wait()
		}
		return err
	}
}

// Five requests at the same moment, on any pods: three mails, not five and not none.
func TestAccountExistsMailLimitHoldsForRequestsAtTheSameMoment(t *testing.T) {
	rdb := redis.NewClient(&redis.Options{Addr: miniredis.RunT(t).Addr()})
	defer func() { _ = rdb.Close() }()
	hold := &meet{}
	hold.wg.Add(5)
	rdb.AddHook(hold)
	var wg sync.WaitGroup
	var sent atomic.Int32
	for range 5 { // each its own pod
		a := &autoApprove{
			tellExisting: func(context.Context, string, string) error { sent.Add(1); return nil },
			mailed:       newFailLimiter(autoMaxPerEmail, autoWindow).withRedis(rdb, "t", "signup-mail", []byte("k"), nil),
			wg:           &wg,
		}
		a.mailExisting(context.Background(), nil, "old@example.com", "")
	}
	wg.Wait()
	if sent.Load() != 3 {
		t.Errorf("%d mails, want 3", sent.Load())
	}
}

// Three requests that all passed the count in the database at the same moment: a fourth goes no further, on any pod.
func TestSignupLinkMailLimitCountsBeforeTheDatabase(t *testing.T) {
	a := &autoApprove{mailed: newFailLimiter(autoMaxPerEmail, autoWindow)}
	for range autoMaxPerEmail {
		a.mailed.take(emailLimitKey("new@example.com"))
	}
	defer func() {
		if recover() != nil {
			t.Error("the fourth request went on to the database")
		}
	}()
	a.approve(context.Background(), nil, nil, "new@example.com", "", "")
}

// Asking on and on must not keep the owner's address blocked: only the mails that went out count. The same with Redis and without.
func TestTakeCountsOnlyWhatItAllows(t *testing.T) {
	rdb := redis.NewClient(&redis.Options{Addr: miniredis.RunT(t).Addr()})
	defer func() { _ = rdb.Close() }()
	for name, c := range map[string]*redis.Client{"redis": rdb, "no redis": nil} {
		now := time.Now()
		l := newFailLimiter(3, time.Hour)
		l.now = func() time.Time { return now }
		l.withRedis(c, "t", "take", []byte("k"), nil)
		n := 0
		for range 59 {
			if l.take("a") {
				n++
			}
			now = now.Add(time.Minute)
		}
		if n != 3 {
			t.Errorf("%s: %d within the hour, want 3", name, n)
		}
		now = now.Add(10 * time.Minute)
		if !l.take("a") {
			t.Errorf("%s: still blocked by refused tries", name)
		}
	}
}

// A new address's answer does not wait for the database either: here it never answers.
func TestSignupRequestAnswersANewAddressBeforeTheApproval(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("pgx", "postgres://nobody@"+ln.Addr().String()+"/none?sslmode=disable")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var wg sync.WaitGroup
	a := &autoApprove{
		capOK:      func(context.Context) (bool, error) { return true, nil },
		userExists: func(context.Context, string) (bool, error) { return false, nil },
		wg:         &wg,
	}
	done := make(chan bool, 1)
	go func() {
		done <- a.try(httptest.NewRecorder(), httptest.NewRequest("POST", "/api/signup/request", nil), signuprequests.New(db), nil, "new@example.com", "", "")
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Error("the answer waited for the approval: a known address answers sooner")
	}
	_ = ln.Close()
	wg.Wait()
}

// Which of the three texts goes out, from what the identity server says.
func TestExistingAccountMailSaysHowTheAccountSignsIn(t *testing.T) {
	k := &secKratos{}
	srv := httptest.NewServer(http.HandlerFunc(k.handler))
	defer srv.Close()
	kc, err := kratos.New(kratos.Config{AdminURL: srv.URL, PublicURL: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	text := func() string {
		return existingAccountMail(context.Background(), kc, "https://rivolt.test/", "owner@x.test", "").Text
	}
	if s := text(); !strings.Contains(s, "has no password") || !strings.Contains(s, " https://rivolt.test/login ") {
		t.Errorf("no identity:\n%s", s)
	}
	k.hasIdent = true
	if s := text(); !strings.Contains(s, "and your password") {
		t.Errorf("a password:\n%s", s)
	}
	srv.Close()
	if s := text(); strings.Contains(s, "password") {
		t.Errorf("no answer, yet it says something about a password:\n%s", s)
	}
}

func TestAccountExistsMailText(t *testing.T) {
	for _, c := range []struct {
		name, from string
		way        signInWay
		want       []string
		not        []string
	}{
		{"password, app", "app", signInPassword, []string{"Open the Rivolt app and sign in with this email address and your password.", "https://rivolt.test/reset-password?from=app"}, []string{"/login", "Google"}},
		{"password, website", "", signInPassword, []string{"Sign in at https://rivolt.test/login with this email address and your password.", "https://rivolt.test/reset-password\n"}, []string{"Google"}},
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
