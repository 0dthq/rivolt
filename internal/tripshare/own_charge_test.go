package tripshare

import (
	"context"
	"encoding/json"
	"testing"
	"time"
)

// ownChargePlan is a saved plan with the account's own past fast charge (overnight.OwnVisit) everywhere a plan could carry one.
func ownChargePlan(t *testing.T, plan json.RawMessage) json.RawMessage {
	t.Helper()
	backup := map[string]any{"within_km": 48, "charger": map[string]any{"lat": 36.95, "lon": -104.1, "distance_m": 5,
		"own": map[string]any{"at": "2026-11-03T18:00:00Z", "max_power_kw": 120, "unlisted": true}}}
	var m map[string]any
	if err := json.Unmarshal(plan, &m); err != nil {
		t.Fatal(err)
	}
	m["overnight_backup"] = backup
	for _, rt := range m["Routes"].([]any) {
		r := rt.(map[string]any)
		r["overnight_backup"] = backup
		for _, w := range r["Waypoints"].([]any) {
			w.(map[string]any)["overnight_backup"] = backup
		}
	}
	b, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// A share link and a receipt are the same with and without it, and the multi-day plan that really carries it can't be shared at all. When
// multi-day sharing comes, this test must grow with it.
func TestOwnChargeIsNeverShared(t *testing.T) {
	line := eastLine(36.9, -104.5, 1000, 121)
	plan := planJSON(t, line, receiptWps(line), nil)
	in := func(p json.RawMessage) Input {
		return Input{Title: "Trip", Plan: p, DepartAt: "2026-11-21T15:00:00Z", PlannedAt: time.Unix(1, 0), CutM: 4000}
	}
	link := func(p json.RawMessage) string {
		s, err := Build(in(p))
		if err != nil {
			t.Fatal(err)
		}
		b, _ := json.Marshal(s)
		return string(b)
	}
	receipt := func(p json.RawMessage) string {
		r, err := BuildReceipt(context.Background(), ReceiptInput{Input: in(p), Sketch: true, Name: func(context.Context, float64, float64) string { return "Area" }})
		if err != nil {
			t.Fatal(err)
		}
		b, _ := json.Marshal(r)
		return string(b)
	}
	with := ownChargePlan(t, plan)
	if a, b := link(plan), link(with); a != b {
		t.Errorf("share link differs:\n%s\n%s", a, b)
	}
	if a, b := receipt(plan), receipt(with); a != b {
		t.Errorf("receipt differs:\n%s\n%s", a, b)
	}
	multi, _ := json.Marshal(map[string]any{"kind": "multiday", "days": []any{map[string]any{"plan": json.RawMessage(with)}}})
	if _, err := Build(in(multi)); err != ErrUnsupported {
		t.Errorf("multi-day link: %v", err)
	}
	if _, err := BuildReceipt(context.Background(), ReceiptInput{Input: in(multi)}); err != ErrUnsupported {
		t.Errorf("multi-day receipt: %v", err)
	}
}
