package analytics

import (
	"fmt"
	"math/rand"
	"runtime"
	"testing"
)

// Grouping an account's charges costs memory in step with their number, however many are at one place: comparing every
// charge with every other once took 4 GB for 20,000 and would have the pod killed.
func TestClusterChargesAtOnePlaceStaysSmall(t *testing.T) {
	const n = 10_000
	r := rand.New(rand.NewSource(1))
	points := make([]ChargePoint, n)
	for i := range points {
		// Within about 30 m of one driveway.
		points[i] = ChargePoint{ID: fmt.Sprint(i), Lat: 30 + r.Float64()*0.0003, Lon: -97 + r.Float64()*0.0003, MaxPowerKW: 7}
	}
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	out := ClusterCharges(points, DefaultParams())
	runtime.ReadMemStats(&after)
	if mb := (after.TotalAlloc - before.TotalAlloc) >> 20; mb > 32 {
		t.Errorf("grouping %d charges allocated %d MB, want at most 32", n, mb)
	}
	if len(out) != 1 || out[0].Label != LabelHome || out[0].Sessions != n {
		t.Errorf("got %d groups, first %+v sessions", len(out), out[0].Sessions)
	}
}

// The grouping is the textbook one: checked against comparing every pair, on scattered made-up points.
func TestDBSCANMatchesComparingEveryPair(t *testing.T) {
	r := rand.New(rand.NewSource(2))
	for run := 0; run < 200; run++ {
		lat, lon := -80+r.Float64()*160, -180+r.Float64()*360
		n, spread, minPts := 1+r.Intn(150), 0.002+r.Float64()*0.03, 1+r.Intn(6)
		geo := make([]ChargePoint, n)
		for i := range geo {
			geo[i] = ChargePoint{Lat: lat + r.Float64()*spread, Lon: lon + r.Float64()*spread}
		}
		want, got := everyPair(geo, 200, minPts), dbscan(geo, 200, minPts)
		for i := range want {
			if want[i] != got[i] {
				t.Fatalf("run %d (%d points, minPts %d): point %d is %d, want %d", run, n, minPts, i, got[i], want[i])
			}
		}
	}
}

// everyPair is DBSCAN as written in the books.
func everyPair(geo []ChargePoint, eps float64, minPts int) []int {
	near := func(i int) (out []int) {
		for j := range geo {
			if haversineMeters(geo[i].Lat, geo[i].Lon, geo[j].Lat, geo[j].Lon) <= eps {
				out = append(out, j)
			}
		}
		return out
	}
	labels, seen, id := make([]int, len(geo)), make([]bool, len(geo)), 0
	for i := range geo {
		if seen[i] {
			continue
		}
		seen[i] = true
		queue := near(i)
		if len(queue) < minPts {
			labels[i] = -1
			continue
		}
		id++
		labels[i] = id
		for k := 0; k < len(queue); k++ {
			j := queue[k]
			if labels[j] <= 0 {
				labels[j] = id
			}
			if !seen[j] {
				seen[j] = true
				if more := near(j); len(more) >= minPts {
					queue = append(queue, more...)
				}
			}
		}
	}
	return labels
}
