package rivian

// The navigation a simulated drive carries on a replay install (preview): the destination, the route and the trip progress the live
// feed would decode, so the Live map shows a pin, a route and an ETA with no Rivian behind it. The drive is the errand and back: out to
// the errand with the errand as the destination, then home with home as the destination, and the trip ends on the last frame.
//
// The frames are asked for by the moment (NavFrameSource), not carried on the State, and every one repeats its leg's trip_info (the store
// takes a repeat as a refresh), so a monitor that joins mid-leg still has the route. They are decoded values built here; nothing is encoded
// and decoded.

import (
	"context"
	"math"
	"strings"
	"time"
)

const metresPerMile = 1609.344

// encodePolyline6 is the polyline algorithm at precision 6, the precision of the route the live feed carries.
func encodePolyline6(pts []samplePoint) string {
	var b strings.Builder
	var prevLat, prevLon int32
	for _, p := range pts {
		lat := int32(math.Round(p.Lat * 1e6))
		lon := int32(math.Round(p.Lon * 1e6))
		encodeSigned(&b, lat-prevLat)
		encodeSigned(&b, lon-prevLon)
		prevLat, prevLon = lat, lon
	}
	return b.String()
}

// NavFramesAt returns the navigation frames of the simulated drive under way at wall time at, or nil when there is none.
func (f *ReplayFeed) NavFramesAt(ctx context.Context, at time.Time) []*NavFrame {
	if f.sim == nil {
		return nil
	}
	for _, r := range f.sim.get(ctx).Runs {
		if base, _ := r.Kind.base(); base != SimDrive || at.Before(r.Start) || !at.Before(r.End) {
			continue
		}
		p, err := planSimFrom(r.Kind, r.Start, r.FromSoC)
		if err != nil {
			return nil
		}
		for _, seg := range p.segs {
			if seg.kind == segDrive {
				return simNavFrames(seg, p, at)
			}
		}
	}
	return nil
}

// simNavFrames is the navigation of one simulated drive segment at wall time at. The turn at the errand is the frame nearest it.
func simNavFrames(seg sampleSeg, p simPlan, at time.Time) []*NavFrame {
	shift, errand := p.shift, p.errand
	n := seg.frames()
	turn, best := 0, math.MaxFloat64
	for i := 0; i < n; i++ {
		fr := seg.frameAt(i)
		if d := haversineMeters(fr.Lat, fr.Lon, errand.Lat, errand.Lon); d < best {
			best, turn = d, i
		}
	}
	// The frame the moment falls in.
	i := int(at.Add(-shift).Sub(seg.start) / seg.step)
	i = max(0, min(i, n-1))
	if i == n-1 {
		return []*NavFrame{{Info: &NavInfo{}}} // no stops: the trip is over, and every later tick says only that
	}
	fr := seg.frameAt(i)
	// One trip home with the errand as a stop on the way.
	there, miThere := sampleRoad([]samplePoint{p.origin, errand})
	back, miBack := sampleRoad([]samplePoint{errand, p.origin})
	if p.road != nil {
		// An away start's road is a stored prefix, out and back the same way.
		there = p.road
		back = make([]samplePoint, len(p.road))
		for j, pt := range p.road {
			back[len(p.road)-1-j] = pt
		}
		miThere, miBack = pathMiles(there), pathMiles(back)
	}
	legs := []float64{miThere * metresPerMile, miBack * metresPerMile}
	path := append(append([]samplePoint{}, there...), back...)
	info := &NavInfo{Name: p.originName, Lat: p.origin.Lat, Lon: p.origin.Lon, Stops: 2, StopNames: []string{p.errandName, p.originName}, LegMetres: legs, Route: encodePolyline6(path)}
	next, to := 0, errand
	if i > turn {
		next, to = 1, p.origin
	}
	left := haversineMeters(fr.Lat, fr.Lon, to.Lat, to.Lon) * sampleRoadRatio
	out := []*NavFrame{{Info: info}, {Progress: &NavProgress{ETA: seg.frameAt(n - 1).At.Add(shift), NextStop: next, LegMetres: math.Min(left, legs[next]), HasLegDist: true}}}
	return out
}
