package ledger

import (
	"testing"
	"time"
)

func problemCharge(id, start string, dur time.Duration, kwh, peak, lat, from, to float64, state string) Charge {
	c := at(charge(id, start, dur, kwh, peak), lat, -97.74)
	c.FinalState, c.StartSoC, c.EndSoC = state, f(from), f(to)
	if kwh == 0 {
		c.EnergyKWh, c.PeakKW = nil, nil
	}
	return c
}

// steady is a reading every 10 s from the start: kw(s) at s seconds, battery level rising from soc by one point a minute.
func steady(start string, dur time.Duration, soc float64, kw func(s int) float64) []PowerFrame {
	var out []PowerFrame
	t0 := ts(start)
	for s := 0; s <= int(dur.Seconds()); s += 10 {
		out = append(out, PowerFrame{At: t0.Add(time.Duration(s) * time.Second), KW: f(kw(s)), SoC: f(soc + float64(s)/60), State: "charging_active"})
	}
	return out
}

func eventKinds(s ProblemStop) string {
	out := ""
	for _, e := range s.Events {
		out += e.Kind + " "
	}
	return out
}

func TestBuildChargeProblems(t *testing.T) {
	const latC = latA + 0.3
	in := Input{Config: cfg(), Now: ts("2026-10-20T00:00:00Z"),
		Drives: []Drive{
			drv("d1", "2026-10-03T14:00:00Z", 2*time.Hour, 125, 50, latHome, latA),
			drv("d2", "2026-10-03T18:00:00Z", time.Hour, 60, 25, latA, latC),
			drv("d3", "2026-10-03T21:00:00Z", 2*time.Hour, 125, 50, latC, latHome),
		},
		Charges: []Charge{
			// Two failures, then one that worked here.
			problemCharge("f1", "2026-10-03T16:05:00Z", time.Minute, 0, 0, latA, 30, 30, "charging_station_error"),
			problemCharge("f2", "2026-10-03T16:09:00Z", time.Minute, 0, 0, latA, 30, 30, "charging_user_stopped"),
			problemCharge("ok1", "2026-10-03T16:20:00Z", 40*time.Minute, 60, 180, latA, 30, 80, "charging_complete"),
			// Ended in a fault with nothing after it at the stop.
			problemCharge("end", "2026-10-03T19:10:00Z", 10*time.Minute, 20, 180, latC, 45, 60, "charging_vehicle_error"),
			// At home: a fault, then a night that worked; later a stop and restart with no fault.
			problemCharge("h1", "2026-10-04T02:00:00Z", time.Hour, 10, 11, latHome, 40, 48, "charging_station_error"),
			problemCharge("h2", "2026-10-04T03:10:00Z", 4*time.Hour, 40, 11, latHome, 48, 80, "charging_complete"),
			problemCharge("s1", "2026-10-06T02:00:00Z", time.Hour, 10, 11, latHome, 40, 48, "charging_user_stopped"),
			problemCharge("s2", "2026-10-06T02:10:00Z", 4*time.Hour, 40, 11, latHome, 48, 80, "charging_complete"),
			// Still charging: never listed.
			problemCharge("open", "2026-10-08T02:00:00Z", time.Hour, 10, 11, latHome, 40, 48, "charging_active"),
		},
	}
	in.Charges[7].StartedAt = ts("2026-10-06T03:10:00Z")
	in.Charges[7].EndedAt = ts("2026-10-06T07:10:00Z")
	got := BuildChargeProblems(in, nil)
	if len(got.Stops) != 4 || got.FastSessions != 2 {
		t.Fatalf("%d stops, %d fast: %+v", len(got.Stops), got.FastSessions, got.Stops)
	}
	restart, home, end, first := got.Stops[0], got.Stops[1], got.Stops[2], got.Stops[3]
	if first.ID != "f1" || first.Place != "away" || !first.Fast || !first.Suggested || first.FailedAtLeast != 2 || eventKinds(first) != "failed failed " {
		t.Errorf("first stop %+v", first)
	}
	if w := first.Worked; w == nil || !w.SameStop || !w.StartedAt.Equal(ts("2026-10-03T16:20:00Z")) {
		t.Errorf("first worked %+v", first.Worked)
	}
	if eventKinds(end) != "cut_off " || end.Events[0].Text != "The truck reported a problem of its own" || end.Worked != nil {
		t.Errorf("ended in a fault %+v", end)
	}
	if home.Place != "home" || home.Fast || !home.Suggested || eventKinds(home) != "cut_off " || home.Worked == nil || !home.Worked.SameStop {
		t.Errorf("home %+v", home)
	}
	if restart.Suggested || eventKinds(restart) != "cut_off " {
		t.Errorf("a home stop and restart must be listed but not suggested: %+v", restart)
	}
	if first.Site == end.Site || first.Site == 0 || home.Site != restart.Site || first.SiteWorked != 1 || end.SiteWorked != 0 {
		t.Errorf("sites %d/%d %d/%d %d %d", first.Site, first.SiteWorked, end.Site, end.SiteWorked, home.Site, restart.Site)
	}
}

func TestPowerDrop(t *testing.T) {
	const start = "2026-10-03T16:00:00Z"
	for _, c := range []struct {
		name string
		fs   []PowerFrame
		want bool
	}{
		{"steady", steady(start, 20*time.Minute, 20, func(int) float64 { return 180 }), false},
		{"drops and stays low", steady(start, 20*time.Minute, 20, func(s int) float64 {
			if s < 600 {
				return 180
			}
			return 30
		}), true},
		{"caught half way down", steady(start, 20*time.Minute, 20, func(s int) float64 {
			switch {
			case s < 600:
				return 180
			case s == 600:
				return 110
			}
			return 30
		}), true},
		{"a dip that recovers", steady(start, 20*time.Minute, 20, func(s int) float64 {
			if s >= 600 && s < 640 {
				return 20
			}
			return 180
		}), false},
		{"normal end", steady(start, 20*time.Minute, 20, func(s int) float64 {
			if s < 1140 {
				return 180
			}
			return 0
		}), false},
		{"slow taper", steady(start, 40*time.Minute, 20, func(s int) float64 { return 200 - float64(s)/2400*180 }), false},
		{"high charge", steady(start, 20*time.Minute, 70, func(s int) float64 {
			if s < 600 {
				return 100
			}
			return 30
		}), false},
		{"home power", steady(start, 20*time.Minute, 20, func(s int) float64 {
			if s < 600 {
				return 11
			}
			return 2
		}), false},
		{"none", nil, false},
	} {
		e, ok := powerDrop(c.fs)
		if ok != c.want {
			t.Errorf("%s: %v %+v", c.name, ok, e)
		}
		if ok && (*e.KWBefore != 180 || *e.KWAfter != 30 || e.At.Sub(ts(start)) > 11*time.Minute || e.At.Sub(ts(start)) < 10*time.Minute) {
			t.Errorf("%s: at %v, %v to %v kW", c.name, e.At, *e.KWBefore, *e.KWAfter)
		}
	}
}

// A drop says how long it is known to have lasted: until the power came back, or to the last reading.
func TestPowerDropLasts(t *testing.T) {
	const start = "2026-10-03T16:00:00Z"
	low := func(until int) []PowerFrame {
		return steady(start, 30*time.Minute, 20, func(s int) float64 {
			if s >= 600 && s < until {
				return 30
			}
			return 180
		})
	}
	if e, ok := powerDrop(low(900)); !ok || !e.Resumed || *e.Minutes != 5 {
		t.Errorf("five minutes low: %v %+v", ok, e)
	}
	if e, ok := powerDrop(low(1 << 20)); !ok || e.Resumed || *e.Minutes != 20 {
		t.Errorf("low to the end: %v %+v", ok, e)
	}
}

// An error followed by charging is said to have passed; one the readings end on is not, whatever state the session ended in.
func TestErrorEventsResumed(t *testing.T) {
	const start = "2026-10-03T16:00:00Z"
	for _, c := range []struct {
		name, end string
		from, to  int // readings in the fault
		n         int
		resumed   bool
	}{
		{"passed", "charging_complete", 50, 52, 1, true},
		{"passed, then ended on another", "charging_station_error", 50, 52, 1, true},
		{"ended stopped", "charging_user_stopped", 115, 121, 1, false},
		{"ended by the station", "charging_station_stopped", 115, 121, 1, false},
		{"ended on it", "charging_station_error", 115, 121, 0, false},
	} {
		fs := steady(start, 20*time.Minute, 20, func(int) float64 { return 150 })
		for i := c.from; i < c.to; i++ {
			fs[i].State = "charging_station_error"
		}
		got := errorEvents(problemCharge("c", start, 20*time.Minute, 30, 150, latA, 20, 40, c.end), fs)
		if len(got) != c.n || (c.n > 0 && got[0].Resumed != c.resumed) {
			t.Errorf("%s: %+v", c.name, got)
		}
	}
}

// Only sessions with stored power count as checked.
func TestPowerChecked(t *testing.T) {
	const start = "2026-10-03T16:00:00Z"
	in := Input{Config: cfg(), Charges: []Charge{
		problemCharge("a", start, 20*time.Minute, 45, 180, latA, 20, 60, "charging_complete"),
		problemCharge("b", "2026-10-04T16:00:00Z", 20*time.Minute, 45, 180, latA, 20, 60, "charging_complete"),
		problemCharge("c", "2026-10-05T16:00:00Z", 20*time.Minute, 45, 180, latA, 20, 60, "charging_complete"),
	}}
	got := BuildChargeProblems(in, map[string][]PowerFrame{"a": steady(start, 20*time.Minute, 20, func(int) float64 { return 180 }), "b": nil, "c": {{At: ts(start)}}})
	if got.FastSessions != 3 || got.PowerChecked != 1 {
		t.Errorf("%d checked of %d", got.PowerChecked, got.FastSessions)
	}
}

// A drop and a passing fault inside a session that ended normally are both listed, and the trace keeps the fall.
func TestChargeProblemsFromReadings(t *testing.T) {
	const start = "2026-10-03T16:00:00Z"
	fs := steady(start, 40*time.Minute, 20, func(s int) float64 {
		if s < 600 {
			return 180
		}
		return 25
	})
	fs[150].State = "charging_station_error"
	in := Input{Config: cfg(), Charges: []Charge{problemCharge("c", start, 40*time.Minute, 45, 180, latA, 20, 60, "charging_complete")}}
	got := BuildChargeProblems(in, map[string][]PowerFrame{"c": fs})
	if len(got.Stops) != 1 || got.PowerChecked != 1 {
		t.Fatalf("%+v", got)
	}
	s := got.Stops[0]
	if eventKinds(s) != "power_drop error " || s.Events[0].ChargeID != "c" || !s.Suggested {
		t.Errorf("events %+v", s.Events)
	}
	if len(s.Power) != 1 || len(s.Power[0].Points) > maxTracePoints {
		t.Fatalf("traces %d", len(s.Power))
	}
	lo, hi := 1e9, 0.0
	for _, p := range s.Power[0].Points {
		lo, hi = min(lo, p.KW), max(hi, p.KW)
	}
	if lo != 25 || hi != 180 {
		t.Errorf("trace runs %v to %v", lo, hi)
	}
	// With no readings the session is an ordinary one.
	if got := BuildChargeProblems(in, nil); len(got.Stops) != 0 {
		t.Errorf("no readings: %+v", got.Stops)
	}
}
