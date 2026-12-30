package tripshare

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"slices"
	"strings"
	"time"
)

// Receipt is the data behind the on-device trip receipt image (a saved trip drawn as a till receipt by the browser): built field by field from the
// saved plan, like Snapshot, and never stored. Places are areas only (AreaNamer on the point rounded to areaStepDeg), and every figure that
// could narrow the exact start or destination is rounded. The rules are DA's R1-R11 (trip receipt ruling, Nov 20).
type Receipt struct {
	// DepartAt is the moment the trip leaves and DepartTZ the zone it leaves in, only when asked for (ReceiptInput.Departure).
	DepartAt string       `json:"depart_at,omitempty"`
	DepartTZ string       `json:"depart_tz,omitempty"`
	TZ       string       `json:"tz,omitempty"`
	StartSoC float64      `json:"start_soc"`
	Start    string       `json:"start"`
	End      string       `json:"end"`
	Legs     []ReceiptRow `json:"rows"`
	Totals   ReceiptTotal `json:"totals"`
	// Sketch is the route as polyline6 segments cut at the start, the destination, every added stop and home; only when asked for and only when
	// something is left after the cut. Never the planned polyline.
	Sketch []string `json:"sketch,omitempty"`
}

// ReceiptRow is one line: a drive between two places or a charging stop. Names are areas, or a public charger's own name.
type ReceiptRow struct {
	Kind    string  `json:"kind"` // "drive", "charge" (a public charger) or "stop" (a stop the user added, or a charger inside a private place)
	From    string  `json:"from,omitempty"`
	To      string  `json:"to,omitempty"`
	Name    string  `json:"name,omitempty"`
	DistM   int     `json:"dist_m,omitempty"`
	DurS    int     `json:"dur_s,omitempty"`
	FromSoC float64 `json:"from_soc"`
	ToSoC   float64 `json:"to_soc"`
	MaxKW   float64 `json:"max_kw,omitempty"`
	Rounded bool    `json:"rounded,omitempty"`
}

type ReceiptTotal struct {
	DistM  int `json:"dist_m"`
	DriveS int `json:"drive_s"`
	// ChargeS is the charging time of the charge rows shown, so the "Charging" line adds up with them; the home charges folded away are in TripS only.
	ChargeS int `json:"charge_s"`
	// TripS is the whole trip: all driving and all charging, folded home charges included, so Leave + TripS reaches Arrive. Rounded to 5 min when
	// anything was folded at home or a row is rounded, so a gap to Driving + Charging reads as rounding, not as an exact hidden stop. Exact
	// figures were asked for: not rounded, so that gap is the hidden stop.
	TripS int `json:"trip_s"`
	Stops int `json:"stops"`
	// Longer: a charge takes longer than planned, so every time after it and the time on the road are the least they could be.
	Longer bool `json:"longer,omitempty"`
	// ArriveAt is there only when the departure was asked for: with TripS it says when the trip leaves.
	ArriveAt   string  `json:"arrive_at,omitempty"`
	ArrivalSoC float64 `json:"arrival_soc"`
}

// AreaNamer names the place around a point already rounded to the grid ("Pasadena area"). It is given nothing finer than the grid.
type AreaNamer func(ctx context.Context, lat, lon float64) string

// ReceiptInput is Input plus what the receipt needs: whether the sketch is wanted, the distance unit's step, whether the user asked for exact
// figures instead of rounded ones (names and the sketch are the same either way), and the namer.
type ReceiptInput struct {
	Input
	Sketch bool
	Metric bool
	Exact  bool
	// Departure puts the times of day on the receipt: when it leaves and when it arrives. Without it there is none, only how long things take.
	Departure bool
	DepartTZ  string
	Name      AreaNamer
}

// ErrNoLegs is a plan without the per-stop distances the legs are made from (a plan saved before they were recorded).
var ErrNoLegs = errors.New("tripshare: plan has no leg distances")

const (
	roundMi  = 5 * 1609.344
	roundKm  = 5000.0
	roundSec = 300
)

// roundDist rounds metres to 5 mi, or 5 km when metric.
func roundDist(m float64, metric bool) int {
	step := roundMi
	if metric {
		step = roundKm
	}
	return int(math.Round(math.Round(m/step) * step))
}

// roundSecs rounds seconds to 5 minutes.
func roundSecs(s float64) int { return int(math.Round(s/roundSec)) * roundSec }

func roundTime(iso string) string {
	t, err := time.Parse(time.RFC3339, iso)
	if err != nil {
		return ""
	}
	return time.Unix(int64(math.Round(float64(t.Unix())/roundSec))*roundSec, 0).UTC().Format(time.RFC3339)
}

// areaName names a rounded point, once per point.
func areaName(ctx context.Context, n AreaNamer, lat, lon float64) string {
	if s := AreaName(ctx, n, lat, lon); s != "" {
		return s
	}
	return "an area"
}

// AreaName is the area a place is in, looked up from the point rounded to the grid; "" when there is no name for it.
func AreaName(ctx context.Context, n AreaNamer, lat, lon float64) string {
	if n == nil {
		return ""
	}
	return strings.TrimSpace(n(ctx, roundArea(lat), roundArea(lon)))
}

// BuildReceipt makes the receipt, or ErrUnsupported / ErrTooShort (as Build) / ErrNoLegs.
func BuildReceipt(ctx context.Context, in ReceiptInput) (*Receipt, error) {
	snap, err := Build(in.Input)
	if err != nil {
		return nil, err
	}
	var p plan
	_ = json.Unmarshal(in.Plan, &p) // Build has parsed it
	rt := p.Routes[0]
	// A card of a trip that does not get there would print charge levels nobody arrives with.
	if slices.ContainsFunc(rt.Waypoints, func(w planWaypoint) bool { return w.NotReached }) {
		return nil, ErrUnsupported
	}

	type place struct {
		w       planWaypoint
		name    string // what a row says for this place: an area, or a public charger's own name
		exact   bool   // a public charger away from every private place: its legs may stay exact
		isCharg bool
		label   string // the row for an added stop ("Stop · <area>", "Overnight · <area>")
	}
	var stops []place
	var origin, dest *planWaypoint
	var mids []planWaypoint
	for i := range rt.Waypoints {
		w := rt.Waypoints[i]
		switch {
		case w.Source == "origin" || strings.EqualFold(w.WaypointType, "origin"):
			origin = &rt.Waypoints[i]
		case w.Source == "destination" || strings.EqualFold(w.WaypointType, "destination"):
			dest = &rt.Waypoints[i]
		default:
			mids = append(mids, w)
		}
	}
	if origin == nil || dest == nil || len(mids) != len(snap.Stops) {
		return nil, ErrUnsupported
	}
	r := &Receipt{TZ: snap.TZ, StartSoC: origin.DepartureSoC}
	if in.Departure && in.DepartAt != "" {
		r.DepartAt, r.DepartTZ = in.DepartAt, in.DepartTZ
	}
	arriveAt := arrival(in.DepartAt, origin.DepartureTimeUTC, dest.ArrivalTimeUTC)
	r.Start = areaName(ctx, in.Name, snap.Start.Lat, snap.Start.Lon)
	r.End = areaName(ctx, in.Name, snap.End.Lat, snap.End.Lon)
	stops = append(stops, place{w: *origin, name: r.Start})
	for i, w := range mids {
		s := snap.Stops[i]
		pl := place{w: w}
		if s.Kind == "charger" {
			pl.name, pl.exact, pl.isCharg = w.Name, true, true
		} else {
			pl.name = areaName(ctx, in.Name, s.Lat, s.Lon)
			pl.label = "Stop · " + pl.name
			if w.Source == "overnight" {
				pl.label = "Overnight · " + pl.name
			} else if w.Source == "planner" {
				// A planner charger hidden because it is inside home or the cut: no name, but it is still a charge and counts as one.
				pl.label, pl.isCharg = "Charging · "+pl.name, true
			}
		}
		stops = append(stops, pl)
	}
	stops = append(stops, place{w: *dest, name: r.End})

	// The home area at either end is left out: a run of points inside the saved home (at the effective cut radius) from the start, or back to the
	// destination, is no trip. The first row starts at the last point of the leading run, the last row ends where the trailing run begins.
	first, last := 0, len(stops)-1
	if in.Home != nil {
		home := Circle{in.Home.Lat, in.Home.Lon, EffectiveCut(in.CutM, in.Home)}
		inHome := func(i int) bool { return inAny([]Circle{home}, stops[i].w.Latitude, stops[i].w.Longitude) }
		lead, trail := 0, last
		for lead < last && inHome(0) && inHome(lead+1) {
			lead++
		}
		for trail > 0 && inHome(last) && inHome(trail-1) {
			trail--
		}
		if inHome(0) && lead < trail {
			first = lead
		}
		if inHome(last) && first < trail {
			last = trail
		}
	}
	if first > 0 {
		r.StartSoC = stops[first].w.DepartureSoC
	}
	if last < len(stops)-1 {
		stops[last].name = r.End
	}

	if origin.DistanceFromOriginMeters == 0 && dest.DistanceFromOriginMeters == 0 {
		return nil, ErrNoLegs
	}
	var tripS int
	anyRounded := false
	prevDepart := origin.DepartureTimeUTC
	for i := 1; i < len(stops); i++ {
		a, b := stops[i-1], stops[i]
		if i-1 == first && first > 0 {
			a.name = r.Start
		}
		dist := b.w.DistanceFromOriginMeters - a.w.DistanceFromOriginMeters
		dur := secsBetween(prevDepart, b.w.ArrivalTimeUTC)
		exact := in.Exact || a.exact && b.exact
		row := ReceiptRow{Kind: "drive", From: a.name, To: b.name, FromSoC: a.w.DepartureSoC, ToSoC: b.w.ArrivalSoC, Rounded: !exact}
		if exact {
			row.DistM, row.DurS = int(math.Round(dist)), int(dur)
		} else {
			row.DistM, row.DurS = roundDist(dist, in.Metric), roundSecs(dur)
		}
		shown := i > first && i <= last
		if shown {
			r.Legs = append(r.Legs, row)
		}
		r.Totals.DriveS += int(dur)
		tripS += int(dur)
		anyRounded = anyRounded || (shown && !exact)
		prevDepart = b.w.DepartureTimeUTC
		switch {
		case i == len(stops)-1:
		case !shown || i == last:
			// Hidden with the home area, but its charging time still counts.
			if b.isCharg {
				tripS += b.w.ChargeDurationSec
			}
		case b.isCharg:
			row := ReceiptRow{Kind: "charge", Name: chargeName(b.name, b.label), DurS: b.w.ChargeDurationSec, FromSoC: b.w.ArrivalSoC, ToSoC: b.w.DepartureSoC, MaxKW: b.w.MaxPowerKW}
			if b.label != "" {
				row.MaxKW = 0 // a hidden charger shows its area only: a kW figure could single the charger out
			}
			r.Legs = append(r.Legs, row)
			r.Totals.ChargeS += b.w.ChargeDurationSec
			tripS += b.w.ChargeDurationSec
			r.Totals.Stops++
		default:
			dur := secsBetween(b.w.ArrivalTimeUTC, b.w.DepartureTimeUTC)
			if !in.Exact {
				dur = float64(roundSecs(dur))
			}
			r.Legs = append(r.Legs, ReceiptRow{Kind: "stop", Name: b.label, DurS: int(dur), FromSoC: b.w.ArrivalSoC, ToSoC: b.w.DepartureSoC})
		}
	}
	r.Totals.ArrivalSoC = rt.ArrivalSoC
	r.Totals.Longer = slices.ContainsFunc(rt.Waypoints, func(w planWaypoint) bool { return w.ChargeLonger != "" })
	if dist := dest.DistanceFromOriginMeters - origin.DistanceFromOriginMeters; in.Exact {
		r.Totals.DistM = int(math.Round(dist))
	} else {
		r.Totals.DistM, arriveAt = roundDist(dist, in.Metric), roundTime(arriveAt)
		r.Totals.DriveS = roundSecs(float64(r.Totals.DriveS))
	}
	// The whole trip is Arrive minus Leave, so the card's Leave + total = Arrive holds whatever the stops (added ones included) took; the
	// sum of driving and charging stands in only when either time is missing.
	r.Totals.TripS = tripS
	if dep, arr := parseTime(in.DepartAt), parseTime(arriveAt); !dep.IsZero() && !arr.IsZero() && arr.After(dep) {
		r.Totals.TripS = int(arr.Sub(dep).Seconds())
	}
	if !in.Exact && (first > 0 || last < len(stops)-1 || anyRounded) {
		r.Totals.TripS = roundSecs(float64(r.Totals.TripS))
	}
	if in.Departure {
		r.Totals.ArriveAt = arriveAt
	}
	if in.Sketch {
		r.Sketch = snap.Route.Segments
	}
	return r, nil
}

// arrival is the plan's arrival for a trip that leaves at leave: a plan made for another time than the saved departure is moved, as the trip page
// shows it.
func arrival(leave, planned, arrive string) string {
	to, from, at := parseTime(leave), parseTime(planned), parseTime(arrive)
	if to.IsZero() || from.IsZero() || at.IsZero() {
		return arrive
	}
	return at.Add(to.Sub(from)).UTC().Format(time.RFC3339)
}

func parseTime(iso string) time.Time {
	t, err := time.Parse(time.RFC3339, iso)
	if err != nil {
		return time.Time{}
	}
	return t
}

func secsBetween(a, b string) float64 {
	ta, errA := time.Parse(time.RFC3339, a)
	tb, errB := time.Parse(time.RFC3339, b)
	if errA != nil || errB != nil || tb.Before(ta) {
		return 0
	}
	return tb.Sub(ta).Seconds()
}

// chargeName is a public charger's own name, or the "Charging · <area>" label of one hidden inside a private place.
func chargeName(name, label string) string {
	if label != "" {
		return label
	}
	return name
}
