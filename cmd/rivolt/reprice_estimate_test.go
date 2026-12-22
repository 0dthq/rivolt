package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/apohor/rivolt/internal/dcfcrates"
	"github.com/apohor/rivolt/internal/rivian"
)

// --estimate is refused without an audited list of ids, and an apply still
// needs the approved digest. All of it is refused before any database opens.
func TestRepriceEstimateFlagGuards(t *testing.T) {
	ids := filepath.Join(t.TempDir(), "ids")
	if err := os.WriteFile(ids, []byte("11111111-1111-4111-8111-111111111111\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	for name, args := range map[string][]string{
		"no ids":             {"--estimate", "--detect"},
		"no detect":          {"--estimate", "--ids", ids},
		"apply, no digest":   {"--estimate", "--detect", "--ids", ids, "--apply", "--backup", filepath.Join(t.TempDir(), "b.csv")},
		"apply, no ids file": {"--estimate", "--detect", "--apply", "--expect-sha", "ab", "--backup", filepath.Join(t.TempDir(), "b.csv")},
	} {
		if code := runReprice(args); code != 2 {
			t.Errorf("%s: exit %d, want 2", name, code)
		}
	}
}

func TestRepriceTypical(t *testing.T) {
	est := func(slug string, _, _ float64, _ time.Time) (rivian.DCFCEstimate, bool) {
		return rivian.DCFCEstimate{Rate: 0.5, Month: "2026-10"}, slug == "evgo"
	}
	sure := rivian.DCFCVerdict{Network: "EVgo", Slug: "evgo", State: dcfcrates.StateEstimated}
	ask, other := sure, sure
	ask.State = dcfcrates.StateNeedsConfirmation
	other.Slug = "ea"
	for _, tc := range []struct {
		name    string
		v       rivian.DCFCVerdict
		oldCost float64
		receipt bool
		want    string
	}{
		{"typical price", sure, 0, false, ""},
		{"network not confirmed", ask, 0, false, "the network needs the user's confirmation"},
		{"nothing detected", rivian.DCFCVerdict{State: dcfcrates.StateNeedsConfirmation}, 0, false, "no network detected (left for the user)"},
		{"Rivian receipt", sure, 0, true, "has a Rivian receipt"},
		{"already priced", sure, 4, false, "already has a price; a typical price only fills an empty one"},
		{"no typical price", other, 0, false, "no saved rate, and no typical price for its network, date and currency"},
	} {
		e, reason := repriceTypical(tc.v, tc.oldCost, tc.receipt, 1, 1, time.Now(), est)
		if reason != tc.want || (e.Rate > 0) != (tc.want == "") {
			t.Errorf("%s: rate %v reason %q, want %q", tc.name, e.Rate, reason, tc.want)
		}
	}
}
