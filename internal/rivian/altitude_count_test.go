package rivian

import (
	"context"
	"testing"
	"time"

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

// scriptedLookup has no altitude for the first point it is asked about and has one after, as a tile being fetched does.
type scriptedLookup struct{ asked int }

func (l *scriptedLookup) Lookup(_, _ float64) (float64, bool) {
	l.asked++
	return 100, l.asked > 1
}

func recordTwo(m *StateMonitor, sim bool) {
	start := time.Now().Add(-time.Hour)
	for i := range 2 {
		m.recordFrame(context.Background(), "v1", nil, &State{VehicleID: "v1", At: start.Add(time.Duration(i) * time.Minute), Gear: "D",
			Latitude: 39.7, Longitude: -105 + float64(i)/1000, SpeedKph: 60, AltitudeM: 250, SampleAltitude: sim}, false)
	}
	m.flushCatchup("v1")
}

func TestRecordedFramesAreCountedAndASimulatedDriveKeepsOneSource(t *testing.T) {
	for _, sim := range []bool{false, true} {
		got := map[string]int{}
		SetAltitudeObserver(func(result string) { got[result]++ })
		t.Cleanup(func() { SetAltitudeObserver(nil) })
		m, log := newCatchupMonitor(&scriptedSource{})
		m.quietHooks.Store(true)
		m.SetElevationLookup(&scriptedLookup{})
		recordTwo(m, sim)
		var rows []samples.Sample
		for _, b := range log.batches {
			rows = append(rows, b...)
		}
		if len(rows) != 2 {
			t.Fatalf("sim=%v: %d rows, want 2", sim, len(rows))
		}
		if !sim {
			// The truck's own figure is never stored, and the lookup's miss and hit are both counted.
			if rows[0].AltitudeM != nil || rows[1].AltitudeM == nil || *rows[1].AltitudeM != 100 {
				t.Errorf("truck rows: %v %v", rows[0].AltitudeM, rows[1].AltitudeM)
			}
			if got["missing"] != 1 || got["present"] != 1 {
				t.Errorf("truck counts = %v", got)
			}
			continue
		}
		if rows[0].AltitudeM == nil || rows[1].AltitudeM == nil || *rows[0].AltitudeM != 250 || *rows[1].AltitudeM != 250 {
			t.Errorf("simulated rows: %v %v, want 250 both", rows[0].AltitudeM, rows[1].AltitudeM)
		}
		if len(got) != 0 {
			t.Errorf("a simulated drive was counted: %v", got)
		}
	}
}
