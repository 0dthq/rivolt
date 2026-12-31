package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"io/fs"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"
	"unicode"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/appauth"
	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/entitlements"
	"github.com/apohor/rivolt/internal/oidc"
	"github.com/apohor/rivolt/internal/sessions"
	"github.com/apohor/rivolt/internal/signupgate"
	"github.com/apohor/rivolt/internal/signupsource"
)

// AppAuth is the server side of the iPhone app's sign-in (internal/appauth,
// iOS design §2). Mounted under /api/auth/app plus /api/app/config when
// set; never on the admin deployment.
type AppAuth struct {
	Store *appauth.Store
	// StepUps keeps the step-ups (stepup.go). nil: every action that needs one is refused.
	StepUps *appauth.StepUps
	// NewSession creates a kind=app session for uid and returns its raw
	// token and expiry. (sessions.Store.Create with Kind "app".)
	NewSession func(ctx context.Context, uid uuid.UUID, r *http.Request, deviceLabel string) (string, time.Time, error)
	// CallbackURL is where finish sends the browser: the app's fixed
	// callback (a Universal Link on rivolt.dev, rivolt://auth for a
	// self-hosted server). Never taken from the request (DA, condition 1).
	CallbackURL string
	// SecureCookie marks the state cookie Secure (as the session cookie).
	SecureCookie bool
	// MinIOSBuild, when > 0, is the oldest app build this server accepts;
	// /api/app/config reports it so the app can ask for an update.
	MinIOSBuild int
}

const (
	// appAuthCookie binds finish to the browser that started the sign-in
	// (DA, condition 2). Scoped to /api/auth/app.
	appAuthCookie = "rivolt_app_auth"
	appAuthPath   = "/api/auth/app"
	appFinishPath = appAuthPath + "/finish"
	// AppSessionTTL is an app session's lifetime (sliding; sessions.AppTTL).
	AppSessionTTL = sessions.AppTTL
)

// appConfigResponse is GET /api/app/config. The app's AppConfig decodes it.
type appConfigResponse struct {
	Server      string        `json:"server"`
	APIVersion  int           `json:"api_version"`
	AppLogin    bool          `json:"app_login"`
	Push        appConfigPush `json:"push"`
	MinIOSBuild int           `json:"min_ios_build,omitempty"`
	// IAP is what the app needs to sell Rivolt Pro through StoreKit on this server: absent unless StoreKit is configured here with at least
	// one product id AND billing is on (no bundle id, no products, or billing off, and the app shows no purchase button).
	IAP *appConfigIAP `json:"iap,omitempty"`
	// StepUp lists the actions this server lets the app do after a fresh sign-in (appauth.Purpose). Absent: none, and the app says so.
	StepUp []string `json:"step_up,omitempty"`
}

// appConfigIAP is the StoreKit side of /api/app/config. Environment is "Production" or "Sandbox" (one per deployment); Products are the
// product ids Rivolt Pro is sold as, which are public in the App Store. The server does not say which is monthly or yearly: the app asks
// StoreKit for the products and reads each one's subscription period, so the two cannot drift. A purchase must carry the account's id
// (GET /api/auth/me user_id) as appAccountToken.
type appConfigIAP struct {
	Environment string   `json:"environment"`
	Products    []string `json:"products"`
}

type appConfigPush struct {
	APNs bool `json:"apns"`
	// Live is whether the server sends charging Live Activity updates; the app
	// shows its switch only when it is true.
	Live bool `json:"live"`
}

// handleAppConfig tells the app whether this is a Rivolt server it can sign
// in to. Unauthenticated; a UX check, not a security boundary.
func handleAppConfig(d Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		resp := appConfigResponse{Server: "rivolt", APIVersion: 1}
		if d.AppAuth != nil {
			resp.AppLogin = d.OIDC != nil && len(d.OIDC.Providers()) > 0
			resp.MinIOSBuild = d.AppAuth.MinIOSBuild
			if d.AppAuth.StepUps != nil && d.OIDC.StepUpAvailable() {
				resp.StepUp = stepUpPurposes()
			}
		}
		// Only a server that is selling: StoreKit products can be configured while RIVOLT_BILLING is off (during setup, after a rollback),
		// and a Subscribe button there would let a user pay Apple for Pro that everyone already has.
		if t := d.AppleIAPTransaction; t != nil && t.Config != nil && len(t.Config.Products) > 0 && d.Entitlements.Billing() && ((d.BillingIOS && (t.Config.MinBuild <= 0 || appBuildAtLeast(r, t.Config.MinBuild))) || appBuildAtLeast(r, t.Config.SandboxMinBuild)) {
			ids := make([]string, 0, len(t.Config.Products))
			for id := range t.Config.Products {
				ids = append(ids, id)
			}
			sort.Strings(ids)
			resp.IAP = &appConfigIAP{Environment: t.Config.Environment, Products: ids}
		}
		resp.Push.APNs = d.PushService.APNsEnabled()
		resp.Push.Live = d.PushService.LiveEnabled()
		w.Header().Set("Cache-Control", "no-cache")
		writeJSON(w, http.StatusOK, resp)
	}
}

// handleAppStart records the app's PKCE challenge, binds this browser with
// the state cookie and sends it into the usual web sign-in, which comes back
// to finish. A browser that's already signed in goes straight to finish.
func (a *AppAuth) handleAppStart(d Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		q := r.URL.Query()
		if q.Get("code_challenge_method") != "S256" || !appauth.ValidChallenge(q.Get("code_challenge")) {
			http.Error(w, "code_challenge (S256) required", http.StatusBadRequest)
			return
		}
		state, err := a.Store.Begin(r.Context(), q.Get("code_challenge"))
		if errors.Is(err, appauth.ErrBusy) {
			w.Header().Set("Retry-After", "60")
			http.Error(w, "too many sign-ins in progress, try again in a minute", http.StatusServiceUnavailable)
			return
		}
		if err != nil {
			http.Error(w, "couldn't start sign-in", http.StatusInternalServerError)
			return
		}
		http.SetCookie(w, &http.Cookie{
			Name:     appAuthCookie,
			Value:    state,
			Path:     appAuthPath,
			MaxAge:   int(appauth.StartTTL / time.Second),
			HttpOnly: true,
			Secure:   a.SecureCookie,
			// Lax: the cookie must come back on the top-level GET from the
			// identity provider's redirect.
			SameSite: http.SameSiteLaxMode,
		})
		if uid, ok := browserUser(r); ok && uid != uuid.Nil {
			http.Redirect(w, r, appFinishPath, http.StatusFound)
			return
		}
		providers := d.OIDC.Providers()
		sort.Slice(providers, func(i, j int) bool { return providers[i].Name < providers[j].Name })
		if len(providers) == 0 {
			http.Error(w, "sign-in isn't configured on this server", http.StatusServiceUnavailable)
			return
		}
		page := appChooseData(d, providers)
		if only := page.only(); only != "" {
			http.Redirect(w, r, only, http.StatusFound)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_ = appChooseProvider.Execute(w, page)
	}
}

// handleAppFinishPage runs after the web sign-in, in the browser that
// started. It never mints a code: it asks the signed-in user to confirm
// signing the iPhone app in, so a start link someone else sent can't hand
// them a code (DA on #769). Continue posts the form below to
// handleAppFinish.
func (a *AppAuth) handleAppFinishPage(d Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		c, cookieErr := r.Cookie(appAuthCookie)
		uid, ok := browserUser(r)
		if !ok || uid == uuid.Nil {
			a.clearState(w)
			a.toCallback(w, r, "error", "access_denied")
			return
		}
		if cookieErr != nil {
			a.toCallback(w, r, "error", "invalid_request")
			return
		}
		name := ""
		if d.sysDB() != nil {
			_ = d.sysDB().QueryRowContext(r.Context(), `SELECT username FROM users WHERE id = $1`, uid).Scan(&name) // system pool: the app sign-in exchange runs before the app has a session
		}
		consentPageHeaders(w)
		_ = appConsentPage.Execute(w, appConsent{
			Username: emailOff(name),
			Action:   appFinishPath,
			Token:    a.Store.ConsentToken(c.Value),
			Font:     appPageFont(d.WebFS),
		})
	}
}

// handleAppFinish is the consent form's POST: with the state cookie, the
// signed-in user and the form's token, Continue mints the one-time code and
// sends the browser to the app's fixed callback; Cancel tells the app no.
// A cross-site POST carries neither SameSite=Lax cookie, so it's refused.
func (a *AppAuth) handleAppFinish() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, 4<<10)
		_ = r.ParseForm()
		c, cookieErr := r.Cookie(appAuthCookie)
		if cookieErr != nil || !a.Store.CheckConsent(c.Value, r.PostFormValue("consent")) {
			consentHeaders(w)
			http.Error(w, "This sign-in link has expired or wasn't started on this device. Start again from the Rivolt app.", http.StatusForbidden)
			return
		}
		a.clearState(w)
		uid, ok := browserUser(r)
		if !ok || uid == uuid.Nil || r.PostFormValue("decision") != "allow" {
			a.toCallback(w, r, "error", "access_denied")
			return
		}
		code, err := a.Store.Finish(r.Context(), c.Value, uid)
		if err != nil {
			a.toCallback(w, r, "error", "invalid_request")
			return
		}
		a.toCallback(w, r, "code", code)
	}
}

// browserUser is the signed-in browser user, for the sign-in pages: never an
// impersonated identity and never an app bearer token (DA on #769: the app's
// own token can't be used to mint another one).
func browserUser(r *http.Request) (uuid.UUID, bool) {
	if auth.IsImpersonating(r.Context()) || auth.ViaBearer(r.Context()) {
		return uuid.Nil, false
	}
	return auth.UserFromContext(r.Context())
}

func (a *AppAuth) clearState(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{
		Name: appAuthCookie, Value: "", Path: appAuthPath, MaxAge: -1,
		HttpOnly: true, Secure: a.SecureCookie, SameSite: http.SameSiteLaxMode,
	})
}

// consentHeaders: never cached, never framed (no clickjacking the Continue
// button), no scripts.
func consentHeaders(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")
}

// consentPageHeaders: consentHeaders, and the page's font file from this server.
func consentPageHeaders(w http.ResponseWriter) {
	consentHeaders(w)
	w.Header().Set("Content-Security-Policy", w.Header().Get("Content-Security-Policy")+"; font-src 'self'")
}

type appConsent struct {
	// Username is trusted HTML (emailOff: escaped, then wrapped in markers),
	// safe only as element text. In an attribute, URL or script it needs its
	// own escaping.
	Username template.HTML
	Action   string
	Token    string
	// Font as in appChoose.
	Font string
}

// emailOff escapes the username and wraps it in Cloudflare's email_off
// markers. Usernames are often email addresses, and Cloudflare's Email
// Address Obfuscation would otherwise replace one with "[email protected]",
// decoded by a script this page's CSP blocks: the user couldn't see which
// account the app is about to use. html/template drops comments written in
// the template itself, so the markers go in as template.HTML around the
// escaped name.
func emailOff(name string) template.HTML {
	return template.HTML("<!--email_off-->" + template.HTMLEscapeString(name) + "<!--/email_off-->")
}

// appPageStyle and appPageBrand are the look of the two pages of the app's
// sign-in sheet that the server writes itself: the card, colours (index.css)
// and logo of the web sign-up page between them. They carry everything
// themselves: no script, nothing from another server.
const (
	appPageStyle = `<style>{{if .Font}}@font-face{font-family:Geist;src:url('{{.Font}}') format('woff2');font-weight:100 900;font-display:swap}{{end}}
:root{color-scheme:light dark;--bg:#fafafa;--line:#e5e5e5;--box:#f5f5f5;--ink:#171717;--soft:#404040;--link:#007a55;--mark:#007a55;--glow:none;--sheen:none;--edge:0 1px 2px rgba(0,0,0,.06)}
@media (prefers-color-scheme:dark){:root{--bg:oklch(13.5% .009 262);--line:oklch(24.5% .013 262);--box:oklch(17.5% .011 262);--ink:#f5f5f5;--soft:#a1a1a1;--link:#00bc7d;--mark:#00d492;--glow:radial-gradient(120% 60% at 50% -10%,oklch(40% .05 250/.18),transparent 70%);--sheen:linear-gradient(180deg,oklch(100% 0 0/.03),transparent 45%);--edge:inset 0 1px 0 0 oklch(100% 0 0/.07)}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:2.5rem 1rem;background:var(--glow) var(--bg);color:var(--ink);font:14px/1.45 Geist,-apple-system,system-ui,sans-serif}
main{width:100%;max-width:24rem;padding:1.5rem;border:1px solid var(--line);border-radius:.75rem;background:var(--sheen);box-shadow:var(--edge)}
.brand{display:flex;align-items:center;gap:.5rem;margin-bottom:1.5rem;font-size:18px;font-weight:600;letter-spacing:-.025em}.logo{color:var(--mark)}
h1,h2{font-size:16px;font-weight:600;margin:0 0 .75rem}h2{margin:1.5rem 0 .25rem;padding-top:1.5rem;border-top:1px solid var(--line)}
.choice{width:100%;font:inherit;display:flex;align-items:center;justify-content:center;gap:.5rem;min-height:44px;margin-top:.5rem;padding:.5rem .75rem;border:1px solid var(--line);border-radius:.375rem;background:var(--box);color:var(--ink);font-weight:500;text-decoration:none}
.apple{background:#fff;color:#000;border-color:#a1a1a1}.main{background:oklch(52% .135 163.2);border-color:transparent;color:#fff;font-weight:600}
p{margin:0 0 .75rem;overflow-wrap:anywhere}.note{color:var(--soft);margin:.75rem 0 0}h2+.note{margin:0 0 .75rem}.note a{color:var(--link);text-underline-offset:2px}</style>`
	appPageBrand = `<div class="brand"><svg class="logo" viewBox="0 0 64 64" width="24" height="24" aria-hidden="true"><rect x="4" y="4" width="56" height="56" rx="12" fill="none" stroke="currentColor" stroke-width="3.5" opacity=".9"/><path d="M36 10 L18 36 H30 L26 54 L46 26 H34 Z" fill="currentColor"/></svg>Rivolt</div>`
)

// appConsentPage asks before handing the app a session. html/template
// escapes the token; emailOff escapes the username.
var appConsentPage = template.Must(template.New("consent").Parse(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Sign in to the Rivolt app</title>
<meta name="color-scheme" content="light dark">
` + appPageStyle + `
</head><body><main>
` + appPageBrand + `
<h1>Sign in to the Rivolt iPhone app?</h1>
<p>The app on this phone will be signed in as <strong>{{.Username}}</strong> and can see your trucks and their history.</p>
<p class="note">Only continue if you just tapped Sign in in the Rivolt app. If a link or message sent you here, cancel.</p>
<form method="post" action="{{.Action}}">
<input type="hidden" name="consent" value="{{.Token}}">
<button class="choice main" type="submit" name="decision" value="allow">Continue</button>
<button class="choice" type="submit" name="decision" value="deny">Cancel</button>
</form>
</main></body></html>`))

func (a *AppAuth) toCallback(w http.ResponseWriter, r *http.Request, key, value string) {
	u, err := url.Parse(a.CallbackURL)
	if err != nil {
		http.Error(w, "app callback misconfigured", http.StatusInternalServerError)
		return
	}
	q := u.Query()
	q.Set(key, value)
	u.RawQuery = q.Encode()
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, u.String(), http.StatusFound)
}

type appTokenRequest struct {
	Code         string `json:"code"`
	CodeVerifier string `json:"code_verifier"`
	DeviceName   string `json:"device_name"`
}

type appTokenResponse struct {
	Token     string       `json:"token"`
	TokenType string       `json:"token_type"`
	ExpiresAt time.Time    `json:"expires_at"`
	User      appTokenUser `json:"user"`
}

type appTokenUser struct {
	UserID   uuid.UUID `json:"user_id"`
	Username string    `json:"username"`
}

// handleAppToken exchanges the one-time code and the PKCE verifier for an
// app session token. Called by the app directly, not by the browser.
func (a *AppAuth) handleAppToken(d Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		var req appTokenRequest
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_request"})
			return
		}
		uid, err := a.Store.Redeem(r.Context(), req.Code, req.CodeVerifier)
		if errors.Is(err, appauth.ErrInvalid) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_grant"})
			return
		}
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "server_error"})
			return
		}
		token, expires, err := a.NewSession(r.Context(), uid, r, deviceLabel(req.DeviceName))
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "server_error"})
			return
		}
		resp := appTokenResponse{Token: token, TokenType: "Bearer", ExpiresAt: expires.UTC(), User: appTokenUser{UserID: uid}}
		if d.sysDB() != nil {
			_ = d.sysDB().QueryRowContext(r.Context(), `SELECT username FROM users WHERE id = $1`, uid).Scan(&resp.User.Username) // system pool: the app token exchange, no session yet
		}
		writeJSON(w, http.StatusOK, resp)
	}
}

// deviceLabel keeps the app's device name printable and short: it's shown
// in the account's sessions list.
func deviceLabel(s string) string {
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, strings.TrimSpace(s))
	if r := []rune(s); len(r) > 64 {
		s = string(r[:64])
	}
	if s == "" {
		return "iPhone app"
	}
	return s
}

type appProviderChoice struct {
	Name string
	Href string
	// Apple's button is white with its logo, as on the web (ProviderButton.tsx).
	Apple bool
}

// appChoose is what the app's sign-in page shows.
type appChoose struct {
	Providers []appProviderChoice
	// CreateHref opens the sign-up form for a new person; "" while sign-ups are closed, the form isn't served here or there is no Email sign-in.
	CreateHref string
	// Also names the providers above whose sign-in creates the account ("Apple, GitHub or Google"): all but Email, which only signs in.
	Also string
	// Trial is the free-trial line, "" where new accounts get none.
	Trial string
	// Font is the address of the build's Geist file on this server, "" without one: then the system font.
	Font string
}

// appPageFont finds this build's Geist file (Vite puts a hash in the name).
func appPageFont(web fs.FS) string {
	if web == nil {
		return ""
	}
	entries, _ := fs.ReadDir(web, "assets") // no web build: no entries
	for _, e := range entries {
		if n := e.Name(); strings.HasPrefix(n, "geist-latin-wght-normal-") && strings.HasSuffix(n, ".woff2") {
			return "/assets/" + n
		}
	}
	return ""
}

func appChooseData(d Deps, ps []oidc.ProviderListing) appChoose {
	c := appChoose{Providers: make([]appProviderChoice, 0, len(ps)), Font: appPageFont(d.WebFS)}
	var also []string
	email := false
	for _, p := range ps {
		c.Providers = append(c.Providers, appProviderChoice{
			Name:  p.DisplayName,
			Href:  p.StartURL + "?return=" + url.QueryEscape(appFinishPath),
			Apple: p.Name == "apple",
		})
		if p.Name == "hydra" {
			email = true
		} else {
			also = append(also, p.DisplayName)
		}
	}
	// The same condition as the /api/signup routes, and only with Email sign-in: without it an account made by email has no way back in.
	if email && d.SignupRequests != nil && !signupgate.Disabled() {
		c.CreateHref = "/signup?from=" + signupsource.FromApp
		if n := len(also); n > 1 {
			also = []string{strings.Join(also[:n-1], ", ") + " or " + also[n-1]}
		}
		c.Also = strings.Join(also, "")
		c.Trial = appTrialLine(d.Entitlements.ModelPolicy(), time.Now())
	}
	return c
}

// only is the one provider's address where there is nothing to choose: no other provider and no account to create.
func (c appChoose) only() string {
	if len(c.Providers) == 1 && c.CreateHref == "" {
		return c.Providers[0].Href
	}
	return ""
}

// appTrialLine is "30 days free, no card." with the server's own trial length, or "" where an account made now gets no trial.
func appTrialLine(p entitlements.Policy, now time.Time) string {
	days := int(p.Trial / (24 * time.Hour))
	if !p.On() || now.Before(p.From) || days < 1 {
		return ""
	}
	return fmt.Sprintf("%d days free, no card.", days)
}

// appChooseProvider is the first page of the app's sign-in sheet on a server
// with more than one sign-in provider (rivolt.dev) or with open sign-ups:
// existing accounts pick theirs, a new person can create one by email.
// html/template escapes the names and links.
var appChooseProvider = template.Must(template.New("choose").Parse(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Sign in to Rivolt</title>
<meta name="color-scheme" content="light dark">
` + appPageStyle + `
</head><body><main>
` + appPageBrand + `
<h1>Sign in to Rivolt</h1>
{{range .Providers}}<a class="choice{{if .Apple}} apple{{end}}" href="{{.Href}}">{{if .Apple}}<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701"/></svg>{{end}}Continue with {{.Name}}</a>
{{end}}{{if .CreateHref}}<h2>New here?</h2>
{{if .Also}}<p class="note">Continuing with {{.Also}} creates your account. Or use your email:</p>{{end}}
<a class="choice main" href="{{.CreateHref}}">Create an account with email</a>
{{if .Trial}}<p class="note">{{.Trial}}</p>{{end}}{{end}}
<p class="note"><a href="/terms">Terms</a> · <a href="/privacy">Privacy</a></p>
</main></body></html>`))
