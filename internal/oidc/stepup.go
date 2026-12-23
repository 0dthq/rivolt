package oidc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/google/uuid"
	"golang.org/x/oauth2"

	"github.com/apohor/rivolt/internal/logging"
)

// Step-up: a sign-in made only to confirm one action in the iPhone app (internal/appauth, internal/api/stepup.go). The trip to the provider is an
// ordinary one with parameters that ask for a fresh sign-in, and the callback is the ordinary callback up to and including the ID token's checks.
// Then it leaves: it finds which existing account signed in, records that on the request the trip belongs to, and goes back to the step-up's
// finish page. It never creates or changes an account, links an identity, or issues a session.

// StepUpFinishPath is where a step-up trip ends, well or not (?error=<code>).
const StepUpFinishPath = "/api/auth/app/stepup/finish"

// authTimeLeeway is how much earlier than the trip's start a provider's auth_time may be (two machines' clocks).
const authTimeLeeway = 60 * time.Second

// ErrStepUpGone is StepUpTrips' answer for a trip or request that is unknown, spent, expired or for another provider.
var ErrStepUpGone = errors.New("oidc: step-up trip unknown, spent or expired")

// StepUpTrip is a spent trip: the request it belongs to and when it began.
type StepUpTrip struct {
	Request   uuid.UUID
	StartedAt time.Time
}

// StepUpTrips keeps the trips (internal/appauth.StepUps, adapted in main).
type StepUpTrips interface {
	// Consume takes the trip for an OAuth state, once.
	Consume(ctx context.Context, state, provider string) (StepUpTrip, error)
	// Verified records that uid signed in with provider on that trip.
	Verified(ctx context.Context, t StepUpTrip, uid uuid.UUID, provider string) error
}

// freshness is what a provider is asked for, and what its ID token must then say.
type freshness struct {
	params       map[string]string
	needAuthTime bool // a missing auth_time is refused
}

func (p *provider) freshness() freshness {
	reLogin := map[string]string{"prompt": "login", "max_age": "0"}
	switch {
	case p.cfg.Kind == kindApple:
		return freshness{} // Apple documents no such parameter
	case p.cfg.Kind == "oauth2-github", strings.TrimSuffix(p.cfg.IssuerURL, "/") == "https://accounts.google.com":
		return freshness{params: map[string]string{"prompt": "select_account"}}
	case providerRank(ProviderListing{Name: p.cfg.Name, DisplayName: p.cfg.DisplayName}) == 0:
		return freshness{params: reLogin, needAuthTime: true} // Rivolt's own sign-in (Hydra)
	}
	return freshness{params: reLogin}
}

// BeginStepUp starts a step-up trip with the named provider: record is given the trip's OAuth state to keep, then the state cookie is set. It
// returns the URL to send the browser to.
func (s *Service) BeginStepUp(w http.ResponseWriter, name string, record func(state string) error) (string, error) {
	if s == nil || s.stepUp == nil || s.existingUser == nil {
		return "", ErrStepUpGone
	}
	s.mu.RLock()
	p, ok := s.providers[name]
	s.mu.RUnlock()
	if !ok {
		return "", ErrStepUpGone
	}
	var extra []oauth2.AuthCodeOption
	for k, v := range p.freshness().params {
		extra = append(extra, oauth2.SetAuthURLParam(k, v))
	}
	st, cookieVal, authURL, err := s.startFlow(p, flowState{Provider: name, Return: StepUpFinishPath, StepUp: true}, extra...)
	if err != nil {
		return "", fmt.Errorf("step-up: start: %w", err)
	}
	if err := record(st.State); err != nil {
		return "", err
	}
	s.setStateCookie(w, p, cookieVal)
	return authURL, nil
}

// StepUpAvailable reports whether a step-up can be made here: at least one provider, and the store is wired.
func (s *Service) StepUpAvailable() bool {
	return s != nil && s.stepUp != nil && s.existingUser != nil && len(s.Providers()) > 0
}

func (s *Service) takeStepUpTrip(ctx context.Context, provider, state string) (StepUpTrip, error) {
	if s.stepUp == nil || s.existingUser == nil {
		return StepUpTrip{}, ErrStepUpGone
	}
	return s.stepUp.Consume(ctx, state, provider)
}

func stepUpErrorCode(err error) string {
	if errors.Is(err, ErrStepUpGone) {
		return "session_expired"
	}
	return "server_error"
}

// endStepUp sends the browser to the finish page, with an error code unless code is "".
func (s *Service) endStepUp(w http.ResponseWriter, r *http.Request, code string) {
	s.clearStateCookie(w)
	target := StepUpFinishPath
	if code != "" {
		s.log.Info("oidc: step-up refused", "reason", code)
		target += "?error=" + url.QueryEscape(code)
	}
	http.Redirect(w, r, target, http.StatusFound)
}

// authTimeClaim reads auth_time (seconds, as any JSON number); zero when the token has none.
func authTimeClaim(claims func(any) error) (time.Time, error) {
	var c struct {
		AuthTime *json.Number `json:"auth_time"`
	}
	if err := claims(&c); err != nil {
		return time.Time{}, err
	}
	if c.AuthTime == nil {
		return time.Time{}, nil
	}
	f, err := c.AuthTime.Float64()
	if err != nil || math.IsNaN(f) || f < 0 || f > math.MaxInt32*4 {
		return time.Time{}, errors.New("auth_time out of range")
	}
	return time.Unix(int64(f), 0), nil
}

// fresh applies the provider's rule: an auth_time from before the trip is refused for every provider, a missing one only where it must be sent.
func (f freshness) fresh(authTime, started time.Time) bool {
	if authTime.IsZero() {
		return !f.needAuthTime
	}
	return !authTime.Before(started.Add(-authTimeLeeway))
}

// finishStepUp is the callback's step-up mode, after the provider's answer has been verified. username is the account key the identity resolves
// to ("" for Apple, whose accounts are found by the linked identity alone).
func (s *Service) finishStepUp(w http.ResponseWriter, r *http.Request, p *provider, t StepUpTrip, sub, username string, authTime time.Time) {
	if !p.freshness().fresh(authTime, t.StartedAt) {
		s.endStepUp(w, r, "not_fresh")
		return
	}
	var (
		uid uuid.UUID
		ok  bool
		err error
	)
	switch {
	case p.cfg.Kind == kindApple:
		if s.appleLinks != nil && strings.TrimSpace(sub) != "" {
			// The linked account's name first, then the account itself, so that a disabled one is refused as it is for every provider.
			var linked string
			if linked, ok, err = s.appleLinks.UsernameBySub(r.Context(), sub); err == nil && ok {
				uid, ok, err = s.existingUser(r.Context(), linked)
			}
		}
	case username != "":
		uid, ok, err = s.existingUser(r.Context(), username)
	}
	if err != nil {
		s.log.Error("oidc: step-up account lookup", "err", logging.ScrubErr(err))
		s.endStepUp(w, r, "server_error")
		return
	}
	if !ok || uid == uuid.Nil {
		s.endStepUp(w, r, "wrong_account") // an identity with no account here: nothing is created
		return
	}
	if err := s.stepUp.Verified(r.Context(), t, uid, p.cfg.Name); err != nil {
		if !errors.Is(err, ErrStepUpGone) {
			s.log.Error("oidc: step-up record", "err", logging.ScrubErr(err))
		}
		s.endStepUp(w, r, stepUpErrorCode(err))
		return
	}
	s.endStepUp(w, r, "")
}
