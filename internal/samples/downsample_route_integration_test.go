//go:build integration

package samples_test

import (
	"context"
	"encoding/json"
	"math"
	"testing"
	"time"

	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/samples"
	"github.com/apohor/rivolt/internal/testpg"
)

// Thinning a long drive must not make holes in its line: positions that were recorded close together stay close (the maps draw a step of
// 500 m or more as a gap), while a gap the recording really had stays a gap. The answer stays within the cap.
func TestListBetweenDownsampledKeepsTheRoute(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()
	pool, err := db.Open(ctx, testpg.DSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	uid, err := db.EnsureUser(ctx, pool, "downsample-route")
	if err != nil {
		t.Fatal(err)
	}
	store := samples.NewFactory(pool, db.NewVehicleResolverFactory(pool)).For(uid)

	// Synthetic: four hours at 30 m/s east, a position every 6 s (180 m), with one 5 km stretch nothing was recorded on.
	const mPerDegLon = 85_000.0
	const n, holeAt, holeM = 2400, 1200, 5000.0
	start := time.Date(2026, 10, 10, 0, 0, 0, 0, time.UTC)
	rows := make([]samples.Sample, 0, n)
	x := 0.0
	for i := 0; i < n; i++ {
		if i == holeAt {
			x += holeM
		}
		rows = append(rows, samples.Sample{VehicleID: "rv-route", At: start.Add(time.Duration(i) * 6 * time.Second),
			Lat: 40, Lon: -100 + x/mPerDegLon, SpeedMph: 67, BatteryLevelPct: 80 - 40*float64(i)/n, ShiftState: "D", Source: "live"})
		x += 180
	}
	if err := store.InsertBulk(ctx, rows); err != nil {
		t.Fatal(err)
	}
	for _, limit := range []int{2000, 500} {
		began := time.Now()
		res, err := store.ListBetweenDownsampledVehicle(ctx, "rv-route", start.Add(-time.Second), start.Add(5*time.Hour), limit)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := json.Marshal(res.Samples)
		longest, holes := 0.0, 0
		for i := 1; i < len(res.Samples); i++ {
			a, b := res.Samples[i-1], res.Samples[i]
			d := math.Abs(b.Lon-a.Lon) * mPerDegLon
			longest = math.Max(longest, d)
			if d >= 500 {
				holes++
			}
		}
		t.Logf("limit %d: %d of %d rows, %d bytes, %s, %d steps of 500 m or more, longest %.0f m", limit, len(res.Samples), n, len(body), time.Since(began).Round(time.Millisecond), holes, longest)
		if len(res.Samples) > limit || !res.Reduced || res.Total != n {
			t.Fatalf("limit %d: %d rows, reduced=%v total=%d", limit, len(res.Samples), res.Reduced, res.Total)
		}
		// 500 rows cannot hold 430 km at 500 m a step with the chart's extremes too: only the drive page's own cap promises it.
		if limit == 2000 && (holes != 1 || longest < holeM) {
			t.Errorf("limit %d: %d holes (longest %.0f m), want only the one recorded", limit, holes, longest)
		}
	}
}
