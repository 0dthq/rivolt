package ledger

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"
)

// A recorded road trip shows a saved plan only through ParsePlan. The account's own past fast charge on a night (overnight.OwnVisit) stays
// behind there, so no trip page, shared trip or picture made from it can carry it.
func TestOwnChargeIsNotPartOfATripsPlan(t *testing.T) {
	inputs := json.RawMessage(`{"origin":{"lat":41,"lon":-100,"label":"A"},"destination":{"lat":41,"lon":-98,"label":"B"},"depart_at":"2026-12-20T14:00:00Z"}`)
	const own = `,"overnight_backup":{"within_km":48,"charger":{"lat":41.5,"lon":-99.5,"distance_m":5,"own":{"at":"2026-11-03T18:00:00Z","max_power_kw":120,"unlisted":true}}}`
	const route = `"Routes":[{"DestinationReached":true,"ArrivalSoC":30,"TotalDriveDistanceMeters":160000,"TotalDriveDurationSec":6000,"Waypoints":[` +
		`{"WaypointType":"origin","Latitude":41,"Longitude":-100,"DepartureSoC":80},{"WaypointType":"destination","Latitude":41,"Longitude":-98,"ArrivalSoC":30}]OWN}]`
	parse := func(extra string) Plan {
		t.Helper()
		p, err := ParsePlan(inputs, json.RawMessage(strings.ReplaceAll(`{`+route+`OWN}`, "OWN", extra)), time.Unix(1, 0))
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	if without, with := parse(""), parse(own); !reflect.DeepEqual(without, with) {
		t.Errorf("%+v\n%+v", without, with)
	}
}
