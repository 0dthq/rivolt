// Package nextstop sends the "Enough to drive on" push: on a saved trip the person switched it on for, while the truck
// charges at one of the trip's charge stops, the moment the battery reaches the charge the saved plan leaves that stop
// with. Once per stop per charge. It says nothing when it does not know: no planned charge for the stop, no fresh
// reading, another charger, or a truck that arrived with enough.
//
// It reads the monitor's latest state on a timer: nothing here calls Rivian or wakes the truck.
package nextstop

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/fence"
	"github.com/apohor/rivolt/internal/rivian"
)

const (
	// CheckEvery is the timer.
	CheckEvery = time.Minute
	// MaxAge is how old a state may be and still say what the battery is.
	MaxAge = 10 * time.Minute
	// StopRadiusM is how near a planned charge stop the truck must be.
	StopRadiusM = 300.0
	// Undated is how long the switch lasts for a plan with no dates, or one switched on after its dates had passed.
	Undated = 48 * time.Hour
	// EarlyLeave is how long before a planned departure its stops already count: people leave early.
	EarlyLeave = 6 * time.Hour
	// Late is how long after the planned arrival the trip still counts as under way (as the trip's own "under way" reads).
	Late = 12 * time.Hour
)

// Stop is one charge stop of a saved plan.
type Stop struct {
	Key      string // names the stop for the once-only claim
	Lat, Lon float64
	Target   float64 // the battery the plan leaves this stop with, percent
	Next     string  // the charger to reach next, as the plan names it; empty for the destination
	// At is the planned arrival at this stop; From and Until bound its day. All zero where the dates say nothing.
	At, From, Until time.Time
}

type waypoint struct {
	Name         string
	WaypointType string
	Source       string
	Latitude     float64
	Longitude    float64
	ArrivalSoC   float64
	DepartureSoC float64
	// The planner's clock for this waypoint.
	ArrivalTimeUTC   string
	DepartureTimeUTC string
}

type plan struct {
	Routes []struct{ Waypoints []waypoint }
}

// stopsOf is one day's charge stops. last names what the day ends at, for the stop with no charger after it. At is the
// planner's arrival, still on the planner's clock.
func stopsOf(day int, p plan, last string) []Stop {
	if len(p.Routes) == 0 {
		return nil
	}
	var out []Stop
	var names []string
	for i, w := range p.Routes[0].Waypoints {
		end := strings.EqualFold(w.WaypointType, "origin") || strings.EqualFold(w.WaypointType, "destination") || w.Source == "origin" || w.Source == "destination"
		// A charge stop is one the plan leaves with more than it arrived with.
		if end || w.DepartureSoC <= 0 || w.DepartureSoC < w.ArrivalSoC+1 || (w.Latitude == 0 && w.Longitude == 0) {
			continue
		}
		out = append(out, Stop{Key: fmt.Sprintf("%d:%d:%.4f,%.4f", day, i, w.Latitude, w.Longitude), Lat: w.Latitude, Lon: w.Longitude,
			Target: w.DepartureSoC, At: moment(w.ArrivalTimeUTC)})
		name := w.Name
		if name == "" {
			name = "the next stop"
		}
		names = append(names, name)
	}
	for i := range out {
		if i+1 < len(out) {
			out[i].Next = names[i+1]
		} else {
			out[i].Next = last
		}
	}
	return out
}

// moment reads an RFC3339 time; zero where there is none.
func moment(s string) time.Time {
	t, _ := time.Parse(time.RFC3339, s)
	return t
}

// planTimes are when a day's plan itself leaves and arrives.
func planTimes(p plan) (depart, arrive time.Time) {
	if len(p.Routes) == 0 || len(p.Routes[0].Waypoints) == 0 {
		return
	}
	w := p.Routes[0].Waypoints
	return moment(w[0].DepartureTimeUTC), moment(w[len(w)-1].ArrivalTimeUTC)
}

type savedDay struct {
	Plan     plan   `json:"plan"`
	DepartAt string `json:"depart_at"`
	ArriveAt string `json:"arrive_at"`
}

// Trip reads a saved plan (one day, or multi-day): its charge stops, and when the switch turned on at enabled ends. A
// dated trip's stops count only on their own day. A plan with no dates, or one switched on after its dates passed, counts
// for Undated from then.
func Trip(raw []byte, enabled time.Time) (stops []Stop, ends time.Time) {
	ends = enabled.Add(Undated)
	var multi struct {
		Kind string     `json:"kind"`
		Days []savedDay `json:"days"`
	}
	if err := json.Unmarshal(raw, &multi); err != nil {
		return nil, ends
	}
	days := multi.Days
	if multi.Kind != "multiday" {
		var one plan
		if err := json.Unmarshal(raw, &one); err != nil {
			return nil, ends
		}
		dep, arr := planTimes(one)
		d := savedDay{Plan: one}
		if !dep.IsZero() && !arr.IsZero() {
			d.DepartAt, d.ArriveAt = dep.Format(time.RFC3339), arr.Format(time.RFC3339)
		}
		days = []savedDay{d}
	}
	dated := len(days) > 0 && !moment(days[len(days)-1].ArriveAt).IsZero()
	for _, d := range days {
		dated = dated && !moment(d.DepartAt).IsZero()
	}
	if dated {
		if over := moment(days[len(days)-1].ArriveAt).Add(Late); enabled.Before(over) {
			ends = over
		} else {
			dated = false
		}
	}
	for i, d := range days {
		last := ""
		if i+1 < len(days) {
			last = "the end of today's drive"
		}
		day := stopsOf(i, d.Plan, last)
		planned, _ := planTimes(d.Plan)
		for k := range day {
			at := day[k].At
			day[k].At = time.Time{}
			if !dated {
				continue
			}
			depart := moment(d.DepartAt)
			day[k].From, day[k].Until = depart.Add(-EarlyLeave), ends
			if i+1 < len(days) {
				day[k].Until = moment(days[i+1].DepartAt)
			}
			day[k].At = depart
			// The day may leave at another time than its plan was drawn for: the stop moves with it.
			if !at.IsZero() && !planned.IsZero() {
				day[k].At = depart.Add(at.Sub(planned))
			}
		}
		stops = append(stops, day...)
	}
	return stops, ends
}

// here is the planned stop the truck is at: within reach, on its day, and where the trip passes the same charger twice the
// visit planned nearest to now. Without dates two visits can't be told apart, so neither is said.
func here(stops []Stop, lat, lon float64, now time.Time) (Stop, bool) {
	var best Stop
	found := 0
	for _, s := range stops {
		if distanceM(lat, lon, s.Lat, s.Lon) > StopRadiusM || (!s.From.IsZero() && (now.Before(s.From) || !now.Before(s.Until))) {
			continue
		}
		if found == 0 || now.Sub(s.At).Abs() < now.Sub(best.At).Abs() {
			best = s
		}
		found++
	}
	if found > 1 && best.At.IsZero() {
		return Stop{}, false
	}
	return best, found > 0
}

// Watch is one saved trip with the switch on, and one of its owner's vehicles.
type Watch struct {
	UserID    uuid.UUID
	TripID    uuid.UUID
	VehicleID uuid.UUID
	RivianID  string
	Plan      []byte
	EnabledAt time.Time
}

// Source reads what the job needs.
type Source interface {
	Watches(ctx context.Context) ([]Watch, error)
	Latest(uid uuid.UUID, rivianID string) (*rivian.State, time.Time)
	// Short records that the truck is charging at this stop with less than the plan leaves it with. It is stored: a gap in
	// readings, a restart or another copy taking the truck over must not forget it.
	Short(ctx context.Context, uid, tripID uuid.UUID, stopKey string) error
	// Claim reports whether this call is the one to alert for this stop of this charge: the truck was seen short of it, and
	// nobody has alerted since.
	Claim(ctx context.Context, uid, tripID uuid.UUID, stopKey string) (bool, error)
}

// Alert is what the push says: the charge the plan needs to reach Next.
type Alert struct {
	NeedPct int
	Next    string
}

// Job is the timer.
type Job struct {
	Source  Source
	Deliver func(ctx context.Context, uid uuid.UUID, a Alert) error
	Now     func() time.Time
	Logger  *slog.Logger
	Fence   func(rivianID string) (fence.Token, fence.State)
}

func (j *Job) now() time.Time {
	if j.Now != nil {
		return j.Now()
	}
	return time.Now()
}

// Run ticks every CheckEvery until ctx ends.
func (j *Job) Run(ctx context.Context) {
	t := time.NewTicker(CheckEvery)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			j.Tick(ctx)
		}
	}
}

// Tick checks every trip with the switch on once.
func (j *Job) Tick(ctx context.Context) {
	ws, err := j.Source.Watches(ctx)
	if err != nil {
		j.log("next-stop: watches failed", "err", err.Error())
		return
	}
	now := j.now()
	for _, w := range ws {
		if err := j.check(ctx, w, now); err != nil && !errors.Is(err, fence.ErrFenced) {
			j.log("next-stop: check failed", "user_id", w.UserID.String(), "err", err.Error())
		}
	}
}

func (j *Job) check(ctx context.Context, w Watch, now time.Time) error {
	st, at := j.Source.Latest(w.UserID, w.RivianID)
	if st == nil || at.IsZero() || now.Sub(at) > MaxAge || st.BatteryLevelPct <= 0 || (st.Latitude == 0 && st.Longitude == 0) {
		return nil
	}
	stops, ends := Trip(w.Plan, w.EnabledAt)
	if !now.Before(ends) {
		return nil
	}
	s, ok := here(stops, st.Latitude, st.Longitude, now)
	if !ok {
		return nil
	}
	// The truck reports whole percents; the plan does not. Never less than the plan needs.
	need := math.Ceil(s.Target - 1e-9)
	short := st.BatteryLevelPct < need
	if short && !charging(st) {
		return nil
	}
	if j.Fence != nil {
		tok, fs := j.Fence(w.RivianID)
		switch fs {
		case fence.Held:
			ctx = fence.With(ctx, tok)
		case fence.Warming, fence.Lost:
			return nil
		}
	}
	if short {
		if err := j.Source.Short(ctx, w.UserID, w.TripID, s.Key); err != nil {
			return fmt.Errorf("mark short: %w", err)
		}
		return nil
	}
	won, err := j.Source.Claim(ctx, w.UserID, w.TripID, s.Key)
	if err != nil {
		return fmt.Errorf("claim: %w", err)
	}
	if !won {
		return nil // arrived with enough, or already said
	}
	if err := j.Deliver(ctx, w.UserID, Alert{NeedPct: int(need), Next: s.Next}); err != nil {
		return fmt.Errorf("deliver: %w", err)
	}
	j.log("next-stop: alert sent", "user_id", w.UserID.String())
	return nil
}

func charging(st *rivian.State) bool {
	cs := strings.ToLower(st.ChargerState)
	return strings.HasPrefix(cs, "charging") && cs != "charging_complete" && st.ChargerPowerKW > 0
}

func (j *Job) log(msg string, args ...any) {
	if j.Logger != nil {
		j.Logger.Info(msg, args...)
	}
}

func distanceM(aLat, aLon, bLat, bLon float64) float64 {
	const r = 6371000.0
	rad := math.Pi / 180
	dLat, dLon := (bLat-aLat)*rad, (bLon-aLon)*rad
	h := math.Sin(dLat/2)*math.Sin(dLat/2) + math.Cos(aLat*rad)*math.Cos(bLat*rad)*math.Sin(dLon/2)*math.Sin(dLon/2)
	return 2 * r * math.Asin(math.Sqrt(h))
}
