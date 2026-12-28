package ledger

import (
	"strings"
	"testing"
	"time"
)

// A made-up five-day outing: out over one day with a stop where plug-ins failed, three days there, back in one day.
func wholeTripInput() Input {
	soc := func(d Drive, a, b float64) Drive { d.StartSoC, d.EndSoC = f(a), f(b); return d }
	ch := func(id, start string, dur time.Duration, kwh, lat, from, to float64, state string) Charge {
		c := at(charge(id, start, dur, kwh, 150), lat, -97.74)
		c.FinalState, c.StartSoC, c.EndSoC = state, f(from), f(to)
		if kwh == 0 {
			c.EnergyKWh, c.PeakKW = nil, nil
		}
		return c
	}
	pay := func(c Charge) Charge {
		c = priced(c, 0.40)
		c.CostSource, c.Network = SourceUser, "Example Charging"
		return c
	}
	return Input{
		Config: cfg(), Now: ts("2026-10-20T00:00:00Z"),
		Drives: []Drive{
			soc(drv("d1", "2026-10-03T14:00:00Z", 2*time.Hour, 125, 50, latHome, latA), 71, 30),
			soc(drv("d2", "2026-10-03T18:00:00Z", 2*time.Hour, 125, 50, latA, latB), 80, 40),
			soc(drv("d3", "2026-10-05T18:00:00Z", 15*time.Minute, 5, 2, latB, latB), 34, 33),
			soc(drv("d4", "2026-10-07T15:00:00Z", 2*time.Hour, 125, 50, latB, latA), 90, 45),
			soc(drv("d5", "2026-10-07T18:00:00Z", 2*time.Hour, 125, 50, latA, latHome), 85, 40),
		},
		Charges: []Charge{
			ch("f1", "2026-10-03T16:05:00Z", time.Minute, 0, latA, 30, 30, "charging_station_error"),
			ch("f2", "2026-10-03T16:09:00Z", time.Minute, 0, latA, 30, 30, "charging_station_error"),
			ch("f3", "2026-10-03T16:13:00Z", time.Minute, 0, latA, 30, 30, "charging_payment_error"),
			pay(ch("ok1", "2026-10-03T16:20:00Z", 40*time.Minute, 60, latA, 30, 80, "charging_complete")),
			// The hotel's charger, never priced.
			ch("hotel", "2026-10-05T19:00:00Z", 10*time.Hour, 70, latB, 33, 90, "charging_complete"),
			// Cut off, then started again.
			pay(ch("cut", "2026-10-07T17:05:00Z", 10*time.Minute, 20, latA, 45, 60, "charging_station_error")),
			pay(ch("again", "2026-10-07T17:20:00Z", 20*time.Minute, 30, latA, 60, 85, "charging_complete")),
		},
	}
}

func TestBuildWholeTrip(t *testing.T) {
	w, ok := BuildWholeTrip(wholeTripInput(), "trip_d1", chicago)
	if !ok {
		t.Fatal("trip not found")
	}
	want := map[string]string{"d1": "out", "d2": "out", "d3": "local", "d4": "back", "d5": "back"}
	for id, dir := range want {
		if w.Directions[id] != dir {
			t.Errorf("direction of %s = %q, want %q", id, w.Directions[id], dir)
		}
	}
	if len(w.Days) != 5 || w.Days[0].Date != "2026-10-03" || w.Days[1].Date != "2026-10-04" || w.Days[4].Date != "2026-10-07" || len(w.Days[1].DriveIDs) != 0 {
		t.Fatalf("days = %+v", w.Days)
	}
	d := w.Days[0]
	if d.Miles != 250 || d.KWhUsed != 100 || *d.EfficiencyMiKWh != 2.5 || d.FastMin != 40 || d.Cost != 24 || *d.StartSoC != 71 || *d.EndSoC != 40 {
		t.Errorf("day 1 = %+v", d)
	}
	if w.Days[2].UnpricedSessions != 1 || w.Days[2].Cost != 0 {
		t.Errorf("day 3 = %+v", w.Days[2])
	}
	// The days add up to the trip.
	mi, cost := 0.0, 0.0
	for _, d := range w.Days {
		mi, cost = mi+d.Miles, cost+d.Cost
	}
	if mi != w.Trip.Miles || cost != w.Trip.Cost {
		t.Errorf("days %v mi %v, trip %v mi %v", mi, cost, w.Trip.Miles, w.Trip.Cost)
	}
	if w.ChargingMin != 670 || w.FastMin != 70 || w.InProgress {
		t.Errorf("charging %v fast %v live %v", w.ChargingMin, w.FastMin, w.InProgress)
	}

	if len(w.Insights) != 2 || w.Insights[0].Code != "parked_loss" || *w.Insights[0].Points != 6 ||
		w.Insights[1].Code != "unpriced" || strings.Join(w.Insights[1].ChargeIDs, ",") != "hotel" {
		t.Errorf("insights = %+v", w.Insights)
	}

	if len(w.Trouble) != 2 {
		t.Fatalf("trouble = %+v", w.Trouble)
	}
	a, b := w.Trouble[0], w.Trouble[1]
	if a.FailedAtLeast != 3 || a.CutOff != 0 || a.Worked == nil || a.Worked.ChargeID != "ok1" || *a.Worked.KWh != 60 || a.Network != "Example Charging" ||
		a.Reasons[0].State != "charging_station_error" || a.Reasons[0].Count != 2 || a.Reasons[1].Text != "The payment didn't go through" {
		t.Errorf("failed stop = %+v", a)
	}
	if b.FailedAtLeast != 0 || b.CutOff != 1 || b.Worked == nil || b.Worked.ChargeID != "again" {
		t.Errorf("cut-off stop = %+v", b)
	}

	if _, ok := BuildWholeTrip(wholeTripInput(), "trip_nope", chicago); ok {
		t.Error("an unknown id was found")
	}
}

func TestTroubleRules(t *testing.T) {
	away := func(id, start string, kwh float64, state string) Charge {
		c := at(charge(id, start, 5*time.Minute, kwh, 150), latA, -97.74)
		c.FinalState = state
		if kwh == 0 {
			c.EnergyKWh, c.EndSoC = nil, c.StartSoC // nothing went in
		}
		return c
	}
	run := func(cs ...Charge) []ChargingTrouble {
		var o []tripEvent
		for i := range cs {
			o = append(o, tripEvent{start: cs[i].StartedAt, end: cs[i].EndedAt, charge: &cs[i]})
		}
		return troubleOf(o, cfg(), time.UTC)
	}
	home := away("h", "2026-10-03T10:00:00Z", 0, "charging_station_error")
	home.Lat, home.Lon = f(homeLat), f(homeLon)
	for name, cs := range map[string][]Charge{
		"one plug-in with no reason": {away("a", "2026-10-03T10:00:00Z", 0, "charger_disconnected"), away("b", "2026-10-03T10:10:00Z", 40, "charging_complete")},
		"a full battery":             {away("a", "2026-10-03T10:00:00Z", 0, "charging_complete"), away("b", "2026-10-03T10:10:00Z", 0, "charging_complete")},
		"still connecting":           {away("a", "2026-10-03T10:00:00Z", 0, "charging_connecting")},
		"stopped and left":           {away("a", "2026-10-03T10:00:00Z", 40, "charging_user_stopped")},
		"at home":                    {home},
	} {
		if got := run(cs...); len(got) != 0 {
			t.Errorf("%s: trouble = %+v", name, got)
		}
	}
	// Nothing worked: the block says so by having no Worked.
	got := run(away("a", "2026-10-03T10:00:00Z", 0, "charger_not_ready_or_incompatible"))
	if len(got) != 1 || got[0].Worked != nil || got[0].FailedAtLeast != 1 {
		t.Errorf("a stop where nothing worked = %+v", got)
	}
	// The truck's "user stopped" is never told as the driver's doing.
	got = run(away("a", "2026-10-03T10:00:00Z", 0, "charging_user_stopped"), away("b", "2026-10-03T10:10:00Z", 0, "charging_user_stopped"))
	if len(got) != 1 || strings.Contains(strings.ToLower(got[0].Reasons[0].Text), "you") || !strings.Contains(got[0].Reasons[0].Text, "failing charger") {
		t.Errorf("user-stopped wording = %+v", got)
	}
}

func TestPlanInsights(t *testing.T) {
	const lon = -97.74
	fast := func(id string, lat float64) Charge {
		return at(charge(id, "2026-10-03T16:00:00Z", 20*time.Minute, 40, 150), lat, lon)
	}
	failed := fast("failed", 31)
	failed.EnergyKWh, failed.PeakKW, failed.FinalState = nil, nil, "charging_station_error"
	lost := fast("lost", 31)
	lost.Lat, lost.Lon = nil, nil
	base := PlanComparison{Status: "complete", Leg: PlanLeg{StartedAt: ts("2026-10-03T14:00:00Z")},
		Metrics: []PlanMetric{{Metric: "arrival_soc", Reasons: []PlanReason{{Code: "start_soc_differed", SoC: f(71), PlanSoC: f(85)}}}},
		Stops:   []PlanStopPair{{Match: "skipped", Planned: &PlanStopPlanned{Lat: 31, Lon: lon}}}}
	run := func(status string, cs ...Charge) string {
		cmp := base
		cmp.Status, cmp.Leg.ChargeIDs = status, nil
		for _, c := range cs {
			cmp.Leg.ChargeIDs = append(cmp.Leg.ChargeIDs, c.ID)
		}
		var codes []string
		for _, i := range PlanInsights(cmp, Input{Charges: cs}, chicago) {
			codes = append(codes, i.Code)
		}
		return strings.Join(codes, ",")
	}
	for _, c := range []struct{ name, got, want string }{
		{"skipped, one extra", run("complete", fast("x", 32)), "left_low,extra_stops,skipped_stops"},
		{"cut off and restarted at the planned stop", run("complete", fast("a", 31), fast("b", 31)), "left_low"},
		{"cut off and restarted at one unplanned stop", run("in_progress", fast("a", 32), fast("b", 32)), "left_low,extra_stops"},
		{"every plug-in failed at the planned stop", run("complete", failed), "left_low"},
		{"a charge with no position", run("complete", lost), "left_low"},
		{"a planned stop still ahead", run("in_progress"), "left_low"},
	} {
		if c.got != c.want {
			t.Errorf("%s: %s, want %s", c.name, c.got, c.want)
		}
	}
	if got := PlanInsights(base, Input{}, chicago); got[0].Detail != "Left with 71%; the plan had 85%." || got[1].Detail != "1 planned stop skipped." {
		t.Errorf("wording = %+v", got)
	}
	// Left with more: nothing to say.
	base.Metrics[0].Reasons[0].SoC = f(95)
	if got := run("in_progress"); got != "" {
		t.Errorf("left with more: %s", got)
	}
}

// Each of these once read as something that didn't happen.
func TestWholeTrip_FalseLines(t *testing.T) {
	build := func(edit func(*Input)) WholeTrip {
		in := wholeTripInput()
		edit(&in)
		w, ok := BuildWholeTrip(in, "trip_d1", chicago)
		if !ok {
			t.Fatal("trip not found")
		}
		return w
	}
	codes := func(w WholeTrip) string {
		var out []string
		for _, i := range w.Insights {
			out = append(out, i.Code)
		}
		return strings.Join(out, ",")
	}
	// A drive that wasn't recorded isn't charge lost while parked.
	w := build(func(in *Input) { in.Drives[2].StartLat = f(latB - 0.5) })
	if strings.Contains(codes(w), "parked_loss") {
		t.Errorf("a missing drive read as parked loss: %+v", w.Insights)
	}
	// A meter's count that was lost isn't a failed plug-in when the battery filled.
	w = build(func(in *Input) {
		for i := range in.Charges[:3] {
			in.Charges[i].StartSoC, in.Charges[i].EndSoC = f(30), f(45)
		}
		in.Charges = in.Charges[:4]
	})
	for _, x := range w.Trouble {
		if x.FailedAtLeast != 0 {
			t.Errorf("a charge that filled the battery read as failed: %+v", x)
		}
	}
	// A cost with no energy is in a day as it is in the trip.
	w = build(func(in *Input) { in.Charges[3].EnergyKWh = nil })
	sum := 0.0
	for _, d := range w.Days {
		sum += d.Cost
	}
	if w.Trip.Cost == 0 || sum != w.Trip.Cost {
		t.Errorf("days cost %v, trip %v", sum, w.Trip.Cost)
	}
	// Another currency is left out of the cost, and the page says so.
	w = build(func(in *Input) { in.Charges[3].Currency = "CAD" })
	if !strings.Contains(codes(w), "other_currency") {
		t.Errorf("another currency went unsaid: %+v", w.Insights)
	}
	// Two networks side by side: no single name.
	w = build(func(in *Input) { in.Charges[0].Network = "Another Network" })
	if w.Trouble[0].Network != "" {
		t.Errorf("network = %q", w.Trouble[0].Network)
	}
	// The session that worked was 300 m away: its network isn't the failed charger's.
	w = build(func(in *Input) { in.Charges[3].Lat = f(latA + 0.0027) })
	if len(w.Trouble) == 0 || w.Trouble[0].Worked == nil || w.Trouble[0].Network != "" {
		t.Errorf("the working charger's network was put on the failed one: %+v", w.Trouble)
	}
	// Still out: a day trip from the furthest point isn't the way back; more than halfway home is.
	w = build(func(in *Input) {
		in.Drives, in.Charges = in.Drives[:4], in.Charges[:5]
		in.Drives[3].EndLat = f(latB - 1)
		in.Now = in.Drives[3].EndedAt.Add(time.Hour)
	})
	if !w.InProgress || w.Directions["d4"] != DirectionLocal {
		t.Errorf("a day out read as %q (live %v)", w.Directions["d4"], w.InProgress)
	}
}

// A named session with no position can't vouch for an unnamed one beside it, and must not break the trip.
func TestSiteNetwork_NoPosition(t *testing.T) {
	named := charge("named", "2026-10-03T16:20:00Z", 40*time.Minute, 60, 150)
	named.Network, named.Lat, named.Lon = "Example Charging", nil, nil
	failed := at(charge("failed", "2026-10-03T16:05:00Z", time.Minute, 0, 150), latA, -97.74)
	if got := siteNetwork([]Charge{failed, named}); got != "" {
		t.Errorf("network = %q", got)
	}
	if got := siteNetwork([]Charge{named}); got != "Example Charging" {
		t.Errorf("one named session: network = %q", got)
	}
}

func TestRouteInsight(t *testing.T) {
	plan := [][2]float64{{30, -97}, {32, -97}}
	if i, ok := RouteInsight(plan, [][][2]float64{{{30, -97.02}, {32, -97.02}}}, ""); ok {
		t.Errorf("the planned road read as different: %+v", i)
	}
	// Out and round by 50 km east for the middle degree.
	i, ok := RouteInsight(plan, [][][2]float64{{{30, -97}, {30.5, -97}, {30.5, -96.5}, {31.5, -96.5}, {31.5, -97}, {32, -97}}}, "2026-10-03")
	if !ok || i.Code != "different_route" || *i.Miles < 90 || *i.Miles > 130 {
		t.Errorf("a different road = %+v %v", i, ok)
	}
	if _, ok := RouteInsight(nil, [][][2]float64{{{30, -97}, {32, -97}}}, ""); ok {
		t.Error("a plan with no line can't be compared")
	}
}
