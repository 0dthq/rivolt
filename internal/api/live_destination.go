package api

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"sync/atomic"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/forward"
	"github.com/apohor/rivolt/internal/rivian"
)

// liveDestinationRouteSlackM is how far the route's last point may be from the destination for a precision to count as the right one.
const liveDestinationRouteSlackM = 2000.0

const metresPerMile = 1609.344

// liveDestinationBody is what a client sees for an active trip: the place, the arrival and the way. It is in memory on the owner pod and
// nowhere else; this struct is also the only thing a forwarded reply carries (sealed).
type liveDestinationBody struct {
	Name           string   `json:"name"`
	Lat            float64  `json:"lat"`
	Lon            float64  `json:"lon"`
	ETA            string   `json:"eta"`
	MilesLeft      *float64 `json:"miles_left,omitempty"` // always miles, whatever the user's unit; the client converts. Omitted when the distance is unknown.
	Route          string   `json:"route,omitempty"`
	RoutePrecision int      `json:"route_precision,omitempty"`
	// NextStop is the stop before the destination that the truck reaches next; omitted on the last leg.
	NextStop *liveDestinationStop `json:"next_stop,omitempty"`
	// Arrival is the battery expected on arrival; omitted until the drive is long enough to say.
	Arrival *liveArrival `json:"arrival,omitempty"`
}

// liveArrival is an estimate of the battery on arrival, in percent. Low and High are one figure near the destination and a range far out.
type liveArrival struct {
	LowPct  int `json:"low_pct"`
	HighPct int `json:"high_pct"`
}

// arrivalOf is the mean of what this drive has used per mile and the truck's own range figure; with no range figure, the drive's own use
// alone. nil without the distance left, before 10 miles and 3 points of battery, without a battery reading, or when the whole estimate is
// below empty (a 0 would read as a sure arrival on nothing). With a charging stop ahead the caller does not ask.
func arrivalOf(socNow, rangeMi float64, milesLeft *float64, driveMi, socUsed float64) *liveArrival {
	if milesLeft == nil || socNow <= 0 || driveMi < 10 || socUsed < 3 {
		return nil
	}
	left := *milesLeft
	pct := socNow - left*socUsed/driveMi
	if rangeMi > 0 {
		pct = (pct + socNow*(rangeMi-left)/rangeMi) / 2
	}
	off := 0.0
	if left > 60 {
		off = 8
		if left >= 100 {
			off = 10
		}
	}
	if pct+off < 0 {
		return nil
	}
	at := func(v float64) int { return int(math.Min(100, math.Max(0, math.Round(v)))) }
	return &liveArrival{LowPct: at(pct - off), HighPct: at(pct + off)}
}

// liveDestinationFor is the monitor's trip for the vehicle with the arrival estimate from its own drive and state.
func liveDestinationFor(mon *rivian.StateMonitor, vehicleID string) liveDestinationWire {
	t, ok := mon.NavDestination(vehicleID)
	wire := liveDestinationOf(t, ok)
	if wire.Trip == nil || t.ChargeAhead {
		return wire
	}
	d := mon.ActiveDrive(vehicleID)
	st, _ := mon.Latest(vehicleID)
	if d != nil && st != nil {
		wire.Trip.Arrival = arrivalOf(st.BatteryLevelPct, st.DistanceToEmpty*1000/metresPerMile, wire.Trip.MilesLeft, d.DistanceMi, d.SoCUsedPct)
	}
	return wire
}

type liveDestinationStop struct {
	Name  string   `json:"name"`
	Miles *float64 `json:"miles,omitempty"` // as MilesLeft
}

// liveDestinationWire is the owner's answer to a forwarded live_destination. Trip is null when there is no active trip, so "no trip" and
// "a trip" have the same shape and both travel sealed.
type liveDestinationWire struct {
	Trip *liveDestinationBody `json:"trip"`
}

func liveDestinationOf(t rivian.NavTrip, ok bool) liveDestinationWire {
	if !ok {
		return liveDestinationWire{}
	}
	b := &liveDestinationBody{Name: t.Name, Lat: t.Lat, Lon: t.Lon, ETA: t.ETA.UTC().Format(time.RFC3339)}
	if t.Route != "" {
		prec := routePrecisionFor(t.Route, t.Lat, t.Lon)
		if prec != 0 {
			b.Route, b.RoutePrecision = t.Route, prec
		}
		if f := navRoutePrecisionObserver.Load(); f != nil {
			(*f)(routePrecisionResult(prec))
		}
	}
	if t.HasDist { // without a leg distance MetresLeft is the later legs only: leave the miles out
		b.MilesLeft = tenthMiles(t.MetresLeft)
	}
	if n := t.NextStop; n != nil {
		b.NextStop = &liveDestinationStop{Name: n.Name}
		if n.HasDist {
			b.NextStop.Miles = tenthMiles(n.Metres)
		}
	}
	return liveDestinationWire{Trip: b}
}

func tenthMiles(metres float64) *float64 {
	mi := math.Round(metres/metresPerMile*10) / 10
	return &mi
}

// ServeLiveDestination is the owner's side of a forwarded live_destination: its own monitor's in-memory trip for the vehicle, and no Rivian
// call. The monitor answers only while the user's live_destination flag is on (its decode gate), so flag-off reads as no trip. The body
// is plain here; the forwarder seals it before it reaches Redis.
func ServeLiveDestination(mon *rivian.StateMonitor, vehicleID string) forward.Result {
	if mon == nil {
		return forward.Result{Status: http.StatusServiceUnavailable, Class: forward.ClassUnavailable, Body: json.RawMessage(`{}`)}
	}
	raw, err := json.Marshal(liveDestinationFor(mon, vehicleID))
	if err != nil {
		return forward.Result{Status: http.StatusBadGateway, Class: forward.ClassInternal}
	}
	return forward.Result{Status: http.StatusOK, Body: raw}
}

// forwardLiveDestination reads the trip from the vehicle's group owner. It is only asked on a pod that holds no tokens for the account, so
// that pod has no trip of its own: when the forwarder falls soft (no Redis, no group) and runs the call here, the answer "no trip" would be a
// guess, and the caller gets the retryable 503 instead.
func (sf *stateForward) forwardLiveDestination(ctx context.Context, vehicleID string) (liveDestinationWire, error) {
	group, ok := sf.groupOf(vehicleID)
	if !ok {
		return liveDestinationWire{}, errOwnerUnavailable
	}
	res, _, err := sf.fw.Do(ctx, forward.Call{Kind: forward.KindLiveDestination, User: sf.user.String(), Group: group, Args: forward.LiveDestinationArgs{VehicleID: vehicleID}},
		func(context.Context) (forward.Result, error) {
			return forward.Result{}, errOwnerUnavailable
		})
	if err != nil {
		return liveDestinationWire{}, err
	}
	if res.Status != http.StatusOK {
		return liveDestinationWire{}, errOwnerUnavailable
	}
	var out liveDestinationWire
	if err := json.Unmarshal(res.Body, &out); err != nil {
		return liveDestinationWire{}, errOwnerUnavailable
	}
	return out, nil
}

// requireUserFlagMW answers 404 unless the signed-in user's flag is on. It is the same 404 the router gives an unknown path and the
// ownership gate gives another user's vehicle, so the endpoint's existence is not a probe.
func requireUserFlagMW(on func(uuid.UUID) bool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			// Before any answer, so the ownership gate's 404 carries the header too: a 404 that differs from the flag-off one is a probe.
			w.Header().Set("Cache-Control", "private, no-store")
			uid, ok := auth.UserFromContext(r.Context())
			if !ok || uid == uuid.Nil || on == nil || !on(uid) {
				http.NotFound(w, r)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// handleLiveDestination serves GET /api/live-destination/{vehicleID}: 204 with no active trip, 200 with the trip. Never cached. The
// vehicle belongs to the user (the ownership gate ran) and the user's flag is on (the flag gate ran) before it is reached.
func handleLiveDestination(c rivian.Client, mon *rivian.StateMonitor, sf *stateForward) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "private, no-store")
		id := chi.URLParam(r, "vehicleID")
		if id == "" {
			http.Error(w, "vehicleID required", http.StatusBadRequest)
			return
		}
		local := func() liveDestinationWire {
			if mon == nil {
				return liveDestinationWire{}
			}
			return liveDestinationFor(mon, id)
		}
		var wire liveDestinationWire
		if rivian.IsUnheld(c) && sf != nil && sf.fw != nil && sf.groupOf != nil {
			// No tokens here: the group's owner holds the trip (this pod answers itself only when it is the owner).
			var err error
			if wire, err = sf.forwardLiveDestination(r.Context(), id); err != nil {
				writeUnheld(w)
				return
			}
		} else {
			wire = local()
		}
		if wire.Trip == nil {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		writeJSON(w, http.StatusOK, wire.Trip)
	}
}

// navRoutePrecisionObserver is told, for each answer that had a route, which precision was chosen ("5", "6") or "unfit". Set once at start.
var navRoutePrecisionObserver atomic.Pointer[func(string)]

// SetNavRoutePrecisionObserver installs the observer for route precision results; nil removes it.
func SetNavRoutePrecisionObserver(f func(result string)) {
	if f == nil {
		navRoutePrecisionObserver.Store(nil)
		return
	}
	navRoutePrecisionObserver.Store(&f)
}

func routePrecisionResult(prec int) string {
	switch prec {
	case 5:
		return "5"
	case 6:
		return "6"
	}
	return "unfit"
}

// routePrecisionFor says which polyline precision (5 or 6) the route was encoded at, or 0 when neither fits. Rivian sends precision 5 and the
// sim sends 6, and the wrong one scales every point by 10, so the answer is the precision whose last point lands within
// liveDestinationRouteSlackM of the destination. Neither fitting means the route is not trusted and is left out. Nothing is logged.
func routePrecisionFor(route string, lat, lon float64) int {
	if route == "" {
		return 0
	}
	for _, prec := range []int{5, 6} {
		if rl, ro, ok := polylineLast(route, prec); ok && haversineMetres(rl, ro, lat, lon) <= liveDestinationRouteSlackM {
			return prec
		}
	}
	return 0
}

// polylineLast decodes an encoded polyline and returns its last point. It is false for an empty or malformed string (a truncated value, or
// a byte outside the encoding's range).
func polylineLast(s string, prec int) (lat, lon float64, ok bool) {
	var la, lo, n int
	scale := math.Pow10(prec)
	for i := 0; i < len(s); {
		var v [2]int
		for k := 0; k < 2; k++ {
			shift, res := 0, 0
			for {
				if i >= len(s) || shift > 30 {
					return 0, 0, false
				}
				c := int(s[i]) - 63
				i++
				if c < 0 || c > 63 {
					return 0, 0, false
				}
				res |= (c & 0x1f) << shift
				shift += 5
				if c < 0x20 {
					break
				}
			}
			if res&1 != 0 {
				v[k] = ^(res >> 1)
			} else {
				v[k] = res >> 1
			}
		}
		la += v[0]
		lo += v[1]
		n++
	}
	if n == 0 {
		return 0, 0, false
	}
	return float64(la) / scale, float64(lo) / scale, true
}

func haversineMetres(lat1, lon1, lat2, lon2 float64) float64 {
	const r = 6371000.0
	rad := math.Pi / 180
	dLat, dLon := (lat2-lat1)*rad, (lon2-lon1)*rad
	h := math.Sin(dLat/2)*math.Sin(dLat/2) + math.Cos(lat1*rad)*math.Cos(lat2*rad)*math.Sin(dLon/2)*math.Sin(dLon/2)
	return 2 * r * math.Asin(math.Sqrt(h))
}
