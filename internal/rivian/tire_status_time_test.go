package rivian

import (
	"testing"
	"time"
)

// Each status word keeps the time Rivian gave it, through a later frame that does not name it.
func TestATireStatusKeepsItsOwnTimeThroughAMerge(t *testing.T) {
	old, now := tireStatusAt("2026-12-01T08:00:00Z", "", "", ""), tireStatusAt("", "2026-12-30T08:00:00Z", "", "")
	if old[0].IsZero() || !old[1].IsZero() {
		t.Fatalf("parsed %v", old)
	}
	got := mergeState(&State{TirePressureStatusFL: "warning_soft", TireStatusAt: old}, &State{At: time.Now(), TirePressureStatusFR: "normal", TireStatusAt: now})
	if !got.TireStatusAt[0].Equal(old[0]) || !got.TireStatusAt[1].Equal(now[1]) {
		t.Errorf("merged %v", got.TireStatusAt)
	}
}
