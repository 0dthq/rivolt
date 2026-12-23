package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/appauth"
	"github.com/apohor/rivolt/internal/sessions"
)

var stepUpOnlyRoutes = [][2]string{
	{"POST", "/api/app/export"}, {"POST", "/api/data/delete-range"}, {"DELETE", "/api/data/account"},
	{"POST", "/api/auth/sessions/revoke-others"}, {"DELETE", "/api/auth/passkeys/" + uuid.NewString()},
	{"POST", "/api/settings/rivian/logout"},
}

// The app's token alone never gets one of these: none is on the plain allowlist, and if one were, it is still refused.
func TestStepUpOnlyRoutesAreNeverOpen(t *testing.T) {
	ran := false
	h := http.HandlerFunc(func(http.ResponseWriter, *http.Request) { ran = true })
	for _, rt := range stepUpOnlyRoutes {
		key := rt[0] + " " + rt[1]
		if !stepUpOnly(rt[0], rt[1]) {
			t.Errorf("%s is not named in stepUpOnly", key)
		}
		if appWriteAllowed(rt[0], rt[1]) {
			t.Errorf("%s is on the app's allowlist; it belongs in stepUpRoutes", key)
		}
		appWrites[key] = true
		for _, gate := range []*stepUpGate{nil, Deps{}.stepUpGate()} {
			rec := httptest.NewRecorder()
			asSession(appWriteAllowlist(gate)(h), sessions.KindApp).ServeHTTP(rec, httptest.NewRequest(rt[0], "https://rivolt.dev"+rt[1], strings.NewReader("{}")))
			if rec.Code != http.StatusForbidden {
				t.Errorf("%s, put on the allowlist by mistake: %d, want 403", key, rec.Code)
			}
		}
		delete(appWrites, key)
	}
	if ran {
		t.Error("a handler ran")
	}
	for _, rt := range stepUpRoutes {
		if rt.purpose == "" || rt.match == nil || stepUpAction[rt.purpose] == "" {
			t.Errorf("table entry %q is incomplete", rt.purpose)
		}
	}
}

func TestSteppedUpIsForOnePurpose(t *testing.T) {
	ctx := context.WithValue(context.Background(), stepUpKey{}, appauth.PurposeExport)
	if !steppedUp(ctx, appauth.PurposeExport) || steppedUp(ctx, appauth.PurposeDeleteAccount) || steppedUp(ctx, "") || steppedUp(context.Background(), "") {
		t.Error("a step-up counted for a purpose it was not made for")
	}
}
