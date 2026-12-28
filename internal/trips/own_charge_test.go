package trips

import (
	"encoding/json"
	"strings"
	"testing"
)

// A saved trip never holds when, or at what power, its account fast charged somewhere: an admin viewing the account could read it, and it would
// outlive a charge the user deleted.
func TestSavedPlanHoldsNoOwnCharges(t *testing.T) {
	const visit = `{"at":"2026-11-03T18:00:00Z","max_power_kw":120,"unlisted":true}`
	const near = `{"at":"2026-11-03T18:00:00Z","max_power_kw":120,"distance_m":9}`
	const backup = `{"within_km":48,"charger":{"lat":41.5,"lon":-99.5,"distance_m":5,"own":` + visit + `},"own_near":` + near + `}`
	plan := json.RawMessage(`{"kind":"multiday","id":12345678901234567890,"days":[{"index":1,"overnight_backup":` + backup +
		`,"plan":{"Routes":[{"overnight_backup":` + backup + `}]}}],"overnight_backup":` + backup + `}`)
	got := string(WithoutOwnCharges(plan))
	for _, leak := range []string{`"own"`, "own_near", "2026-11-03", "max_power_kw", "unlisted"} {
		if strings.Contains(got, leak) {
			t.Errorf("%s is still in %s", leak, got)
		}
	}
	if strings.Count(got, `"lat":41.5`) != 3 || !strings.Contains(got, "12345678901234567890") {
		t.Errorf("more than the own charges was changed: %s", got)
	}
	// Any other plan is stored byte for byte, also one with an "own" that is something else.
	for _, same := range []string{`{"a": 1.50}`, ``, `not json "own"`} {
		if got := string(WithoutOwnCharges(json.RawMessage(same))); got != same {
			t.Errorf("%q became %q", same, got)
		}
	}
	if got := string(WithoutOwnCharges(json.RawMessage(`{"trip":{"own":true}}`))); got != `{"trip":{"own":true}}` {
		t.Errorf("another own was removed: %s", got)
	}
}
