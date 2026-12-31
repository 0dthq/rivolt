package rivian

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// The tests run in fake time (synctest): a loaded machine adds none.

func refused() error { return &ErrRateLimited{RetryAfter: 200 * time.Millisecond} }

// A roll starts every vehicle at once, and our own limiter turns some seeds away for a few hundred milliseconds. The seed is asked
// again, so the new pod does not run on whatever the subscription happens to push.
func TestSeedRefusedByOurOwnLimiterIsAskedAgain(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		m := NewStateMonitor(nil, nil)
		var calls atomic.Int32
		m.restFn = func(context.Context, string) (*State, error) {
			if calls.Add(1) < 3 {
				return nil, refused()
			}
			return &State{VehicleID: "veh", OdometerKm: 42}, nil
		}
		stop := m.seedStart(t.Context(), "veh", true)
		defer stop()
		time.Sleep(time.Minute)
		m.mu.RLock()
		st := m.cache["veh"]
		m.mu.RUnlock()
		if st == nil || st.OdometerKm != 42 || calls.Load() != 3 {
			t.Fatalf("state %+v after %d calls", st, calls.Load())
		}
	})
}

func TestSeedRetryStopsAtAPushedFrame(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		m := NewStateMonitor(nil, nil)
		var calls atomic.Int32
		m.restFn = func(context.Context, string) (*State, error) {
			calls.Add(1)
			return nil, refused()
		}
		stop := m.seedStart(t.Context(), "veh", true)
		defer stop()
		m.mu.Lock()
		m.noteVehicleStateFrameLocked("veh")
		m.mu.Unlock()
		time.Sleep(time.Minute)
		if n := calls.Load(); n != 1 {
			t.Fatalf("%d REST calls after a frame had arrived, want 1", n)
		}
	})
}

// Anything but our own limiter may have reached Rivian, so it is not asked again.
func TestSeedOtherErrorsAreNotRetried(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		m := NewStateMonitor(nil, nil)
		var calls atomic.Int32
		m.restFn = func(context.Context, string) (*State, error) {
			calls.Add(1)
			return nil, errors.New("rivian: INTERNAL_SERVER_ERROR")
		}
		stop := m.seedStart(t.Context(), "veh", true)
		defer stop()
		time.Sleep(time.Minute)
		if n := calls.Load(); n != 1 {
			t.Fatalf("%d REST calls, want 1", n)
		}
	})
}

func TestSeedRetriesAreFew(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		m := NewStateMonitor(nil, nil)
		var calls atomic.Int32
		m.restFn = func(context.Context, string) (*State, error) {
			calls.Add(1)
			return nil, refused()
		}
		stop := m.seedStart(t.Context(), "veh", false)
		defer stop()
		time.Sleep(time.Hour)
		if n := calls.Load(); n != 1+seedRetries {
			t.Fatalf("%d REST calls, want %d", n, 1+seedRetries)
		}
	})
}

// Driving and charging vehicles come back first.
func TestSeedRetryOfAnIdleVehicleComesLater(t *testing.T) {
	second := func(t *testing.T, active bool) (after time.Duration) {
		synctest.Test(t, func(t *testing.T) {
			m := NewStateMonitor(nil, nil)
			start := time.Now()
			var calls atomic.Int32
			m.restFn = func(context.Context, string) (*State, error) {
				if calls.Add(1) == 1 {
					return nil, refused()
				}
				after = time.Since(start)
				return &State{VehicleID: "veh"}, nil
			}
			stop := m.seedStart(t.Context(), "veh", active)
			defer stop()
			time.Sleep(time.Minute)
		})
		return after
	}
	active, idle := second(t, true), second(t, false)
	if active < 200*time.Millisecond || active > 200*time.Millisecond+seedRetryStep {
		t.Errorf("active retried after %v", active)
	}
	if idle < seedIdleDelay {
		t.Errorf("idle retried after %v, want at least %v", idle, seedIdleDelay)
	}
}

// The limiter's own wait is never cut short.
func TestSeedWaitKeepsTheNamedWait(t *testing.T) {
	if d := seedWait(1, time.Minute, true); d < time.Minute {
		t.Fatalf("waits %v, the limiter named a minute", d)
	}
}

func TestSeedReleaseDuringTheWaitEndsTheRetries(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		m := NewStateMonitor(nil, nil)
		var calls atomic.Int32
		m.restFn = func(context.Context, string) (*State, error) {
			calls.Add(1)
			return nil, refused()
		}
		stop := m.seedStart(t.Context(), "veh", true)
		start := time.Now()
		stop()
		if time.Since(start) != 0 {
			t.Error("stop waited for the next try")
		}
		time.Sleep(time.Minute)
		if n := calls.Load(); n != 1 {
			t.Fatalf("%d REST calls after the release, want 1", n)
		}
	})
}

// A retried read that answers after the vehicle was let go writes nothing.
func TestSeedReadAnsweringAfterTheReleaseWritesNothing(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		m := NewStateMonitor(nil, nil)
		ctx, cancel := context.WithCancel(t.Context())
		answer := make(chan struct{})
		var calls atomic.Int32
		m.restFn = func(context.Context, string) (*State, error) {
			if calls.Add(1) == 1 {
				return nil, refused()
			}
			<-answer
			return &State{VehicleID: "veh", Gear: "D", At: time.Now()}, nil
		}
		stop := m.seedStart(ctx, "veh", true)
		time.Sleep(time.Minute) // the retry is now waiting for Rivian
		cancel()
		m.forgetVehicle("veh")
		close(answer)
		stop()
		m.mu.RLock()
		st := m.cache["veh"]
		m.mu.RUnlock()
		if st != nil || m.SessionKind("veh") != "" || !m.SeedReadAt("veh").IsZero() {
			t.Fatalf("after the release: state %+v, session %q, seed time %v", st, m.SessionKind("veh"), m.SeedReadAt("veh"))
		}
	})
}

type refuseNth struct{ n, at int32 }

func (l *refuseNth) Allow(context.Context, string) (bool, time.Duration) {
	return atomic.AddInt32(&l.n, 1) != l.at, time.Millisecond
}

// Rivian rejects the session, we refresh the pair and our limiter refuses the resend: Rivian was already asked, so no retry.
func TestSeedIsNotRetriedOnceARequestHasGoneOut(t *testing.T) {
	var reads atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(string(b), "CreateCSRFToken") {
			_, _ = io.WriteString(w, `{"data":{"createCsrfToken":{"csrfToken":"fresh-c","appSessionToken":"fresh-a"}}}`)
			return
		}
		reads.Add(1)
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = io.WriteString(w, `{"errors":[{"message":"session expired"}]}`)
	}))
	defer server.Close()
	c := NewLive().WithRateLimit(&refuseNth{at: 3}) // the read, the csrf refresh, then the resend
	c.endpoint = server.URL + "/gateway"
	c.userSessionToken, c.appSessionToken, c.csrfToken = "u", "stale-a", "stale-c"

	_, err := c.State(context.Background(), "veh")
	var rl *ErrRateLimited
	if !errors.As(err, &rl) || !rl.Sent || reads.Load() != 1 {
		t.Fatalf("err %v, %d reads: want a refusal marked sent after one read", err, reads.Load())
	}
	if _, again := refusedBeforeSending(err); again {
		t.Fatal("would be asked again")
	}
}

func TestSeedReadTimeIsThisOwnerships(t *testing.T) {
	m := NewStateMonitor(nil, nil)
	m.restFn = func(context.Context, string) (*State, error) { return &State{VehicleID: "veh"}, nil }
	if !m.SeedReadAt("veh").IsZero() {
		t.Fatal("a seed time before any seed")
	}
	m.seedStart(t.Context(), "veh", true)()
	if m.SeedReadAt("veh").IsZero() {
		t.Fatal("no seed time after the seed")
	}
	m.forgetVehicle("veh")
	if !m.SeedReadAt("veh").IsZero() {
		t.Fatal("the seed time survived the release")
	}
}
