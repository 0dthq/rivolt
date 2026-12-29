package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/chargers"
	"github.com/apohor/rivolt/internal/maps"
	"github.com/apohor/rivolt/internal/overnight"
	"github.com/apohor/rivolt/internal/rivian"
	"github.com/apohor/rivolt/internal/tripmultiday"
)

func TestArchiveBackup_NotLoadedIsNotNoneListed(t *testing.T) {
	if fc, err := archiveBackup(chargers.New(""), nil, true)(context.Background(), 41, -100, false); err == nil || fc != nil {
		t.Errorf("an archive that isn't loaded = %+v, %v", fc, err)
	}
}

func TestOvernightBackupIsBehindEitherKey(t *testing.T) {
	a := chargers.New("")
	for _, c := range []struct {
		keys []string
		want bool
	}{{nil, false}, {[]string{"own_trips"}, false}, {[]string{wholeTripKey}, true}, {[]string{hotelBackupKey}, true}} {
		if got := overnightBackupFor(Deps{ChargersArchive: a, DesignPreview: c.keys}) != nil; got != c.want {
			t.Errorf("%v: %v", c.keys, got)
		}
	}
	if overnightBackupFor(Deps{DesignPreview: []string{hotelBackupKey}}) != nil {
		t.Error("no listing, no backup")
	}
}

func backupOf(fc *overnight.FastCharger) *overnightBackup {
	return &overnightBackup{Backup: overnight.Backup{Charger: fc, WithinKm: overnight.BackupKm}}
}

func TestMultidayOvernightBackup(t *testing.T) {
	const body = `{` + mdVehicle + `"start_at":"2026-10-20T08:00:00Z","origin":{"lat":1,"lon":1},
	  "days":[{"end":{"lat":2,"lon":2},"overnight":{"l2_kw":7,"until":"08:00"}},{"end":{"lat":3,"lon":3},"overnight":{"l2_kw":0,"until":"08:00"}},{"end":{"lat":4,"lon":4}}]}`
	run := func(find backupFinder) []map[string]any {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, "/api/trips/plan-multiday", strings.NewReader(body))
		rec := httptest.NewRecorder()
		c := plannerClient{Client: rivian.NewStub(), TripPlanner: &daysPlanner{}}
		handleTripPlanMultiday(c, nil, nil, uuid.New(), nil, nil, nil, nil)(rec, req.WithContext(withOvernightBackup(req.Context(), find)))
		var out struct {
			Days []map[string]any `json:"days"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || len(out.Days) != 3 {
			t.Fatalf("status %d, %d days: %v", rec.Code, len(out.Days), err)
		}
		return out.Days
	}
	var asked [][2]float64
	days := run(func(_ context.Context, lat, lon float64, _ bool) (*overnightBackup, error) {
		asked = append(asked, [2]float64{lat, lon})
		return backupOf(&overnight.FastCharger{Name: "Example Fast", DistanceM: 9000}), nil
	})
	// Only the night the plan charges on, looked up at that night's stop.
	if len(asked) != 1 || asked[0] != [2]float64{2, 2} {
		t.Errorf("looked up %v", asked)
	}
	b, _ := days[0]["overnight_backup"].(map[string]any)
	if b == nil || b["charger"].(map[string]any)["name"] != "Example Fast" {
		t.Errorf("night 1 backup = %v", b)
	}
	if days[1]["overnight_backup"] != nil || days[2]["overnight_backup"] != nil {
		t.Error("a night with no charging, and the last day, have no backup")
	}
	// None listed is said; a lookup that failed is not "none"; off, the plan is as before.
	days = run(func(context.Context, float64, float64, bool) (*overnightBackup, error) { return backupOf(nil), nil })
	if b, _ := days[0]["overnight_backup"].(map[string]any); b == nil || b["charger"] != nil || b["within_km"] != overnight.BackupKm {
		t.Errorf("none listed = %v", b)
	}
	for name, find := range map[string]backupFinder{"off": nil, "failed": func(context.Context, float64, float64, bool) (*overnightBackup, error) { return nil, errors.New("x") }} {
		if _, ok := run(find)[0]["overnight_backup"]; ok {
			t.Errorf("%s: a backup was sent", name)
		}
	}
}

// floorPlanner arrives with 12 % and 30 km of range left unless asked for more.
type floorPlanner struct {
	daysPlanner
	most float64
}

func (p *floorPlanner) PlanTrip(ctx context.Context, in rivian.PlanTripInput) (*rivian.TripPlan, error) {
	plan, err := p.daysPlanner.PlanTrip(ctx, in)
	plan.Simulated = true // the range in meters is its consumption
	arr := 12.0
	if in.TargetArrivalSocPercent != nil {
		arr = min(max(arr, *in.TargetArrivalSocPercent), p.most)
	}
	plan.Routes[0].ArrivalSoC, plan.Routes[0].ArrivalReachableMeters = arr, arr*2500
	return plan, err
}

func TestMultidayPlanReachesTheBackup(t *testing.T) {
	run := func(teslaOK string, most, driveM float64, teslaOnly bool) (map[string]any, int, int) {
		t.Helper()
		body := `{` + mdVehicle + teslaOK + `"start_at":"2026-10-20T08:00:00Z","origin":{"lat":1,"lon":1},
		  "days":[{"end":{"lat":2,"lon":2},"overnight":{"l2_kw":7,"until":"08:00"}},{"end":{"lat":4,"lon":4}}]}`
		looked := 0
		find := func(context.Context, float64, float64, bool) (*overnightBackup, error) {
			looked++
			b := backupOf(&overnight.FastCharger{Name: "Example Fast", DistanceM: 30_000, TeslaOnly: teslaOnly})
			b.DriveM = driveM
			return b, nil
		}
		p := &floorPlanner{most: most}
		req := httptest.NewRequest(http.MethodPost, "/api/trips/plan-multiday", strings.NewReader(body))
		rec := httptest.NewRecorder()
		handleTripPlanMultiday(plannerClient{Client: rivian.NewStub(), TripPlanner: p}, nil, nil, uuid.New(), nil, nil, nil, nil)(rec, req.WithContext(withOvernightBackup(req.Context(), find)))
		var out struct {
			Days []struct {
				B map[string]any `json:"overnight_backup"`
			} `json:"days"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || len(out.Days) != 2 {
			t.Fatalf("status %d: %s", rec.Code, rec.Body)
		}
		return out.Days[0].B, len(p.calls), looked
	}
	// 40 km at 2.5 km per percent is 16 %, and 5 % to spare.
	for _, c := range []struct {
		name, teslaOK string
		most, driveM  float64
		teslaOnly     bool
		reach         any
		calls         int
	}{
		{"planned again for it", `"tesla_ok":true,`, 100, 40_000, false, "added", 3},
		{"no plan arrives with more", `"tesla_ok":true,`, 12, 40_000, false, "short", 3},
		{"enough as it is", `"tesla_ok":true,`, 100, 10_000, false, "ok", 2},
		{"a charger this truck can't use", `"tesla_ok":false,`, 100, 40_000, true, nil, 2},
		{"the iPhone app: the plan is not changed", ``, 100, 40_000, false, "short", 2},
		{"only whole_trip on: no drive, nothing said", `"tesla_ok":true,`, 100, 0, false, nil, 2},
	} {
		b, calls, looked := run(c.teslaOK, c.most, c.driveM, c.teslaOnly)
		if b["reach"] != c.reach || calls != c.calls || looked != 1 {
			t.Errorf("%s: %v, %d planner calls, %d lookups", c.name, b, calls, looked)
		}
		if c.driveM == 40_000 && c.reach != nil && b["needs_soc_pct"] != 21.0 {
			t.Errorf("%s: needs %v", c.name, b["needs_soc_pct"])
		}
	}
}

type oneRoute struct {
	m   float64
	err error
}

func (oneRoute) Enabled() bool { return true }
func (r oneRoute) Route(context.Context, [][2]float64, maps.RouteOpts) (maps.Route, error) {
	return maps.Route{Legs: []maps.RouteLeg{{LengthMeters: r.m}}}, r.err
}

func TestRoadMeters(t *testing.T) {
	to := &overnight.FastCharger{Lat: 41.1, Lon: -100, DistanceM: 10_000}
	for name, c := range map[string]struct {
		r    pathRouter
		want float64
	}{"by road": {oneRoute{m: 12_345}, 12_345}, "no answer": {oneRoute{err: errors.New("x")}, 14_000}, "no router": {nil, 14_000}} {
		if got := roadMeters(context.Background(), c.r, 41, -100, to); got != c.want {
			t.Errorf("%s: %v", name, got)
		}
	}
}

func TestBackupReachAtLowCharge(t *testing.T) {
	plan := func(arr float64) *rivian.TripPlan {
		return &rivian.TripPlan{Simulated: true, Routes: []rivian.TripRoute{{DestinationReached: true, ArrivalSoC: arr, ArrivalReachableMeters: arr * 9000, // near empty the range is noise
			Waypoints: []rivian.PlannedWaypoint{{WaypointType: "ORIGIN", DepartureSoC: 80, DepartureReachableMeters: 200_000}}}}}
	}
	reach := func(arr, driveM float64, adj *tripWeatherAdjustmentDTO) *overnightBackup {
		b := backupOf(&overnight.FastCharger{Name: "x"})
		b.DriveM = driveM
		b.setReach(tripmultiday.Day{Plan: plan(arr), ArrivalSoC: arr, DestinationReached: true}, adj, false)
		return b
	}
	// 2.5 km per percent, read where the charge is high. Arriving empty is the case that matters most, not one to be silent on.
	if b := reach(0, 20_000, nil); b.Reach != reachShort || b.NeedsPct != 13 {
		t.Errorf("empty: %+v", b)
	}
	// 13.02 needed shows as 14, and 13.6 arrives as 14: enough, as the two numbers say.
	if b := reach(13.6, 20_050, nil); b.Reach != reachOK || b.NeedsPct != 14 || b.CorrectedPct != nil {
		t.Errorf("rounding: %+v", b)
	}
	// Judged on the corrected arrival, which is then named.
	if b := reach(18, 25_000, &tripWeatherAdjustmentDTO{FinalArrivalSoC: 14, Legs: []tripWeatherAdjLegDTO{{Multiplier: 1.3}}}); b.Reach != reachShort || b.NeedsPct != 18 || b.CorrectedPct == nil || *b.CorrectedPct != 14 {
		t.Errorf("corrected: %+v", b)
	}
}

// The way to the backup costs what the plan's own legs cost per mile. Rivian's range in meters is the same per percent in the cold as in the
// warm, so it can't be used. Made-up plans with that fixed range.
func TestBackupNeedsWhatTheLegsUse(t *testing.T) {
	const perPct = 4000.0
	wp := func(arr, dep, at float64) rivian.PlannedWaypoint {
		return rivian.PlannedWaypoint{ArrivalSoC: arr, DepartureSoC: dep, DistanceFromOriginMeters: at, ArrivalReachableMeters: arr * perPct, DepartureReachableMeters: dep * perPct}
	}
	for _, c := range []struct {
		name string
		wps  []rivian.PlannedWaypoint
		mult float64
		want float64
	}{
		{"warm leg, 4 km per percent", []rivian.PlannedWaypoint{wp(0, 80, 0), wp(30, 0, 200_000)}, 1, 15},
		{"cold leg, 2.5 km per percent", []rivian.PlannedWaypoint{wp(0, 90, 0), wp(10, 0, 200_000)}, 1, 21},
		{"the last legs, not the warm morning", []rivian.PlannedWaypoint{wp(0, 90, 0), wp(40, 70, 200_000), wp(20, 0, 325_000)}, 1, 21},
		{"a short last leg is read with the one before", []rivian.PlannedWaypoint{wp(0, 90, 0), wp(12, 12, 195_000), wp(10, 0, 200_000)}, 1, 21},
		{"setup on top", []rivian.PlannedWaypoint{wp(0, 90, 0), wp(10, 0, 200_000)}, 1.25, 25},
		{"arrives empty", []rivian.PlannedWaypoint{wp(0, 80, 0), wp(0, 0, 200_000)}, 1, 21},
		{"an easy leg asks for no less than the range", []rivian.PlannedWaypoint{wp(0, 60, 0), wp(35, 0, 200_000)}, 1, 15},
		{"a short day", []rivian.PlannedWaypoint{wp(0, 60, 0), wp(59, 0, 12_000)}, 1, 15},
		{"no distances: the range", []rivian.PlannedWaypoint{wp(0, 90, 0), wp(10, 0, 0)}, 1, 15},
	} {
		b := backupOf(&overnight.FastCharger{Name: "x"})
		b.DriveM = 40_000
		adj := &tripWeatherAdjustmentDTO{Legs: []tripWeatherAdjLegDTO{{Multiplier: c.mult}}}
		if got := b.needPct(&rivian.TripPlan{Routes: []rivian.TripRoute{{DestinationReached: true, Waypoints: c.wps}}}, adj, false); got != c.want {
			t.Errorf("%s: needs %v, want %v", c.name, got, c.want)
		}
	}
}
