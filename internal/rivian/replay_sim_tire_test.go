package rivian

import (
	"context"
	"testing"
	"time"
)

// The sample truck says the chosen word for one wheel and OK for the others, only from the moment it was set, with the truck's own time on it.
func TestSimTireWordsOnTheReplayFrames(t *testing.T) {
	ctx := context.Background()
	store := &memSimStore{}
	now := simStartFor(t, SimDrive)
	ctl := &SimControl{store: store, now: func() time.Time { return now }}
	if _, err := ctl.SetTire(ctx, "rl", "warning_soft", 13*time.Hour); err != nil {
		t.Fatal(err)
	}
	f := testSimFeed(store)
	frames, err := f.frames(ctx, now.Add(-10*time.Minute), now.Add(10*time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	before, after := 0, 0
	for _, st := range frames {
		if st.At.Before(now) {
			before++
			if st.TirePressureStatusRL != "" {
				t.Fatalf("a frame from before the word was set carries %q", st.TirePressureStatusRL)
			}
			continue
		}
		after++
		if st.TirePressureStatusRL != "warning_soft" || st.TirePressureStatusFL != "OK" || st.TirePressureStatusFR != "OK" || st.TirePressureStatusRR != "OK" {
			t.Fatalf("words = %q %q %q %q", st.TirePressureStatusFL, st.TirePressureStatusFR, st.TirePressureStatusRL, st.TirePressureStatusRR)
		}
		if !st.TireStatusAt[2].Equal(st.At.Add(-13*time.Hour)) || !st.TireStatusAt[0].Equal(st.At) {
			t.Fatalf("times = %v for a frame at %v", st.TireStatusAt, st.At)
		}
	}
	if before == 0 || after == 0 {
		t.Fatalf("frames before %d, after %d: the window proves nothing", before, after)
	}
}

func TestSimTireRefusesWhatNoTruckSays(t *testing.T) {
	ctl := NewSimControl(&memSimStore{})
	for _, bad := range [][2]string{{"xx", "OK"}, {"fl", "low"}, {"fl", ""}} {
		if _, err := ctl.SetTire(context.Background(), bad[0], bad[1], 0); err == nil {
			t.Errorf("%v was taken", bad)
		}
	}
}

// Every word the control takes is one the alert understands: each low word reads as low, and "OK" as a fine tire, which is what ends it.
func TestSimTireWordsAreOnesTheAlertReads(t *testing.T) {
	for _, w := range TireLowWords() {
		if !TireStatusLow(w) {
			t.Errorf("%q does not read as low", w)
		}
	}
	if !TireStatusNotLow("OK") {
		t.Error(`"OK" does not read as a fine tire, so the control could not end a warning`)
	}
}
