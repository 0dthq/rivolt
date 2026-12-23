package api

import (
	"encoding/json"
	"errors"
	"html/template"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/appauth"
	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/logging"
	"github.com/apohor/rivolt/internal/oidc"
	"github.com/apohor/rivolt/internal/sessions"
)

// The iPhone app's step-up (internal/appauth/stepup.go has the whole flow): the app asks here for a link, a browser sheet signs the person in once
// more, and the page here hands the app a one-time code for the one action it asked for. stepup_gate.go is where the code is spent.
//
// None of the browser's part reads the signed-in web user: a web cookie, a bypass user or a remembered login counts for nothing. What counts is
// the secret this browser got when it opened the link first, and who came back from the provider on that request's own trip.

const (
	stepUpPath       = appAuthPath + "/stepup"
	stepUpStartPath  = stepUpPath + "/start"
	stepUpFinishPath = oidc.StepUpFinishPath
	// stepUpCookie holds the browser secret. Not the sign-in's cookie: the two flows never mix.
	stepUpCookie = "rivolt_stepup"
)

// stepUpAction is how the confirm page names each purpose: "Confirm on this page to …".
var stepUpAction = map[appauth.Purpose]string{
	appauth.PurposeExport:        "export your Rivolt data",
	appauth.PurposeDeleteHistory: "delete part of your drives and charges",
	appauth.PurposeDeleteAccount: "delete your Rivolt account and all its data",
	appauth.PurposePasskeyRemove: "remove a passkey from your account",
	appauth.PurposeSignOutOthers: "sign out your other devices",
	appauth.PurposeRivianReplace: "connect a different Rivian account",
	appauth.PurposeRivianRemove:  "disconnect your Rivian account",
	appauth.PurposeReceiptsOff:   "delete your stored Rivian charging receipts",
}

func (a *AppAuth) mountStepUp(r chi.Router, d Deps, ls *limiterSet) {
	session := ls.ip("app-stepup-session", 5, 10*time.Minute, time.Hour)
	session.key = func(r *http.Request) string { ref, _ := auth.SessionFromContext(r.Context()); return ref.ID.String() }
	user := ls.ip("app-stepup-user", 30, 10*time.Minute, time.Hour)
	user.key = func(r *http.Request) string { uid, _ := auth.UserFromContext(r.Context()); return uid.String() }
	page := ls.ip("app-stepup-page", 20, time.Minute, time.Hour)
	r.With(appSessionOnly, session.Middleware, user.Middleware).Post("/stepup", a.handleStepUpBegin(d))
	r.With(page.Middleware).Get("/stepup/start", a.handleStepUpStart(d))
	r.With(page.Middleware).Get("/stepup/provider/{provider}", a.handleStepUpProvider(d))
	r.With(page.Middleware).Get("/stepup/finish", a.handleStepUpFinishPage)
	r.With(page.Middleware).Post("/stepup/finish", a.handleStepUpFinish)
}

// appSession returns the request's user and app session: a real bearer token of the iPhone app, never a web cookie, a bypass or header user, the
// demo or someone being viewed as.
func appSession(r *http.Request) (uid, session uuid.UUID, ok bool) {
	ref, hasRef := auth.SessionFromContext(r.Context())
	uid, hasUser := auth.UserFromContext(r.Context())
	if !hasRef || ref.Kind != sessions.KindApp || !auth.ViaBearer(r.Context()) || !hasUser || uid == uuid.Nil || auth.IsImpersonating(r.Context()) || isDemoUser(uid) {
		return uuid.Nil, uuid.Nil, false
	}
	return uid, ref.ID, true
}

func appSessionOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, _, ok := appSession(r); !ok {
			writeJSON(w, http.StatusForbidden, errorBody{Error: "only the iPhone app can ask for this"})
			return
		}
		next.ServeHTTP(w, r)
	})
}

func logStepUp(r *http.Request, uid uuid.UUID, purpose appauth.Purpose, outcome string) {
	slog.InfoContext(r.Context(), "app step-up", "user_id", uid.String(), "purpose", string(purpose), "outcome", outcome)
}

type stepUpRequest struct {
	Purpose       string `json:"purpose"`
	CodeChallenge string `json:"code_challenge"`
	// Email is the Rivian account a rivian_replace step-up is for, and is sent with no other purpose. Only its keyed hash is kept.
	Email string `json:"email,omitempty"`
}

type stepUpResponse struct {
	StartURL string `json:"start_url"` // on this server
}

// handleStepUpBegin serves POST /api/auth/app/stepup.
func (a *AppAuth) handleStepUpBegin(d Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		uid, session, ok := appSession(r)
		if !ok {
			writeJSON(w, http.StatusForbidden, errorBody{Error: "only the iPhone app can ask for this"})
			return
		}
		if a.StepUps == nil || !d.OIDC.StepUpAvailable() {
			writeJSON(w, http.StatusConflict, errorBody{Error: "step_up_unavailable"})
			return
		}
		var req stepUpRequest
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&req); err != nil || !appauth.ValidChallenge(req.CodeChallenge) {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid_request"})
			return
		}
		purpose := appauth.Purpose(req.Purpose)
		if !stepUpSupported(purpose) {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "purpose_not_supported"})
			return
		}
		var subject []byte
		if email := strings.TrimSpace(req.Email); (purpose == appauth.PurposeRivianReplace) != (email != "") {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid_request"})
			return
		} else if email != "" {
			subject = a.StepUps.EmailHash(email)
		}
		start, err := a.StepUps.Begin(r.Context(), uid, session, purpose, req.CodeChallenge, subject)
		if err != nil {
			slog.ErrorContext(r.Context(), "app step-up: begin", "err", logging.ScrubErr(err))
			writeJSON(w, http.StatusInternalServerError, errorBody{Error: "server_error"})
			return
		}
		logStepUp(r, uid, purpose, "started")
		writeJSON(w, http.StatusOK, stepUpResponse{StartURL: stepUpStartPath + "?start=" + url.QueryEscape(start)})
	}
}

func stepUpBrowser(r *http.Request) string {
	c, err := r.Cookie(stepUpCookie)
	if err != nil {
		return ""
	}
	return c.Value
}

func (a *AppAuth) setStepUpCookie(w http.ResponseWriter, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name: stepUpCookie, Value: value, Path: stepUpPath, MaxAge: maxAge, HttpOnly: true, Secure: a.SecureCookie,
		// Lax: it must come back on the top-level GET from the provider's redirect.
		SameSite: http.SameSiteLaxMode,
	})
}

// stepUpHeaders: consentHeaders, and the start value in the address is told to nobody.
func stepUpHeaders(w http.ResponseWriter) {
	consentHeaders(w)
	w.Header().Set("Referrer-Policy", "no-referrer")
}

// handleStepUpStart is the page the app opens. The first open spends the start value and gives this browser the secret; after that only this
// browser can go on (a reload, or "Try again" with no start value).
func (a *AppAuth) handleStepUpStart(d Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		start := r.URL.Query().Get("start")
		if a.StepUps == nil {
			a.stepUpError(w, r, errors.New("step-up is not set up"))
			return
		}
		v, err := a.StepUps.View(r.Context(), stepUpBrowser(r), start)
		if errors.Is(err, appauth.ErrInvalid) && start != "" {
			var browser string
			if browser, err = a.StepUps.Open(r.Context(), start); err == nil {
				a.setStepUpCookie(w, browser, int(appauth.StartTTL/time.Second))
				v, err = a.StepUps.View(r.Context(), browser, start)
			}
		}
		if err == nil && v.Confirmed {
			err = appauth.ErrInvalid
		}
		if err != nil {
			a.stepUpError(w, r, err)
			return
		}
		type choice struct{ Name, Href string }
		var choices []choice
		for _, p := range d.OIDC.Providers() {
			choices = append(choices, choice{Name: p.DisplayName, Href: stepUpPath + "/provider/" + url.PathEscape(p.Name)})
		}
		stepUpHeaders(w)
		switch len(choices) {
		case 0:
			stepUpPage(w, http.StatusServiceUnavailable, stepUpView{Title: "Sign-in isn't available right now", Text: "Try again in a minute."})
		case 1:
			http.Redirect(w, r, choices[0].Href, http.StatusFound)
		default:
			_ = stepUpChoose.Execute(w, map[string]any{"Action": stepUpAction[v.Purpose], "Choices": choices})
		}
	}
}

// handleStepUpProvider begins a trip to the picked provider, for the browser that opened the link.
func (a *AppAuth) handleStepUpProvider(d Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if a.StepUps == nil {
			a.stepUpError(w, r, errors.New("step-up is not set up"))
			return
		}
		browser, name := stepUpBrowser(r), chi.URLParam(r, "provider")
		if _, err := a.StepUps.View(r.Context(), browser, ""); err != nil {
			a.stepUpError(w, r, err)
			return
		}
		target, err := d.OIDC.BeginStepUp(w, name, func(state string) error { return a.StepUps.StartTrip(r.Context(), browser, name, state) })
		if err != nil {
			a.stepUpError(w, r, err)
			return
		}
		stepUpHeaders(w)
		http.Redirect(w, r, target, http.StatusFound)
	}
}

// stepUpProblems are the callback's error codes, as the page tells them. Any other code reads as the first.
var stepUpProblems = map[string]stepUpView{
	"": {Title: "The sign-in didn't finish", Text: "Nothing was changed."},
	"wrong_account": {Title: "That isn't the account signed in to the app",
		Text: "Sign in the way you did when you signed in to the app. Nothing was changed."},
	"not_fresh": {Title: "Please sign in again", Text: "The provider answered from an earlier sign-in, and this needs a new one. Nothing was changed."},
}

// handleStepUpFinishPage runs when the browser comes back from the provider. It never makes a code: it names the action and asks.
func (a *AppAuth) handleStepUpFinishPage(w http.ResponseWriter, r *http.Request) {
	if a.StepUps == nil {
		a.stepUpError(w, r, errors.New("step-up is not set up"))
		return
	}
	browser := stepUpBrowser(r)
	v, err := a.StepUps.View(r.Context(), browser, "")
	if err == nil && v.Confirmed {
		err = appauth.ErrInvalid
	}
	if err != nil {
		a.stepUpError(w, r, err)
		return
	}
	stepUpHeaders(w)
	code := r.URL.Query().Get("error")
	if code != "" || !v.RightAccount {
		if code == "" && v.SignedIn {
			code = "wrong_account"
		}
		page, known := stepUpProblems[code]
		if !known {
			page = stepUpProblems[""]
		}
		page.Retry = stepUpStartPath
		stepUpPage(w, http.StatusForbidden, page)
		return
	}
	_ = stepUpConfirm.Execute(w, map[string]any{
		"Username": emailOff(v.Username), "Device": deviceLabel(v.Device), "Action": stepUpAction[v.Purpose], "Post": stepUpFinishPath,
		"Token": a.StepUps.ConsentToken(browser),
	})
}

// handleStepUpFinish is the confirm form's POST: Continue makes the one code and sends it to the app's fixed callback; Cancel tells the app no.
func (a *AppAuth) handleStepUpFinish(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 4<<10)
	_ = r.ParseForm()
	browser := stepUpBrowser(r)
	if a.StepUps == nil || !a.StepUps.CheckConsent(browser, r.PostFormValue("consent")) {
		a.stepUpError(w, r, appauth.ErrInvalid)
		return
	}
	v, err := a.StepUps.View(r.Context(), browser, "")
	if err != nil {
		a.stepUpError(w, r, err)
		return
	}
	if r.PostFormValue("decision") != "allow" {
		if err := a.StepUps.Cancel(r.Context(), browser); err != nil {
			a.stepUpError(w, r, err) // the request is still open: say so rather than report a cancel that did not happen
			return
		}
		a.setStepUpCookie(w, "", -1)
		logStepUp(r, v.User, v.Purpose, "cancelled")
		a.toCallback(w, r, "error", "access_denied")
		return
	}
	a.setStepUpCookie(w, "", -1)
	code, err := a.StepUps.Confirm(r.Context(), browser)
	if err != nil {
		if !errors.Is(err, appauth.ErrInvalid) {
			slog.ErrorContext(r.Context(), "app step-up: confirm", "err", logging.ScrubErr(err))
		}
		a.toCallback(w, r, "error", "invalid_request")
		return
	}
	logStepUp(r, v.User, v.Purpose, "confirmed")
	a.toCallback(w, r, "code", code)
}

// stepUpError answers a browser whose link, secret or request is no good, or a server fault.
func (a *AppAuth) stepUpError(w http.ResponseWriter, r *http.Request, err error) {
	stepUpHeaders(w)
	if errors.Is(err, appauth.ErrInvalid) || errors.Is(err, oidc.ErrStepUpGone) {
		stepUpPage(w, http.StatusForbidden, stepUpView{Title: "This link was already used, or it expired", Text: "Start again in the app."})
		return
	}
	slog.ErrorContext(r.Context(), "app step-up", "err", logging.ScrubErr(err))
	stepUpPage(w, http.StatusInternalServerError, stepUpView{Title: "Something went wrong on our end", Text: "Start again in the app."})
}

type stepUpView struct{ Title, Text, Retry string }

func stepUpPage(w http.ResponseWriter, status int, v stepUpView) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	_ = stepUpNotice.Execute(w, v)
}

const stepUpHead = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Confirm for the Rivolt app</title>
<meta name="color-scheme" content="light dark">
<style>:root{color-scheme:light dark}
body{font:17px -apple-system,system-ui,sans-serif;max-width:28rem;margin:3rem auto;padding:0 1rem;background:#fff;color:#111}
button,a.b{display:block;box-sizing:border-box;width:100%;font:inherit;text-align:center;text-decoration:none;padding:.9rem;margin:.6rem 0;border-radius:.6rem;border:1px solid #ccc;background:none;color:#111}
button[value=allow]{background:#0a7d32;color:#fff;border-color:#0a7d32}.note{color:#666;font-size:15px}
@media (prefers-color-scheme:dark){body{background:#111;color:#f2f2f2}button,a.b{color:#f2f2f2;border-color:#666}button[value=allow]{background:#2fb466;color:#06210f;border-color:#2fb466}.note{color:#b0b0b0}}</style>
</head><body>
`

// html/template escapes everything here; emailOff has already escaped the username.
var (
	stepUpNotice = template.Must(template.New("stepup-notice").Parse(stepUpHead + `<h1>{{.Title}}</h1>
<p>{{.Text}}</p>
{{if .Retry}}<a class="b" href="{{.Retry}}">Try again</a>{{end}}
</body></html>`))
	stepUpChoose = template.Must(template.New("stepup-choose").Parse(stepUpHead + `<h1>Sign in again to confirm</h1>
<p>The Rivolt app asked to {{.Action}}. Sign in the way you did when you signed in to the app.</p>
{{range .Choices}}<a class="b" href="{{.Href}}">Continue with {{.Name}}</a>
{{end}}<p class="note">Only continue if you just asked for this in the app. If a link or message sent you here, close this page.</p>
</body></html>`))
	stepUpConfirm = template.Must(template.New("stepup-confirm").Parse(stepUpHead + `<h1>Let the app {{.Action}}?</h1>
<p>You are signed in as <strong>{{.Username}}</strong>. The Rivolt app on <strong>{{.Device}}</strong> asked to {{.Action}}.</p>
<p class="note">Only continue if you just asked for this in the app. If a link or message sent you here, cancel.</p>
<form method="post" action="{{.Post}}">
<input type="hidden" name="consent" value="{{.Token}}">
<button type="submit" name="decision" value="allow">Continue</button>
<button type="submit" name="decision" value="deny">Cancel</button>
</form>
</body></html>`))
)
