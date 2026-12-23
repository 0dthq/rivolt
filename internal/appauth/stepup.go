package appauth

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
)

// Step-up: a fresh sign-in made for one action. The app's token alone is refused for the actions a leaked token must not be able to do
// (export, the deletes...); with a code from here it may do one of them, once.
//
//	app:     POST /api/auth/app/stepup {purpose, code_challenge}     → Begin (as the user; a start value)
//	browser: GET  /api/auth/app/stepup/start?start=…                 → Open: the first open binds this browser (cookie)
//	         GET  /api/auth/app/stepup/provider/{name}               → StartTrip, then the provider
//	         the OIDC callback, state cookie checked first           → ConsumeTrip, then Verified
//	         GET, POST /api/auth/app/stepup/finish (browser secret)  → Confirm: one code per request
//	app:     the action, with the code and the verifier in a header  → Spend (as the user; the row is deleted)
//
// Every value is stored as an HMAC under a name of its own, so a sign-in code is never a step-up code, nor one kind of value another.

// Purpose is what a step-up is for. A code for one purpose is refused for any other.
type Purpose string

const (
	PurposeExport        Purpose = "export"
	PurposeDeleteHistory Purpose = "delete_history"
	PurposeDeleteAccount Purpose = "delete_account"
	PurposePasskeyRemove Purpose = "passkey_remove"
	PurposeSignOutOthers Purpose = "signout_others"
	PurposeRivianReplace Purpose = "rivian_replace"
	PurposeRivianRemove  Purpose = "rivian_disconnect"
	PurposeReceiptsOff   Purpose = "receipts_off"
)

// maxTrips bounds the provider trips of one request (a person changing their mind, not a loop).
const maxTrips = 10

// StepUps keeps step-ups. user is the request pool (statements run as the context's user); system runs the browser's part, before a user is known.
type StepUps struct {
	user, system *sql.DB
	pepper       []byte
	now          func() time.Time
}

// NewStepUps returns a StepUps. pepper is the session-token HMAC key, as for New.
func NewStepUps(user, system *sql.DB, pepper []byte) (*StepUps, error) {
	if user == nil || system == nil {
		return nil, errors.New("appauth: step-up: nil db")
	}
	if len(pepper) < 32 {
		return nil, errors.New("appauth: step-up: pepper must be at least 32 bytes")
	}
	return &StepUps{user: user, system: system, pepper: pepper, now: time.Now}, nil
}

func (s *StepUps) hash(kind, raw string) []byte { return stepUpHash(s.pepper, kind, raw) }

func stepUpHash(pepper []byte, kind, raw string) []byte {
	m := hmac.New(sha256.New, pepper)
	m.Write([]byte("rivolt-stepup\x00" + kind + "\x00" + raw))
	return m.Sum(nil)
}

// EmailHash is what a rivian_replace step-up keeps of the email it is for.
func (s *StepUps) EmailHash(email string) []byte { return rivianEmailHash(s.pepper, email) }

func rivianEmailHash(pepper []byte, email string) []byte {
	return stepUpHash(pepper, "rivian-email", strings.ToLower(strings.TrimSpace(email)))
}

// Begin records that uid's app session asks to confirm purpose, and returns the raw start value for the link the app opens. subject is the hash
// the code will be tied to (EmailHash), or nil. ctx must carry uid (row-level security).
func (s *StepUps) Begin(ctx context.Context, uid, session uuid.UUID, purpose Purpose, challenge string, subject []byte) (string, error) {
	if uid == uuid.Nil || session == uuid.Nil || purpose == "" || !ValidChallenge(challenge) {
		return "", ErrInvalid
	}
	start, err := random()
	if err != nil {
		return "", err
	}
	now := s.now().UTC()
	if _, err := s.user.ExecContext(ctx, `
		INSERT INTO app_stepup_requests (id, user_id, app_session_id, purpose, challenge, subject_hash, start_hash, created_at, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
		uuid.New(), uid, session, string(purpose), challenge, subject, s.hash("start", start), now, now.Add(StartTTL)); err != nil {
		return "", fmt.Errorf("appauth: step-up: insert: %w", err)
	}
	return start, nil
}

// Open spends the start value: the first open gets a new browser secret, for the cookie. Any other open, or a value that is unknown or expired,
// is ErrInvalid.
func (s *StepUps) Open(ctx context.Context, start string) (string, error) {
	if start == "" {
		return "", ErrInvalid
	}
	browser, err := random()
	if err != nil {
		return "", err
	}
	res, err := s.system.ExecContext(ctx, `
		UPDATE app_stepup_requests SET browser_hash = $2
		 WHERE start_hash = $1 AND browser_hash IS NULL AND expires_at > $3`,
		s.hash("start", start), s.hash("browser", browser), s.now().UTC())
	if err != nil {
		return "", fmt.Errorf("appauth: step-up: open: %w", err)
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return "", ErrInvalid
	}
	return browser, nil
}

// StepUpView is what the browser's pages show and check of the request its secret names.
type StepUpView struct {
	Purpose Purpose
	User    uuid.UUID // whose app session asked
	// Device is the app session's label ("Anna's iPhone").
	Device string
	// SignedIn: a sign-in came back. RightAccount: as the account the app is signed in to.
	SignedIn, RightAccount bool
	// Username is that account's name (what the app is signed in as).
	Username string
	// Confirmed: a code was already made.
	Confirmed bool
}

// View returns the live request the browser secret names, or ErrInvalid. startToo also requires that the start value is this request's: a reload
// of the link in the browser that opened it.
func (s *StepUps) View(ctx context.Context, browser, start string) (StepUpView, error) {
	var (
		v        StepUpView
		purpose  string
		startSum []byte
		uid      uuid.UUID
		verified uuid.NullUUID
	)
	if browser == "" {
		return v, ErrInvalid
	}
	err := s.system.QueryRowContext(ctx, `
		SELECT q.purpose, q.start_hash, q.user_id, q.verified_user, q.code_hash IS NOT NULL, u.username, COALESCE(ses.device_label, '')
		  FROM app_stepup_requests q
		  JOIN users u ON u.id = q.user_id
		  JOIN sessions ses ON ses.id = q.app_session_id AND ses.revoked_at IS NULL
		 WHERE q.browser_hash = $1 AND q.expires_at > $2`,
		s.hash("browser", browser), s.now().UTC()).Scan(&purpose, &startSum, &uid, &verified, &v.Confirmed, &v.Username, &v.Device)
	if errors.Is(err, sql.ErrNoRows) {
		return StepUpView{}, ErrInvalid
	}
	if err != nil {
		return StepUpView{}, fmt.Errorf("appauth: step-up: view: %w", err)
	}
	if start != "" && subtle.ConstantTimeCompare(s.hash("start", start), startSum) != 1 {
		return StepUpView{}, ErrInvalid
	}
	v.Purpose, v.User = Purpose(purpose), uid
	v.SignedIn = verified.Valid
	v.RightAccount = verified.Valid && verified.UUID == uid
	return v, nil
}

// StartTrip records a trip to provider under the OAuth state, for the live, unconfirmed request the browser secret names. A new trip forgets who
// signed in on an earlier one.
func (s *StepUps) StartTrip(ctx context.Context, browser, provider, state string) error {
	if browser == "" || provider == "" || state == "" {
		return ErrInvalid
	}
	now := s.now().UTC()
	res, err := s.system.ExecContext(ctx, `
		WITH q AS (
			UPDATE app_stepup_requests SET verified_user = NULL, verified_provider = NULL, verified_at = NULL
			 WHERE browser_hash = $1 AND expires_at > $2 AND code_hash IS NULL
			   AND (SELECT count(*) FROM app_stepup_trips t WHERE t.request_id = app_stepup_requests.id) < $5
			RETURNING id, user_id)
		INSERT INTO app_stepup_trips (state_hash, request_id, user_id, provider, started_at)
		SELECT $3, id, user_id, $4, $2 FROM q`,
		s.hash("browser", browser), now, s.hash("state", state), provider, maxTrips)
	if err != nil {
		return fmt.Errorf("appauth: step-up: trip: %w", err)
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return ErrInvalid
	}
	return nil
}

// Trip is a spent provider trip.
type Trip struct {
	Request   uuid.UUID
	StartedAt time.Time
}

// ConsumeTrip takes the trip for an OAuth state, once, if it was made for provider and its request is live; ErrInvalid otherwise. Spent rows stay
// (without their state) so that maxTrips counts them.
func (s *StepUps) ConsumeTrip(ctx context.Context, state, provider string) (Trip, error) {
	if state == "" {
		return Trip{}, ErrInvalid
	}
	spent, err := random()
	if err != nil {
		return Trip{}, err
	}
	var t Trip
	var forProvider string
	err = s.system.QueryRowContext(ctx, `
		UPDATE app_stepup_trips t SET state_hash = $2
		  FROM app_stepup_requests q
		 WHERE t.state_hash = $1 AND q.id = t.request_id AND q.expires_at > $3 AND q.code_hash IS NULL
		RETURNING t.request_id, t.provider, t.started_at`,
		s.hash("state", state), s.hash("spent", spent), s.now().UTC()).Scan(&t.Request, &forProvider, &t.StartedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return Trip{}, ErrInvalid
	}
	if err != nil {
		return Trip{}, fmt.Errorf("appauth: step-up: consume trip: %w", err)
	}
	if forProvider != provider {
		return Trip{}, ErrInvalid
	}
	return t, nil
}

// Verified records who signed in on a trip. Only the request's newest trip counts: an earlier one that comes back late is ErrInvalid.
func (s *StepUps) Verified(ctx context.Context, t Trip, user uuid.UUID, provider string) error {
	if t.Request == uuid.Nil || user == uuid.Nil {
		return ErrInvalid
	}
	now := s.now().UTC()
	res, err := s.system.ExecContext(ctx, `
		UPDATE app_stepup_requests SET verified_user = $2, verified_provider = $3, verified_at = $4
		 WHERE id = $1 AND expires_at > $4 AND code_hash IS NULL
		   AND NOT EXISTS (SELECT 1 FROM app_stepup_trips t WHERE t.request_id = $1 AND t.started_at > $5)`,
		t.Request, user, provider, now, t.StartedAt)
	if err != nil {
		return fmt.Errorf("appauth: step-up: verified: %w", err)
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return ErrInvalid
	}
	return nil
}

// Confirm makes the one code of the request the browser secret names, if the account the app is signed in to is the one that signed in and that app
// session has not been signed out meanwhile.
func (s *StepUps) Confirm(ctx context.Context, browser string) (string, error) {
	if browser == "" {
		return "", ErrInvalid
	}
	code, err := random()
	if err != nil {
		return "", err
	}
	now := s.now().UTC()
	res, err := s.system.ExecContext(ctx, `
		UPDATE app_stepup_requests q SET code_hash = $2, code_expires_at = $3
		 WHERE q.browser_hash = $1 AND q.expires_at > $4 AND q.code_hash IS NULL AND q.verified_user = q.user_id
		   AND EXISTS (SELECT 1 FROM sessions ses WHERE ses.id = q.app_session_id AND ses.revoked_at IS NULL)`,
		s.hash("browser", browser), s.hash("code", code), now.Add(CodeTTL), now)
	if err != nil {
		return "", fmt.Errorf("appauth: step-up: confirm: %w", err)
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return "", ErrInvalid
	}
	return code, nil
}

// Cancel ends the request the browser secret names, and its unspent code: the person said no, and nothing can be confirmed or done on it any more.
func (s *StepUps) Cancel(ctx context.Context, browser string) error {
	if browser == "" {
		return ErrInvalid
	}
	if _, err := s.system.ExecContext(ctx, `DELETE FROM app_stepup_requests WHERE browser_hash = $1`, s.hash("browser", browser)); err != nil {
		return fmt.Errorf("appauth: step-up: cancel: %w", err)
	}
	return nil
}

// Spend takes a code, once, for uid's app session and purpose, and returns the subject hash it was made for (nil when none). The row goes before
// anything is compared, so a wrong verifier, session or purpose burns the code; another user's attempt finds no row and burns nothing. ctx must
// carry uid.
func (s *StepUps) Spend(ctx context.Context, uid, session uuid.UUID, purpose Purpose, code, verifier string) ([]byte, error) {
	if uid == uuid.Nil || session == uuid.Nil || purpose == "" || code == "" || !verifierRE.MatchString(verifier) {
		return nil, ErrInvalid
	}
	var (
		gotSession               uuid.UUID
		gotPurpose, gotChallenge string
		subject                  []byte
		expires                  sql.NullTime
	)
	err := s.user.QueryRowContext(ctx, `
		DELETE FROM app_stepup_requests WHERE code_hash = $1 AND user_id = $2
		RETURNING app_session_id, purpose, challenge, subject_hash, code_expires_at`,
		s.hash("code", code), uid).Scan(&gotSession, &gotPurpose, &gotChallenge, &subject, &expires)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrInvalid
	}
	if err != nil {
		return nil, fmt.Errorf("appauth: step-up: spend: %w", err)
	}
	ok := subtle.ConstantTimeCompare(gotSession[:], session[:]) &
		subtle.ConstantTimeCompare([]byte(gotPurpose), []byte(purpose)) &
		subtle.ConstantTimeCompare([]byte(gotChallenge), []byte(Challenge(verifier)))
	if ok != 1 || !expires.Valid || !s.now().Before(expires.Time) {
		return nil, ErrInvalid
	}
	return subject, nil
}

// ConsentToken is the confirm form's token: only a page that saw this browser's secret can make it.
func (s *StepUps) ConsentToken(browser string) string {
	return base64.RawURLEncoding.EncodeToString(s.hash("consent", browser))
}

// CheckConsent reports whether token is ConsentToken(browser).
func (s *StepUps) CheckConsent(browser, token string) bool {
	return browser != "" && token != "" && subtle.ConstantTimeCompare([]byte(s.ConsentToken(browser)), []byte(token)) == 1
}

// Purge deletes step-ups that expired more than a day ago, and their trips (the retention job).
func (s *StepUps) Purge(ctx context.Context) (int64, error) {
	res, err := s.system.ExecContext(ctx, `DELETE FROM app_stepup_requests WHERE expires_at < $1`, s.now().UTC().Add(-24*time.Hour))
	if err != nil {
		return 0, fmt.Errorf("appauth: step-up: purge: %w", err)
	}
	return res.RowsAffected()
}
