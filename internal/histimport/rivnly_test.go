package histimport

import (
	"strings"
	"testing"
	"time"
)

// Made-up rows under the documented column names. Rivnly puts a ' before a cell starting with - (spreadsheet formula guard).
func TestRivnlyExports(t *testing.T) {
	now := time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC)
	drives := "start_time,end_time,start_mileage,end_mileage,distance_meters,distance_miles,start_battery,end_battery,energy_used_kwh,start_latitude,start_longitude,top_speed_kmh\n" +
		"2026-04-13T16:02:09+00:00,2026-04-13T16:32:09+00:00,1609344,1625437,16093,10,80,74,6.5,39.1,'-99.5,100\n"
	charges := "start_time,end_time,total_energy_kwh,avg_power_kw,start_battery,end_battery,cost_total,cost_currency,estimated_cost,estimated_cost_currency,latitude,longitude,charging_started_at,charging_ended_at,charging_duration_seconds\n" +
		"2026-04-13T18:00:00+00:00,2026-04-13T19:00:00+00:00,26.4,26.4,50,72,9.5,USD,11,USD,39.1,'-99.5,2026-04-13T18:10:00+00:00,2026-04-13T18:50:00+00:00,2400\n" +
		"2026-04-14T18:00:00+00:00,2026-04-14T19:00:00+00:00,13,13,50,60,,,4,USD,,,2026-04-14T18:05:00+00:00,2026-04-14T18:05:30+00:00,\n"
	parse := func(csv string, f Format) *Result {
		tb, err := OpenCSV(strings.NewReader(csv))
		if err != nil {
			t.Fatal(err)
		}
		r, err := Parse(tb, f, Options{Now: now})
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	d := parse(drives, RivnlyDrives).Drives
	if len(d) != 1 || d[0].DistanceMi != 10 || d[0].EnergyUsedKWh != 6.5 || d[0].StartLon != -99.5 || d[0].StartOdometerMi != 0 || d[0].MaxSpeedMph < 62 || d[0].MaxSpeedMph > 63 {
		t.Fatalf("drives: %+v", d)
	}
	c := parse(charges, RivnlyCharges).Charges
	if len(c) != 2 || c[0].Cost != 9.5 || c[0].Currency != "USD" || c[0].EnergyAddedKWh != 26.4 || c[1].HasCost || c[0].Lat != 39.1 || c[0].Lon != -99.5 ||
		c[0].StartedAt.Minute() != 10 || c[0].EndedAt.Minute() != 50 || c[1].StartedAt.Hour() != 18 || c[1].EndedAt.Hour() != 19 {
		t.Fatalf("charges: %+v", c)
	}
}
