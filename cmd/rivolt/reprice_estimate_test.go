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
	const label = "user-1a2b3c4d"
	for name, args := range map[string][]string{
		"no ids":             {"--estimate", "--detect"},
		"no detect":          {"--estimate", "--ids", ids},
		"older, no estimate": {"--estimate-older", label, "--detect", "--ids", ids},
		"older, no detect":   {"--estimate-older", label, "--estimate", "--ids", ids},
		"older, no ids":      {"--estimate-older", label, "--estimate", "--detect"},
		"older, no account":  {"--estimate-older", "", "--estimate", "--detect", "--ids", ids},
		"older, a username":  {"--estimate-older", "someone", "--estimate", "--detect", "--ids", ids},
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

// --estimate-older prices a session from before the report at the report's rate, and changes nothing else.
func TestRepriceOlder(t *testing.T) {
	live := newDCFCEstimator(nil, nil, nil) // the recorder's own
	older := repriceOlder(live, time.Date(2026, 12, 23, 0, 0, 0, 0, time.UTC))
	report := time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name, slug  string
		at          time.Time
		live, older float64
	}{
		{"before the report", "ran", report.Add(-time.Second), 0, 0.482},
		{"years before", "ea", report.AddDate(-3, 0, 0), 0, 0.613},
		{"in the report month", "ran", report, 0.482, 0.482},
		{"after the 12 months", "ran", report.AddDate(1, 0, 0), 0, 0},
		{"a network with no figure", "ionna", report.AddDate(-1, 0, 0), 0, 0},
	} {
		if e, _ := live(tc.slug, 1, 1, tc.at); e.Rate != tc.live {
			t.Errorf("%s: the recorder's rate is %v, want %v", tc.name, e.Rate, tc.live)
		}
		e, ok := older(tc.slug, 1, 1, tc.at)
		if e.Rate != tc.older || ok != (tc.older > 0) || (ok && e.Month != "2026-10") {
			t.Errorf("%s: %+v %v, want rate %v from the 2026-10 report", tc.name, e, ok, tc.older)
		}
	}
	if _, ok := repriceOlder(live, report.AddDate(1, 0, 0))("ran", 1, 1, report.AddDate(-1, 0, 0)); ok {
		t.Error("a report over 12 months old must not price anything")
	}
}
