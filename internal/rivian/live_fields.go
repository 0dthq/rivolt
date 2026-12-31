package rivian

import (
	"log/slog"
	"strings"
)

// liveFields are the readings the web's Live page shows only when we get them, none of them saved, each with its test for "this state
// carries it".
var liveFields = []struct {
	name string
	in   func(*State) bool
}{
	{"battery_temperature", func(s *State) bool { return s.PackTempAvgC != 0 || s.PackTempMinC != 0 || s.PackTempMaxC != 0 }},
	{"tire_status", func(s *State) bool {
		return said(s.TirePressureStatusFL, s.TirePressureStatusFR, s.TirePressureStatusRL, s.TirePressureStatusRR)
	}},
	{"heading", func(s *State) bool { return s.HeadingDeg != 0 }},
	{"battery_capacity", func(s *State) bool { return s.BatteryCapacityKWh != 0 }},
	{"twelve_volt", func(s *State) bool { return said(s.TwelveVoltBatteryHealth) }},
	{"wiper_fluid", func(s *State) bool { return said(s.WiperFluidState) }},
	{"preconditioning", func(s *State) bool { return said(s.CabinPreconditioningStatus) }},
	{"alarm", func(s *State) bool { return said(s.AlarmSoundStatus) }},
	{"gear_guard", func(s *State) bool { return said(s.GearGuardLocked) }},
	{"pet_mode", func(s *State) bool { return said(s.PetModeStatus) }},
	{"cabin_hold", func(s *State) bool { return said(s.CabinHoldStatus) }},
	{"trailer", func(s *State) bool { return said(s.TrailerState) }},
	{"software", func(s *State) bool { return said(s.OtaCurrentVersion) }},
	{"charge_port", func(s *State) bool { return said(s.ChargePortState) }},
	{"driver_name", func(s *State) bool { return said(s.ActiveDriverName) }},
	{"windows", func(s *State) bool {
		return said(s.WindowFrontLeftClosed, s.WindowFrontRightClosed, s.WindowRearLeftClosed, s.WindowRearRightClosed)
	}},
}

// said reports whether any word says something: Rivian's "unknown" and "undefined" are the same as silence.
func said(words ...string) bool {
	for _, w := range words {
		if w = strings.ToLower(strings.TrimSpace(w)); w != "" && w != "unknown" && w != "undefined" {
			return true
		}
	}
	return false
}

// liveFieldsIn is the set of liveFields one state carries, a bit per entry.
func liveFieldsIn(s *State) (seen uint32) {
	for i, f := range liveFields {
		if f.in(s) {
			seen |= 1 << i
		}
	}
	return seen
}

// logUnreportedLiveFields names the liveFields never seen for a truck: the model, the R1 generation and the field names, nothing that names
// the truck or its owner, no values. This line is the only way to count the trucks that send them. Written beside the closures line, once per
// truck and pod start (a shared truck logs once per account).
func logUnreportedLiveFields(logger *slog.Logger, v *Vehicle, seen uint32) {
	var missing []string
	for i, f := range liveFields {
		if seen&(1<<i) == 0 {
			missing = append(missing, f.name)
		}
	}
	// R1 changed in model year 2025; an unknown year and every other model have no generation.
	generation := ""
	if strings.HasPrefix(strings.ToUpper(v.Model), "R1") && v.ModelYear > 0 {
		generation = "1"
		if v.ModelYear >= 2025 {
			generation = "2"
		}
	}
	logger.Info("live fields never reported", "model", v.Model, "generation", generation, "fields", strings.Join(missing, ","))
}
