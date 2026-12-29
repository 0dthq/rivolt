package api

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"log/slog"
	"math"
	"net/http"
	"strconv"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/appauth"
	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/logging"
	"github.com/apohor/rivolt/internal/rivian"
	"github.com/apohor/rivolt/internal/secrets"
	"github.com/apohor/rivolt/internal/sessions"
)

// Connecting a Rivian account from the iPhone app. The app may sign in again to the account the user last connected, and connect a first one,
// with its token alone; for any other account it needs a step-up (rivian_replace) for that account's email. The decision depends on stored
// rows, so it is made in the handlers and not by the step-up gate, and it is made before anything is sent to Rivian.

// rivianSignInWindow is what the app's sign-in limits count over. They are the app's own: a leaked token can't use up the web's tries.
const rivianSignInWindow = 15 * time.Minute

// rivianSignInTries bounds one leg of the sign-in for app sessions.
type rivianSignInTries struct{ session, user *ipLimiter }

// take spends one try, or answers 429 and returns false.
func (t rivianSignInTries) take(w http.ResponseWriter, uid, session uuid.UUID) bool {
	ok, wait := t.session.allowN(session.String(), 1)
	if ok {
		ok, wait = t.user.allowN(uid.String(), 1)
	}
	if !ok {
		w.Header().Set("Retry-After", strconv.Itoa(max(1, int(math.Ceil(wait.Seconds())))))
		writeJSON(w, http.StatusTooManyRequests, map[string]any{"error": "too many requests, try again later", "class": "rate_limited"})
	}
	return ok
}

// rivianLink is what the two sign-in handlers need for this; withRivianLink puts it on the request.
type rivianLink struct {
	links      *appauth.RivianLinks
	stepUps    *AppAuth
	login, mfa rivianSignInTries
	// connected tells the account's address that the app connected a Rivian account.
	connected func(ctx context.Context, uid uuid.UUID, replaced bool)
	// disconnected tells it that the app disconnected the account.
	disconnected func(ctx context.Context, uid uuid.UUID)
}

type rivianLinkKey struct{}

func (d Deps) withRivianLink(ls *limiterSet) func(http.Handler) http.Handler {
	l := &rivianLink{
		links: d.RivianLinks, stepUps: d.AppAuth,
		login: rivianSignInTries{
			session: ls.ip("app-rivian-login-session", 5, rivianSignInWindow, time.Hour),
			user:    ls.ip("app-rivian-login-user", 10, rivianSignInWindow, time.Hour),
		},
		mfa: rivianSignInTries{
			session: ls.ip("app-rivian-mfa-session", 10, rivianSignInWindow, time.Hour),
			user:    ls.ip("app-rivian-mfa-user", 20, rivianSignInWindow, time.Hour),
		},
		connected: func(ctx context.Context, uid uuid.UUID, replaced bool) {
			subject, what := "A Rivian account was connected to Rivolt", "A Rivian account was just connected to your Rivolt account from the iPhone app."
			if replaced {
				subject, what = "Your Rivian sign-in was renewed or changed", "The Rivian account your Rivolt account uses was just signed in again, or changed, from the iPhone app."
			}
			d.mailAccountAction(ctx, d.accountAddress(ctx, uid), uid, subject, what)
		},
		disconnected: func(ctx context.Context, uid uuid.UUID) {
			d.mailAccountAction(ctx, d.accountAddress(ctx, uid), uid, "Your Rivian account was disconnected from Rivolt",
				"Your Rivian account was just disconnected from Rivolt in the iPhone app, after a sign-in to your account. New drives and charges aren't recorded until you connect it again. Your history stays.")
		},
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), rivianLinkKey{}, l)))
		})
	}
}

func rivianLinkFrom(ctx context.Context) *rivianLink {
	l, _ := ctx.Value(rivianLinkKey{}).(*rivianLink)
	return l
}

func fromAppSession(r *http.Request) bool {
	ref, ok := auth.SessionFromContext(r.Context())
	return ok && ref.Kind == sessions.KindApp
}

// mayConnect reports whether this request may connect the Rivian account with this email, and answers it when not. The web always may. withCode
// (the password leg) also takes a step-up code; the code leg needs the approval that one left.
func mayConnect(w http.ResponseWriter, r *http.Request, email string, withCode bool) bool {
	if !fromAppSession(r) {
		return true
	}
	uid, session, ok := appSession(r)
	l := rivianLinkFrom(r.Context())
	if !ok || l == nil || l.links == nil || email == "" {
		writeJSON(w, http.StatusForbidden, errorBody{Error: appWriteDenied})
		return false
	}
	fail := func(what string, err error) bool {
		slog.ErrorContext(r.Context(), "app rivian sign-in: "+what, "err", logging.ScrubErr(err))
		writeJSON(w, http.StatusInternalServerError, errorBody{Error: "server_error"})
		return false
	}
	hash := l.links.EmailHash(email)
	allowed, err := l.links.Trusted(r.Context(), uid, hash)
	if err == nil && !allowed {
		allowed, err = l.links.Approved(r.Context(), uid, session, hash)
	}
	if err != nil {
		return fail("check the account", err)
	}
	hasCode := withCode && r.Header.Get(stepUpHeader) != ""
	if !allowed && (!hasCode || l.stepUps == nil || l.stepUps.StepUps == nil) {
		writeJSON(w, http.StatusForbidden, errorBody{Error: stepUpRequired})
		return false
	}
	tries := l.mfa
	if withCode {
		tries = l.login
	}
	if !tries.take(w, uid, session) {
		return false
	}
	if allowed {
		return true
	}
	subject, refusal := l.stepUps.spendStepUpFor(r, uid, session, appauth.PurposeRivianReplace)
	if refusal == "" && subtle.ConstantTimeCompare(subject, hash) != 1 {
		logStepUp(r, uid, appauth.PurposeRivianReplace, "other account")
		refusal = stepUpInvalid
	}
	switch refusal {
	case "":
	case "server_error":
		writeJSON(w, http.StatusInternalServerError, errorBody{Error: refusal})
		return false
	default:
		writeJSON(w, http.StatusForbidden, errorBody{Error: refusal})
		return false
	}
	if err := l.links.Approve(r.Context(), uid, session, hash); err != nil {
		return fail("approve the account", err)
	}
	return true
}

// saveRivianSignIn stores a completed sign-in and, in the same transaction, which account it was.
func saveRivianSignIn(ctx context.Context, store *secrets.Store, uid uuid.UUID, sess rivian.Session) (time.Time, error) {
	var also func(context.Context, *sql.Tx) error
	if l := rivianLinkFrom(ctx); l != nil && l.links != nil {
		also = func(ctx context.Context, tx *sql.Tx) error {
			return l.links.Connected(ctx, tx, uid, l.links.EmailHash(sess.Email))
		}
	}
	return secrets.SaveRivianSignIn(ctx, store, uid, sess, also)
}

// removeRivianSignIn deletes the stored session and, in the same transaction, which account it was.
func removeRivianSignIn(ctx context.Context, store *secrets.Store, uid uuid.UUID) error {
	var also func(context.Context, *sql.Tx) error
	if l := rivianLinkFrom(ctx); l != nil && l.links != nil {
		also = func(ctx context.Context, tx *sql.Tx) error { return l.links.Disconnected(ctx, tx, uid) }
	}
	return secrets.RemoveRivianSession(ctx, store, uid, also)
}

// rivianClientState is what a sign-in that fails after Rivian accepted it puts back, so that this pod's client agrees with the stored session.
type rivianClientState struct {
	lc     rivian.Account
	sess   rivian.Session
	needs  bool
	reason string
}

func rememberRivianClient(lc rivian.Account) rivianClientState {
	s := rivianClientState{lc: lc, sess: lc.Snapshot()}
	s.needs, s.reason = lc.NeedsReauth()
	return s
}

// putBack undoes the sign-in that left the client with holds. A client that meanwhile follows another sign-in is left alone.
func (s rivianClientState) putBack(holds rivian.Session) {
	if s.lc.Snapshot().UserSessionToken != holds.UserSessionToken {
		return
	}
	if s.sess.UserSessionToken == "" {
		s.lc.Logout()
	} else {
		s.lc.Restore(s.sess)
	}
	if f, ok := s.lc.(interface{ SetNeedsReauth(bool, string) }); ok {
		f.SetNeedsReauth(s.needs, s.reason)
	}
}

// writeStartAgain answers a code that no challenge can take: the person signs in from the start to get a new one.
func writeStartAgain(w http.ResponseWriter) {
	writeJSON(w, http.StatusConflict, map[string]any{"error": "That code can't be used any more. Start again to get a new one.", "class": "start_again"})
}

// writeSignInNotStored answers a sign-in that Rivian accepted and we could not keep. The class is not "transient": the web tells that one as
// Rivian not answering.
func writeSignInNotStored(w http.ResponseWriter, r *http.Request, err error) {
	slog.ErrorContext(r.Context(), "rivian sign-in: store", "err", logging.ScrubErr(err))
	writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "Rivolt could not save the sign-in. Try again.", "class": "not_saved"})
}

// signInCtx is the context of a sign-in call to Rivian. With a store, the save clears the re-auth flag, and only the save: a sign-in that can't
// be kept leaves the user flagged.
func signInCtx(ctx context.Context, store *secrets.Store, holder string) context.Context {
	ctx = rivian.WithCallPermit(ctx, holder)
	if store != nil {
		ctx = rivian.WithFlagClearedBySave(ctx)
	}
	return ctx
}

// mfaFinisher is a client that finishes the challenge it is given (*rivian.LiveClient). The mock keeps its own.
type mfaFinisher interface {
	FinishMFA(ctx context.Context, p rivian.PendingMFA, otp string) (rivian.Session, error)
}

func finisherFor(lc rivian.Account, store *secrets.Store) mfaFinisher {
	if store == nil {
		return nil
	}
	f, _ := lc.(mfaFinisher)
	return f
}

// mfaPlan is what to do with a code: finish challenge, unless one of the others is set.
type mfaPlan struct {
	challenge             rivian.PendingMFA
	connected, startAgain bool
}

func planMFA(st secrets.RivianSignInState) mfaPlan {
	switch {
	case st.Challenge != nil:
		return mfaPlan{challenge: *st.Challenge}
	case !st.HasChallenge && st.HasSession && !st.Flagged:
		return mfaPlan{connected: true}
	}
	return mfaPlan{startAgain: true}
}

// tellAppConnected mails the account when it was the app that connected.
func tellAppConnected(r *http.Request, uid uuid.UUID, replaced bool) {
	if l := rivianLinkFrom(r.Context()); l != nil && l.connected != nil && fromAppSession(r) {
		// The phone may be gone by now; the mail goes all the same.
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 15*time.Second)
		defer cancel()
		l.connected(ctx, uid, replaced)
	}
}

// tellAppDisconnected mails the account when it was the app that disconnected.
func tellAppDisconnected(r *http.Request, uid uuid.UUID) {
	if l := rivianLinkFrom(r.Context()); l != nil && l.disconnected != nil && fromAppSession(r) {
		// The phone may be gone by now; the mail goes all the same.
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 15*time.Second)
		defer cancel()
		l.disconnected(ctx, uid)
	}
}
