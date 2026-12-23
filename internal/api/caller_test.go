package api

import (
	"context"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/logging"
	"github.com/apohor/rivolt/internal/sessions"
)

// caller puts who is asking on a request's context.
type caller func(context.Context) context.Context

func appCaller(uid, session uuid.UUID) caller {
	return func(ctx context.Context) context.Context {
		return logging.WithAuthMethod(auth.WithSession(auth.WithUser(ctx, uid), auth.SessionRef{ID: session, Kind: sessions.KindApp}), logging.AuthBearer)
	}
}
