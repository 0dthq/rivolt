package api

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/apohor/rivolt/internal/push"
)

// A switch for an alert the server does not send is not offered: no on_tire_low in the answer (on or off) until the
// flag is on, and the stored value as it is once it is.
func TestTireLowSwitchOnlyWhileLive(t *testing.T) {
	for _, stored := range []bool{true, false} {
		for _, live := range []bool{false, true} {
			p := prefsFor(&push.Store{TireLowLive: live}, push.Preferences{OnTireLow: stored})
			for _, v := range []any{p, apnsPrefsJSON{prefsJSON: p}} {
				b, err := json.Marshal(v)
				if err != nil {
					t.Fatal(err)
				}
				want := ""
				if live {
					want = `"on_tire_low":false`
					if stored {
						want = `"on_tire_low":true`
					}
				}
				if got := strings.Contains(string(b), `"on_tire_low"`); got != live || !strings.Contains(string(b), want) {
					t.Errorf("stored=%v live=%v: %s", stored, live, b)
				}
			}
		}
	}
}
