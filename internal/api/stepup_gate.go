package api

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"strings"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/appauth"
	"github.com/apohor/rivolt/internal/logging"
)

// The actions the app's token alone is refused for. The app may do one of them with a one-time code from a sign-in made for it (stepup.go), which
// is spent here, inside appWriteAllowlistMW: the one place that sees every route.

// stepUpRoute is one action behind a step-up.
type stepUpRoute struct {
	purpose appauth.Purpose
	method  string
	match   func(path string) bool
	// terms: the route is behind the Terms gate, whose answer must come before a code is spent.
	terms bool
	// check, when set, is the route's own refusals (a typo in the confirmation), run with or without a code so that they are told before the
	// person is sent to sign in. It writes the answer and returns false to refuse. The handler repeats its checks.
	check func(d Deps, w http.ResponseWriter, r *http.Request, body []byte) bool
}

// stepUpHeader carries "<code>.<verifier>". A header, so that strict bodies stay strict. Never logged.
const stepUpHeader = "X-Rivolt-Step-Up"

// stepUpBodyMax bounds the body of a step-up action: they are all small.
const stepUpBodyMax = 1 << 10

// The refusals the app reads.
const (
	stepUpRequired = "step_up_required" // no code sent
	stepUpInvalid  = "step_up_invalid"  // the code is unknown, used, expired or for something else
)

func stepUpRouteFor(method, path string) *stepUpRoute {
	for i := range stepUpRoutes {
		if rt := &stepUpRoutes[i]; rt.method == method && rt.match(path) {
			return rt
		}
	}
	return nil
}

// stepUpInHandlers are the purposes whose code a handler spends itself, because whether one is needed depends on more than the route
// (rivian_link.go, receipts_optin.go).
var stepUpInHandlers = []appauth.Purpose{appauth.PurposeRivianReplace, appauth.PurposeReceiptsOff}

func stepUpSupported(p appauth.Purpose) bool {
	if slices.Contains(stepUpInHandlers, p) {
		return true
	}
	for _, rt := range stepUpRoutes {
		if rt.purpose == p {
			return true
		}
	}
	return false
}

// stepUpPurposes are the purposes this server supports, for GET /api/app/config.
func stepUpPurposes() []string {
	var out []string
	for _, rt := range stepUpRoutes {
		out = append(out, string(rt.purpose))
	}
	for _, p := range stepUpInHandlers {
		out = append(out, string(p))
	}
	return out
}

// stepUpOnly names the actions that must never be open to the app's token alone. If one is ever put on the allowlist without an entry in
// stepUpRoutes it is refused all the same (and TestStepUpOnlyRoutesAreNeverOpen fails), so a forgotten entry gives a 403 and not a delete.
func stepUpOnly(method, path string) bool {
	switch method + " " + path {
	case "POST /api/app/export", "POST /api/data/delete-range", "DELETE /api/data/account", "POST " + signOutOthersPath, "POST " + rivianLogoutPath:
		return true
	}
	return method == http.MethodDelete && strings.HasPrefix(path, passkeysPrefix)
}

type stepUpKey struct{}

// steppedUp reports whether a code for purpose was spent on this request.
func steppedUp(ctx context.Context, purpose appauth.Purpose) bool {
	p, _ := ctx.Value(stepUpKey{}).(appauth.Purpose)
	return p != "" && p == purpose
}

// stepUpGate spends codes for one router.
type stepUpGate struct {
	d     Deps
	terms func(http.Handler) http.Handler
}

func (d Deps) stepUpGate() *stepUpGate {
	return &stepUpGate{d: d, terms: requireTermsMW(termsLookupFor(d))}
}

// serve answers a request from the app for rt: next runs only once a code for exactly this purpose, session and user has been spent.
func (g *stepUpGate) serve(w http.ResponseWriter, r *http.Request, rt *stepUpRoute, next http.Handler) {
	spend := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { g.spend(w, r, rt, next) })
	if rt.terms {
		g.terms(spend).ServeHTTP(w, r)
		return
	}
	spend(w, r)
}

func (g *stepUpGate) spend(w http.ResponseWriter, r *http.Request, rt *stepUpRoute, next http.Handler) {
	uid, session, ok := appSession(r)
	if !ok || g.d.AppAuth == nil || g.d.AppAuth.StepUps == nil {
		writeJSON(w, http.StatusForbidden, errorBody{Error: appWriteDenied})
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, stepUpBodyMax+1))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid_request"})
		return
	}
	if len(body) > stepUpBodyMax {
		writeJSON(w, http.StatusRequestEntityTooLarge, errorBody{Error: "request too large"})
		return
	}
	r.Body = io.NopCloser(bytes.NewReader(body))
	if rt.check != nil && !rt.check(g.d, w, r, body) {
		return
	}
	ctx, status := g.d.AppAuth.spendStepUp(r, uid, session, rt.purpose)
	if status != "" {
		code := http.StatusForbidden
		if status == "server_error" {
			code = http.StatusInternalServerError
		}
		writeJSON(w, code, errorBody{Error: status})
		return
	}
	next.ServeHTTP(w, r.WithContext(ctx))
}

// spendStepUp spends the request's code for purpose. refusal is "" and ctx carries the purpose when it was good.
func (a *AppAuth) spendStepUp(r *http.Request, uid, session uuid.UUID, purpose appauth.Purpose) (ctx context.Context, refusal string) {
	if _, refusal = a.spendStepUpFor(r, uid, session, purpose); refusal != "" {
		return nil, refusal
	}
	return context.WithValue(r.Context(), stepUpKey{}, purpose), ""
}

// spendStepUpFor is spendStepUp that returns what the code was made for (the hash of a Rivian account's email).
func (a *AppAuth) spendStepUpFor(r *http.Request, uid, session uuid.UUID, purpose appauth.Purpose) (subject []byte, refusal string) {
	raw := strings.TrimSpace(r.Header.Get(stepUpHeader))
	if raw == "" {
		return nil, stepUpRequired
	}
	code, verifier, _ := strings.Cut(raw, ".")
	subject, err := a.StepUps.Spend(r.Context(), uid, session, purpose, code, verifier)
	if errors.Is(err, appauth.ErrInvalid) {
		logStepUp(r, uid, purpose, "refused")
		return nil, stepUpInvalid
	}
	if err != nil {
		slog.ErrorContext(r.Context(), "app step-up: spend", "err", logging.ScrubErr(err))
		return nil, "server_error"
	}
	logStepUp(r, uid, purpose, "spent")
	return subject, ""
}
