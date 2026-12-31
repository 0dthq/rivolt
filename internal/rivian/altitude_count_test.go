package rivian

import (
	"testing"

	"github.com/apohor/rivolt/internal/samples"
)

// Only a moving sample with a position says anything about a missing altitude.
func TestMovingSamplesAreCountedByAltitude(t *testing.T) {
	got := map[string]int{}
	SetAltitudeObserver(func(result string) { got[result]++ })
	t.Cleanup(func() { SetAltitudeObserver(nil) })

	alt := 12.0
	noteMovingAltitude(samples.Sample{Lat: 39.7, Lon: -105, SpeedMph: 40, AltitudeM: &alt})
	noteMovingAltitude(samples.Sample{Lat: 39.7, Lon: -105, SpeedMph: 40})
	noteMovingAltitude(samples.Sample{Lat: 39.7, Lon: -105, SpeedMph: 40})
	noteMovingAltitude(samples.Sample{Lat: 39.7, Lon: -105}) // parked
	noteMovingAltitude(samples.Sample{SpeedMph: 40})         // no position
	if got["present"] != 1 || got["missing"] != 2 || len(got) != 2 {
		t.Fatalf("counts = %v, want present 1, missing 2", got)
	}
}
