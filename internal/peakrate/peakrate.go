// Package peakrate sends the "Charging at the peak rate" push: the truck is charging at the saved home place at a
// time the user's own off-peak schedule prices at its highest rate. Once per plug-in. Only accounts with a
// schedule, a home rate, a saved home and the switch on; an account that says it has one flat rate gets nothing.
//
// It reads the monitor's latest state on a timer: nothing here calls Rivian or wakes the truck. The claim
// (peak_rate_alerts, one row per vehicle and plug-in) keeps a restart or a second pod from sending it again.
package peakrate

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/fence"
	"github.com/apohor/rivolt/internal/offpeak"
	"github.com/apohor/rivolt/internal/rivian"
)

const (
	// CheckEvery is the timer.
	CheckEvery = time.Minute
	// SustainFor is how long the charge must be seen running at the peak rate.
	SustainFor = 5 * time.Minute
	// MaxAge is how old a state may be and still say the truck is charging now.
	MaxAge = 10 * time.Minute
	// HomeRadiusM is how near the saved home the truck must be.
	HomeRadiusM = 150.0
	// PruneAfter is how long a claim is kept.
	PruneAfter = 30 * 24 * time.Hour
	// minSaving: a smaller saving is left out of the text.
	minSaving = 1.0
)

// Vehicle is a truck whose owner has the alert on.
type Vehicle struct {
	UserID    uuid.UUID
	VehicleID uuid.UUID
	RivianID  string
	PackKWh   float64
}

// Plan is what an account's settings say about its electricity.
type Plan struct {
	Schedule         offpeak.Schedule
	HomeRate         float64
	Currency         string
	HomeLat, HomeLon float64
}

// Source reads what the job needs.
type Source interface {
	Vehicles(ctx context.Context) ([]Vehicle, error)
	// Plan is the account's schedule, rate and home; ok=false when any is missing or the account has one flat rate.
	Plan(ctx context.Context, uid uuid.UUID) (Plan, bool, error)
	Latest(uid uuid.UUID, rivianID string) (*rivian.State, time.Time)
	// PluggedSince names the current plug-in: the last moment the truck is known to have been off the cable. ok=false when
	// there is none in the recent history.
	PluggedSince(ctx context.Context, uid, vehicleID uuid.UUID) (time.Time, bool, error)
	// Claim reports whether this call is the one to alert for the plug-in.
	Claim(ctx context.Context, uid, vehicleID uuid.UUID, plugIn time.Time) (bool, error)
	Prune(ctx context.Context, before time.Time) (int64, error)
}

// Quote is what the alert says.
type Quote struct {
	Rate, Cheap float64
	Currency    string
	CheapFrom   time.Time // in the schedule's zone
	Saving      float64   // 0 when not known or too small to say
	TargetPct   int
	Dear        []Stretch // from now until CheapFrom, in order
}

// Stretch is a span of one rate, from the end of the one before it (the first from now).
type Stretch struct {
	Until time.Time
	Rate  float64
}

// Price says whether now is the plan's peak: its highest rate, with a cheaper one starting within a day. If so it
// gives both rates and when the cheaper one starts. An off-peak window below the highest rate is never the peak.
func Price(p Plan, now time.Time) (Quote, bool) {
	loc, err := time.LoadLocation(p.Schedule.TZ)
	if err != nil || p.HomeRate <= 0 || len(p.Schedule.Windows) == 0 {
		return Quote{}, false
	}
	// A week and a day covers every weekday and weekend window.
	ins := p.Schedule.Instances(now, now.AddDate(0, 0, 8))
	at := func(t time.Time) float64 {
		rate, inside := p.HomeRate, false
		for _, in := range ins {
			if !in.Start.After(t) && in.End.After(t) && (!inside || in.Rate < rate) {
				rate, inside = in.Rate, true
			}
		}
		return rate
	}
	top := p.HomeRate
	for _, w := range p.Schedule.Windows {
		top = math.Max(top, w.Rate)
	}
	current := at(now)
	if current < top-1e-6 {
		return Quote{}, false
	}
	// The rate only changes where a window starts or ends.
	cheap, from, day := current, time.Time{}, now.Add(24*time.Hour)
	for _, in := range ins {
		for _, t := range []time.Time{in.Start, in.End} {
			if !t.After(now) || t.After(day) {
				continue
			}
			if r := at(t); r < cheap-1e-6 || (r < cheap+1e-6 && !from.IsZero() && t.Before(from)) {
				cheap, from = r, t
			}
		}
	}
	// Two rates that read the same to the cent are no news.
	if from.IsZero() || math.Round(cheap*100) >= math.Round(current*100) {
		return Quote{}, false
	}
	var edges []time.Time
	for _, in := range ins {
		for _, t := range []time.Time{in.Start, in.End} {
			if t.After(now) && !t.After(from) {
				edges = append(edges, t)
			}
		}
	}
	slices.SortFunc(edges, time.Time.Compare)
	q := Quote{Rate: current, Cheap: cheap, Currency: p.Currency, CheapFrom: from.In(loc)}
	start := now
	for _, e := range edges {
		if e.After(start) {
			q.Dear = append(q.Dear, Stretch{Until: e, Rate: at(start)})
			start = e
		}
	}
	return q, true
}

// Charging says whether a fresh state shows the truck taking power.
func Charging(st *rivian.State, at, now time.Time) bool {
	if st == nil || at.IsZero() || now.Sub(at) > MaxAge {
		return false
	}
	cs := strings.ToLower(st.ChargerState)
	return strings.HasPrefix(cs, "charging") && cs != "charging_complete" && st.ChargerPowerKW > 0
}

// saving is what moving the energy this charge would take before the cheap hours saves: no more than the charger
// delivers until then.
func saving(st *rivian.State, packKWh float64, q Quote, now time.Time) (float64, int) {
	cap := st.BatteryCapacityKWh
	if cap <= 0 {
		cap = packKWh
	}
	left := st.ChargeTargetPct - st.BatteryLevelPct
	if cap <= 0 || left <= 0 || st.BatteryLevelPct <= 0 {
		return 0, 0
	}
	energy, v, start := left/100*cap, 0.0, now
	for _, d := range q.Dear {
		kwh := math.Min(energy, st.ChargerPowerKW*d.Until.Sub(start).Hours())
		v += kwh * (d.Rate - q.Cheap)
		energy, start = energy-kwh, d.Until
	}
	if v < minSaving {
		return 0, 0
	}
	return v, int(math.Round(st.ChargeTargetPct))
}

// Job is the timer.
type Job struct {
	Source  Source
	Deliver func(ctx context.Context, uid uuid.UUID, q Quote) error
	Now     func() time.Time
	Logger  *slog.Logger
	Fence   func(rivianID string) (fence.Token, fence.State)

	since     map[uuid.UUID]time.Time // when each vehicle was first seen charging at the dearer rate
	done      map[uuid.UUID]time.Time // the plug-in already settled in this process
	lastPrune time.Time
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

// Tick checks every candidate vehicle once.
func (j *Job) Tick(ctx context.Context) {
	if j.since == nil {
		j.since, j.done = map[uuid.UUID]time.Time{}, map[uuid.UUID]time.Time{}
	}
	now := j.now()
	vs, err := j.Source.Vehicles(ctx)
	if err != nil {
		j.log("peak-rate: candidates failed", "err", err.Error())
		return
	}
	for _, v := range vs {
		if err := j.check(ctx, v, now); err != nil && !errors.Is(err, fence.ErrFenced) {
			j.log("peak-rate: check failed", "user_id", v.UserID.String(), "err", err.Error())
		}
	}
	if now.Sub(j.lastPrune) >= time.Hour {
		j.lastPrune = now
		if _, err := j.Source.Prune(ctx, now.Add(-PruneAfter)); err != nil {
			j.log("peak-rate: prune failed", "err", err.Error())
		}
	}
}

func (j *Job) check(ctx context.Context, v Vehicle, now time.Time) error {
	st, at := j.Source.Latest(v.UserID, v.RivianID)
	if !Charging(st, at, now) {
		delete(j.since, v.VehicleID)
		return nil
	}
	plan, ok, err := j.Source.Plan(ctx, v.UserID)
	if err != nil {
		return fmt.Errorf("plan: %w", err)
	}
	// A state with no place is not at home.
	if !ok || (st.Latitude == 0 && st.Longitude == 0) || distanceM(st.Latitude, st.Longitude, plan.HomeLat, plan.HomeLon) > HomeRadiusM {
		delete(j.since, v.VehicleID)
		return nil
	}
	q, dear := Price(plan, now)
	if !dear {
		delete(j.since, v.VehicleID)
		return nil
	}
	first, seen := j.since[v.VehicleID]
	if !seen {
		j.since[v.VehicleID] = now
		return nil
	}
	if now.Sub(first) < SustainFor {
		return nil
	}
	if j.Fence != nil {
		tok, fs := j.Fence(v.RivianID)
		switch fs {
		case fence.Held:
			ctx = fence.With(ctx, tok)
		case fence.Warming, fence.Lost:
			return nil
		}
	}
	plugIn, ok, err := j.Source.PluggedSince(ctx, v.UserID, v.VehicleID)
	if err != nil {
		return fmt.Errorf("plug-in: %w", err)
	}
	if !ok {
		return nil
	}
	if d, ok := j.done[v.VehicleID]; ok && d.Equal(plugIn) {
		return nil
	}
	won, err := j.Source.Claim(ctx, v.UserID, v.VehicleID, plugIn)
	if err != nil {
		return fmt.Errorf("claim: %w", err)
	}
	j.done[v.VehicleID] = plugIn
	if !won {
		return nil
	}
	q.Saving, q.TargetPct = saving(st, v.PackKWh, q, now)
	if err := j.Deliver(ctx, v.UserID, q); err != nil {
		return fmt.Errorf("deliver: %w", err)
	}
	j.log("peak-rate: alert sent", "user_id", v.UserID.String())
	return nil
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
