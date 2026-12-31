package rivian

import (
	"context"
	"testing"
	"time"
)

// The admin's full drive is long enough for Live to show what it shows on a real one: an arrival estimate (10 miles and 3 points of battery
// in) for most of the way, several efficiency pieces, and a climb.
func TestLongSimDriveShowsArrivalEfficiencyAndClimb(t *testing.T) {
	ctx := context.Background()
	store := &memSimStore{}
	c := NewSimControl(store)
	at := simStartFor(t, SimDriveLong)
	c.now = func() time.Time { return at.Add(-simLead - sampleAwakeStep) }
	run, err := c.Start(ctx, SimDrive, SimOpts{})
	if err != nil {
		t.Fatal(err)
	}
	if run.Kind != SimDriveLong {
		t.Fatalf("the full drive is booked as %s", run.Kind)
	}
	if d := run.End.Sub(run.Start); d < 35*time.Minute || d > 45*time.Minute {
		t.Errorf("run lasts %s, want 35-45 min", d)
	}
	if run.AddedMi < 25 {
		t.Errorf("the drive is %.1f mi, want 25 or more", run.AddedMi)
	}
	frames := testSimFeed(store).withSim(ctx, run.Start, run.End, nil)
	lo, hi := 1e9, 0.0
	var prev State
	for _, st := range frames {
		if st.Gear != "D" {
			continue
		}
		if !st.SampleAltitude || st.AltitudeM <= 0 {
			t.Fatalf("%s: a drive frame without its altitude", st.At)
		}
		// Gentle: the sample's energy is worked out for a flat road, so the hills must not be ones that would cost much.
		if run := haversineMeters(prev.Latitude, prev.Longitude, st.Latitude, st.Longitude); prev.AltitudeM > 0 && run > 50 {
			if grade := (st.AltitudeM - prev.AltitudeM) / run; grade > 0.03 || grade < -0.03 {
				t.Fatalf("%s: a %.0f %% grade", st.At, grade*100)
			}
		}
		prev = st
		lo, hi = min(lo, st.AltitudeM), max(hi, st.AltitudeM)
	}
	if hi-lo < 40 {
		t.Errorf("altitude runs %.0f to %.0f m, want 40 m or more of climb", lo, hi)
	}
}

// A run already stored keeps the plan it was booked with, so its end and miles still fit its frames.
func TestAStoredFullDriveKeepsItsRoad(t *testing.T) {
	p, err := planSim(SimDrive, simStartFor(t, SimDrive))
	if err != nil {
		t.Fatal(err)
	}
	if p.errandName != "Santa Anita Park" {
		t.Errorf("a stored drive now goes to %s", p.errandName)
	}
}

// The recorder keeps a simulated drive's altitude where the terrain lookup has none, and never takes a truck's own figure.
func TestOnlyASampleAltitudeIsStored(t *testing.T) {
	sim := mergeState(&State{AltitudeM: 10}, &State{AltitudeM: 250, SampleAltitude: true})
	if got := storedAltitude(nil, sim); got == nil || *got != 250 {
		t.Errorf("sample altitude not stored: %v", got)
	}
	if got := storedAltitude(nil, mergeState(sim, &State{AltitudeM: 300})); got != nil {
		t.Errorf("a truck's own altitude was stored: %v", *got)
	}
}

// The sample a recorded frame writes carries that altitude.
func TestRecordedSampleCarriesTheSimAltitude(t *testing.T) {
	m, log := newCatchupMonitor(&scriptedSource{})
	m.quietHooks.Store(true)
	m.recordFrame(context.Background(), "demo-1", nil, &State{VehicleID: "demo-1", At: time.Now(), Gear: "D", AltitudeM: 250, SampleAltitude: true}, false)
	m.flushCatchup("demo-1")
	if len(log.batches) != 1 || len(log.batches[0]) != 1 || log.batches[0][0].AltitudeM == nil || *log.batches[0][0].AltitudeM != 250 {
		t.Fatalf("recorded samples: %+v", log.batches)
	}
}
