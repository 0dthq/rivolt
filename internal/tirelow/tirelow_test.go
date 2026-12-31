package tirelow

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/rivian"
)

type fakeSource struct {
	vs       []Vehicle
	st       *rivian.State
	at       time.Time
	claims   [][]string
	claimOK  bool
	allAsked []bool
}

func (f *fakeSource) Vehicles(_ context.Context, all bool) ([]Vehicle, error) {
	f.allAsked = append(f.allAsked, all)
	return f.vs, nil
}
func (f *fakeSource) Latest(uuid.UUID, string) (*rivian.State, time.Time) {
	return f.st, f.at
}
func (f *fakeSource) Claim(_ context.Context, _, _ uuid.UUID, _ time.Time, wheels []string) (bool, error) {
	f.claims = append(f.claims, wheels)
	return f.claimOK, nil
}
func (f *fakeSource) Prune(context.Context, time.Time) (int64, error) { return 0, nil }

type rig struct {
	t     *testing.T
	src   *fakeSource
	job   *Job
	now   time.Time
	sent  [][]string
	punct [][]string
	// undated leaves a state without status times, as Rivian gave none.
	undated bool
}

func newRig(t *testing.T) *rig {
	r := &rig{t: t, now: time.Date(2026, 10, 24, 8, 0, 0, 0, time.UTC)}
	r.src = &fakeSource{vs: []Vehicle{{UserID: uuid.New(), VehicleID: uuid.New(), RivianID: "r", Model: "R1S"}}, claimOK: true}
	r.job = &Job{
		Source: r.src,
		Live:   true,
		Now:    func() time.Time { return r.now },
		Deliver: func(_ context.Context, _ uuid.UUID, _ string, low, puncture []string) error {
			r.sent = append(r.sent, append(append([]string{}, low...), puncture...))
			r.punct = append(r.punct, puncture)
			return nil
		},
	}
	return r
}

// tick moves the clock by d and ticks with this state, fresh as of now unless stale is set.
func (r *rig) tick(d time.Duration, st rivian.State, stale bool) {
	r.now = r.now.Add(d)
	if st.TireStatusAt == ([4]time.Time{}) && !r.undated { // Rivian said the words just now
		st.TireStatusAt = [4]time.Time{r.now, r.now, r.now, r.now}
	}
	r.src.st = &st
	r.src.at = r.now
	if stale {
		r.src.at = r.now.Add(-time.Hour)
	}
	r.job.Tick(context.Background())
}

func state(gear string, fl, fr, rl, rr string) rivian.State {
	return rivian.State{Gear: gear, TirePressureStatusFL: fl, TirePressureStatusFR: fr, TirePressureStatusRL: rl, TirePressureStatusRR: rr}
}

func TestAlertsOnlyAfterTheTruckHasSaidLowForThirtyMinutesInPark(t *testing.T) {
	r := newRig(t)
	low := state("P", "Warning_Soft", "Normal", "Normal", "Normal")
	r.tick(0, low, false)
	r.tick(29*time.Minute, low, false)
	if len(r.sent) != 0 {
		t.Fatalf("alerted after 29 minutes: %v", r.sent)
	}
	r.tick(time.Minute, low, false)
	if len(r.sent) != 1 || len(r.sent[0]) != 1 || r.sent[0][0] != "fl" {
		t.Fatalf("sent = %v, want the front left once", r.sent)
	}
	// Once: later ticks add nothing.
	r.tick(time.Minute, low, false)
	r.tick(time.Hour, low, false)
	if len(r.sent) != 1 || len(r.src.claims) != 1 {
		t.Errorf("repeated: sent %v, claims %v", r.sent, r.src.claims)
	}
}

func TestNeverWhileNotInParkAndNeverOnOurOwnFloor(t *testing.T) {
	r := newRig(t)
	r.tick(0, state("D", "Warning_Soft", "Normal", "Normal", "Normal"), false)
	r.tick(time.Hour, state("D", "Warning_Soft", "Normal", "Normal", "Normal"), false)
	if len(r.sent) != 0 {
		t.Fatalf("alerted in D: %v", r.sent)
	}
	// Parked now, the clock has run in the meantime: it alerts at once.
	r.tick(time.Minute, state("P", "Warning_Soft", "Normal", "Normal", "Normal"), false)
	if len(r.sent) != 1 {
		t.Fatalf("a long-low wheel parked at last did not alert: %v", r.sent)
	}
	// A low pressure number with a normal status is not low: only the truck's word counts.
	r2 := newRig(t)
	s := state("P", "Normal", "Normal", "Normal", "Normal")
	s.TirePressureFLBar, s.TirePressureFRBar = 1.2, 1.2
	r2.tick(0, s, false)
	r2.tick(2*time.Hour, s, false)
	if len(r2.sent) != 0 {
		t.Errorf("alerted on a pressure the truck calls normal: %v", r2.sent)
	}
}

func TestUnknownAndMissingWordsNeverAlertAndNeverClear(t *testing.T) {
	r := newRig(t)
	r.tick(0, state("P", "Mystery", "", "", ""), false)
	r.tick(time.Hour, state("P", "Mystery", "", "", ""), false)
	if len(r.sent) != 0 {
		t.Fatalf("alerted on a word with no claim: %v", r.sent)
	}
	// A wheel low, then a frame that says nothing about it: the clock keeps running.
	r = newRig(t)
	r.tick(0, state("P", "Warning_Soft", "", "", ""), false)
	r.tick(20*time.Minute, state("P", "Mystery", "", "", ""), false)
	r.tick(11*time.Minute, state("P", "Warning_Soft", "", "", ""), false)
	if len(r.sent) != 1 {
		t.Errorf("an unfamiliar word reset the clock: %v", r.sent)
	}
}

func TestAStaleStateSaysNothingAndTheClockSurvivesAGap(t *testing.T) {
	r := newRig(t)
	low := state("P", "Warning_Soft", "Normal", "Normal", "Normal")
	r.tick(0, low, false)
	// The truck sleeps for hours: stale states count as neither low nor fine, and trigger nothing.
	r.tick(2*time.Hour, low, true)
	if len(r.sent) != 0 {
		t.Fatalf("a stale state alerted: %v", r.sent)
	}
	// It wakes, still low on a fresh frame, parked: low since long ago, no fresh "not low" in between: alert.
	r.tick(time.Minute, low, false)
	if len(r.sent) != 1 {
		t.Errorf("the common case (low overnight, woken) did not alert: %v", r.sent)
	}
}

func TestAFreshNormalResetsTheThirtyMinutes(t *testing.T) {
	r := newRig(t)
	low, ok := state("P", "Warning_Soft", "Normal", "Normal", "Normal"), state("P", "Normal", "Normal", "Normal", "Normal")
	r.tick(0, low, false)
	r.tick(25*time.Minute, ok, false)
	r.tick(time.Minute, low, false) // low again: the clock starts over
	r.tick(20*time.Minute, low, false)
	if len(r.sent) != 0 {
		t.Fatalf("alerted 20 minutes after the wheel was last fine: %v", r.sent)
	}
	r.tick(10*time.Minute, low, false)
	if len(r.sent) != 1 {
		t.Errorf("sent = %v, want one alert after a full 30 minutes", r.sent)
	}
}

func TestAFlickerDoesNotMakeANewAlertButTwelveHoursOfNormalEndsTheEpisode(t *testing.T) {
	r := newRig(t)
	low, ok := state("P", "Warning_Soft", "Normal", "Normal", "Normal"), state("P", "Normal", "Normal", "Normal", "Normal")
	r.tick(0, low, false)
	r.tick(31*time.Minute, low, false)
	if len(r.sent) != 1 {
		t.Fatalf("setup: %v", r.sent)
	}
	// Normal for a while, then low again for 30 minutes: the same episode, no second alert.
	for i := 0; i < 10; i++ {
		r.tick(time.Minute, ok, false)
	}
	r.tick(time.Minute, low, false)
	r.tick(31*time.Minute, low, false)
	if len(r.sent) != 1 {
		t.Fatalf("a flicker made a second alert: %v", r.sent)
	}
	// 12 hours of back-to-back fresh Normal ends the episode; the wheel can then alert again (the database cooldown is
	// what keeps it quiet within a week, and the fake source grants the claim).
	for i := 0; i < 12*60+1; i++ {
		r.tick(time.Minute, ok, false)
	}
	r.tick(time.Minute, low, false)
	r.tick(31*time.Minute, low, false)
	if len(r.sent) != 2 {
		t.Errorf("sent = %v, want a second alert in a new episode", r.sent)
	}
}

func TestAGapWithNoFramesNeverCountsAsNormal(t *testing.T) {
	r := newRig(t)
	low, ok := state("P", "Warning_Soft", "Normal", "Normal", "Normal"), state("P", "Normal", "Normal", "Normal", "Normal")
	r.tick(0, low, false)
	r.tick(31*time.Minute, low, false)
	// One fresh Normal, then 13 hours with no fresh frame, then Normal again: only the two instants count, not the gap.
	r.tick(time.Minute, ok, false)
	r.tick(13*time.Hour, ok, true)
	r.tick(time.Minute, ok, false)
	r.tick(time.Minute, low, false)
	r.tick(31*time.Minute, low, false)
	if len(r.sent) != 1 {
		t.Errorf("a gap ended the episode: %v", r.sent)
	}
}

func TestASecondWheelAlertsAgainAndAlreadyCoveredWheelsDoNot(t *testing.T) {
	r := newRig(t)
	r.tick(0, state("P", "Warning_Soft", "Normal", "Normal", "Normal"), false)
	r.tick(31*time.Minute, state("P", "Warning_Soft", "Normal", "Normal", "Normal"), false)
	// Another wheel goes low inside the cooldown: after its own 30 minutes, an alert naming both.
	both := state("P", "Warning_Soft", "Normal", "Normal", "Warning_Soft")
	r.tick(time.Minute, both, false)
	r.tick(31*time.Minute, both, false)
	if len(r.sent) != 2 || len(r.sent[1]) != 2 || r.sent[1][0] != "fl" || r.sent[1][1] != "rr" {
		t.Fatalf("sent = %v, want the front left, then the front left and rear right", r.sent)
	}
	// When the database says a recent alert already covers it (another pod, a restart), nothing is sent and it is not
	// claimed again every tick.
	r2 := newRig(t)
	r2.src.claimOK = false
	low := state("P", "Warning_Soft", "Normal", "Normal", "Normal")
	r2.tick(0, low, false)
	r2.tick(31*time.Minute, low, false)
	r2.tick(time.Minute, low, false)
	r2.tick(time.Minute, low, false)
	if len(r2.sent) != 0 || len(r2.src.claims) != 1 {
		t.Errorf("sent %v, claims %v: want no send and one claim", r2.sent, r2.src.claims)
	}
}

func TestThisPodNotRunningTheVehicleDoesNothing(t *testing.T) {
	r := newRig(t)
	r.job.Tick(context.Background()) // Latest is nil
	r.tick(time.Hour, state("P", "Warning_Soft", "", "", ""), false)
	r.src.st = nil
	r.job.Tick(context.Background())
	if len(r.sent) != 0 {
		t.Errorf("sent = %v", r.sent)
	}
}

// The dry run: the whole path for every account's truck, but no marker and no push; each would-be push is counted once, by the low
// word only. Switching Live on afterwards sends for real.
func TestTheDryRunCountsEachEpisodeOnceAndSendsNothing(t *testing.T) {
	r := newRig(t)
	r.job.Live = false
	var classes []string
	r.job.WouldSend = func(c string) { classes = append(classes, c) }
	low := state("P", "Warning_Hard", "Normal", "Normal", "Normal")
	r.tick(0, low, false)
	r.tick(29*time.Minute, low, false)
	if len(classes) != 0 {
		t.Fatalf("counted before 30 minutes: %v", classes)
	}
	r.tick(time.Minute, low, false)
	r.tick(time.Minute, low, false)
	r.tick(time.Hour, low, false)
	if len(classes) != 1 || classes[0] != "warning_hard" {
		t.Errorf("would_send classes = %v, want exactly [warning_hard]", classes)
	}
	if len(r.sent) != 0 || len(r.src.claims) != 0 {
		t.Errorf("the dry run pushed %v or wrote a marker %v", r.sent, r.src.claims)
	}
	for _, all := range r.src.allAsked {
		if !all {
			t.Fatal("the dry run asked only for opted-in trucks; it must see every account's")
		}
	}
	// An unknown word never counts either.
	r2 := newRig(t)
	r2.job.Live = false
	n := 0
	r2.job.WouldSend = func(string) { n++ }
	odd := state("P", "Squishy", "Normal", "Normal", "Normal")
	r2.tick(0, odd, false)
	r2.tick(time.Hour, odd, false)
	if n != 0 {
		t.Errorf("an unknown word counted %d times", n)
	}
}

func TestLiveAsksOnlyForTrucksWhoseOwnerTurnedItOn(t *testing.T) {
	r := newRig(t)
	r.tick(0, state("P", "Normal", "Normal", "Normal", "Normal"), false)
	for _, all := range r.src.allAsked {
		if all {
			t.Fatal("the live job asked for every account's trucks")
		}
	}
}

// A puncture warning is named as such; a low-pressure wheel in the same episode keeps its own wording.
func TestAPunctureWarningIsDeliveredSeparatelyFromLowPressure(t *testing.T) {
	r := newRig(t)
	both := state("P", "Warning_Soft", "Normal", "Normal", "WARNING_PUNCTURE")
	r.tick(0, both, false)
	r.tick(31*time.Minute, both, false)
	if len(r.sent) != 1 || strings.Join(r.punct[0], ",") != "rr" || strings.Join(r.sent[0], ",") != "fl,rr" {
		t.Errorf("sent %v, puncture %v; want fl as low pressure and rr as the puncture", r.sent, r.punct)
	}
}

// A truck that moves to another copy (Latest is nil here) starts its clocks again when it comes back: what this copy saw before says nothing
// about the time between, so it neither alerts at once nor stays silent about a new low.
func TestAMovedTruckStartsItsClocksAgain(t *testing.T) {
	low := state("P", "Warning_Soft", "Normal", "Normal", "Normal")
	away := func(r *rig) {
		r.now = r.now.Add(48 * time.Hour)
		r.src.st, r.src.at = nil, time.Time{}
		r.job.Tick(context.Background())
	}
	r := newRig(t)
	r.tick(0, low, false)
	away(r)
	r.tick(time.Minute, low, false)
	if len(r.sent) != 0 {
		t.Fatalf("alerted without 30 minutes of low: %v", r.sent)
	}
	r.tick(30*time.Minute, low, false)
	if len(r.sent) != 1 {
		t.Fatalf("sent = %v, want one after 30 minutes back", r.sent)
	}
	away(r)
	r.tick(time.Minute, low, false)
	r.tick(30*time.Minute, low, false)
	if len(r.sent) != 2 {
		t.Errorf("sent = %v, want the new low claimed again (the marker decides about a repeat)", r.sent)
	}
}

// Two tires that drop a minute apart are one notice; one that drops ten minutes later is its own.
func TestWheelsThatDropTogetherMakeOneAlert(t *testing.T) {
	one := state("P", "Normal", "Normal", "Warning_Soft", "Normal")
	two := state("P", "Warning_Soft", "Normal", "Warning_Soft", "Normal")
	r := newRig(t)
	r.tick(0, one, false)
	r.tick(time.Minute, two, false)
	r.tick(29*time.Minute, two, false)
	r.tick(time.Minute, two, false)
	if len(r.sent) != 1 || strings.Join(r.sent[0], ",") != "fl,rl" {
		t.Fatalf("sent = %v, want one alert for fl and rl", r.sent)
	}
	late := newRig(t)
	late.tick(0, one, false)
	late.tick(10*time.Minute, two, false)
	late.tick(20*time.Minute, two, false)
	if len(late.sent) != 1 || strings.Join(late.sent[0], ",") != "rl" {
		t.Fatalf("sent = %v, want rl alone first", late.sent)
	}
}

// Switch-on with a sleeping truck that reported low weeks ago: the state is stamped fresh (start, reconnect), the word is not.
func TestAnOldLowUnderAFreshStateSendsNothing(t *testing.T) {
	for name, age := range map[string]time.Duration{"weeks old": 21 * 24 * time.Hour, "just past the limit": EndAfter + time.Minute, "no time at all": -1} {
		r := newRig(t)
		st := state("P", "warning_soft", "normal", "normal", "normal")
		if age < 0 {
			r.undated = true
		} else {
			said := r.now.Add(-age)
			st.TireStatusAt = [4]time.Time{said, said, said, said}
		}
		for range 45 {
			r.tick(time.Minute, st, false)
		}
		if len(r.sent) != 0 {
			t.Errorf("%s: sent %v", name, r.sent)
		}
	}
}

// Each wheel goes by its own time: an old low on one does not hide, or lend its age to, a fresh low on another.
func TestEachWheelGoesByItsOwnTime(t *testing.T) {
	for i, pos := range Positions {
		r := newRig(t)
		st := state("P", "warning_soft", "warning_soft", "warning_soft", "warning_soft")
		old := r.now.Add(-EndAfter * 2)
		st.TireStatusAt = [4]time.Time{old, old, old, old}
		st.TireStatusAt[i] = r.now.Add(time.Hour) // stays within the limit through the ticks
		for range 45 {
			r.tick(time.Minute, st, false)
		}
		if len(r.sent) != 1 || len(r.sent[0]) != 1 || r.sent[0][0] != pos {
			t.Errorf("fresh %s: sent %v", pos, r.sent)
		}
	}
}

// "OK" is what trucks send for a fine tire: a wheel that was low for a moment and then reads "OK" is not low any more.
func TestTheTrucksOKResetsTheThirtyMinutes(t *testing.T) {
	r := newRig(t)
	r.tick(0, state("P", "warning_soft", "OK", "OK", "OK"), false)
	r.tick(time.Minute, state("P", "OK", "OK", "OK", "OK"), false)
	r.tick(31*time.Minute, state("P", "OK", "OK", "OK", "OK"), false)
	if len(r.sent) != 0 {
		t.Errorf("alerted on a wheel the truck calls OK: %v", r.sent)
	}
}
