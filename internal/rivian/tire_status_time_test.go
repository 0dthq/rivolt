package rivian

import (
	"encoding/json"
	"strings"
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

// The same from the subscription, and both queries ask for the time.
func TestTheTireStatusTimeIsAskedForAndDecoded(t *testing.T) {
	var data vehicleStateData
	frame := `{"vehicleState":{"tirePressureStatusFrontLeft":{"value":"Normal","timeStamp":"2026-04-01T08:00:00Z"},"tirePressureStatusFrontRight":{"value":"Normal","timeStamp":"2026-04-02T08:00:00Z"},"tirePressureStatusRearLeft":{"value":"Normal","timeStamp":"2026-04-03T08:00:00Z"},"tirePressureStatusRearRight":{"value":"Normal","timeStamp":"2026-04-04T08:00:00Z"}}}`
	if err := json.Unmarshal([]byte(frame), &data); err != nil {
		t.Fatal(err)
	}
	for i, at := range stateFromVehicleStateData("v", data).TireStatusAt {
		if at.Day() != i+1 {
			t.Errorf("TireStatusAt[%d] = %v", i, at)
		}
	}
	for name, q := range map[string]string{"query": qVehicleState, "subscription": qVehicleStateSubscription} {
		for _, side := range []string{"FrontLeft", "FrontRight", "RearLeft", "RearRight"} {
			if !strings.Contains(q, "tirePressureStatus"+side+" { timeStamp value }") {
				t.Errorf("%s does not ask when the %s status was said", name, side)
			}
		}
	}
}
