package api

import (
	"context"
	"math"
	"testing"
	"time"

	"github.com/apohor/rivolt/internal/maps"
	"github.com/apohor/rivolt/internal/radar"
	"github.com/apohor/rivolt/internal/rivian"
)

// windingRoad is a made-up mountain road northward from lat0 to lat1, a vertex about every 15 m, with bends of two sizes.
func windingRoad(lat0, lat1 float64) [][2]float64 {
	n := int((lat1 - lat0) * 111_000 / 15)
	out := make([][2]float64, 0, n+1)
	for i := 0; i <= n; i++ {
		la := lat0 + (lat1-lat0)*float64(i)/float64(n)
		out = append(out, [2]float64{la, -100 + 0.004*math.Sin(la*300) + 0.0006*math.Sin(la*2500)})
	}
	return out
}

// distToLine is how far p is from the line, in metres (flat earth: the pieces are short).
func distToLine(p [2]float64, line [][2]float64) float64 {
	k := math.Cos(p[0] * math.Pi / 180)
	best := math.MaxFloat64
	for i := 1; i < len(line); i++ {
		ax, ay := (line[i-1][1]-p[1])*k*111_195, (line[i-1][0]-p[0])*111_195
		bx, by := (line[i][1]-p[1])*k*111_195, (line[i][0]-p[0])*111_195
		dx, dy := bx-ax, by-ay
		t := 0.0
		if l := dx*dx + dy*dy; l > 0 {
			t = math.Max(0, math.Min(1, -(ax*dx+ay*dy)/l))
		}
		best = math.Min(best, math.Hypot(ax+t*dx, ay+t*dy))
	}
	return best
}

// The served line is drawn as the road, close up too: no bend of the road is more than 3 m from it (10 m before).
func TestServedLineStaysOnTheRoad(t *testing.T) {
	road := windingRoad(30.0, 30.2)
	thin := maps.JoinLegs(maps.SimplifyLegs([][][2]float64{road}, geometryToleranceM, maxGeometryPoints))
	worst := 0.0
	for _, p := range road {
		worst = math.Max(worst, distToLine(p, thin))
	}
	if worst > 3.1 {
		t.Errorf("the line is up to %.1f m off the road, want at most 3", worst)
	}
	if len(thin) >= len(road)/2 {
		t.Errorf("%d of %d points kept: the line is hardly thinned", len(thin), len(road))
	}
}

// The climb and the radar read the same road from a line at 3 m as from one at 10 m, with as many readings: the samples are taken by distance,
// not by vertex.
func TestClimbAndRadarDoNotDependOnTheLinesTolerance(t *testing.T) {
	legs := [][][2]float64{windingRoad(30.0, 30.6), windingRoad(30.6, 31.4)}
	wps := []rivian.PlannedWaypoint{timedWP(30.0, 0, 0), timedWP(30.6, time.Hour, time.Hour+20*time.Minute), timedWP(31.4, 3*time.Hour, 3*time.Hour)}
	for i := range wps {
		end := legs[min(i, 1)][0]
		if i == 2 {
			end = legs[1][len(legs[1])-1]
		}
		wps[i].Latitude, wps[i].Longitude = end[0], end[1]
	}
	type result struct {
		climb        []legClimb
		rain         []string
		dem, reading int
	}
	read := func(tol float64) result {
		geom := maps.EncodePolyline6(maps.JoinLegs(maps.SimplifyLegs(legs, tol, maxGeometryPoints)))
		var r result
		dem := &fakeDEM{h: func(lat float64) float64 { r.dem++; return 800 + 400*math.Sin(lat*20) }}
		r.climb = routeClimb(context.Background(), dem, geom, 6, wps).Legs
		fr := &fakeRadar{at: func(lat float64, _ time.Time) (radar.Level, bool) {
			if lat > 31 {
				return radar.Rain, true
			}
			return radar.Dry, true
		}}
		for _, l := range routeLegRadar(context.Background(), fr, geom, 6, wps) {
			r.rain = append(r.rain, string(l))
		}
		r.reading = fr.calls
		return r
	}
	was, is := read(10), read(geometryToleranceM)
	if len(is.climb) != 2 || len(is.rain) != 2 || is.rain[0] != was.rain[0] || is.rain[1] != was.rain[1] {
		t.Fatalf("legs: climb %d, radar %v, at 10 m %v", len(is.climb), is.rain, was.rain)
	}
	for i := range is.climb {
		if !is.climb[i].OK || math.Abs(is.climb[i].ClimbM/was.climb[i].ClimbM-1) > 0.005 || math.Abs(is.climb[i].DescentM/was.climb[i].DescentM-1) > 0.005 {
			t.Errorf("leg %d: climb %.1f and descent %.1f m, at 10 m %.1f and %.1f", i, is.climb[i].ClimbM, is.climb[i].DescentM, was.climb[i].ClimbM, was.climb[i].DescentM)
		}
	}
	if d := is.dem - was.dem; d > was.dem/50 || is.reading > was.reading+was.reading/50+1 {
		t.Errorf("readings: %d heights and %d radar, at 10 m %d and %d", is.dem, is.reading, was.dem, was.reading)
	}
	t.Logf("heights %d (10 m: %d), radar %d (10 m: %d)", is.dem, was.dem, is.reading, was.reading)
}

// longRoad is a road north with small bends and wide ones, the wider the further out, as real roads have: thinned to 10 m it keeps about half
// the points it has at 3 m. A vertex every 80 m.
func longRoad(from, to [2]float64) [][2]float64 {
	n := int((to[0] - from[0]) * 111_195 / 80)
	out := make([][2]float64, 0, n+1)
	for i := range n + 1 {
		f := float64(i) / float64(n)
		la, m := from[0]+(to[0]-from[0])*f, 0.0
		for wave := 500.0; wave < 9000; wave *= 2 {
			m += 5 * math.Pow(wave/500, 1.7) * math.Sin(2*math.Pi*la*111_195/wave+wave)
		}
		m *= math.Min(1, 40*math.Min(f, 1-f)) // straight into the stops
		out = append(out, [2]float64{la, from[1] + m/111_195/math.Cos(la*math.Pi/180)})
	}
	out[0], out[n] = from, to
	return out
}

// windingRouter answers with such a road between every two stops.
type windingRouter struct{ fakeGeoRouter }

func (*windingRouter) RouteChecked(_ context.Context, locs [][2]float64, _ maps.RouteOpts) (maps.Route, error) {
	var rt maps.Route
	for i := 0; i+1 < len(locs); i++ {
		rt.Legs = append(rt.Legs, maps.RouteLeg{Shape: longRoad(locs[i], locs[i+1])})
	}
	return rt, nil
}

func BenchmarkClimbByTolerance(b *testing.B) {
	road := [][][2]float64{windingRoad(30.0, 31.5)}
	wps := []rivian.PlannedWaypoint{wp(30.0), wp(31.5)}
	for name, tol := range map[string]float64{"10m": 10, "3m": 3} {
		line := maps.JoinLegs(maps.SimplifyLegs(road, tol, maxGeometryPoints))
		geom := maps.EncodePolyline6(line)
		dem := &fakeDEM{h: func(lat float64) float64 { return 800 + 400*math.Sin(lat*20) }}
		b.Run(name, func(b *testing.B) {
			b.ReportMetric(float64(len(line)), "points")
			for i := 0; i < b.N; i++ {
				routeClimb(context.Background(), dem, geom, 6, wps)
			}
		})
	}
}

func BenchmarkThinByTolerance(b *testing.B) {
	road := [][][2]float64{windingRoad(30.0, 31.5)}
	for name, tol := range map[string]float64{"10m": 10, "3m": 3} {
		b.Run(name, func(b *testing.B) {
			for i := 0; i < b.N; i++ {
				maps.SimplifyLegs(road, tol, maxGeometryPoints)
			}
		})
	}
}
