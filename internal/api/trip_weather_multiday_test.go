package api

import (
	"bytes"
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/rivian"
	"github.com/apohor/rivolt/internal/settings"
	"github.com/apohor/rivolt/internal/tripmultiday"
	"github.com/apohor/rivolt/internal/tripweather"
	"github.com/apohor/rivolt/internal/weather"
)

type weatherOnKV struct{}

func (weatherOnKV) GetAll(context.Context) (map[string]string, error) {
	return map[string]string{"recap.weather_enabled": "true"}, nil
}
func (weatherOnKV) Set(context.Context, string, string) error { return nil }
func (weatherOnKV) Delete(context.Context, string) error      { return nil }

// oneDayPlanner is our own planner's kind (simulated: it counts no weather) or Rivian's.
type oneDayPlanner struct{ simulated bool }

func (p oneDayPlanner) PlanTrip(context.Context, rivian.PlanTripInput) (*rivian.TripPlan, error) {
	return &rivian.TripPlan{Simulated: p.simulated, Status: "OK", Routes: []rivian.TripRoute{{DestinationReached: true, ArrivalSoC: 20, Waypoints: []rivian.PlannedWaypoint{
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
	c := plannerClient{Client: rivian.NewStub(), TripPlanner: oneDayPlanner{simulated: true}}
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
// planned from the lower figure, so everything served for the day says that one.
// A made-up mild day with the wind behind a route going north.
func TestMultidayTailwindDayKeepsTheChainsFigure(t *testing.T) {
	om := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"hourly":{"time":["2026-01-01T00:00"],"temperature_2m":[20],"apparent_temperature":[20],"wind_speed_10m":[25],"wind_direction_10m":[180]}}`))
	}))
	defer om.Close()
	mgr, err := settings.NewManager(context.Background(), weatherOnKV{}, settings.AIConfig{})
	if err != nil {
		t.Fatal(err)
	}
	wc := &weather.Client{HTTP: om.Client(), BaseURL: om.URL, ForecastURL: om.URL}
	c := plannerClient{Client: rivian.NewStub(), TripPlanner: oneDayPlanner{simulated: true}}
	rec := httptest.NewRecorder()
	body := `{` + mdVehicle + `"origin":{"latitude":40,"longitude":-100},"days":[{"end":{"latitude":42,"longitude":-100}},{"end":{"latitude":44,"longitude":-100}}]}`
	handleTripPlanMultiday(c, nil, nil, uuid.New(), mgr, nil, wc, weather.NewMemCache(0, 0))(rec,
		httptest.NewRequest(http.MethodPost, "/api/trips/plan-multiday", bytes.NewBufferString(body)))
	var out struct {
		Days []struct {
			ArrivalSoC float64         `json:"arrival_soc"`
			Plan       rivian.TripPlan `json:"plan"`
			Weather    struct {
				Adjusted []float64 `json:"adjusted_arrival_soc"`
				Final    float64   `json:"final_arrival_soc"`
			} `json:"weather_adjustment"`
		} `json:"days"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || len(out.Days) != 2 {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
	day, last := out.Days[0], out.Days[1]
	rt := day.Plan.Routes[0]
	got := []float64{day.ArrivalSoC, rt.ArrivalSoC, rt.Waypoints[len(rt.Waypoints)-1].ArrivalSoC, day.Weather.Final, day.Weather.Adjusted[len(day.Weather.Adjusted)-1]}
	for i, v := range got {
		if v != 20 {
			t.Errorf("figure %d of the day with a night = %v, want 20", i, v)
		}
	}
	// The last day is not chained from, so the wind shows there.
	if last.Weather.Final <= 21 || last.ArrivalSoC != last.Weather.Final {
		t.Errorf("last day arrival %v, adjustment %v: the tailwind made no difference", last.ArrivalSoC, last.Weather.Final)
	}
}

// Rivian's figures already hold the temperature and the wind: the day keeps
// them, the weather is still served for the stops, and only rain still counts.
// A made-up very cold day against the wind, dry and then wet.
func TestRivianPlanCountsNoTemperatureOrWind(t *testing.T) {
	for _, c := range []struct {
		name, precip string
		mult, final  float64
	}{{"dry", "0", 1, 20}, {"rain", "3", 1.05, 17.75}} {
		t.Run(c.name, func(t *testing.T) {
			om := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(`{"hourly":{"time":["2026-01-01T00:00"],"temperature_2m":[-30],"apparent_temperature":[-30],"wind_speed_10m":[25],"wind_direction_10m":[0],"precipitation":[` + c.precip + `]}}`))
			}))
			defer om.Close()
			mgr, err := settings.NewManager(context.Background(), weatherOnKV{}, settings.AIConfig{})
			if err != nil {
				t.Fatal(err)
			}
			wc := &weather.Client{HTTP: om.Client(), BaseURL: om.URL, ForecastURL: om.URL}
			rec := httptest.NewRecorder()
			body := `{` + mdVehicle + `"origin":{"latitude":40,"longitude":-100},"days":[{"end":{"latitude":42,"longitude":-100}}]}`
			handleTripPlanMultiday(plannerClient{Client: rivian.NewStub(), TripPlanner: oneDayPlanner{}}, nil, nil, uuid.New(), mgr, nil, wc, weather.NewMemCache(0, 0))(rec,
				httptest.NewRequest(http.MethodPost, "/api/trips/plan-multiday", bytes.NewBufferString(body)))
			var out struct {
				Days []struct {
					ArrivalSoC float64                   `json:"arrival_soc"`
					Reached    bool                      `json:"destination_reached"`
					Weather    *tripWeatherAdjustmentDTO `json:"weather_adjustment"`
				} `json:"days"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || len(out.Days) != 1 || out.Days[0].Weather == nil {
				t.Fatalf("%d %s", rec.Code, rec.Body.String())
			}
			d := out.Days[0]
			if !d.Reached || d.Weather.Unreachable != nil || !d.Weather.PlannerWeather {
				t.Errorf("reached %v unreachable %+v planner weather %v", d.Reached, d.Weather.Unreachable, d.Weather.PlannerWeather)
			}
			if math.Abs(d.Weather.FinalArrivalSoC-c.final) > 0.01 {
				t.Errorf("arrival %v, want %v", d.Weather.FinalArrivalSoC, c.final)
			}
			for i, l := range d.Weather.Legs {
				if l.Multiplier != c.mult || l.TempC == nil || *l.TempC != -30 || l.HeadwindKPH == nil || *l.HeadwindKPH < 20 {
					t.Errorf("leg %d = %+v, want multiplier %v and its weather", i, l, c.mult)
				}
			}
		})
	}
}

// A day has one arrival figure: the day's own, the last stop's and the correction's, with a night after it and on the last day. The planner
// arrives with 20; the setup alone, rain alone (made up), a difference under a point, and nothing at all.
func TestMultidayOneArrivalFigurePerDay(t *testing.T) {
	for name, c := range map[string]struct{ mult, want float64 }{"nothing": {1, 20}, "under a point": {1.01, 20}, "rain": {1.05, 17.75}, "setup": {1.2, 11}} {
		plan, _ := oneDayPlanner{}.PlanTrip(context.Background(), rivian.PlanTripInput{})
		adj := computeTripWeatherAdjustment(context.Background(), plan, 90, 10, nil, nil, c.mult, nil, false)
		rt := correctedPlan(plan, adj).Routes[0]
		for i, got := range []float64{adj.FinalArrivalSoC, adj.AdjustedArrivalSoC[1], rt.ArrivalSoC, rt.Waypoints[2].ArrivalSoC} {
			if math.Abs(got-c.want) > 0.01 {
				t.Errorf("%s: figure %d = %v, want %v", name, i, got, c.want)
			}
		}
	}

	// Through the endpoint, wet: two days, the first with a night. It leaves at a set time on the test clock, so the parked hours, and the charge day 2 starts with, do not move with the clock.
	om := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"hourly":{"time":["2026-01-01T00:00"],"temperature_2m":[-30],"apparent_temperature":[-30],"precipitation":[3]}}`))
	}))
	defer om.Close()
	mgr, err := settings.NewManager(context.Background(), weatherOnKV{}, settings.AIConfig{})
	if err != nil {
		t.Fatal(err)
	}
	wc := &weather.Client{HTTP: om.Client(), BaseURL: om.URL, ForecastURL: om.URL}
	rec := httptest.NewRecorder()
	noon := testNow.UTC().Truncate(24 * time.Hour).Add(42 * time.Hour).Format(time.RFC3339)
	body := `{` + mdVehicle + `"origin":{"latitude":40,"longitude":-100},"days":[{"depart_at":"` + noon + `","end":{"latitude":42,"longitude":-100},"overnight":{"l2_kw":7,"until":"08:00"}},{"end":{"latitude":44,"longitude":-100}}]}`
	handleTripPlanMultiday(plannerClient{Client: rivian.NewStub(), TripPlanner: oneDayPlanner{}}, nil, nil, uuid.New(), mgr, nil, wc, weather.NewMemCache(0, 0))(rec,
		httptest.NewRequest(http.MethodPost, "/api/trips/plan-multiday", bytes.NewBufferString(body)))
	var out struct {
		Days []struct {
			ArrivalSoC float64                   `json:"arrival_soc"`
			Chain      float64                   `json:"chain_arrival_soc"`
			Plan       rivian.TripPlan           `json:"plan"`
			Weather    *tripWeatherAdjustmentDTO `json:"weather_adjustment"`
		} `json:"days"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || len(out.Days) != 2 {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
	for i, d := range out.Days {
		rt := d.Plan.Routes[0]
		figures := []float64{d.ArrivalSoC, rt.ArrivalSoC, rt.Waypoints[2].ArrivalSoC, d.Weather.FinalArrivalSoC, d.Weather.AdjustedArrivalSoC[1]}
		if i == 0 {
			figures = append(figures, d.Chain)
		}
		for j, got := range figures {
			if math.Abs(got-17.75) > 0.01 {
				t.Errorf("day %d figure %d = %v, want 17.75", i+1, j, got)
			}
		}
	}
}

// Snow is named as snow, never as rain, and a day Rivian itself does not get through blames nothing of ours.
func TestStrandedDayText(t *testing.T) {
	snow := tripweather.NotCountedByRivian(&weather.Snapshot{TempC: -8, HasTemp: true, HasPrecip: true, PrecipMM: 1.2, HasConditions: true, Conditions: "snow"})
	cause := tripweather.Cause([]*weather.Snapshot{snow}, []float64{50})
	if cause != "snow" {
		t.Fatalf("cause = %q, want snow", cause)
	}
	at := func(c string) *tripUnreachableDTO { return &tripUnreachableDTO{Waypoint: 1, Cause: c, AddStop: true} }
	const end = " truck can't reach the end of day 2. "
	for _, c := range []struct {
		adj  tripWeatherAdjustmentDTO
		want string
	}{
		{tripWeatherAdjustmentDTO{PlannerWeather: true, Unreachable: at(cause)}, "With the snow counted, the" + end + "Add a stop."},
		{tripWeatherAdjustmentDTO{PlannerWeather: true, ProfileMultiplier: 1.1, Unreachable: at("setup")}, "With your truck's setup counted, the" + end + "Add a stop."},
		{tripWeatherAdjustmentDTO{PlannerWeather: true, ProfileMultiplier: 1.1, Unreachable: &tripUnreachableDTO{Waypoint: 1, Cause: "setup", LeaveWith: 85}}, "With your truck's setup counted, the" + end + "Leave with 85%."},
		{tripWeatherAdjustmentDTO{PlannerWeather: true, ProfileMultiplier: 1.1}, "The" + end + "Charge more before it, or add a stop."},
		{tripWeatherAdjustmentDTO{Unreachable: at("cold")}, "With the weather and your truck's setup counted, the" + end + "Add a stop."},
	} {
		if got := strandedDayText(&c.adj, 2); got != c.want {
			t.Errorf("%+v: %q", c.adj, got)
		}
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

type raisePlanner struct {
	calls int
	lost  bool // the planner itself does not get to the end
}

func (p *raisePlanner) PlanTrip(_ context.Context, in rivian.PlanTripInput) (*rivian.TripPlan, error) {
	p.calls++
	end := 10.0
	if p.lost {
		end = 0
	}
	return &rivian.TripPlan{Simulated: true, Status: "OK", Routes: []rivian.TripRoute{{DestinationReached: !p.lost, ArrivalSoC: end, Waypoints: []rivian.PlannedWaypoint{
		{WaypointType: "ORIGIN", Latitude: 40, Longitude: -100, DepartureSoC: in.StartingSoC},
		{WaypointType: "DC_CHARGE_STATION", Latitude: 41, Longitude: -100, ArrivalSoC: in.StartingSoC - 30, DepartureSoC: 62, ChargeDurationSec: 900},
		{WaypointType: "DESTINATION", Latitude: 42, Longitude: -100, ArrivalSoC: end},
	}}}}, nil
}

type coldDays struct {
	FailedDay int `json:"failed_day"`
	Days      []struct {
		Problem    string          `json:"problem"`
		ArrivalSoC float64         `json:"arrival_soc"`
		Plan       rivian.TripPlan `json:"plan"`
	} `json:"days"`
}

// planColdDays plans two very cold days.
func planColdDays(t *testing.T, p *raisePlanner) (out coldDays) {
	t.Helper()
	om := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"hourly":{"time":["2026-01-01T00:00"],"temperature_2m":[-7],"apparent_temperature":[-7]}}`))
	}))
	defer om.Close()
	mgr, err := settings.NewManager(context.Background(), weatherOnKV{}, settings.AIConfig{})
	if err != nil {
		t.Fatal(err)
	}
	wc := &weather.Client{HTTP: om.Client(), BaseURL: om.URL, ForecastURL: om.URL}
	c := plannerClient{Client: rivian.NewStub(), TripPlanner: p}
	rec := httptest.NewRecorder()
	body := `{` + mdVehicle + `"origin":{"latitude":40,"longitude":-100},"days":[{"end":{"latitude":42,"longitude":-100}},{"end":{"latitude":44,"longitude":-100}}]}`
	handleTripPlanMultiday(c, nil, nil, uuid.New(), mgr, nil, wc, weather.NewMemCache(0, 0))(rec,
		httptest.NewRequest(http.MethodPost, "/api/trips/plan-multiday", bytes.NewBufferString(body)))
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
	return out
}

// On a cold day of several, the charge before the long leg is raised: the trip goes on, the night starts from the reserve, and the planner is
// asked once a day. Made-up figures.
func TestMultidayColdDayChargesFurther(t *testing.T) {
	p := &raisePlanner{}
	out := planColdDays(t, p)
	if len(out.Days) != 2 || out.FailedDay != 0 {
		t.Fatalf("%+v", out)
	}
	if p.calls != 2 {
		t.Errorf("the planner was asked %d times for two days", p.calls)
	}
	for i, d := range out.Days {
		w := d.Plan.Routes[0].Waypoints[1]
		if w.DepartureSoC != 74 || w.PlannedDepartureSoC != 62 || w.ChargeLonger != "cold" || d.ArrivalSoC != 10 || d.Problem != "" || !d.Plan.Routes[0].DestinationReached {
			t.Errorf("day %d: charge %+v arrival %v problem %q", i+1, w, d.ArrivalSoC, d.Problem)
		}
	}
}

// A day the planner itself does not get through keeps the planner's reason: no charger in range, not a charge to correct.
func TestMultidayPlannersOwnLostDay(t *testing.T) {
	out := planColdDays(t, &raisePlanner{lost: true})
	if len(out.Days) == 0 || !strings.Contains(out.Days[0].Problem, "no fast charger in range") {
		t.Fatalf("%+v", out)
	}
}
