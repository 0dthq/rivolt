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
	"github.com/apohor/rivolt/internal/overnight"
	"github.com/apohor/rivolt/internal/rivian"
)

func TestArchiveBackup_NotLoadedIsNotNoneListed(t *testing.T) {
	if fc, err := archiveBackup(chargers.New(""), true)(context.Background(), 41, -100, false); err == nil || fc != nil {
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
