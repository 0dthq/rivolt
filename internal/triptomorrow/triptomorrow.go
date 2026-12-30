// Package triptomorrow is the "Plug in tonight" push: the evening before a saved trip's chosen departure, when the truck
// at its start does not have the charge the plan needs to leave with. It reads the saved plan and the truck's last
// recorded state; it calls Rivian and the planner for nothing.
package triptomorrow

import (
	"context"
	"encoding/json"
	"log/slog"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/zonelookup"
)

const (
	// CheckEvery is the timer.
	CheckEvery = 5 * time.Minute
	// From and Until are the hours, the day before departure on the start's clock, in which the alert goes.
	From, Until = 19, 22
	// OvernightLossPct is what a parked truck is taken to lose by morning.
	OvernightLossPct = 3
	// StartRadiusM is how close to the trip's start a truck counts as the one leaving.
	StartRadiusM = 50_000
	// NoReading: a reading older than this says nothing about tonight.
	NoReading = 24 * time.Hour
	// Stale readings are believed only when clearly short, by more than StaleMarginPct.
	Stale          = 6 * time.Hour
	StaleMarginPct = 5
	// DefaultTargetPct is the planner's arrival charge for a trip that names none.
	DefaultTargetPct = 20
	// PruneAfter is how long a claim is kept.
	PruneAfter = 30 * 24 * time.Hour
)

// Trip is one saved trip with a chosen departure.
type Trip struct {
	UserID uuid.UUID
	TripID uuid.UUID
	Inputs []byte
	Plan   []byte
}

// Truck is one of the account's trucks as last recorded. At is zero without a reading; HasPos false without a position.
type Truck struct {
	At         time.Time
	BatteryPct float64
	LimitPct   float64 // 0: not known
	PluggedIn  bool
	Lat, Lon   float64
	HasPos     bool
}

// Alert is what the push says.
type Alert struct {
	BatteryPct int
	NeedPct    int
	LimitPct   int // over 0: plugged in, with a charge limit below the need
}

type place struct {
	Lat float64 `json:"lat"`
	Lon float64 `json:"lon"`
}

type inputs struct {
	Origin         place  `json:"origin"`
	TargetSoC      string `json:"target_soc"`
	DepartureAt    string `json:"departure_at"`
	DepartureLocal string `json:"departure_local"`
	DepartureTZ    string `json:"departure_tz"`
}

type waypoint struct {
	ArrivalSoC   float64
	DepartureSoC float64
	NotReached   bool
}

type plan struct {
	Routes []struct{ Waypoints []waypoint }
}

// Departing is what a saved trip asks for: when it leaves, from where, and the charge it needs to leave with.
type Departing struct {
	At       time.Time
	Zone     *time.Location // the start's
	Lat, Lon float64
	NeedPct  int     // over 100: more than a full battery holds
	StartPct float64 // the charge the plan leaves with
}

// Read takes a saved trip apart; false when it names no departure or the plan does not say what it needs.
func Read(rawInputs, rawPlan []byte) (Departing, bool) {
	var in inputs
	if json.Unmarshal(rawInputs, &in) != nil {
		return Departing{}, false
	}
	zone, err := time.LoadLocation(zonelookup.For(in.Origin.Lat, in.Origin.Lon))
	if err != nil || zonelookup.For(in.Origin.Lat, in.Origin.Lon) == "" {
		return Departing{}, false
	}
	at, ok := departure(in, zone)
	if !ok {
		return Departing{}, false
	}
	need, start, ok := Need(rawPlan, in.TargetSoC)
	if !ok {
		return Departing{}, false
	}
	return Departing{At: at, Zone: zone, Lat: in.Origin.Lat, Lon: in.Origin.Lon, NeedPct: need, StartPct: start}, true
}

// departure is the moment the person picked. departure_local is on the clock of departure_tz; departure_at is what older
// saves have, a wall-clock time read on the start's clock, or an RFC 3339 moment.
func departure(in inputs, start *time.Location) (time.Time, bool) {
	wall, zone := in.DepartureLocal, start
	if wall == "" {
		wall = in.DepartureAt
	} else if in.DepartureTZ != "" {
		if z, err := time.LoadLocation(in.DepartureTZ); err == nil {
			zone = z
		}
	}
	if t, err := time.Parse(time.RFC3339, wall); err == nil {
		return t, true
	}
	for _, layout := range []string{"2006-01-02T15:04", "2006-01-02T15:04:05"} {
		if t, err := time.ParseInLocation(layout, wall, zone); err == nil {
			return t, true
		}
	}
	return time.Time{}, false
}

// Need is the charge to leave with: the plan's starting charge, less what it has to spare over the arrival target at its
// first charge stop (or the destination), plus the overnight loss. A multi-day plan counts its first day. A charge stop's
// arrival below the target is the plan's own choice and adds nothing; a destination's does. It can be over 100 (Decide). start
// is the charge the plan itself leaves with. False when the plan does not get there or does not say.
func Need(rawPlan []byte, target string) (need int, start float64, ok bool) {
	var saved struct {
		plan
		Kind string `json:"kind"`
		Days []struct {
			Plan plan `json:"plan"`
		} `json:"days"`
	}
	if json.Unmarshal(rawPlan, &saved) != nil {
		return 0, 0, false
	}
	p, days := saved.plan, 1
	if saved.Kind == "multiday" {
		if len(saved.Days) == 0 {
			return 0, 0, false
		}
		p, days = saved.Days[0].Plan, len(saved.Days)
	}
	if len(p.Routes) == 0 || len(p.Routes[0].Waypoints) < 2 {
		return 0, 0, false
	}
	w := p.Routes[0].Waypoints
	k := 1
	// A charge stop is one the plan leaves with more than it arrived with (as nextstop reads it): Rivian's type names vary.
	for k < len(w)-1 && w[k].DepartureSoC < w[k].ArrivalSoC+1 {
		k++
	}
	stop := w[k]
	start = w[0].DepartureSoC
	if start <= 0 || stop.NotReached || stop.ArrivalSoC <= 0 {
		return 0, 0, false
	}
	want, err := strconv.ParseFloat(strings.TrimSpace(target), 64)
	if err != nil || want < 0 || want > 100 {
		want = DefaultTargetPct
	}
	spare := stop.ArrivalSoC - want
	if spare < 0 && (k < len(w)-1 || days > 1) {
		spare = 0
	}
	need = int(math.Ceil(start - spare + OvernightLossPct - 1e-9))
	if need <= 0 {
		return 0, 0, false
	}
	return need, start, true
}

// Due says whether now is in the sending hours of the evening before d leaves.
func Due(d Departing, now time.Time) bool {
	y, m, day := d.At.In(d.Zone).Date()
	from := time.Date(y, m, day-1, From, 0, 0, 0, d.Zone)
	until := time.Date(y, m, day-1, Until, 0, 0, 0, d.Zone)
	return !now.Before(from) && now.Before(until)
}

// Decide is the alert for d, if the account's trucks warrant one. A truck within StartRadiusM of the start that can
// leave with enough silences it. With none there, a single truck that has no position at all but a fresh reading counts.
func Decide(d Departing, trucks []Truck, now time.Time) (Alert, bool) {
	var at []Truck
	for _, t := range trucks {
		if t.HasPos && distanceM(d.Lat, d.Lon, t.Lat, t.Lon) <= StartRadiusM {
			at = append(at, t)
		}
	}
	if len(at) == 0 && len(trucks) == 1 && !trucks[0].HasPos && now.Sub(trucks[0].At) <= Stale {
		at = trucks
	}
	// Over a full battery the alert says 100; a truck that already holds what the plan started with can do no better.
	needPct, enough := d.NeedPct, float64(d.NeedPct)
	if needPct > 100 {
		needPct, enough = 100, math.Min(d.StartPct, 100)
	}
	var best Truck
	found := false
	for _, t := range at {
		age := now.Sub(t.At)
		if t.At.IsZero() || age > NoReading || t.BatteryPct <= 0 {
			continue
		}
		need := float64(needPct)
		if t.BatteryPct >= enough ||
			(age > Stale && t.BatteryPct >= enough-StaleMarginPct) ||
			(t.PluggedIn && (t.LimitPct <= 0 || t.LimitPct >= need)) {
			return Alert{}, false
		}
		if !found || t.BatteryPct > best.BatteryPct {
			best, found = t, true
		}
	}
	if !found {
		return Alert{}, false
	}
	a := Alert{BatteryPct: int(math.Floor(best.BatteryPct + 1e-9)), NeedPct: needPct}
	if best.PluggedIn {
		a.LimitPct = int(math.Round(best.LimitPct))
	}
	return a, true
}

func distanceM(lat1, lon1, lat2, lon2 float64) float64 {
	const r = 6371000
	rad := math.Pi / 180
	a := math.Pow(math.Sin((lat2-lat1)*rad/2), 2) + math.Cos(lat1*rad)*math.Cos(lat2*rad)*math.Pow(math.Sin((lon2-lon1)*rad/2), 2)
	return 2 * r * math.Asin(math.Min(1, math.Sqrt(a)))
}

// Source reads what the job needs.
type Source interface {
	// Trips are the saved trips, of accounts with a device that wants the alert, whose chosen departure is near now.
	Trips(ctx context.Context, now time.Time) ([]Trip, error)
	Trucks(ctx context.Context, uid uuid.UUID) ([]Truck, error)
	// Claim reports whether this call is the one to alert for this departure of this trip.
	Claim(ctx context.Context, uid, tripID uuid.UUID, departAt time.Time) (bool, error)
	Prune(ctx context.Context, before time.Time) (int64, error)
}

// Job is the timer.
type Job struct {
	Source  Source
	Deliver func(ctx context.Context, uid uuid.UUID, a Alert) error
	Now     func() time.Time
	Logger  *slog.Logger

	lastPrune time.Time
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

// Tick looks at every trip leaving tomorrow once.
func (j *Job) Tick(ctx context.Context) {
	now := time.Now()
	if j.Now != nil {
		now = j.Now()
	}
	if now.Sub(j.lastPrune) >= time.Hour {
		j.lastPrune = now
		if _, err := j.Source.Prune(ctx, now.Add(-PruneAfter)); err != nil {
			j.log("trip-tomorrow: prune failed", "err", err.Error())
		}
	}
	trips, err := j.Source.Trips(ctx, now)
	if err != nil {
		j.log("trip-tomorrow: trips failed", "err", err.Error())
		return
	}
	for _, t := range trips {
		if err := j.check(ctx, t, now); err != nil {
			j.log("trip-tomorrow: check failed", "user_id", t.UserID.String(), "err", err.Error())
		}
	}
}

func (j *Job) check(ctx context.Context, t Trip, now time.Time) error {
	d, ok := Read(t.Inputs, t.Plan)
	if !ok || !Due(d, now) {
		return nil
	}
	trucks, err := j.Source.Trucks(ctx, t.UserID)
	if err != nil {
		return err
	}
	a, ok := Decide(d, trucks, now)
	if !ok {
		return nil
	}
	mine, err := j.Source.Claim(ctx, t.UserID, t.TripID, d.At)
	if err != nil || !mine {
		return err
	}
	return j.Deliver(ctx, t.UserID, a)
}

func (j *Job) log(msg string, args ...any) {
	if j.Logger != nil {
		j.Logger.Info(msg, args...)
	}
}
