package rivian

import (
	"context"
	"sync/atomic"
	"testing"
	"time"
)

// A roll starts every vehicle at once, and our own limiter turns some seeds away for a few hundred milliseconds. The seed is asked
// again, so the new pod does not run on whatever the subscription happens to push.
func TestSeedRefusedByOurOwnLimiterIsAskedAgain(t *testing.T) {
	step := seedRetryStep.Load()
	seedRetryStep.p.Store(new(time.Millisecond))
	t.Cleanup(func() { seedRetryStep.p.Store(&step) })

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
	m.seedStart(ctx, "veh")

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
