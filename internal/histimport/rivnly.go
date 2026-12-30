package histimport

// Rivnly exports one CSV per kind (drives.csv, charging.csv). Its API reference (rivnly.com/developers, read Dec 30) says the columns are
// the JSON field names, so the aliases below are those names; no header row is published. distance_meters and the odometer columns
// (start_mileage, end_mileage, both in metres) are left out: distance_miles carries the drive. estimated_cost is Rivnly's own estimate and
// is never read as what was paid.
var (
	RivnlyDrives = Format{
		Source: "rivnly_import",
		Kind:   KindDrives,
		Fields: []Field{
			{Name: FStart, Dim: DimTime, Required: true, Aliases: []string{"start_time"}},
			{Name: FEnd, Dim: DimTime, Required: true, Aliases: []string{"end_time"}},
			{Name: FDistance, Dim: DimDistance, Required: true, Aliases: []string{"distance_miles"}},
			{Name: FStartSoC, Dim: DimSoC, Aliases: []string{"start_battery"}},
			{Name: FEndSoC, Dim: DimSoC, Aliases: []string{"end_battery"}},
			{Name: FStartLat, Dim: DimAngle, Aliases: []string{"start_latitude"}},
			{Name: FStartLon, Dim: DimAngle, Aliases: []string{"start_longitude"}},
			{Name: FEndLat, Dim: DimAngle, Aliases: []string{"end_latitude"}},
			{Name: FEndLon, Dim: DimAngle, Aliases: []string{"end_longitude"}},
			{Name: FMaxSpeed, Dim: DimSpeed, Aliases: []string{"top_speed_kmh"}},
			{Name: FEnergyUsed, Dim: DimEnergy, Aliases: []string{"energy_used_kwh"}},
		},
	}
	RivnlyCharges = Format{
		Source:      "rivnly_import",
		Kind:        KindCharges,
		EnergyBasis: "unknown",
		Fields: []Field{
			{Name: FStart, Dim: DimTime, Required: true, Aliases: []string{"start_time"}},
			{Name: FEnd, Dim: DimTime, Required: true, Aliases: []string{"end_time"}},
			// start_time and end_time span the whole plug-in; these two are when it charged. Rivnly leaves the duration empty when that
			// window is unknown or implausible, and then the plug-in span is the one to use.
			{Name: FChargingSecs, Dim: DimText, Aliases: []string{"charging_duration_seconds"}},
			{Name: FChargingStart, Dim: DimTime, Aliases: []string{"charging_started_at"}},
			{Name: FChargingEnd, Dim: DimTime, Aliases: []string{"charging_ended_at"}},
			{Name: FStartSoC, Dim: DimSoC, Aliases: []string{"start_battery"}},
			{Name: FEndSoC, Dim: DimSoC, Aliases: []string{"end_battery"}},
			// Required: drives.csv also has start_time and end_time, and must never be read as charges.
			{Name: FEnergyAdded, Dim: DimEnergy, Required: true, Aliases: []string{"total_energy_kwh"}},
			{Name: FAvgPower, Dim: DimPower, Aliases: []string{"avg_power_kw"}},
			{Name: FCost, Dim: DimMoney, Aliases: []string{"cost_total"}},
			{Name: FCurrency, Dim: DimText, Aliases: []string{"cost_currency"}},
			{Name: FStartLat, Dim: DimAngle, Aliases: []string{"latitude"}},
			{Name: FStartLon, Dim: DimAngle, Aliases: []string{"longitude"}},
		},
	}
)
