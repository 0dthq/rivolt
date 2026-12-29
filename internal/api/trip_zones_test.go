package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/rivian"
)

// utcOf reads a response time, whatever offset it is written with, as its moment.
func utcOf(s string) string {
	at, err := time.Parse(time.RFC3339, s)
	if err != nil {
		return s
	}
	return at.UTC().Format(time.RFC3339)
}

const (
	denverPt = `{"latitude":39.74,"longitude":-104.99}`
	seaPt    = `{"latitude":2,"longitude":2}`
)

func runPlan(t *testing.T, when, origin string) (int, map[string]any, *capturePlanner) {
	t.Helper()
	cp := &capturePlanner{}
	rec := httptest.NewRecorder()
	handleTripPlan(plannerClient{Client: rivian.NewStub(), TripPlanner: cp}, nil, nil, uuid.New(), nil, nil, nil, nil)(rec,
		httptest.NewRequest(http.MethodPost, "/api/trips/plan", bytes.NewBufferString(
			`{"vehicle_id":"v1","starting_soc":80,`+when+`"waypoints":[`+origin+`,{"latitude":34.05,"longitude":-118.24}]}`)))
	out := map[string]any{}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out, cp
}

// One rule for both planners: a wall-clock departure is read on the clock at the start, whatever moment the client worked out for it.
func TestDepartureIsReadOnTheStartsClock(t *testing.T) {
	for name, tc := range map[string]struct{ local, moment, origin, want string }{
		"start in another zone than the phone":  {"2026-10-24T08:00", "2026-10-24T13:00:00Z", denverPt, "2026-10-24T14:00:00Z"}, // 08:00 MDT; the client meant 08:00 CDT
		"without a moment":                      {"2026-10-24T08:00", "", denverPt, "2026-10-24T14:00:00Z"},
		"the morning the clocks go back":        {"2026-11-01T08:00", "2026-11-01T14:00:00Z", denverPt, "2026-11-01T15:00:00Z"}, // MST
		"the night before they go back":         {"2026-10-31T08:00", "2026-10-31T13:00:00Z", denverPt, "2026-10-31T14:00:00Z"},
		"the morning the clocks go forward":     {"2027-03-14T08:00", "2027-03-14T13:00:00Z", denverPt, "2027-03-14T14:00:00Z"}, // MDT
		"a time the clocks skip":                {"2027-03-14T02:30", "2027-03-14T07:30:00Z", denverPt, "2027-03-14T09:30:00Z"}, // 03:30 MDT
		"a time the clocks show twice":          {"2026-11-01T01:30", "2026-11-01T06:30:00Z", denverPt, "2026-11-01T07:30:00Z"}, // the first, MDT
		"a start with no zone keeps the moment": {"2026-10-24T08:00", "2026-10-24T13:00:00Z", seaPt, "2026-10-24T13:00:00Z"},
		"an installed app: the moment it sends": {"", "2026-10-24T13:00:00Z", denverPt, "2026-10-24T13:00:00Z"},
	} {
		when := func(field string) string {
			s := ""
			if tc.local != "" {
				s += fmt.Sprintf(`"%s_local":%q,`, field, tc.local)
			}
			if tc.moment != "" {
				s += fmt.Sprintf(`"%s_at":%q,`, field, tc.moment)
			}
			return s
		}
		code, out, _ := runPlan(t, when("depart"), tc.origin)
		if got, _ := out["depart_at"].(string); code != 200 || utcOf(got) != tc.want {
			t.Errorf("single, %s: %d leaves %v, want %s", name, code, out["depart_at"], tc.want)
		}
		code, out = runMultiday(t, &daysPlanner{}, `{`+mdVehicle+when("start")+`"tz":"America/Chicago","origin":`+tc.origin+`,"days":[{"end":{"lat":34.05,"lon":-118.24}}]}`)
		if code != 200 {
			t.Errorf("multi-day, %s: %d %v", name, code, out["_body"])
			continue
		}
		if got, _ := out["days"].([]any)[0].(map[string]any)["depart_at"].(string); utcOf(got) != tc.want {
			t.Errorf("multi-day, %s: leaves %v, want %s", name, got, tc.want)
		}
	}
}

func TestDepartureZonesInTheResponse(t *testing.T) {
	_, out, _ := runPlan(t, "", denverPt)
	if out["start_tz"] != "America/Denver" || out["depart_at"] != nil {
		t.Errorf("start_tz %v, depart_at %v for a trip that names no departure", out["start_tz"], out["depart_at"])
	}
	_, out = runMultiday(t, &daysPlanner{}, `{`+mdVehicle+`"start_at":"2026-10-24T13:00:00Z","origin":`+denverPt+`,"days":[
	  {"end":{"lat":36.17,"lon":-115.14},"overnight":{"l2_kw":0}},{"end":{"lat":2,"lon":2}}]}`)
	days := out["days"].([]any)
	if a, b := days[0].(map[string]any)["start_tz"], days[1].(map[string]any)["start_tz"]; a != "America/Denver" || b != "America/Los_Angeles" {
		t.Errorf("days start in %v and %v", a, b)
	}
}

// From the truck, the start is where the truck is, not the origin in the request.
func TestDepartureFromTheTruckIsOnTheTrucksClock(t *testing.T) {
	fixedPosition(t, truckAt, true) // California
	when := `"depart_local":"2030-01-20T08:00","origin_from_vehicle":true,`
	if code, out, _ := runPlan(t, when, denverPt); code != 400 || !strings.Contains(fmt.Sprint(out["error"]), "depart_local") {
		t.Errorf("a departure outside the window: %d %v", code, out)
	}
	if code, out, _ := runPlan(t, `"depart_local":"2027-01-20T08:00","origin_from_vehicle":true,`, denverPt); code != 200 || utcOf(fmt.Sprint(out["depart_at"])) != "2027-01-20T16:00:00Z" {
		t.Errorf("single: %d leaves %v, want 08:00 PST", code, out["depart_at"])
	}
	// The later days are measured from that start, not from now, and refused past it.
	for day2, want := range map[string]int{"2027-02-15T16:00:00Z": 200, "2027-02-25T16:00:00Z": 400} {
		code, out := runMultiday(t, &daysPlanner{}, `{`+mdVehicle+`"origin_from_vehicle":true,"start_local":"2027-01-20T08:00","days":[
		  {"end":{"lat":36.17,"lon":-115.14},"overnight":{"l2_kw":0}},{"depart_at":"`+day2+`","end":{"lat":34.05,"lon":-118.24}}]}`)
		if code != want {
			t.Errorf("day 2 on %s: %d %v", day2, code, out["_body"])
		}
	}
	req := tripPlanMultidayRequest{StartLocal: "2027-01-20T08:00", StartAt: "2027-01-20T14:00:00Z", OriginFromVehicle: true}
	if m := req.validate(testNow); m != "" {
		t.Fatal(m)
	}
	p := &daysPlanner{}
	code, out := runMultiday(t, p, `{`+mdVehicle+`"origin_from_vehicle":true,"start_local":"2027-01-20T08:00","start_at":"2027-01-20T14:00:00Z","origin":`+denverPt+`,"days":[{"end":{"lat":36.17,"lon":-115.14}}]}`)
	if code != 200 {
		t.Fatalf("%d %v", code, out["_body"])
	}
	if got := out["days"].([]any)[0].(map[string]any)["depart_at"].(string); utcOf(got) != "2027-01-20T16:00:00Z" {
		t.Errorf("leaves %s, want 08:00 PST", got)
	}
}

func TestDepartureRefusesWhatItCannotRead(t *testing.T) {
	for name, tc := range map[string]struct{ when, origin, want string }{
		"not a wall time": {`"%s_local":"2026-10-24T08:00:00Z","%s_at":"2026-10-24T13:00:00Z",`, denverPt, "_local"},
		"no such day":     {`"%s_local":"2026-02-30T08:00",`, denverPt, "_local"},
		"too far ahead":   {`"%s_local":"2028-01-01T08:00",`, denverPt, "_local"},
		"no zone, moment": {`"%s_local":"2026-10-24T08:00",`, seaPt, "names no time zone"},
		"a bad moment":    {`"%s_at":"tomorrow",`, denverPt, "_at"},
	} {
		if code, out, cp := runPlan(t, strings.ReplaceAll(tc.when, "%s", "depart"), tc.origin); code != 400 || !strings.Contains(fmt.Sprint(out["error"]), tc.want) || len(cp.got.Waypoints) != 0 {
			t.Errorf("single, %s: %d %v", name, code, out)
		}
		p := &daysPlanner{}
		code, out := runMultiday(t, p, `{`+mdVehicle+strings.ReplaceAll(tc.when, "%s", "start")+`"origin":`+tc.origin+`,"days":[{"end":{"lat":2,"lon":2}}]}`)
		if code != 400 || !strings.Contains(fmt.Sprint(out["error"]), tc.want) || len(p.calls) != 0 {
			t.Errorf("multi-day, %s: %d %v", name, code, out["_body"])
		}
	}
}

func TestTripZones(t *testing.T) {
	run := func(body string) (int, string) {
		rec := httptest.NewRecorder()
		handleTripZones(rec, httptest.NewRequest(http.MethodPost, "/api/trips/zones", strings.NewReader(body)))
		return rec.Code, strings.TrimSpace(rec.Body.String())
	}
	// In the order asked, "" where there is no zone, with either spelling of a point.
	if code, got := run(`{"points":[` + denverPt + `,` + seaPt + `,{"lat":36.17,"lon":-115.14},{"lat":95,"lon":500}]}`); code != 200 || got != `{"zones":["America/Denver","","America/Los_Angeles",""]}` {
		t.Errorf("%d %s", code, got)
	}
	for name, body := range map[string]string{
		"none": `{"points":[]}`, "not json": `x`, "too many": `{"points":[` + strings.Repeat(seaPt+",", maxZonePoints) + seaPt + `]}`,
		"huge": `{"points":[` + strings.Repeat(" ", 17<<10) + seaPt + `]}`,
	} {
		if code, got := run(body); code != 400 {
			t.Errorf("%s: %d %s", name, code, got)
		}
	}
}
