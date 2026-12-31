package api

import (
	"context"
	"log/slog"
	"strings"
	"time"

	"github.com/apohor/rivolt/internal/email"
	"github.com/apohor/rivolt/internal/emailshell"
	"github.com/apohor/rivolt/internal/kratos"
	"github.com/apohor/rivolt/internal/logging"
)

// The mail to an address that asks for a sign-up link and has an account already. The page answers the same for everyone (autoApprove.try), so
// only the owner of the inbox learns of the account.

type signInWay int

const (
	signInUnknown  signInWay = iota // the identity server did not answer: the mail claims nothing about a password
	signInPassword                  // an email account with a password
	signInProvider                  // Google, GitHub or Apple only
)

// existingSignInWay says how the account behind an address signs in.
func existingSignInWay(ctx context.Context, k *kratos.Client, addr string) signInWay {
	if k == nil || !k.Enabled() {
		return signInUnknown
	}
	id, err := k.IdentityIDByEmail(ctx, addr)
	switch {
	case err != nil:
		return signInUnknown
	case id == "":
		return signInProvider
	}
	return signInPassword
}

func existingAccountMail(ctx context.Context, k *kratos.Client, baseURL, to, from string) email.Message {
	return accountExistsMail(baseURL, to, from, existingSignInWay(ctx, k, to))
}

func accountExistsMail(baseURL, to, from string, way signInWay) email.Message {
	baseURL = strings.TrimRight(baseURL, "/")
	link, start := baseURL+"/login", "Sign in at "+baseURL+"/login"
	if from == "app" {
		link, start = "", "Open the Rivolt app and sign in"
	}
	how := start + " the way you did before."
	switch way {
	case signInPassword:
		how = start + " with this email address and your password.\n\nForgot your password? Write to support@rivolt.dev and we'll help you back in."
	case signInProvider:
		how = start + " the way you did before: with Google, GitHub or Apple. Your account has no password."
	}
	const subject = "You already have a Rivolt account"
	text := "Hi,\n\n" +
		"Someone, probably you, asked for a Rivolt sign-up link for this email address. You already have an account with it.\n\n" +
		how + "\n\n" +
		"If you didn't ask for this, you can ignore this email. Nothing about your account has changed.\n\n" +
		"— Rivolt (support@rivolt.dev)\n"
	label := ""
	if link != "" {
		label = "Sign in"
	}
	return email.Message{To: to, Subject: subject, Text: text, HTML: emailshell.FromTextCTA(subject, text, label, link)}
}

// mailExisting sends that mail in the background, at most autoMaxPerEmail a day for one address. Nothing here may slow the answer down or
// change it: either would tell that the address has an account.
func (a *autoApprove) mailExisting(ctx context.Context, logger *slog.Logger, to, from string) {
	if a.tellExisting == nil || a.existingSent == nil {
		return
	}
	if a.wg != nil {
		a.wg.Add(1)
	}
	go func() {
		if a.wg != nil {
			defer a.wg.Done()
		}
		if !a.existingSent.take(emailLimitKey(to)) {
			return
		}
		sctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		defer cancel()
		err := a.tellExisting(sctx, to, from)
		countSignupMail(a.metrics, "existing", err)
		if err != nil && logger != nil {
			logger.WarnContext(sctx, "sign-up request: account-exists mail failed",
				slog.String("email_hash", logging.IDHash(to)), slog.String("err", logging.ScrubErr(err)))
		}
	}()
}
