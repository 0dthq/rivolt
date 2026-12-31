package api

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/email"
	"github.com/apohor/rivolt/internal/emailshell"
	"github.com/apohor/rivolt/internal/kratos"
	"github.com/apohor/rivolt/internal/logging"
	"github.com/apohor/rivolt/internal/passwordreset"
)

// "Forgot password?": a single-use link by email (30 minutes), then a new password.
//
//   - POST /api/auth/password-reset/request {"email","from"}: always 200 {"ok":true}, before anything is looked up. Then, in the background: an account
//     with a password gets the link, one with only Google, GitHub or Apple a mail that says so, no account nothing.
//   - POST /api/auth/password-reset/check   {"token"}: whose link it is, or 410. Uses nothing up: mail programs open links.
//   - POST /api/auth/password-reset         {"token","new"}: sets the password through Kratos and signs every browser and app out. It signs nobody
//     in. Passkeys stay; the notice says where to look at them.
//
// The token is in the link's fragment, which a browser sends to no server, so it is in no access log and no Referer.
// Kratos' own recovery stays off: it would need every identity rewritten, and knows neither Rivolt's sessions nor the provider accounts.

type resetLinkStore interface {
	Create(ctx context.Context, uid uuid.UUID) (string, error)
	Lookup(ctx context.Context, token string) (uuid.UUID, error)
	Claim(ctx context.Context, token string) (uuid.UUID, error)
	Release(ctx context.Context, token string) error
}

type passwordResetAPI struct {
	Kratos   *kratos.Client
	Links    resetLinkStore
	Sessions interface {
		RevokeAll(ctx context.Context, userID uuid.UUID) (int64, error)
	}
	Remembered RememberedRevoker
	Mail       interface {
		Send(context.Context, email.Message) error
	}
	// Account is the enabled account an address signs in to; Address is the other way round.
	Account func(ctx context.Context, addr string) (uuid.UUID, bool, error)
	Address func(ctx context.Context, uid uuid.UUID) (string, error)
	// Sent counts the mails per address, across the pods; Logins is the sign-in form's count of wrong passwords, cleared by a reset.
	Sent, Logins *failLimiter
	Observe      ForgetObserver
	Logger       *slog.Logger
	BaseURL      string
	// wg, when set, counts the background work (tests wait on it).
	wg *sync.WaitGroup
}

// passwordResetAPI builds the routes from the Deps, or nil when they cannot work.
func (d Deps) passwordResetAPI(logins *failLimiter) *passwordResetAPI {
	if d.Kratos == nil || !d.Kratos.Enabled() || d.SystemDB == nil || d.SessionRevoker == nil || d.Email == nil || d.AdminOnly {
		return nil
	}
	logger := d.Logger
	if logger == nil {
		logger = slog.Default()
	}
	return &passwordResetAPI{
		Kratos: d.Kratos, Links: passwordreset.New(d.SystemDB), Sessions: d.SessionRevoker, Remembered: d.RememberedRevoker, Mail: d.Email,
		// System pool: the person is not signed in.
		Account: func(ctx context.Context, addr string) (uuid.UUID, bool, error) {
			return db.EnabledUserByUsername(ctx, d.SystemDB, addr)
		},
		Address: func(ctx context.Context, uid uuid.UUID) (string, error) {
			return db.RawUsernameByID(ctx, d.SystemDB, uid)
		},
		Sent:   newFailLimiter(autoMaxPerEmail, autoWindow).withRedis(d.Redis, d.RedisPrefix, "password-reset-mail", d.FailLimiterKey, d.failLimiterFallback()),
		Logins: logins, Observe: NewForgetObserver(d.Metrics), Logger: logger, BaseURL: d.BaseURL,
	}
}

// mountPasswordReset puts the routes under /api/auth. Asking is limited like asking for a sign-up link: per visitor, then for the whole site,
// so a flood of invented addresses cannot use up the mail. The two that take a token share one limit per visitor.
func mountPasswordReset(r chi.Router, ls *limiterSet, a *passwordResetAPI) {
	one := ls.ip("password-reset-request", 5, time.Hour, time.Hour)
	all := ls.ip("password-reset-request-global", 200, time.Hour, time.Hour)
	all.key = func(*http.Request) string { return "global-password-reset-request" }
	use := ls.ip("password-reset", 20, time.Minute, time.Hour)
	r.Route("/password-reset", func(r chi.Router) {
		r.With(one.Middleware, all.Middleware).Post("/request", a.forgot)
		r.With(use.Middleware).Post("/check", a.check)
		r.With(use.Middleware).Post("/", a.reset)
	})
}

func (a *passwordResetAPI) forgot(w http.ResponseWriter, r *http.Request) {
	var in struct{ Email, From string }
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&in); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid body"})
		return
	}
	addr := strings.ToLower(strings.TrimSpace(in.Email))
	if !isValidEmail(addr) {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid email"})
		return
	}
	if a.wg != nil {
		a.wg.Add(1)
	}
	go func() {
		if a.wg != nil {
			defer a.wg.Done()
		}
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 30*time.Second)
		defer cancel()
		if err := a.mailWayIn(ctx, addr, in.From); err != nil {
			a.Logger.Warn("password reset: no mail went out", "email_hash", logging.IDHash(addr), "err", redactIdentifier(logging.ScrubErr(err), addr))
		}
	}()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// mailWayIn runs after the answer. Every way out without a mail looks the same to whoever asked.
func (a *passwordResetAPI) mailWayIn(ctx context.Context, addr, from string) error {
	uid, ok, err := a.Account(ctx, addr)
	if err != nil || !ok {
		return err
	}
	key := emailLimitKey(addr)
	if a.Sent.blocked(key) > 0 {
		return nil // before Create: the link already mailed keeps working
	}
	id, err := a.Kratos.IdentityIDByEmail(ctx, addr)
	if err != nil {
		return err
	}
	a.Sent.fail(key) // counts a mail, not a failure
	if id == "" {
		return a.Mail.Send(ctx, noPasswordMail(a.BaseURL, addr, from))
	}
	token, err := a.Links.Create(ctx, uid)
	if err != nil {
		return err
	}
	return a.Mail.Send(ctx, resetMail(a.BaseURL, addr, from, token))
}

// resetPage is the page that asks for the mail; with #token it sets the password.
func resetPage(baseURL, from string) string {
	if from == "app" { // the one word the pages know (signupLink)
		return baseURL + "/reset-password?from=app"
	}
	return baseURL + "/reset-password"
}

func resetMail(baseURL, to, from, token string) email.Message {
	link := resetPage(baseURL, from) + "#" + token
	const subject = "Reset your Rivolt password"
	text := "Hi,\n\n" +
		"Someone, probably you, asked to reset the password of your Rivolt account.\n\n" +
		"Set a new password here:\n\n    " + link + "\n\n" +
		"The link works once, for 30 minutes. After that, every device is signed out and you sign in with the new password.\n\n" +
		"If you didn't ask for this, you can ignore this email. Your password stays as it is.\n\n" +
		"— Rivolt (support@rivolt.dev)\n"
	return email.Message{To: to, Subject: subject, Text: text, HTML: emailshell.FromTextCTA(subject, text, "Set a new password", link)}
}

func noPasswordMail(baseURL, to, from string) email.Message {
	start := "Sign in at " + baseURL + "/login"
	if from == "app" {
		start = "Open the Rivolt app and sign in"
	}
	const subject = "How to sign in to Rivolt"
	text := "Hi,\n\n" +
		"Someone, probably you, asked to reset the password of your Rivolt account. Your account has no password.\n\n" +
		start + " the way you did before: with Google, GitHub or Apple.\n\n" +
		"If you didn't ask for this, you can ignore this email. Nothing about your account has changed.\n\n" +
		"— Rivolt (support@rivolt.dev)\n"
	return email.Message{To: to, Subject: subject, Text: text, HTML: emailshell.FromText(subject, text)}
}

type resetBody struct{ Token, New string }

func readReset(w http.ResponseWriter, r *http.Request) (resetBody, bool) {
	w.Header().Set("Cache-Control", "no-store")
	var in resetBody
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&in); err != nil || in.Token == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid body"})
		return in, false
	}
	return in, true
}

// linkFailed answers a link that cannot be used. Used, replaced, expired and unknown are one answer.
func (a *passwordResetAPI) linkFailed(w http.ResponseWriter, step string, err error) {
	if errors.Is(err, passwordreset.ErrInvalid) {
		writeJSON(w, http.StatusGone, map[string]any{"error": "link_invalid"})
		return
	}
	a.Logger.Error("password reset: read the link", "step", step, "err", logging.ScrubErr(err))
	writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "unavailable"})
}

func (a *passwordResetAPI) check(w http.ResponseWriter, r *http.Request) {
	in, ok := readReset(w, r)
	if !ok {
		return
	}
	uid, err := a.Links.Lookup(r.Context(), in.Token)
	var addr string
	if err == nil {
		addr, err = a.Address(r.Context(), uid)
	}
	if err != nil {
		a.linkFailed(w, "check", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"email": addr})
}

func (a *passwordResetAPI) reset(w http.ResponseWriter, r *http.Request) {
	in, ok := readReset(w, r)
	if !ok {
		return
	}
	if msg := validatePassword(in.New); msg != "" {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"error": msg})
		return
	}
	// From here on it finishes also when the page is closed: a new password with the old sessions still alive is the state to avoid.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 30*time.Second)
	defer cancel()
	uid, err := a.Links.Claim(ctx, in.Token)
	if err != nil {
		a.linkFailed(w, "claim", err)
		return
	}
	addr := ""
	// failed gives the link back, so the same button works again. Setting the same password twice and signing out twice are harmless.
	failed := func(step string, code int, body map[string]any, err error) {
		if rerr := a.Links.Release(ctx, in.Token); rerr != nil {
			a.Logger.Error("password reset: could not give the link back", "err", logging.ScrubErr(rerr))
		}
		if err != nil {
			a.Logger.Error("password reset: a step failed", "step", step, "user_id", uid.String(), "err", redactIdentifier(err.Error(), addr))
		}
		writeJSON(w, code, body)
	}
	unavailable := map[string]any{"error": "unavailable"}
	if addr, err = a.Address(ctx, uid); err != nil || addr == "" {
		failed("address", http.StatusBadGateway, unavailable, errors.Join(err, errors.New("no address")))
		return
	}
	// Disabled or gone since the mail: no reset.
	if _, enabled, err := a.Account(ctx, addr); err != nil || !enabled {
		if err != nil {
			failed("account", http.StatusBadGateway, unavailable, err)
			return
		}
		writeJSON(w, http.StatusGone, map[string]any{"error": "link_invalid"})
		return
	}
	id, err := a.Kratos.IdentityIDByEmail(ctx, addr)
	if err != nil || id == "" {
		failed("identity", http.StatusBadGateway, unavailable, errors.Join(err, errors.New("no identity")))
		return
	}
	if err := a.Kratos.SetPassword(ctx, id, in.New); err != nil {
		var rej *kratos.RejectedError
		if errors.As(err, &rej) {
			failed("set_password", http.StatusUnprocessableEntity, map[string]any{"error": "password_rejected", "reason_code": rej.Code}, nil)
			return
		}
		failed("set_password", http.StatusBadGateway, unavailable, err)
		return
	}
	// The password is changed. The owner is told whether or not the rest works.
	defer a.notify(ctx, addr, uid)
	var errs []error
	if a.Remembered != nil {
		err := a.Remembered.RevokeRemembered(ctx, uid)
		a.Observe.observe("password_reset", err)
		errs = append(errs, err)
	}
	_, err = a.Sessions.RevokeAll(ctx, uid)
	if err := errors.Join(append(errs, err)...); err != nil {
		failed("sign_out", http.StatusBadGateway, map[string]any{"error": "sign_out_incomplete", "password_changed": true}, err)
		return
	}
	if a.Logins != nil {
		a.Logins.reset(emailLimitKey(addr))
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *passwordResetAPI) notify(ctx context.Context, to string, uid uuid.UUID) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
	defer cancel()
	if err := a.Mail.Send(ctx, email.Message{
		To: to, Subject: "Your Rivolt password was changed", IdempotencyKey: "password-reset-" + uuid.NewString(),
		Text: "The password of your Rivolt account was just reset with a link we emailed you, and every device was signed out.\n\n" +
			"If you added passkeys, they still work. You can look at them and remove any you don't recognise in Settings → Security.\n\n" +
			"If this wasn't you, write to support@rivolt.dev right away.\n",
	}); err != nil {
		a.Logger.Warn("password reset: notice not sent", "class", email.ErrClass(err), "user_id", uid.String())
	}
}
