package api

import (
	"testing"

	"github.com/apohor/rivolt/internal/chargers"
)

// The charger layer's network (and its "my networks" filter) reads the archive's codes. A Tesla destination charger is not a
// Supercharger.
func TestStationNetworkReadsArchiveCodes(t *testing.T) {
	for _, c := range []struct{ network, want string }{
		{"RIVIAN_ADVENTURE", "ran"}, {"SHELL_RECHARGE", "shell_recharge"}, {"Tesla", "tesla_sc"}, {"Tesla Destination", ""}, {"RIVIAN_WAYPOINTS", ""},
	} {
		n, ok := stationNetwork(chargers.POI{Name: "Example Plaza", EVNetwork: c.network})
		if got := map[bool]string{true: n.Slug}[ok]; got != c.want {
			t.Errorf("%s: %q, want %q", c.network, got, c.want)
		}
	}
}
