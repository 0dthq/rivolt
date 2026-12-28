package api

import (
	"context"
	"testing"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/auth"
)

// Own charges are looked up only with the design key on, and never while an admin views another account.
func TestOwnChargesGate(t *testing.T) {
	on := Deps{DesignPreview: []string{hotelBackupKey}}
	uid := uuid.New()
	has := func(ctx context.Context) bool { return ctx.Value(ownChargesKey{}) != nil }
	if !has(withOwnCharges(context.Background(), on, uid)) {
		t.Error("off with the key on")
	}
	if has(withOwnCharges(context.Background(), Deps{DesignPreview: []string{wholeTripKey}}, uid)) {
		t.Error("on without the key")
	}
	if has(withOwnCharges(auth.WithImpersonation(context.Background(), uuid.New(), uid), on, uid)) {
		t.Error("on for an admin viewing the account")
	}
	// No database, as here: nothing, and no failure.
	if own := ownChargesFrom(withOwnCharges(context.Background(), on, uid)); own != nil {
		t.Errorf("without a database: %v", own)
	}
}
