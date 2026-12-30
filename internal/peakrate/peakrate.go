// Package peakrate sends the "Charging at the peak rate" push: the truck is charging at the saved home place at a
// time the user's own off-peak schedule prices above its cheapest hours. Once per plug-in. Only accounts with a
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
	// SustainFor is how long the charge must be seen running at the dearer rate.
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
	// PluggedSince names the current plug-in: the last recorded moment the truck was not plugged in. ok=false when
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
}

// Price says whether now is dearer than the schedule's cheapest hours, and if so both rates and when the cheap
// hours next start.
func Price(p Plan, now time.Time) (Quote, bool) {
	loc, err := time.LoadLocation(p.Schedule.TZ)
	if err != nil || p.HomeRate <= 0 || len(p.Schedule.Windows) == 0 {
		return Quote{}, false
	}
	const eps = 1e-6
	// A week and a day covers every weekday and weekend window.
	ins := p.Schedule.Instances(now, now.AddDate(0, 0, 8))
	current, inside := p.HomeRate, false
	cheap := p.HomeRate
	var insideEnd time.Time
	for _, in := range ins {
		cheap = math.Min(cheap, in.Rate)
		if !in.Start.After(now) && in.End.After(now) && (!inside || in.Rate < current) {
			current, inside, insideEnd = in.Rate, true, in.End
		}
	}
	if current <= cheap+eps {
		return Quote{}, false
	}
	var from time.Time
	for _, in := range ins {
		if in.Rate <= cheap+eps && in.Start.After(now) && (from.IsZero() || in.Start.Before(from)) {
			from = in.Start
		}
	}
	// The flat rate is the cheapest: the cheap hours start when the dearer window ends.
	if inside && p.HomeRate <= cheap+eps && (from.IsZero() || insideEnd.Before(from)) {
		from = insideEnd
	}
	if from.IsZero() {
		return Quote{}, false
	}
	return Quote{Rate: current, Cheap: cheap, Currency: p.Currency, CheapFrom: from.In(loc)}, true
}

// Charging says whether a fresh state shows the truck taking power.
func Charging(st *rivian.State, at, now time.Time) bool {
	if st == nil || at.IsZero() || now.Sub(at) > MaxAge {
		return false
	}
	cs := strings.ToLower(st.ChargerState)
	return strings.HasPrefix(cs, "charging") && cs != "charging_complete" && st.ChargerPowerKW > 0
}

func saving(st *rivian.State, packKWh float64, q Quote) (float64, int) {
	cap := st.BatteryCapacityKWh
	if cap <= 0 {
		cap = packKWh
	}
	left := st.ChargeTargetPct - st.BatteryLevelPct
	if cap <= 0 || left <= 0 || st.BatteryLevelPct <= 0 {
		return 0, 0
	}
	v := left / 100 * cap * (q.Rate - q.Cheap)
	if q.Currency == "USD" && v < minSaving {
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
	q.Saving, q.TargetPct = saving(st, v.PackKWh, q)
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
