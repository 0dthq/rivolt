//go:build integration

package deployconfig_test

import (
	"context"
	"testing"
	"time"

	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/deployconfig"
	"github.com/apohor/rivolt/internal/testpg"
)

// A pod's report replaces its earlier one, reads back newest first with the
// hidden settings still hidden, and a report older than Keep is dropped by
// the next write and never read.
func TestWriteAndLatest(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	pool, err := db.Open(ctx, testpg.DSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })

	vars := deployconfig.Collect([]string{"RIVOLT_SITE=lab", "RIVOLT_KEK=secret-kek"})
	if err := deployconfig.Write(ctx, pool, deployconfig.Report{Pod: "rivolt-api-1", Site: "lab", Role: "api", Version: "v1.0.0", Vars: vars}); err != nil {
		t.Fatal(err)
	}
	// An old pod, written straight in: past Keep.
	if _, err := pool.ExecContext(ctx, `INSERT INTO deploy_config_reports (pod, started_at, seen_at) VALUES ('old-pod', now() - interval '31 days', now() - interval '31 days')`); err != nil {
		t.Fatal(err)
	}
	got, err := deployconfig.Latest(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].Pod != "rivolt-api-1" {
		t.Fatalf("a report past Keep must not be read: %+v", got)
	}

	time.Sleep(10 * time.Millisecond)
	if err := deployconfig.Write(ctx, pool, deployconfig.Report{Pod: "rivolt-api-2", Site: "cloud", Role: "api", Version: "v1.0.1", Vars: vars}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(10 * time.Millisecond)
	if err := deployconfig.Write(ctx, pool, deployconfig.Report{Pod: "rivolt-api-1", Site: "lab", Role: "api", Version: "v1.0.2", AdminOnly: true, Vars: vars}); err != nil {
		t.Fatal(err)
	}
	var leaked int
	if err := pool.QueryRowContext(ctx, `SELECT count(*) FROM deploy_config_reports WHERE vars::text LIKE '%secret-kek%'`).Scan(&leaked); err != nil || leaked != 0 {
		t.Fatalf("a hidden value reached the database: %d %v", leaked, err)
	}
	var old int
	if err := pool.QueryRowContext(ctx, `SELECT count(*) FROM deploy_config_reports WHERE pod = 'old-pod'`).Scan(&old); err != nil || old != 0 {
		t.Fatalf("a write must drop reports past Keep: %d %v", old, err)
	}
	got, err = deployconfig.Latest(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].Pod != "rivolt-api-1" || got[0].Version != "v1.0.2" || !got[0].AdminOnly || got[1].Pod != "rivolt-api-2" {
		t.Fatalf("newest first, one row per pod: %+v", got)
	}
	if got[0].StartedAt.Location() != time.UTC {
		t.Fatal("started_at must be UTC")
	}
	for _, v := range got[0].Vars {
		switch v.Name {
		case "RIVOLT_SITE":
			if v.Value == nil || *v.Value != "lab" {
				t.Fatalf("RIVOLT_SITE must be shown: %+v", v)
			}
		case "RIVOLT_KEK":
			if v.Value != nil {
				t.Fatal("RIVOLT_KEK must be stored without its value")
			}
		}
	}
}

// A report is running while its pod keeps saying so: Touch moves seen_at and
// nothing else, and writes the report again if its row is gone.
func TestTouchKeepsAReportRunning(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	pool, err := db.Open(ctx, testpg.DSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	rep := deployconfig.Report{Pod: "rivolt-jobs-1", Site: "lab", Role: "jobs", Version: "1.0.0"}
	latest := func() deployconfig.Report {
		t.Helper()
		got, err := deployconfig.Latest(ctx, pool)
		if err != nil || len(got) != 1 {
			t.Fatalf("one report: %v %+v", err, got)
		}
		return got[0]
	}
	if err := deployconfig.Write(ctx, pool, rep); err != nil {
		t.Fatal(err)
	}
	if !latest().Running {
		t.Fatal("a report just written is running")
	}
	if _, err := pool.ExecContext(ctx, `UPDATE deploy_config_reports SET started_at = now() - interval '2 days', seen_at = now() - interval '4 minutes'`); err != nil {
		t.Fatal(err)
	}
	before := latest()
	if before.Running {
		t.Fatal("a pod not heard from for 4 minutes is not running")
	}
	if err := deployconfig.Touch(ctx, pool, rep); err != nil {
		t.Fatal(err)
	}
	if after := latest(); !after.Running || !after.StartedAt.Equal(before.StartedAt) {
		t.Fatalf("touched: running, same start: %+v", after)
	}
	if _, err := pool.ExecContext(ctx, `DELETE FROM deploy_config_reports`); err != nil {
		t.Fatal(err)
	}
	if err := deployconfig.Touch(ctx, pool, rep); err != nil {
		t.Fatal(err)
	}
	if !latest().Running {
		t.Fatal("a missing row is written again")
	}
}

// A pod that shuts down says so and is not running from that moment; one that
// only vanished is after it missed a few check-ins (the test above).
func TestStopEndsAReportRunningAtOnce(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	pool, err := db.Open(ctx, testpg.DSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	stop := make(chan struct{})
	done := make(chan struct{})
	go func() {
		defer close(done)
		deployconfig.KeepReporting(ctx, stop, pool, deployconfig.Report{Pod: "rivolt-api-1", Version: "1.0.0"}, func(err error) { t.Error(err) })
	}()
	running := func() (all []bool) {
		t.Helper()
		got, err := deployconfig.Latest(ctx, pool)
		if err != nil {
			t.Fatal(err)
		}
		for _, r := range got {
			all = append(all, r.Running)
		}
		return all
	}
	for len(running()) == 0 {
		time.Sleep(20 * time.Millisecond)
	}
	if got := running(); !got[0] {
		t.Fatal("a pod that just started is running")
	}
	close(stop)
	<-done
	if got := running(); len(got) != 1 || got[0] {
		t.Fatalf("a pod that shut down is kept, and not running: %v", got)
	}
}

// A pod that restarts in place (a crash loop) keeps when it started, so a roll
// that is stuck on it is not seen as new again; another release starts anew.
func TestRestartKeepsTheStart(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	pool, err := db.Open(ctx, testpg.DSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	start := func(version string) time.Time {
		t.Helper()
		if err := deployconfig.Write(ctx, pool, deployconfig.Report{Pod: "rivolt-api-3", Version: version}); err != nil {
			t.Fatal(err)
		}
		got, err := deployconfig.Latest(ctx, pool)
		if err != nil || len(got) != 1 {
			t.Fatalf("one report: %v %+v", err, got)
		}
		return got[0].StartedAt
	}
	start("1.5.51")
	if _, err := pool.ExecContext(ctx, `UPDATE deploy_config_reports SET started_at = now() - interval '2 hours'`); err != nil {
		t.Fatal(err)
	}
	if got := start("1.5.51"); time.Since(got) < time.Hour {
		t.Fatalf("a restart keeps the start: %s", got)
	}
	if got := start("1.5.52"); time.Since(got) > time.Minute {
		t.Fatalf("another release starts now: %s", got)
	}
}
