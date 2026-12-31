package rivian

import (
	"testing"
	"time"
)

// The sample truck's full drive is long enough for Live to show what it shows on a real one: an arrival estimate (10 miles and 3 points of
// battery in) for most of the way, several efficiency pieces, and a climb.
func TestSimDriveShowsArrivalEfficiencyAndClimb(t *testing.T) {
	c, tl := sampleShared()
	var p simPlan
	var err error
	// The first quiet moment at home with no scheduled drive behind it.
	for at := tl.start.Add(time.Hour); at.Before(tl.start.AddDate(0, 0, 3)); at = at.Add(30 * time.Minute) {
		if p, err = planSim(SimDrive, at); err == nil {
			break
		}
	}
	if err != nil || c == nil {
		t.Fatalf("no moment takes a drive: %v", err)
	}
	for _, seg := range p.segs {
		if seg.kind != segDrive {
			continue
		}
		first, last := seg.frameAt(0), seg.frameAt(seg.frames()-1)
		if mi := last.OdometerMi - first.OdometerMi; mi < 25 {
			t.Errorf("the drive is %.1f mi, want 25 or more", mi)
		}
		lo, hi := first.toState().AltitudeM, first.toState().AltitudeM
		for i := 0; i < seg.frames(); i++ {
			a := seg.frameAt(i).toState().AltitudeM
			lo, hi = min(lo, a), max(hi, a)
		}
		if lo <= 0 || hi-lo < 50 {
			t.Errorf("altitude runs %.0f to %.0f m, want above 0 with 50 m or more of climb", lo, hi)
		}
		return
	}
	t.Fatal("the run has no drive")
}
