package rivian

import (
	"log/slog"
	"strings"
)

// logUnreportedLiveFields names the readings the web's Live page shows only when we get them, and which we did not get for this truck: the model,
// the R1 generation and the field names, nothing that names the truck or its owner, no values. None of these is saved, so this line is the
// only way to count the trucks that send them. Written beside the closures line, once per truck and pod start.
func logUnreportedLiveFields(logger *slog.Logger, v *Vehicle, st *State) {
	// Rivian's "unknown" and "undefined" say nothing, the same as silence.
	none := func(words ...string) bool {
		for _, w := range words {
			if w = strings.ToLower(strings.TrimSpace(w)); w != "" && w != "unknown" && w != "undefined" {
				return false
			}
		}
		return true
	}
	var missing []string
	for _, f := range []struct {
		name   string
		absent bool
	}{
		{"battery_temperature", st.PackTempAvgC == 0 && st.PackTempMinC == 0 && st.PackTempMaxC == 0},
		{"tire_status", none(st.TirePressureStatusFL, st.TirePressureStatusFR, st.TirePressureStatusRL, st.TirePressureStatusRR)},
		{"heading", st.HeadingDeg == 0},
		{"battery_capacity", st.BatteryCapacityKWh == 0},
		{"twelve_volt", none(st.TwelveVoltBatteryHealth)},
		{"wiper_fluid", none(st.WiperFluidState)},
		{"preconditioning", none(st.CabinPreconditioningStatus)},
		{"alarm", none(st.AlarmSoundStatus)},
		{"gear_guard", none(st.GearGuardLocked)},
		{"pet_mode", none(st.PetModeStatus)},
		{"cabin_hold", none(st.CabinHoldStatus)},
		{"trailer", none(st.TrailerState)},
		{"software", none(st.OtaCurrentVersion)},
		{"charge_port", none(st.ChargePortState)},
		{"driver_name", none(st.ActiveDriverName)},
		{"windows", none(st.WindowFrontLeftClosed, st.WindowFrontRightClosed, st.WindowRearLeftClosed, st.WindowRearRightClosed)},
	} {
		if f.absent {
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
