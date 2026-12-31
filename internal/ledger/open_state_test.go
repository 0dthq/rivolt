package ledger

import "testing"

// A network estimate with no stored state is still an estimate to confirm; other sources without one are not.
func TestNetworkStateOf_EmptyNetworkEstimate(t *testing.T) {
	if st := networkStateOf(Charge{CostSource: "network_estimate"}); st == nil || *st != "estimated" {
		t.Errorf("network_estimate with no state = %v, want estimated", st)
	}
	for _, src := range []string{"observed_estimate", "user", "rivian", "home_rate", ""} {
		if st := networkStateOf(Charge{CostSource: src}); st != nil {
			t.Errorf("%q with no state = %q, want none", src, *st)
		}
	}
}
