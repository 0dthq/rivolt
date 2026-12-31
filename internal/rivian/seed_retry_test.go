package rivian

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"
)

// A roll starts every vehicle at once, and our own limiter turns some seeds away for a few hundred milliseconds. The seed is asked
// again, so the new pod does not run on whatever the subscription happens to push.
func TestSeedRefusedByOurOwnLimiterIsAskedAgain(t *testing.T) {
	fastSeedRetries(t)
	m := NewStateMonitor(nil, nil)
	var calls atomic.Int32
	m.restFn = func(context.Context, string) (*State, error) {
		if calls.Add(1) < 3 {
			return nil, &ErrRateLimited{RetryAfter: time.Millisecond}
		}
		return &State{VehicleID: "veh", OdometerKm: 42}, nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	m.seedStart(ctx, "veh", true)

	deadline := time.Now().Add(5 * time.Second)
	for {
		m.mu.RLock()
		st := m.cache["veh"]
		m.mu.RUnlock()
		if st != nil && st.OdometerKm == 42 {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("no state after %d REST calls", calls.Load())
		}
		time.Sleep(time.Millisecond)
	}
}

func fastSeedRetries(t *testing.T) {
	step, idle := seedRetryStep.Load(), seedIdleDelay.Load()
	seedRetryStep.p.Store(new(time.Millisecond))
	seedIdleDelay.p.Store(new(time.Millisecond))
	t.Cleanup(func() { seedRetryStep.p.Store(&step); seedIdleDelay.p.Store(&idle) })
}

func TestSeedRetryStopsAtAPushedFrame(t *testing.T) {
	fastSeedRetries(t)
	m := NewStateMonitor(nil, nil)
	var calls atomic.Int32
	m.restFn = func(context.Context, string) (*State, error) {
		calls.Add(1)
		m.mu.Lock()
		m.noteVehicleStateFrameLocked("veh")
		m.mu.Unlock()
		return nil, &ErrRateLimited{RetryAfter: time.Millisecond}
	}
	m.seedStart(t.Context(), "veh", true)
	time.Sleep(50 * time.Millisecond)
	if n := calls.Load(); n != 1 {
		t.Fatalf("%d REST calls after a frame had arrived, want 1", n)
	}
}

// Anything but our own limiter may have reached Rivian, so it is not asked again.
func TestSeedOtherErrorsAreNotRetried(t *testing.T) {
	fastSeedRetries(t)
	m := NewStateMonitor(nil, nil)
	var calls atomic.Int32
	m.restFn = func(context.Context, string) (*State, error) {
		calls.Add(1)
		return nil, errors.New("rivian: INTERNAL_SERVER_ERROR")
	}
	m.seedStart(t.Context(), "veh", true)
	time.Sleep(50 * time.Millisecond)
	if n := calls.Load(); n != 1 {
		t.Fatalf("%d REST calls, want 1", n)
	}
}

func TestSeedRetriesAreFewAndIdleVehiclesWaitLonger(t *testing.T) {
	fastSeedRetries(t)
	m := NewStateMonitor(nil, nil)
	var calls atomic.Int32
	m.restFn = func(context.Context, string) (*State, error) {
		calls.Add(1)
		return nil, &ErrRateLimited{RetryAfter: time.Millisecond}
	}
	m.seedStart(t.Context(), "veh", true)
	time.Sleep(200 * time.Millisecond)
	if n := calls.Load(); n != 1+seedRetries {
		t.Fatalf("%d REST calls, want %d", n, 1+seedRetries)
	}
	seedIdleDelay.p.Store(new(time.Hour))
	for try := 1; try <= seedRetries; try++ {
		if idle, active := seedWait(try, 0, false), seedWait(try, 0, true); idle < time.Hour || active >= time.Hour {
			t.Fatalf("try %d: idle waits %v, active %v", try, idle, active)
		}
	}
}

func TestSeedReadTimeIsThisOwnerships(t *testing.T) {
	m := NewStateMonitor(nil, nil)
	m.restFn = func(context.Context, string) (*State, error) { return &State{VehicleID: "veh"}, nil }
	if !m.SeedReadAt("veh").IsZero() {
		t.Fatal("a seed time before any seed")
	}
	m.seedStart(t.Context(), "veh", true)
	if m.SeedReadAt("veh").IsZero() {
		t.Fatal("no seed time after the seed")
	}
	m.forgetVehicle("veh")
	if !m.SeedReadAt("veh").IsZero() {
		t.Fatal("the seed time survived the release")
	}
}
