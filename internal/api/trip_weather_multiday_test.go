package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/rivian"
	"github.com/apohor/rivolt/internal/settings"
	"github.com/apohor/rivolt/internal/tripmultiday"
	"github.com/apohor/rivolt/internal/weather"
)

type weatherOnKV struct{}

func (weatherOnKV) GetAll(context.Context) (map[string]string, error) {
	return map[string]string{"recap.weather_enabled": "true"}, nil
}
func (weatherOnKV) Set(context.Context, string, string) error { return nil }
func (weatherOnKV) Delete(context.Context, string) error      { return nil }

type oneDayPlanner struct{}

func (oneDayPlanner) PlanTrip(context.Context, rivian.PlanTripInput) (*rivian.TripPlan, error) {
	return &rivian.TripPlan{Status: "OK", Routes: []rivian.TripRoute{{DestinationReached: true, ArrivalSoC: 20, Waypoints: []rivian.PlannedWaypoint{
		{WaypointType: "ORIGIN", Latitude: 40, Longitude: -100, DepartureSoC: 90},
		{Latitude: 41, Longitude: -100, ArrivalSoC: 15, DepartureSoC: 65},
		{WaypointType: "DESTINATION", Latitude: 42, Longitude: -100, ArrivalSoC: 20},
	}}}}, nil
}

// The day and the route served inside it say the same thing when the corrected charge does not cover a leg. A made-up very cold day.
func TestMultidayStrandedDayAndRouteAgree(t *testing.T) {
	om := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"hourly":{"time":["2026-01-01T00:00"],"temperature_2m":[-30],"apparent_temperature":[-30]}}`))
	}))
	defer om.Close()
	mgr, err := settings.NewManager(context.Background(), weatherOnKV{}, settings.AIConfig{})
	if err != nil {
		t.Fatal(err)
	}
	wc := &weather.Client{HTTP: om.Client(), BaseURL: om.URL, ForecastURL: om.URL}
	c := plannerClient{Client: rivian.NewStub(), TripPlanner: oneDayPlanner{}}
	rec := httptest.NewRecorder()
	body := `{` + mdVehicle + `"origin":{"latitude":40,"longitude":-100},"days":[{"end":{"latitude":42,"longitude":-100}},{"end":{"latitude":44,"longitude":-100}}]}`
	handleTripPlanMultiday(c, nil, nil, uuid.New(), mgr, nil, wc, weather.NewMemCache(0, 0))(rec,
		httptest.NewRequest(http.MethodPost, "/api/trips/plan-multiday", bytes.NewBufferString(body)))
	// The trip ends with the day not got through: no night, arrival, price, or later day, and failed_day says it was cut.
	var cut struct {
		FailedDay int                 `json:"failed_day"`
		Total     tripmultiday.Totals `json:"total"`
		Days      []map[string]any    `json:"days"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &cut); err != nil || len(cut.Days) != 1 {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
	if d := cut.Days[0]; cut.FailedDay != 2 || cut.Total != (tripmultiday.Totals{}) || d["arrive_at"] != nil || d["arrival_soc"] != nil || d["overnight"] != nil || d["costs"] != nil {
		t.Errorf("failed_day %d total %+v day %v", cut.FailedDay, cut.Total, d)
	}
	var out struct {
		Days []struct {
			Reached *bool           `json:"destination_reached"`
			Plan    rivian.TripPlan `json:"plan"`
			Weather struct {
				Unreachable *tripUnreachableDTO `json:"unreachable"`
			} `json:"weather_adjustment"`
		} `json:"days"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || len(out.Days) != 1 {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
	d := out.Days[0]
	if d.Reached == nil || *d.Reached {
		t.Errorf("day reached %v", d.Reached)
	}
	if u := d.Weather.Unreachable; u == nil || u.Waypoint != 1 || u.Cause != "cold" {
		t.Errorf("unreachable = %+v, want the first stop, cold", u)
	}
	rt := d.Plan.Routes[0]
	if rt.DestinationReached || rt.ArrivalSoC != 0 || rt.Waypoints[len(rt.Waypoints)-1].ArrivalSoC != 0 {
		t.Errorf("route reached %v arrival %v", rt.DestinationReached, rt.ArrivalSoC)
	}
}

// A tailwind corrects a day's end upward; the night and the next day were
// planned from the lower figure, so the day keeps that one.
func TestHoldArrivalKeepsTheChainsFigure(t *testing.T) {
	rt := rivian.TripRoute{ArrivalSoC: 33, Waypoints: []rivian.PlannedWaypoint{{DepartureSoC: 90}, {ArrivalSoC: 33, DepartureSoC: 33, PlannedArrivalSoC: 20}}}
	holdArrival(&rt, 20)
	if w := rt.Waypoints[1]; rt.ArrivalSoC != 20 || w.ArrivalSoC != 20 || w.DepartureSoC != 20 || w.PlannedArrivalSoC != 0 {
		t.Errorf("route %v waypoint %+v", rt.ArrivalSoC, w)
	}
}

// The shipped app warns about several days only through failed_day, so the last
// day sets it too.
func TestEndAtNotReachedOnTheLastDay(t *testing.T) {
	day := func(index int, lost bool) tripPlanMultidayDay {
		return tripPlanMultidayDay{Day: tripmultiday.Day{Index: index, Plan: &rivian.TripPlan{Routes: []rivian.TripRoute{{Waypoints: []rivian.PlannedWaypoint{{NotReached: lost}}}}}}}
	}
	resp := tripPlanMultidayResponse{Days: []tripPlanMultidayDay{day(1, false), day(2, true)}}
	endAtNotReached(&resp, 2)
	if len(resp.Days) != 2 || resp.FailedDay != 2 || resp.Error != "Day 2 doesn't get there." {
		t.Errorf("days %d failed_day %d error %q", len(resp.Days), resp.FailedDay, resp.Error)
	}
}
