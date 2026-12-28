package api

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/apohor/rivolt/internal/ledger"
)

// The same as ledger's TestOwnChargeIsNotPartOfATripsPlan for one day of a multi-day trip, which reaches a recorded trip through subjectForDay.
func TestOwnChargeIsNotPartOfATripsDay(t *testing.T) {
	const own = `,"overnight_backup":{"within_km":48,"own_near":{"at":"2026-11-03T18:00:00Z","max_power_kw":120,"distance_m":9},"charger":{"lat":41.5,"lon":-99.5,"distance_m":5,"own":{"at":"2026-11-03T18:00:00Z","max_power_kw":120,"unlisted":true}}}`
	const day = `{"index":1,"depart_at":"2026-12-20T14:00:00Z","start":{"lat":41,"lon":-100},"end":{"lat":41,"lon":-98}OWN,"plan":{"Routes":[{"DestinationReached":true,"ArrivalSoC":30,"TotalDriveDistanceMeters":160000,"TotalDriveDurationSec":6000,"Waypoints":[` +
		`{"WaypointType":"origin","Latitude":41,"Longitude":-100,"DepartureSoC":80},{"WaypointType":"destination","Latitude":41,"Longitude":-98,"ArrivalSoC":30}]OWN}]OWN}}`
	parse := func(extra string) ledger.Plan {
		t.Helper()
		var d savedDayJSON
		if err := json.Unmarshal([]byte(strings.ReplaceAll(day, "OWN", extra)), &d); err != nil {
			t.Fatal(err)
		}
		s, ok := subjectForDay([]savedDayJSON{d}, 1)
		if !ok {
			t.Fatal("no such day")
		}
		p, err := ledger.ParsePlan(s.inputs, s.plan, time.Unix(1, 0))
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	if without, with := parse(""), parse(own); !reflect.DeepEqual(without, with) {
		t.Errorf("%+v\n%+v", without, with)
	}
}
