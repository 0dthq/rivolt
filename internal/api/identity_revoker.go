package api

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/hydra"
	"github.com/apohor/rivolt/internal/kratos"
)

// RememberedRevoker forgets what the identity provider remembers about a user. Revoking Rivolt's own sessions is not a lock-out
// by itself: Hydra remembers an accepted login (RIVOLT_OIDC_HYDRA_REMEMBER_FOR, 24 h on prod) and answers the next login request
// from that browser with skip=true, so the browser is signed straight back in with no password. The people who revoke (sign out
// other devices, change or secure the account, support securing an account) mean it to be final.
type RememberedRevoker interface {
	RevokeRemembered(ctx context.Context, uid uuid.UUID) error
}

// LoginForgetter forgets only the identity provider's remembered LOGIN for a user, which is what a plain sign-out needs: without
// it, "Sign out" ends Rivolt's session but Hydra still remembers the browser, and the next "Continue with Email" is signed straight
// back in with no password (the shared-computer case). It leaves the consent grants and the Kratos sessions alone, so signing out
// does not break an admin's other OAuth sessions.
type LoginForgetter interface {
	ForgetLogin(ctx context.Context, uid uuid.UUID) error
}

// ForgetLogin deletes the Hydra login sessions of the user's identity (see LoginForgetter) and the identity's Kratos sessions.
// The Kratos ones matter because the auth middleware accepts an ory_kratos_session cookie on rivolt.dev BEFORE it looks at Rivolt's
// own cookie: a browser that holds one is signed in with no Rivolt session at all, and "Sign out" would leave it so. The public
// Kratos browser flow is reachable through the ingress, so anyone with the password can mint one (30 days). Both steps are tried
// and every error returned.
func (r *IdentityRevoker) ForgetLogin(ctx context.Context, uid uuid.UUID) error {
	if r == nil || !r.Kratos.Enabled() || r.Username == nil {
		return nil
	}
	username, err := r.Username(ctx, uid)
	if err != nil {
		return forgetStep("account_lookup", fmt.Errorf("look up the account: %w", err))
	}
	if username == "" {
		return nil
	}
	id, err := r.Kratos.IdentityIDByEmail(ctx, username)
	if err != nil {
		return forgetStep("identity_lookup", fmt.Errorf("find the identity: %w", err))
	}
	if id == "" {
		return nil
	}
	var errs []error
	if r.Hydra.Enabled() {
		errs = append(errs, forgetStep("hydra_login", r.Hydra.RevokeLoginSessions(ctx, id)))
	}
	errs = append(errs, forgetStep("kratos_sessions", r.Kratos.RevokeIdentitySessions(ctx, id)))
	return errors.Join(errs...)
}

// IdentityRevoker clears, for one user: Hydra's remembered logins, its consent grants (which revokes the OAuth tokens issued under
// them), and the Kratos sessions (LoginByPassword creates one per sign-in). It finds the Kratos identity from the account's
// username, which is the email. An account with no Kratos identity (Google, GitHub or Apple only) has nothing remembered here.
type IdentityRevoker struct {
	Hydra  *hydra.Client
	Kratos *kratos.Client
	// Username is the account's username (db.RawUsernameByID on the system pool).
	Username func(ctx context.Context, uid uuid.UUID) (string, error)
}

// RevokeRemembered attempts all three steps and returns every error, so one failing does not leave the others undone.
func (r *IdentityRevoker) RevokeRemembered(ctx context.Context, uid uuid.UUID) error {
	if r == nil || !r.Kratos.Enabled() || r.Username == nil {
		return nil
	}
	username, err := r.Username(ctx, uid)
	if err != nil {
		return forgetStep("account_lookup", fmt.Errorf("look up the account: %w", err))
	}
	if username == "" {
		return nil
	}
	id, err := r.Kratos.IdentityIDByEmail(ctx, username)
	if err != nil {
		return forgetStep("identity_lookup", fmt.Errorf("find the identity: %w", err))
	}
	if id == "" {
		return nil
	}
	// Kratos first: such a session is a way in by itself.
	calls := []func(context.Context) error{
		func(ctx context.Context) error {
			return forgetStep("kratos_sessions", r.Kratos.RevokeIdentitySessions(ctx, id))
		},
	}
	if r.Hydra.Enabled() {
		calls = append(calls,
			func(ctx context.Context) error {
				return forgetStep("hydra_login", r.Hydra.RevokeLoginSessions(ctx, id))
			},
			func(ctx context.Context) error {
				return forgetStep("hydra_consent", r.Hydra.RevokeConsentSessions(ctx, id))
			})
	}
	return eachInItsShare(ctx, calls)
}

// eachInItsShare makes the calls in order and returns every error. When ctx has a deadline, each call may take only its share of the time that is
// left, so one that hangs leaves time for the next. Without a deadline the clients' own timeouts bound each call.
func eachInItsShare(ctx context.Context, calls []func(context.Context) error) error {
	var errs []error
	for i, call := range calls {
		cctx, cancel := ctx, context.CancelFunc(func() {})
		if end, ok := ctx.Deadline(); ok {
			cctx, cancel = context.WithTimeout(ctx, time.Until(end)/time.Duration(len(calls)-i))
		}
		errs = append(errs, call(cctx))
		cancel()
	}
	return errors.Join(errs...)
}
