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

	// Synthetic drives east at 30 m/s, a position every 6 s (180 m): four hours with one 5 km stretch nothing was recorded on and a stop
	// of up to four minutes every half hour (recorded throughout, in gear), and 5 h 20 min non-stop (576 km, about as far as a charge goes).
	// A longer one than some 600 km at this spacing cannot keep its line inside the limit, and is thinned by the buckets alone.
	const mPerDegLon = 85_000.0
	const holeM = 5000.0
	drive := func(vehicle string, n, holeAt int, stops bool) time.Time {
		start := time.Date(2026, 10, 10, 0, 0, 0, 0, time.UTC)
		rows := make([]samples.Sample, 0, n)
		x := 0.0
		for i := 0; i < n; i++ {
			if i == holeAt {
				x += holeM
			}
			mph, stopped := 67.0, stops && i%300 >= 260 // 40 rows, 4 minutes
			if stopped {
				mph = 0
			}
			rows = append(rows, samples.Sample{VehicleID: vehicle, At: start.Add(time.Duration(i) * 6 * time.Second),
				Lat: 40, Lon: -100 + x/mPerDegLon, SpeedMph: mph, BatteryLevelPct: 80 - 40*float64(i)/float64(n), ShiftState: "D", Source: "live"})
			if !stopped {
				x += 180
			}
		}
		if err := store.InsertBulk(ctx, rows); err != nil {
			t.Fatal(err)
		}
		return start
	}
	for _, c := range []struct {
		vehicle      string
		n, holeAt    int
		stops        bool
		holes, limit int
	}{
		{"rv-stops", 2400, 1200, true, 1, 2000},
		{"rv-long", 3200, -1, false, 0, 2000},
	} {
		start := drive(c.vehicle, c.n, c.holeAt, c.stops)
		began := time.Now()
		res, err := store.ListBetweenDownsampledVehicle(ctx, c.vehicle, start.Add(-time.Second), start.Add(8*time.Hour), c.limit)
		if err != nil {
			t.Fatal(err)
		}
		took := time.Since(began)
		body, _ := json.Marshal(res.Samples)
		longest, quiet, holes := 0.0, time.Duration(0), 0
		for i := 1; i < len(res.Samples); i++ {
			a, b := res.Samples[i-1], res.Samples[i]
			d := math.Abs(b.Lon-a.Lon) * mPerDegLon
			longest, quiet = math.Max(longest, d), max(quiet, b.At.Sub(a.At))
			if d >= 500 {
				holes++
			}
		}
		t.Logf("%s: %d of %d rows, %d bytes, %s, %d steps of 500 m or more, longest %.0f m and %s", c.vehicle, len(res.Samples), c.n, len(body), took.Round(time.Millisecond), holes, longest, quiet)
		if len(res.Samples) > c.limit || !res.Reduced || res.Total != c.n {
			t.Fatalf("%s: %d rows, reduced=%v total=%d", c.vehicle, len(res.Samples), res.Reduced, res.Total)
		}
		if holes != c.holes || (c.holes > 0 && longest < holeM) {
			t.Errorf("%s: %d steps of 500 m or more (longest %.0f m), want %d, as recorded", c.vehicle, holes, longest, c.holes)
		}
		// The drive timeline shades 90 s without a row as "No telemetry".
		if quiet >= 90*time.Second {
			t.Errorf("%s: %s without a row, recorded every 6 s", c.vehicle, quiet)
		}
	}
}

// The answer's rows stand for the drive's time: the pages take averages and the speed colours' percentiles over rows, so slow stretches keep
// their share of them. Highway drives with town ends, 7.5% of their time under 60 mph.
func TestListBetweenDownsampledKeepsSlowStretchesTheirShare(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()
	pool, err := db.Open(ctx, testpg.DSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	uid, err := db.EnsureUser(ctx, pool, "downsample-share")
	if err != nil {
		t.Fatal(err)
	}
	store := samples.NewFactory(pool, db.NewVehicleResolverFactory(pool)).For(uid)

	const mPerDegLon = 85_000.0
	start := time.Date(2026, 10, 10, 0, 0, 0, 0, time.UTC)
	// Town at both ends.
	for _, c := range []struct {
		vehicle string
		n, town int
		every   int     // seconds between positions
		highway float64 // m/s
	}{
		{"rv-town", 3000, 112, 5, 31.3}, // 4 h 10 min at 70 mph
		{"rv-fast", 2400, 90, 3, 34.5},  // 2 h at 77 mph, a position every 3 s
	} {
		n, town := c.n, c.town
		rows := make([]samples.Sample, 0, n)
		x := 0.0
		for i := 0; i < n; i++ {
			ms := c.highway
			if i < town || i >= n-town {
				ms = 14
			}
			rows = append(rows, samples.Sample{VehicleID: c.vehicle, At: start.Add(time.Duration(i*c.every) * time.Second),
				Lat: 40, Lon: -100 + x/mPerDegLon, SpeedMph: ms * 2.23694, BatteryLevelPct: 80 - 60*float64(i)/float64(n), ShiftState: "D", Source: "live"})
			x += ms * float64(c.every)
		}
		if err := store.InsertBulk(ctx, rows); err != nil {
			t.Fatal(err)
		}
		res, err := store.ListBetweenDownsampledVehicle(ctx, c.vehicle, start.Add(-time.Second), start.Add(8*time.Hour), 2000)
		if err != nil {
			t.Fatal(err)
		}
		slow := 0
		for _, s := range res.Samples {
			if s.SpeedMph < 60 {
				slow++
			}
		}
		got, want := 100*float64(slow)/float64(len(res.Samples)), 100*float64(2*town)/float64(n)
		t.Logf("%s: %d of %d rows, %.1f%% under 60 mph, recorded %.1f%%", c.vehicle, len(res.Samples), n, got, want)
		if len(res.Samples) > 2000 || math.Abs(got-want) > 1.5 {
			t.Errorf("%s: %.1f%% of the rows are under 60 mph, recorded %.1f%% of the time", c.vehicle, got, want)
		}
	}
}
