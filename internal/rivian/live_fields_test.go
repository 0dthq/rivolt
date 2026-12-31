package rivian

import (
	"bytes"
	"log/slog"
	"strings"
	"testing"
	"time"
)

// One line per truck and pod start names the Live page's readings we never got for it: model, generation and field names only.
func TestLiveFieldsNeverReportedAreLoggedOncePerTruck(t *testing.T) {
	var buf bytes.Buffer
	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	m := &StateMonitor{
		cache:                 map[string]*State{},
		vehicleInfo:           map[string]*Vehicle{"secret-truck": {Model: "R1S", ModelYear: 2025}},
		logger:                slog.New(slog.NewTextHandler(&buf, nil)),
		now:                   func() time.Time { return now },
		parallaxDriveDynamics: true,
	}
	st := State{
		HeadingDeg: 271.5, BatteryCapacityKWh: 135, TwelveVoltBatteryHealth: "secretword", WiperFluidState: "unknown",
		CabinPreconditioningStatus: "off", AlarmSoundStatus: "false", GearGuardLocked: "locked", PetModeStatus: "off",
		CabinHoldStatus: "off", TrailerState: "none", OtaCurrentVersion: "2026.1.0", ChargePortState: "closed",
		ActiveDriverName: "Secret Name", WindowFrontLeftClosed: "closed", TirePressureStatusFL: "OK",
	}
	put := func() {
		m.mu.Lock()
		next := st
		m.putCacheLocked("secret-truck", &next)
		m.mu.Unlock()
	}
	put()
	st.AlarmSoundStatus, st.HeadingDeg = "unknown", 0
	now = now.Add(11 * time.Minute)
	put()
	now = now.Add(time.Hour)
	put()
	var lines []string
	for _, l := range strings.Split(buf.String(), "\n") {
		if strings.Contains(l, "live fields never reported") {
			lines = append(lines, l)
		}
	}
	if len(lines) != 1 || !strings.Contains(lines[0], "model=R1S generation=2 fields=battery_temperature,wiper_fluid") {
		t.Fatalf("want one line with the model, generation and the two fields, got:\n%s", buf.String())
	}
	for _, private := range []string{"secret-truck", "Secret Name", "secretword", "271"} {
		if strings.Contains(lines[0], private) {
			t.Errorf("the line carries %q: %s", private, lines[0])
		}
	}
}
