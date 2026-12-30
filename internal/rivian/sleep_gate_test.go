package rivian

import (
	"bytes"
	"context"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type recordingObserver struct {
	mu     sync.Mutex
	failed []bool
}

func (o *recordingObserver) OnSleepEnded(_ string, _ time.Duration, failed bool) {
	o.mu.Lock()
	o.failed = append(o.failed, failed)
	o.mu.Unlock()
}

func (o *recordingObserver) outcomes() []bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	return append([]bool(nil), o.failed...)
}

// gateHarness runs sleepGate against a hand-driven power state and
// records every awake-worker context it launches.
type gateHarness struct {
	t    *testing.T
	m    *StateMonitor
	logs *syncBuffer
	obs  *recordingObserver

	mu   sync.Mutex
	ctxs []context.Context
}

type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *syncBuffer) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}

func newGateHarness(t *testing.T, safe bool) *gateHarness {
	t.Helper()
	oldTick, oldMax := sleepGateTick.Load(), failedSleepMax
	sleepGateTick.Store(2 * time.Millisecond)
	failedSleepMax = 200 * time.Millisecond
	t.Cleanup(func() { sleepGateTick.Store(oldTick); failedSleepMax = oldMax })

	logs := &syncBuffer{}
	h := &gateHarness{
		t:    t,
		logs: logs,
		obs:  &recordingObserver{},
		m:    NewStateMonitor(NewLive(), slog.New(slog.NewTextHandler(logs, nil))),
	}
	h.m.SetSleepSafe(func(string) bool { return safe })
	h.m.SetSleepObserver(h.obs)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	h.setPower("ready")
	go h.m.sleepGate(ctx, "veh-1", func(wctx context.Context) {
		h.mu.Lock()
		h.ctxs = append(h.ctxs, wctx)
		h.mu.Unlock()
	})
	h.waitFor("first worker start", func() bool { return h.starts() == 1 })
	return h
}

func (h *gateHarness) setPower(ps string) {
	h.m.mu.Lock()
	h.m.cache["veh-1"] = &State{PowerState: ps}
	h.m.mu.Unlock()
}

func (h *gateHarness) starts() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.ctxs)
}

func (h *gateHarness) latestRunning() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.ctxs[len(h.ctxs)-1].Err() == nil
}

// shortSleep puts the car to sleep briefly and wakes it to wake, until
// the gate has timed that sleep (the want-th outcome). The gate ticks
// every millisecond, but on a loaded machine it may not run inside a
// 10-ms sleep, so a missed sleep is simply tried again.
func (h *gateHarness) shortSleep(wake string, want int) {
	h.t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for len(h.obs.outcomes()) < want {
		if time.Now().After(deadline) {
			h.t.Fatalf("timed out waiting for sleep %d to be observed", want)
		}
		h.setPower("sleep")
		time.Sleep(10 * time.Millisecond)
		h.setPower(wake)
		for end := time.Now().Add(100 * time.Millisecond); time.Now().Before(end) && len(h.obs.outcomes()) < want; {
			time.Sleep(time.Millisecond)
		}
	}
}

func (h *gateHarness) waitFor(what string, cond func() bool) {
	h.t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			h.t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(time.Millisecond)
	}
}

// A sleep-safe vehicle parks its workers when it sleeps and restarts
// them on the next non-sleep state.
func TestSleepGateParksAndResumes(t *testing.T) {
	h := newGateHarness(t, true)

	h.setPower("sleep")
	h.waitFor("workers parked", func() bool { return !h.latestRunning() })

	h.setPower("standby")
	h.waitFor("workers resumed", func() bool { return h.starts() == 2 && h.latestRunning() })
	// The resume log can land just after the workers restart; wait for
	// it rather than racing it (flaked on CI).
	h.waitFor("resume log", func() bool {
		return strings.Contains(h.logs.String(), "sleep-safe: resumed subscriptions")
	})
}

// Without sleep-safe the gate never touches the workers, but still
// times sleeps: a short one is failed, a long one lasted.
func TestSleepGateObservesWithoutParking(t *testing.T) {
	h := newGateHarness(t, false)

	h.shortSleep("standby", 1)

	h.setPower("sleep")
	time.Sleep(failedSleepMax + 50*time.Millisecond)
	h.setPower("ready")
	h.waitFor("long sleep observed", func() bool { return len(h.obs.outcomes()) == 2 })

	if got := h.obs.outcomes(); !got[0] || got[1] {
		t.Errorf("outcomes = %v, want [failed=true failed=false]", got)
	}
	if h.starts() != 1 || !h.latestRunning() {
		t.Errorf("workers touched without sleep-safe: starts=%d running=%v", h.starts(), h.latestRunning())
	}
}

// Three failed sleeps inside the window raise the can't-sleep warning
// exactly once.
func TestSleepGateWarnsOnSleepLoop(t *testing.T) {
	h := newGateHarness(t, false)
	for i := 0; i < sleepLoopThreshold+1; i++ {
		h.shortSleep("standby", i+1)
	}
	if n := strings.Count(h.logs.String(), "vehicle can't stay asleep"); n != 1 {
		t.Errorf("warnings = %d, want 1:\n%s", n, h.logs.String())
	}
}

func (h *gateHarness) setState(st State) {
	h.m.mu.Lock()
	h.m.cache["veh-1"] = &st
	h.m.mu.Unlock()
}

// A truck can report "sleep" while energy flows or while it already has a drive gear. Parking then would lose the charging-session
// feed or the drive's first samples.
func TestSleepGateNeverParksWhileChargingOrDriving(t *testing.T) {
	for name, st := range map[string]State{
		"charger status connected_charging": {PowerState: "sleep", ChargerStatus: "chrgr_sts_connected_charging"},
		"charging_active, not yet plugged":  {PowerState: "sleep", ChargerState: "charging_active"},
		"R2: power and no charger status":   {PowerState: "sleep", ChargerState: "charging_connecting", ChargerPowerKW: 7},
		"gear D":                            {PowerState: "sleep", Gear: "D"},
	} {
		t.Run(name, func(t *testing.T) {
			h := newGateHarness(t, true)
			h.setState(st)
			time.Sleep(50 * time.Millisecond)
			if h.starts() != 1 || !h.latestRunning() {
				t.Errorf("parked: starts=%d running=%v", h.starts(), h.latestRunning())
			}
		})
	}
}

// The charge that starts while the workers are parked brings them back, though the truck still says sleep. Plugged and waiting
// for the schedule is an ordinary sleep.
func TestSleepGateResumesWhenAChargeStartsInSleep(t *testing.T) {
	h := newGateHarness(t, true)
	h.setState(State{PowerState: "sleep", ChargerStatus: "chrgr_sts_connected_no_chrg", ChargerState: "charging_scheduled"})
	h.waitFor("workers parked while plugged and waiting", func() bool { return !h.latestRunning() })
	h.setState(State{PowerState: "sleep", ChargerStatus: "chrgr_sts_connected_charging", ChargerState: "charging_active"})
	h.waitFor("workers resumed for the charge", func() bool { return h.starts() == 2 && h.latestRunning() })
}

// A dead vehicleState socket during a parked sleep would otherwise hide a drive until the truck happened to be seen again.
func TestSleepGateSafetyPollWhileParked(t *testing.T) {
	var nowMu sync.Mutex
	now := time.Date(2026, 10, 15, 2, 0, 0, 0, time.UTC)
	old := restQuietNow.Load()
	restQuietNow.Store(func() time.Time { nowMu.Lock(); defer nowMu.Unlock(); return now })
	t.Cleanup(func() { restQuietNow.Store(old) })

	h := newGateHarness(t, true)
	var calls atomic.Int32
	h.m.restFn = func(ctx context.Context, vid string) (*State, error) {
		calls.Add(1)
		return &State{VehicleID: vid, PowerState: "ready", Gear: "D"}, nil
	}
	h.setPower("sleep")
	h.waitFor("workers parked", func() bool { return !h.latestRunning() })
	waitQuietStretch(t, h.m)
	if calls.Load() != 0 {
		t.Fatalf("REST calls %d right after parking, want none", calls.Load())
	}
	nowMu.Lock()
	now = now.Add(restQuietMaxSilence)
	nowMu.Unlock()
	h.waitFor("safety poll", func() bool { return calls.Load() == 1 })
	h.waitFor("workers resumed on the poll's answer", func() bool { return h.starts() == 2 && h.latestRunning() })
}

// The quiet stretch starts on a tick after parking; a test moves the clock only once it has.
func waitQuietStretch(t *testing.T, m *StateMonitor) {
	t.Helper()
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(time.Millisecond) {
		m.mu.Lock()
		_, ok := m.restQuietSince["veh-1"]
		m.mu.Unlock()
		if ok {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("no quiet stretch started")
		}
	}
}

// Charger states stick for hours after an unplug or a finished charge; neither may keep a truck from parking all night.
func TestSleepGateParksOnAStickyChargerState(t *testing.T) {
	for name, st := range map[string]State{
		"charging_active, reported unplugged": {PowerState: "sleep", ChargerState: "charging_active", ChargerStatus: "chrgr_sts_not_connected"},
		"finished, status still charging":     {PowerState: "sleep", ChargerState: "charging_complete", ChargerStatus: "chrgr_sts_connected_charging"},
		"waiting, status still charging":      {PowerState: "sleep", ChargerState: "charging_scheduled", ChargerStatus: "chrgr_sts_connected_charging"},
	} {
		t.Run(name, func(t *testing.T) {
			h := newGateHarness(t, true)
			h.setState(st)
			h.waitFor("workers parked", func() bool { return !h.latestRunning() })
		})
	}
}

// With the socket dead the cache keeps saying "sleep, P", and REST is folded under it. The poll's own answer must bring the
// workers back, and keep them until a frame says otherwise.
func TestSleepGatePollAnswerWinsOverAStaleCache(t *testing.T) {
	var nowMu sync.Mutex
	now := time.Date(2026, 10, 15, 2, 0, 0, 0, time.UTC)
	old := restQuietNow.Load()
	restQuietNow.Store(func() time.Time { nowMu.Lock(); defer nowMu.Unlock(); return now })
	t.Cleanup(func() { restQuietNow.Store(old) })

	h := newGateHarness(t, true)
	h.m.restFn = func(ctx context.Context, vid string) (*State, error) {
		return &State{VehicleID: vid, PowerState: "go", Gear: "D"}, nil
	}
	stale := State{PowerState: "sleep", Gear: "P", ChargerState: "charger_disconnected"}
	h.setState(stale)
	h.waitFor("workers parked", func() bool { return !h.latestRunning() })
	waitQuietStretch(t, h.m)
	nowMu.Lock()
	now = now.Add(restQuietMaxSilence)
	nowMu.Unlock()
	h.waitFor("workers resumed on the poll's answer", func() bool { return h.starts() == 2 && h.latestRunning() })
	time.Sleep(50 * time.Millisecond)
	if !h.latestRunning() {
		t.Fatal("parked again from the stale cache")
	}
	// A real frame that says sleep is believed again.
	h.m.mu.Lock()
	h.m.noteVehicleStateFrameLocked("veh-1")
	h.m.mu.Unlock()
	h.waitFor("parked again after a frame", func() bool { return !h.latestRunning() })
}

// A monitor that stops while parked must not leave its quiet stretch behind: the next one would poll at once.
func TestSleepGateForgetsTheQuietStretchOnExit(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	m := NewStateMonitor(NewLive(), slog.New(slog.NewTextHandler(&syncBuffer{}, nil)))
	m.SetSleepSafe(func(string) bool { return true })
	m.cache["veh-1"] = &State{PowerState: "sleep"}
	old := sleepGateTick.Load()
	sleepGateTick.Store(time.Millisecond)
	t.Cleanup(func() { sleepGateTick.Store(old) })
	done := make(chan struct{})
	go func() { m.sleepGate(ctx, "veh-1", func(context.Context) {}); close(done) }()
	waitQuietStretch(t, m)
	cancel()
	<-done
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.restQuietSince["veh-1"]; ok {
		t.Error("quiet stretch left behind")
	}
}

// An R2 is not parked even when listed: parking stops the only feed that says it is asleep, and it reports no plug.
func TestSleepGateNeverParksAnR2(t *testing.T) {
	h := newGateHarness(t, true)
	h.m.mu.Lock()
	h.m.vehicleInfo["veh-1"] = &Vehicle{ID: "veh-1", Model: "R2"}
	h.m.mu.Unlock()
	h.setState(State{PowerState: "sleep", Gear: "P"})
	time.Sleep(50 * time.Millisecond)
	if h.starts() != 1 || !h.latestRunning() {
		t.Errorf("parked: starts=%d running=%v", h.starts(), h.latestRunning())
	}
}
