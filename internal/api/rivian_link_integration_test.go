//go:build integration

package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/appauth"
	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/crypto"
	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/email"
	"github.com/apohor/rivolt/internal/rivian"
	"github.com/apohor/rivolt/internal/secrets"
	"github.com/apohor/rivolt/internal/sessions"
)

// fakeRivian is Rivian's sign-in: any email with password "pw", then code 123456 for the newest challenge of that email. An email that starts with
// "plain" has no second step.
type fakeRivian struct {
	mu     sync.Mutex
	n      int
	otps   map[string]string // challenge → email
	logins int
	codes  int
	// onCode, when set, runs while a code is being checked.
	onCode func()
}

func (f *fakeRivian) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	var q struct {
		OperationName string            `json:"operationName"`
		Variables     map[string]string `json:"variables"`
	}
	raw, _ := io.ReadAll(r.Body)
	_ = json.Unmarshal(raw, &q)
	w.Header().Set("Content-Type", "application/json")
	f.mu.Lock()
	defer f.mu.Unlock()
	f.n++
	refuse := func() {
		_, _ = io.WriteString(w, `{"errors":[{"message":"User is unauthenticated","extensions":{"code":"UNAUTHENTICATED"}}]}`)
	}
	switch q.OperationName {
	case "CreateCSRFToken":
		fmt.Fprintf(w, `{"data":{"createCsrfToken":{"csrfToken":"c%d","appSessionToken":"a%d"}}}`, f.n, f.n)
	case "Login":
		f.logins++
		mail := q.Variables["email"]
		if q.Variables["password"] != "pw" {
			refuse()
		} else if strings.HasPrefix(mail, "plain") {
			fmt.Fprintf(w, `{"data":{"login":{"__typename":"MobileLoginResponse","userSessionToken":"u-%s-%d"}}}`, mail, f.n)
		} else {
			otp := fmt.Sprintf("otp-%d", f.n)
			f.otps[otp] = mail
			fmt.Fprintf(w, `{"data":{"login":{"__typename":"MobileMFALoginResponse","otpToken":"%s"}}}`, otp)
		}
	case "LoginWithOTP":
		f.codes++
		if f.onCode != nil {
			f.onCode()
		}
		if q.Variables["otpCode"] != "123456" || f.otps[q.Variables["otpToken"]] != q.Variables["email"] {
			refuse()
			return
		}
		fmt.Fprintf(w, `{"data":{"loginWithOTP":{"userSessionToken":"u-%s-%d"}}}`, q.Variables["email"], f.n)
	default:
		_, _ = io.WriteString(w, `{"data":{"currentUser":{"id":"r","vehicles":[]}}}`)
	}
}

func (f *fakeRivian) count() (logins, codes int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.logins, f.codes
}

// rivianRig is two pods of one install, with the app and the web signed in as the same user.
type rivianRig struct {
	*stepUpRig
	riv   *fakeRivian
	box   *mailbox
	pods  [2]http.Handler
	regs  [2]rivian.AccountRegistry
	mons  [2]*rivian.MonitorRegistry
	store *secrets.Store
}

func newRivianRig(t *testing.T) *rivianRig {
	t.Helper()
	g := newStepUpRig(t, "one")
	g.acceptTerms()
	l := &rivianRig{stepUpRig: g, riv: &fakeRivian{otps: map[string]string{}}, box: &mailbox{next: http.DefaultTransport, status: 200}}
	http.DefaultTransport = l.box
	t.Cleanup(func() { http.DefaultTransport = l.box.next })
	srv := httptest.NewServer(l.riv)
	t.Cleanup(srv.Close)
	if _, err := g.pool.Exec(`UPDATE users SET email = 'person@example.com' WHERE id = $1`, g.uid); err != nil {
		t.Fatal(err)
	}
	links, err := appauth.NewRivianLinks(g.d.DB, g.pool, stepUpTestPepper)
	if err != nil {
		t.Fatal(err)
	}
	l.store = secrets.New(g.d.DB, crypto.NoopSealer{})
	for i := range l.pods {
		d := g.d
		d.RivianLinks, d.Secrets = links, l.store
		if d.SystemDB != nil { // the request pool is on
			d.SystemSecrets = secrets.New(d.SystemDB, crypto.NoopSealer{})
		}
		d.Email = email.New(email.Config{From: "Rivolt <hello@example.com>", CFAccountID: "a", CFAPIToken: "t"})
		l.regs[i] = rivian.NewLiveAccountRegistry(func(uid uuid.UUID) *rivian.LiveClient {
			lc := rivian.NewLive().WithEndpoint(srv.URL)
			if sess, err := secrets.LoadRivianSession(auth.WithUser(context.Background(), uid), l.store, uid); err == nil && sess.UserSessionToken != "" {
				lc.Restore(sess)
			}
			return lc
		})
		d.Accounts = l.regs[i]
		l.mons[i] = rivian.NewMonitorRegistry(g.pool, l.regs[i], nil, nil, nil, nil, nil)
		ctx, cancel := context.WithCancel(context.Background())
		t.Cleanup(cancel)
		l.mons[i].SetParent(ctx)
		d.Monitors = l.mons[i]
		l.pods[i] = New(d)
	}
	return l
}

func (l *rivianRig) web() caller {
	return func(ctx context.Context) context.Context { return auth.WithUser(ctx, l.uid) }
}
func (l *rivianRig) app() caller { return appCaller(l.uid, l.phone) }

// post sends one leg to a pod and returns the status and the answer.
func (l *rivianRig) post(pod int, as caller, leg string, body map[string]string, code string) (int, map[string]any) {
	l.t.Helper()
	b, _ := json.Marshal(body)
	h := http.Header{"Content-Type": {"application/json"}}
	if code != "" {
		h[stepUpHeader] = []string{code + "." + stepUpVerifier}
	}
	l.router = l.pods[pod]
	w := l.do(as, "POST", "/api/settings/rivian/"+leg, string(b), h)
	var out map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	return w.Code, out
}

func (l *rivianRig) login(pod int, as caller, mail, code string) (int, map[string]any) {
	return l.post(pod, as, "login", map[string]string{"email": mail, "password": "pw"}, code)
}

func (l *rivianRig) mfa(pod int, as caller, otp string) (int, map[string]any) {
	return l.post(pod, as, "mfa", map[string]string{"otp": otp}, "")
}

// replaceCode is a step-up code to connect the account with this email.
func (l *rivianRig) replaceCode(mail string) string {
	l.t.Helper()
	w := l.do(l.app(), "POST", "/api/auth/app/stepup", `{"purpose":"rivian_replace","email":"`+mail+`","code_challenge":"`+appauth.Challenge(stepUpVerifier)+`"}`, nil)
	var resp stepUpResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil || w.Code != 200 {
		l.t.Fatalf("begin: %d %s", w.Code, w.Body)
	}
	browser := cookieNamed(l.do(nil, "GET", resp.StartURL, "", nil), stepUpCookie)
	l.signIn(browser, "one", l.uid)
	w = l.confirm(browser, map[string][]string{"decision": {"allow"}, "consent": {l.su.ConsentToken(browser.Value)}})
	loc := w.Header().Get("Location")
	_, code, _ := strings.Cut(loc, "code=")
	code, _, _ = strings.Cut(code, "&")
	if code == "" {
		l.t.Fatalf("confirm: %d %q", w.Code, loc)
	}
	return code
}

// stored is the email and token of the stored session, and whether the user is flagged for reconnecting.
func (l *rivianRig) stored() (mail, token string, flagged bool) {
	l.t.Helper()
	ctx := auth.WithUser(context.Background(), l.uid)
	s, err := secrets.LoadRivianSession(ctx, l.store, l.uid)
	if err != nil {
		l.t.Fatal(err)
	}
	if err := l.pool.QueryRow(`SELECT needs_reauth FROM users WHERE id = $1`, l.uid).Scan(&flagged); err != nil {
		l.t.Fatal(err)
	}
	return s.Email, s.UserSessionToken, flagged
}

func (l *rivianRig) exec(q string, args ...any) {
	l.t.Helper()
	if _, err := l.pool.Exec(q, args...); err != nil {
		l.t.Fatal(err)
	}
}

// mails checks the mails to the account so far, without the operator's own notice of a connect.
func (l *rivianRig) mails(n int, words ...string) {
	l.t.Helper()
	var own []string
	for _, m := range l.box.sent {
		if !strings.Contains(m, "Rivolt user connected Rivian") {
			own = append(own, m)
		}
	}
	(&mailbox{sent: own}).wants(l.t, n, words...)
}

func (l *rivianRig) flag() {
	l.exec(`UPDATE users SET needs_reauth = true, needs_reauth_reason = 'session expired', needs_reauth_at = now() WHERE id = $1`, l.uid)
}

func want(t *testing.T, what string, code int, out map[string]any, wantCode int, field string, val any) {
	t.Helper()
	if code != wantCode || field != "" && out[field] != val {
		t.Fatalf("%s: %d %v, want %d with %s = %v", what, code, out, wantCode, field, val)
	}
}

// A dead session is stored and the code goes to either pod: the code is used, the answer names the account it was for, and the flag goes with the save.
func TestRivianReconnectUsesTheCode(t *testing.T) {
	for name, tc := range map[string]struct {
		pod  int
		mail string
	}{"same pod": {0, "a@x.test"}, "another pod": {1, "a@x.test"}, "another account": {1, "b@x.test"}} {
		t.Run(name, func(t *testing.T) {
			l := newRivianRig(t)
			code, out := l.login(0, l.web(), "a@x.test", "")
			want(t, "first password", code, out, 200, "mfa_pending", true)
			code, out = l.mfa(1, l.web(), "123456")
			want(t, "first code", code, out, 200, "email", "a@x.test")
			_, old, _ := l.stored()
			l.flag()

			code, out = l.login(0, l.web(), tc.mail, "")
			want(t, "password", code, out, 200, "mfa_pending", true)
			was := l.regs[tc.pod].For(l.uid).Snapshot().UserSessionToken
			code, out = l.mfa(tc.pod, l.web(), "000000")
			if code < 400 {
				t.Fatalf("a wrong code: %d %v", code, out)
			}
			if mail, tok, flagged := l.stored(); mail != "a@x.test" || tok != old || !flagged {
				t.Fatalf("a wrong code changed the stored session: %q %q flagged %v", mail, tok, flagged)
			}
			if got := l.regs[tc.pod].For(l.uid).Snapshot(); got.UserSessionToken != was {
				t.Fatalf("a wrong code changed the pod's client: %+v", got)
			}
			code, out = l.mfa(tc.pod, l.web(), "123456")
			want(t, "code", code, out, 200, "email", tc.mail)
			mail, tok, flagged := l.stored()
			if mail != tc.mail || tok == old || flagged {
				t.Fatalf("stored %q, token changed %v, flagged %v", mail, tok != old, flagged)
			}
			// The challenge is spent: the same code again finds the finished sign-in, on either pod.
			for pod := range l.pods {
				code, out = l.mfa(pod, l.web(), "123456")
				want(t, "the code again", code, out, 200, "authenticated", true)
			}
			if _, codes := l.riv.count(); codes != 3 {
				t.Errorf("%d codes went to Rivian, want 3", codes)
			}
		})
	}
}

func TestRivianCodeWithoutAUsableChallenge(t *testing.T) {
	l := newRivianRig(t)
	code, out := l.mfa(0, l.web(), "123456")
	want(t, "nothing stored", code, out, 409, "class", "start_again")
	l.login(0, l.web(), "a@x.test", "")
	l.mfa(0, l.web(), "123456")

	age := func(name, by string) {
		l.exec(`UPDATE user_secrets SET updated_at = now() - $3::interval WHERE user_id = $1 AND name = $2`, l.uid, name, by)
	}
	l.login(0, l.web(), "a@x.test", "")
	age("rivian.session", "2 hours")
	age("rivian.pending-mfa", "16 minutes")
	code, out = l.mfa(1, l.web(), "123456")
	want(t, "an expired challenge", code, out, 409, "class", "start_again")

	l.login(0, l.web(), "a@x.test", "")
	l.exec(`UPDATE user_secrets SET ciphertext = '\x00' WHERE user_id = $1 AND name = 'rivian.pending-mfa'`, l.uid)
	code, out = l.mfa(1, l.web(), "123456")
	want(t, "an unreadable challenge", code, out, 409, "class", "start_again")

	// A challenge older than the session counts as none.
	l.login(0, l.web(), "a@x.test", "")
	age("rivian.session", "1 minute")
	age("rivian.pending-mfa", "2 minutes")
	code, out = l.mfa(1, l.web(), "123456")
	want(t, "an older challenge", code, out, 200, "authenticated", true)
	l.flag()
	code, out = l.mfa(1, l.web(), "123456")
	want(t, "an older challenge, flagged", code, out, 409, "class", "start_again")
	l.exec(`DELETE FROM user_secrets WHERE user_id = $1 AND name = 'rivian.pending-mfa'`, l.uid)
	code, out = l.mfa(0, l.web(), "123456")
	want(t, "no challenge, flagged", code, out, 409, "class", "start_again")
}

// Rivian accepted, the database did not: nothing changes, in storage or in the pod, and the person is told to try again.
func TestRivianSignInThatCannotBeStored(t *testing.T) {
	l := newRivianRig(t)
	l.login(0, l.web(), "plain-a@x.test", "")
	_, old, _ := l.stored()
	l.flag()
	block := func(table string) {
		l.exec(`CREATE OR REPLACE FUNCTION refuse_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no'; END $$`)
		l.exec(`CREATE TRIGGER refuse BEFORE INSERT OR UPDATE ON ` + table + ` FOR EACH ROW EXECUTE FUNCTION refuse_write()`)
	}
	unchanged := func(what string) {
		t.Helper()
		if mail, tok, flagged := l.stored(); mail != "plain-a@x.test" || tok != old || !flagged {
			t.Fatalf("%s: stored %q %q flagged %v", what, mail, tok, flagged)
		}
		lc := l.regs[0].For(l.uid)
		if lc.Snapshot().UserSessionToken != old || lc.Email() != "plain-a@x.test" || lc.MFAPending() {
			t.Fatalf("%s: the pod holds %+v", what, lc.Snapshot())
		}
	}
	block("rivian_account_marks") // the mark and the session are stored together or not at all
	code, out := l.login(0, l.web(), "plain-b@x.test", "")
	want(t, "password", code, out, 500, "class", "not_saved")
	unchanged("password")
	if code, out = l.login(0, l.web(), "b@x.test", ""); code != 200 {
		t.Fatalf("password, with a code to come: %d %v", code, out)
	}
	code, out = l.mfa(0, l.web(), "123456")
	want(t, "code", code, out, 500, "class", "not_saved")
	if _, tok, flagged := l.stored(); tok != old || !flagged {
		t.Fatalf("code: token changed %v, flagged %v", tok != old, flagged)
	}
	if l.regs[0].For(l.uid).Snapshot().UserSessionToken != old {
		t.Fatal("code: the pod kept the session that was not stored")
	}
	l.exec(`DELETE FROM user_secrets WHERE user_id = $1 AND name = 'rivian.pending-mfa'`, l.uid)
	block("user_secrets")
	code, out = l.login(0, l.web(), "b@x.test", "")
	want(t, "a challenge that can't be stored", code, out, 500, "class", "not_saved")
	unchanged("a challenge that can't be stored")
}

func TestAppConnectsRivian(t *testing.T) {
	l := newRivianRig(t)
	// A first account needs no step-up; the same one again neither, however it is written.
	code, out := l.login(0, l.app(), "a@x.test", "")
	want(t, "first", code, out, 200, "mfa_pending", true)
	code, out = l.mfa(1, l.app(), "123456")
	want(t, "first code", code, out, 200, "authenticated", true)
	l.mails(1, "was connected to Rivolt")
	code, out = l.login(1, l.app(), " A@X.test ", "")
	want(t, "the same again", code, out, 200, "mfa_pending", true)
	code, out = l.mfa(0, l.app(), "123456")
	want(t, "the same again, code", code, out, 200, "authenticated", true)
	l.mails(2, "renewed or changed")

	// Another account: refused before Rivian hears of it.
	logins, _ := l.riv.count()
	code, out = l.login(0, l.app(), "b@x.test", "")
	want(t, "another", code, out, 403, "error", stepUpRequired)
	code, out = l.login(0, l.app(), "b@x.test", "nonsense")
	want(t, "a made-up code", code, out, 403, "error", stepUpInvalid)
	code, out = l.login(0, l.app(), "b@x.test", l.replaceCode("c@x.test"))
	want(t, "a code for a third account", code, out, 403, "error", stepUpInvalid)
	if n, _ := l.riv.count(); n != logins {
		t.Fatalf("a refused sign-in reached Rivian")
	}
}

func TestAppReplacesRivianOnAStepUp(t *testing.T) {
	l := newRivianRig(t)
	l.login(0, l.web(), "plain-a@x.test", "")
	proof := l.replaceCode("b@x.test")
	// A mistyped password spends the code; the approval it left lets the retry through, on another pod, and the code step too.
	if code, out := l.post(0, l.app(), "login", map[string]string{"email": "b@x.test", "password": "typo"}, proof); code < 400 || out["error"] == stepUpInvalid {
		t.Fatalf("typo: %d %v", code, out)
	}
	code, out := l.login(1, l.app(), "c@x.test", "")
	want(t, "an approval for b, used for c", code, out, 403, "error", stepUpRequired)
	code, out = l.login(1, l.app(), "b@x.test", "")
	want(t, "retry", code, out, 200, "mfa_pending", true)
	code, out = l.mfa(0, l.app(), "123456")
	want(t, "code", code, out, 200, "email", "b@x.test")
	l.mails(1, "renewed or changed")
	var n int
	if err := l.pool.QueryRow(`SELECT count(*) FROM app_rivian_approvals`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("%d approvals left after the connect (%v)", n, err)
	}
	// Back to the first account: the mark moved, so that needs a step-up of its own.
	code, out = l.login(0, l.app(), "plain-a@x.test", "")
	want(t, "back to the first", code, out, 403, "error", stepUpRequired)
	code, out = l.login(0, l.app(), "plain-a@x.test", proof)
	want(t, "the used code", code, out, 403, "error", stepUpInvalid)
}

// The accounts connected before there were marks, and what a stolen token could try.
func TestAppRivianUnknownAccountAndSwaps(t *testing.T) {
	l := newRivianRig(t)
	l.login(0, l.web(), "plain-a@x.test", "")
	l.exec(`DELETE FROM rivian_account_marks`)
	code, out := l.login(0, l.app(), "plain-a@x.test", "")
	want(t, "a session with no mark", code, out, 403, "error", stepUpRequired)
	l.exec(`DELETE FROM user_secrets WHERE user_id = $1`, l.uid)
	l.exec(`INSERT INTO vehicles (id, user_id, rivian_vehicle_id) VALUES (gen_random_uuid(), $1, 'rv-old')`, l.uid)
	code, out = l.login(0, l.app(), "plain-a@x.test", "")
	want(t, "only a vehicle, no mark", code, out, 403, "error", stepUpRequired)

	// Disconnecting forgets the account, so with the truck still here the next one needs a step-up, the same account included.
	l.login(0, l.web(), "plain-a@x.test", "")
	if code, out = l.post(0, l.web(), "logout", nil, ""); code != 200 {
		t.Fatalf("disconnect: %d %v", code, out)
	}
	if n := countRows(context.Background(), t, l.pool, `SELECT (SELECT count(*) FROM rivian_account_marks) + (SELECT count(*) FROM app_rivian_approvals) WHERE $1::uuid IS NOT NULL`, l.uid); n != 0 {
		t.Fatalf("%d rows about the Rivian account left after the disconnect", n)
	}
	code, out = l.login(0, l.app(), "plain-a@x.test", "")
	want(t, "after a disconnect", code, out, 403, "error", stepUpRequired)
	l.login(0, l.web(), "plain-a@x.test", "")
	// The web started a sign-in to another account: the app can't finish it, and Rivian is not asked.
	l.login(0, l.web(), "b@x.test", "")
	_, codes := l.riv.count()
	for pod := range l.pods {
		code, out = l.mfa(pod, l.app(), "123456")
		want(t, "a challenge of the web", code, out, 403, "error", stepUpRequired)
	}
	if _, n := l.riv.count(); n != codes {
		t.Fatal("the code reached Rivian")
	}
	// An approval belongs to one app session, and ends.
	ss, err := sessions.New(l.pool, stepUpTestPepper)
	if err != nil {
		t.Fatal(err)
	}
	other, _, err := ss.Create(context.Background(), l.uid, time.Hour, sessions.CreateOpts{Kind: sessions.KindApp})
	if err != nil {
		t.Fatal(err)
	}
	if code, out = l.login(0, l.app(), "b@x.test", l.replaceCode("b@x.test")); code != 200 {
		t.Fatalf("on a step-up: %d %v", code, out)
	}
	code, out = l.mfa(0, appCaller(l.uid, other.ID), "123456")
	want(t, "another app session", code, out, 403, "error", stepUpRequired)
	l.exec(`UPDATE app_rivian_approvals SET expires_at = now() - interval '1 second'`)
	code, out = l.mfa(0, l.app(), "123456")
	want(t, "an approval that ended", code, out, 403, "error", stepUpRequired)
	// An admin looking at the account, and an account of the demo, are no app session.
	code, out = l.login(0, func(ctx context.Context) context.Context {
		return auth.WithSession(auth.WithUser(ctx, l.uid), auth.SessionRef{ID: l.phone, Kind: sessions.KindApp}) // not a bearer token
	}, "plain-a@x.test", "")
	want(t, "no bearer token", code, out, 403, "error", appWriteDenied)
}

// The challenge that was checked is the one that is finished, even when the web signs in to another account in between.
func TestAppFinishesTheChallengeThatWasChecked(t *testing.T) {
	l := newRivianRig(t)
	l.login(0, l.app(), "a@x.test", "")
	l.riv.onCode = func() {
		// The web's challenge lands on the same pod's client and in the store while this code is on its way.
		snap := rivian.PendingMFA{Email: "b@x.test", OTPToken: "otp-web", CSRFToken: "c", AppSessionToken: "a"}
		if err := secrets.SavePendingMFA(auth.WithUser(context.Background(), l.uid), l.store, l.uid, snap); err != nil {
			t.Error(err)
		}
	}
	code, out := l.mfa(0, l.app(), "123456")
	want(t, "code", code, out, 200, "email", "a@x.test")
	if mail, _, _ := l.stored(); mail != "a@x.test" {
		t.Fatalf("stored %q", mail)
	}
}

func TestAppRivianTriesAreItsOwn(t *testing.T) {
	l := newRivianRig(t)
	l.login(0, l.web(), "plain-a@x.test", "")
	for i := range 5 {
		if code, out := l.login(0, l.app(), "plain-a@x.test", ""); code != 200 {
			t.Fatalf("try %d: %d %v", i+1, code, out)
		}
	}
	code, out := l.login(0, l.app(), "plain-a@x.test", "")
	want(t, "the sixth", code, out, 429, "class", "rate_limited")
	code, out = l.login(0, l.web(), "plain-a@x.test", "")
	want(t, "the web after that", code, out, 200, "authenticated", true)
}

// The app disconnects Rivian only after a sign-in made for exactly that; the web's own button asks nothing more and mails nothing.
func TestAppDisconnectsRivianOnAStepUp(t *testing.T) {
	l := newRivianRig(t)
	l.login(0, l.web(), "plain-a@x.test", "")
	connected := func(want string) {
		t.Helper()
		if mail, _, _ := l.stored(); mail != want {
			t.Fatalf("stored account %q, want %q", mail, want)
		}
	}
	code, out := l.post(0, l.app(), "logout", nil, "")
	want(t, "the token alone", code, out, 403, "error", stepUpRequired)
	code, out = l.post(0, l.app(), "logout", nil, l.codeFor(appauth.PurposeSignOutOthers))
	want(t, "another action's code", code, out, 403, "error", stepUpInvalid)
	connected("plain-a@x.test")
	l.mails(0)

	proof := l.codeFor(appauth.PurposeRivianRemove)
	code, out = l.post(1, l.app(), "logout", nil, proof)
	want(t, "disconnect", code, out, 200, "authenticated", false)
	connected("")
	l.mails(1, "disconnected")
	if n := countRows(context.Background(), t, l.pool, `SELECT (SELECT count(*) FROM rivian_account_marks) + (SELECT count(*) FROM app_rivian_approvals) WHERE $1::uuid IS NOT NULL`, l.uid); n != 0 {
		t.Errorf("%d rows about the Rivian account left", n)
	}
	code, out = l.post(0, l.app(), "logout", nil, proof)
	want(t, "the used code", code, out, 403, "error", stepUpInvalid)

	// One that stopped working is disconnected like any other: nobody is asked to sign in again to what they disconnected.
	if code, out = l.login(0, l.app(), "plain-a@x.test", l.replaceCode("plain-a@x.test")); code != 200 {
		t.Fatalf("connect again: %d %v", code, out)
	}
	if _, err := l.pool.ExecContext(context.Background(), `UPDATE users SET needs_reauth = TRUE, needs_reauth_reason = 'session expired', needs_reauth_at = now() WHERE id = $1`, l.uid); err != nil {
		t.Fatal(err)
	}
	code, out = l.post(0, l.app(), "logout", nil, l.codeFor(appauth.PurposeRivianRemove))
	want(t, "disconnect a dead sign-in", code, out, 200, "authenticated", false)
	if needs, _, err := db.GetNeedsReauth(context.Background(), l.pool, l.uid); err != nil || needs {
		t.Fatalf("still asked to sign in again: %v %v", needs, err)
	}

	// The app connects it again, and the web disconnects as before.
	if code, out = l.login(0, l.app(), "plain-a@x.test", l.replaceCode("plain-a@x.test")); code != 200 {
		t.Fatalf("connect again: %d %v", code, out)
	}
	connected("plain-a@x.test")
	sent := len(l.box.sent)
	if code, out = l.post(0, l.web(), "logout", nil, ""); code != 200 {
		t.Fatalf("the web: %d %v", code, out)
	}
	connected("")
	if len(l.box.sent) != sent {
		t.Error("the web's own disconnect mailed the account")
	}
}

// The pod that takes the sign-in records on the new session at once: a monitor that ran on the replaced one is stopped, not kept.
func TestASignInMovesTheMonitor(t *testing.T) {
	l := newRivianRig(t)
	l.login(0, l.web(), "plain-a@x.test", "")
	first := l.mons[0].For(l.uid)
	if first == nil {
		t.Fatal("no monitor after the first connect")
	}
	if code, out := l.login(0, l.web(), "plain-b@x.test", ""); code != 200 {
		t.Fatalf("password: %d %v", code, out)
	}
	second := l.mons[0].For(l.uid)
	if second == nil || second == first {
		t.Fatalf("the monitor of the replaced session still runs (none: %v)", second == nil)
	}
	l.login(0, l.web(), "c@x.test", "")
	if l.mons[0].For(l.uid) != second {
		t.Fatal("a sign-in that waits for its code stopped the recording")
	}
	if code, _ := l.mfa(0, l.web(), "000000"); code < 400 || l.mons[0].For(l.uid) != second {
		t.Fatal("a wrong code stopped the recording")
	}
	if code, out := l.mfa(0, l.web(), "123456"); code != 200 {
		t.Fatalf("code: %d %v", code, out)
	}
	if third := l.mons[0].For(l.uid); third == nil || third == second {
		t.Fatalf("after the code the old monitor still runs (none: %v)", third == nil)
	}
	if _, tok, _ := l.stored(); l.regs[0].For(l.uid).Snapshot().UserSessionToken != tok {
		t.Fatal("the pod's client is not on the stored session")
	}
}
