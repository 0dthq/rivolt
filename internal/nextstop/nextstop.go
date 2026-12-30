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
	// Undated is how long the switch lasts for a trip whose plan has no dates.
	Undated = 48 * time.Hour
)

// Stop is one charge stop of a saved plan.
type Stop struct {
	Key      string // names the stop for the once-only claim
	Lat, Lon float64
	Target   float64 // the battery the plan leaves this stop with, percent
	Next     string  // the charger to reach next, as the plan names it; empty for the destination
}

type waypoint struct {
	Name         string
	WaypointType string
	Source       string
	Latitude     float64
	Longitude    float64
	ArrivalSoC   float64
	DepartureSoC float64
}

type plan struct {
	Routes []struct{ Waypoints []waypoint }
}

func stopsOf(p plan) []Stop {
	if len(p.Routes) == 0 {
		return nil
	}
	var out []Stop
	var names []string
	for _, w := range p.Routes[0].Waypoints {
		end := strings.EqualFold(w.WaypointType, "origin") || strings.EqualFold(w.WaypointType, "destination") || w.Source == "origin" || w.Source == "destination"
		// A charge stop is one the plan leaves with more than it arrived with.
		if end || w.DepartureSoC <= 0 || w.DepartureSoC < w.ArrivalSoC+1 || (w.Latitude == 0 && w.Longitude == 0) {
			continue
		}
		out = append(out, Stop{Key: fmt.Sprintf("%.4f,%.4f", w.Latitude, w.Longitude), Lat: w.Latitude, Lon: w.Longitude, Target: w.DepartureSoC})
		name := w.Name
		if name == "" {
			name = "the next stop"
		}
		names = append(names, name)
	}
	for i := 0; i+1 < len(out); i++ {
		out[i].Next = names[i+1]
	}
	return out
}

// Trip reads a saved plan (one day, or multi-day): its charge stops, and when the switch turned on at enabled ends.
func Trip(raw []byte, enabled time.Time) (stops []Stop, ends time.Time) {
	ends = enabled.Add(Undated)
	var multi struct {
		Kind string `json:"kind"`
		Days []struct {
			Plan     plan   `json:"plan"`
			DepartAt string `json:"depart_at"`
			ArriveAt string `json:"arrive_at"`
		} `json:"days"`
	}
	if err := json.Unmarshal(raw, &multi); err != nil {
		return nil, ends
	}
	if multi.Kind != "multiday" {
		var one plan
		if err := json.Unmarshal(raw, &one); err != nil {
			return nil, ends
		}
		return stopsOf(one), ends
	}
	for i, d := range multi.Days {
		stops = append(stops, stopsOf(d.Plan)...)
		if i == len(multi.Days)-1 {
			// Twelve hours of grace after the last day is due to arrive, as the trip's own "under way" reads.
			if t, err := time.Parse(time.RFC3339, d.ArriveAt); err == nil {
				ends = t.Add(12 * time.Hour)
			}
		}
	}
	return stops, ends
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
	// Claim reports whether this call is the one to alert for this stop of this charge.
	Claim(ctx context.Context, uid, tripID uuid.UUID, stopKey string) (bool, error)
}

// Alert is what the push says.
type Alert struct {
	BatteryPct int
	Next       string
}

type key struct {
	trip, vehicle uuid.UUID
	stop          string
}

// Job is the timer.
type Job struct {
	Source  Source
	Deliver func(ctx context.Context, uid uuid.UUID, a Alert) error
	Now     func() time.Time
	Logger  *slog.Logger
	Fence   func(rivianID string) (fence.Token, fence.State)

	below map[key]bool // stops the truck was seen charging at, short of the planned charge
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
	// Only what is still watched and short is carried to the next tick.
	below := map[key]bool{}
	now := j.now()
	for _, w := range ws {
		if err := j.check(ctx, w, now, below); err != nil && !errors.Is(err, fence.ErrFenced) {
			j.log("next-stop: check failed", "user_id", w.UserID.String(), "err", err.Error())
		}
	}
	j.below = below
}

func (j *Job) check(ctx context.Context, w Watch, now time.Time, below map[key]bool) error {
	st, at := j.Source.Latest(w.UserID, w.RivianID)
	if st == nil || at.IsZero() || now.Sub(at) > MaxAge || st.BatteryLevelPct <= 0 || (st.Latitude == 0 && st.Longitude == 0) {
		return nil
	}
	stops, ends := Trip(w.Plan, w.EnabledAt)
	if !now.Before(ends) {
		return nil
	}
	for _, s := range stops {
		if distanceM(st.Latitude, st.Longitude, s.Lat, s.Lon) > StopRadiusM {
			continue
		}
		k := key{w.TripID, w.VehicleID, s.Key}
		// The truck reports whole percents; the plan does not.
		target := math.Round(s.Target)
		if st.BatteryLevelPct < target {
			if j.below[k] || charging(st) {
				below[k] = true
			}
			return nil
		}
		if !j.below[k] {
			return nil // arrived with enough
		}
		if j.Fence != nil {
			tok, fs := j.Fence(w.RivianID)
			switch fs {
			case fence.Held:
				ctx = fence.With(ctx, tok)
			case fence.Warming, fence.Lost:
				below[k] = true
				return nil
			}
		}
		won, err := j.Source.Claim(ctx, w.UserID, w.TripID, s.Key)
		if err != nil {
			below[k] = true
			return fmt.Errorf("claim: %w", err)
		}
		if !won {
			return nil
		}
		if err := j.Deliver(ctx, w.UserID, Alert{BatteryPct: int(math.Round(st.BatteryLevelPct)), Next: s.Next}); err != nil {
			return fmt.Errorf("deliver: %w", err)
		}
		j.log("next-stop: alert sent", "user_id", w.UserID.String())
		return nil
	}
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
