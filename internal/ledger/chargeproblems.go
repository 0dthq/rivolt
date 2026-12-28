package ledger

import (
	"math"
	"sort"
	"strings"
	"time"
)

// The service report's list of charging problems (GET /api/service-prep/{vehicleID}): every stop, away or at home, where charging went
// wrong, with what the truck recorded and what worked next. The stops and their failed or cut-off sessions come from the whole-trip page's
// detector (chargeStops, troubleAt); this adds what only the stored power readings show, and the sessions that ended in a fault with nothing
// after them. It says what was recorded, never why.

const (
	// A sharp drop: the power held at least dropFromKW, then stayed at or below dropTo of it for dropHold. Above dropMaxSoC a truck slows down
	// by itself, so nothing there counts, and neither does a fall slower than dropWithin (the normal taper).
	dropFromKW = 50.0
	dropTo     = 0.4
	dropBack   = 0.5 // above this share of it the power is back
	dropMaxSoC = 75.0
	dropHold   = 2 * time.Minute
	dropWithin = 3 * time.Minute
	dropLook   = 4 * time.Minute
	// maxTracePoints bounds one session's chart.
	maxTracePoints = 150
)

// Kinds of ProblemEvent.
const (
	ProblemFailed    = "failed"     // a plug-in that added nothing
	ProblemCutOff    = "cut_off"    // a session that added energy and ended early
	ProblemPowerDrop = "power_drop" // still charging, at a fraction of the power
	ProblemError     = "error"      // a fault recorded while the session went on
)

// PowerFrame is one stored reading during a session.
type PowerFrame struct {
	At    time.Time
	KW    *float64
	SoC   *float64
	State string // charging_state
}

// ChargeProblems is the list with the counts that put it in proportion.
type ChargeProblems struct {
	Version int       `json:"version"`
	From    time.Time `json:"from"`
	To      time.Time `json:"to"`
	// FastSessions counts the DC fast sessions in the range that added energy; PowerChecked how many of them had stored power readings to look
	// for drops in.
	FastSessions int           `json:"fast_sessions"`
	PowerChecked int           `json:"power_checked"`
	Stops        []ProblemStop `json:"stops"` // newest first
}

// ProblemStop is one stop where charging went wrong.
type ProblemStop struct {
	ID    string `json:"id"`    // its first session's id
	Place string `json:"place"` // home | away | unknown (no home set, or no position)
	Fast  bool   `json:"fast"`  // DC fast charging, as far as the sessions that drew power tell
	// Network is "" when its sessions don't agree on one. Area and TZ are filled in by the API layer; no coordinate leaves the server.
	Network string `json:"network"`
	Area    string `json:"area"`
	TZ      string `json:"tz"`
	// Site numbers the places in this list from 1: two stops with one number were at the same place. 0: no position. SiteWorked counts the
	// sessions at that place, in the whole range, that went through with nothing wrong.
	Site       int       `json:"site"`
	SiteWorked int       `json:"site_worked"`
	StartedAt  time.Time `json:"started_at"`
	EndedAt    time.Time `json:"ended_at"`
	// FailedAtLeast is a floor: several plug-ins can share one recorded session.
	FailedAtLeast int            `json:"failed_at_least"`
	Events        []ProblemEvent `json:"events"` // oldest first
	Worked        *ProblemWorked `json:"worked"` // nil: nothing recorded worked after it
	// Suggested: worth reporting unless the owner says otherwise. Off for a home stop whose only sign is a session stopped and started again,
	// which an owner or a schedule also does, and for a stop where only the payment failed.
	Suggested bool         `json:"suggested"`
	Power     []PowerTrace `json:"power"`

	lat, lon *float64
}

// Position is where the stop was, for naming its area and zone; false when not recorded.
func (s ProblemStop) Position() (lat, lon float64, ok bool) {
	if s.lat == nil || s.lon == nil || (*s.lat == 0 && *s.lon == 0) {
		return 0, 0, false
	}
	return *s.lat, *s.lon, true
}

// ProblemEvent is one thing that went wrong.
type ProblemEvent struct {
	ChargeID string    `json:"charge_id"`
	Kind     string    `json:"kind"`
	At       time.Time `json:"at"`
	State    string    `json:"state,omitempty"` // as recorded
	Text     string    `json:"text"`
	KWBefore *float64  `json:"kw_before,omitempty"`
	KWAfter  *float64  `json:"kw_after,omitempty"`
	SoC      *float64  `json:"soc,omitempty"`
	KWh      *float64  `json:"kwh,omitempty"`
	// Minutes is how long the session ran (cut_off), or how long the power is known to have stayed low (power_drop).
	Minutes *float64 `json:"minutes,omitempty"`
	// Resumed: after a drop, the power came back; after an error, charging went on. False says only that no reading shows it.
	Resumed bool `json:"resumed,omitempty"`
}

// ProblemWorked is the next session that went through.
type ProblemWorked struct {
	StartedAt time.Time `json:"started_at"`
	KWh       *float64  `json:"kwh"`
	PeakKW    *float64  `json:"peak_kw"`
	Minutes   float64   `json:"minutes"`
	SameStop  bool      `json:"same_stop"`
	Network   string    `json:"network"`
	TZ        string    `json:"tz"` // filled in by the API layer: another stop can be in another zone

	lat, lon *float64
}

// Position is where that session was, for its zone; false when not recorded.
func (w ProblemWorked) Position() (lat, lon float64, ok bool) {
	return ProblemStop{lat: w.lat, lon: w.lon}.Position()
}

// PowerTrace is one session's power over time, for its chart.
type PowerTrace struct {
	ChargeID  string       `json:"charge_id"`
	StartedAt time.Time    `json:"started_at"`
	Points    []PowerPoint `json:"points"`
}

type PowerPoint struct {
	S   int      `json:"s"` // seconds from StartedAt
	KW  float64  `json:"kw"`
	SoC *float64 `json:"soc"`
}

// PowerSessions is the DC fast sessions whose readings BuildChargeProblems can use, newest first.
func PowerSessions(in Input) []Charge {
	eff, _ := EffectiveCharges(in.Charges)
	var out []Charge
	for i := len(eff) - 1; i >= 0; i-- {
		if c := eff[i]; !isOpen(chargeState(c)) && isDCFC(c) {
			out = append(out, c)
		}
	}
	return out
}

// BuildChargeProblems lists the charging stops in in that had a problem. frames holds the stored readings of the sessions that were read, by
// charge id (PowerSessions). in is one vehicle's.
func BuildChargeProblems(in Input, frames map[string][]PowerFrame) ChargeProblems {
	out := ChargeProblems{Version: 1, Stops: []ProblemStop{}}
	var evs []tripEvent
	charges, _ := EffectiveCharges(in.Charges)
	drives, _ := EffectiveDrives(in.Drives)
	for i := range drives {
		evs = append(evs, tripEvent{start: drives[i].StartedAt, end: drives[i].EndedAt, drive: &drives[i]})
	}
	for i := range charges {
		if isOpen(chargeState(charges[i])) {
			continue
		}
		evs = append(evs, tripEvent{start: charges[i].StartedAt, end: charges[i].EndedAt, charge: &charges[i]})
		if isDCFC(charges[i]) && addedCharge(charges[i]) {
			out.FastSessions++
			if hasPower(frames[charges[i].ID]) {
				out.PowerChecked++
			}
		}
	}
	sort.SliceStable(evs, func(i, j int) bool { return evs[i].start.Before(evs[j].start) })

	stops := chargeStops(evs, in.Config)
	bad := map[string]bool{} // charge ids with an event
	at := make([]int, 0, len(stops))
	for i, s := range stops {
		if p, ok := problemStop(s, in.Config, frames); ok {
			for _, e := range p.Events {
				bad[e.ChargeID] = true
			}
			out.Stops = append(out.Stops, p)
			at = append(at, i)
		}
	}
	for k := range out.Stops {
		out.Stops[k].Worked = workedNext(stops, at[k], bad)
	}
	numberSites(out.Stops, stops, bad)
	sort.SliceStable(out.Stops, func(i, j int) bool { return out.Stops[i].StartedAt.After(out.Stops[j].StartedAt) })
	return out
}

func problemStop(s chargeStop, cfg Config, frames map[string][]PowerFrame) (ProblemStop, bool) {
	t, found := troubleAt(s.charges, time.UTC)
	flagged := map[string]bool{}
	for _, id := range t.ChargeIDs {
		flagged[id] = true
	}
	first := s.charges[0]
	p := ProblemStop{ID: first.ID, Network: siteNetwork(s.charges), FailedAtLeast: t.FailedAtLeast, Events: []ProblemEvent{}, Power: []PowerTrace{},
		StartedAt: first.StartedAt.UTC(), EndedAt: s.charges[len(s.charges)-1].EndedAt.UTC()}
	fault := false
	for _, c := range s.charges {
		if p.lat == nil && c.Lat != nil && c.Lon != nil && (*c.Lat != 0 || *c.Lon != 0) {
			p.lat, p.lon = c.Lat, c.Lon
		}
		p.Fast = p.Fast || isDCFC(c)
		state, fs := chargeState(c), frames[c.ID]
		n := len(p.Events)
		// Faults and drops while it was charging, in the order they happened.
		p.Events = append(p.Events, errorEvents(c, fs)...)
		if d, ok := powerDrop(fs); ok {
			d.ChargeID = c.ID
			p.Events = append(p.Events, d)
		}
		fault = fault || len(p.Events) > n
		switch {
		case flagged[c.ID] && failedPlugIn(c):
			p.Events = append(p.Events, ProblemEvent{ChargeID: c.ID, Kind: ProblemFailed, At: c.StartedAt.UTC(), State: state, Text: reasonText(state), SoC: c.StartSoC})
			fault = fault || troubleError(state)
		case addedCharge(c) && (flagged[c.ID] || troubleError(state)):
			m := math.Round(chargeMinutes(c))
			p.Events = append(p.Events, ProblemEvent{ChargeID: c.ID, Kind: ProblemCutOff, At: c.EndedAt.UTC(), State: state, Text: reasonText(state),
				SoC: c.EndSoC, KWh: roundPtr(c.EnergyKWh, 1), Minutes: &m, KWBefore: endPower(fs)})
			fault = fault || troubleError(state)
		}
		if tr, ok := traceOf(c, fs); ok {
			p.Power = append(p.Power, tr)
		}
	}
	if !found && len(p.Events) == 0 {
		return ProblemStop{}, false
	}
	sort.SliceStable(p.Events, func(i, j int) bool { return p.Events[i].At.Before(p.Events[j].At) })
	p.Place = viewOf(first, cfg).place
	payment := len(p.Events) > 0
	for _, e := range p.Events {
		payment = payment && e.State == "charging_payment_error"
	}
	p.Suggested = (!s.home || fault) && !payment
	return p, true
}

func reasonText(state string) string {
	if t := troubleReasons[state]; t != "" {
		return t
	}
	return troubleNoReason
}

func hasPower(fs []PowerFrame) bool {
	for _, f := range fs {
		if f.KW != nil {
			return true
		}
	}
	return false
}

// errorEvents is the faults recorded inside a session, one per run of the same state. The fault it ended on is the session's own event.
func errorEvents(c Charge, fs []PowerFrame) []ProblemEvent {
	var out []ProblemEvent
	prev, end := "", chargeState(c)
	for _, f := range fs {
		s := strings.ToLower(strings.TrimSpace(f.State))
		if s == prev {
			continue
		}
		prev = s
		if s == "charging_active" && len(out) > 0 {
			out[len(out)-1].Resumed = true
		}
		if troubleError(s) {
			out = append(out, ProblemEvent{ChargeID: c.ID, Kind: ProblemError, At: f.At.UTC(), State: s, Text: reasonText(s), SoC: f.SoC})
		}
	}
	if n := len(out); n > 0 && !out[n-1].Resumed && out[n-1].State == end {
		out = out[:n-1]
	}
	return out
}

func charging(f PowerFrame) bool {
	return f.KW != nil && strings.EqualFold(strings.TrimSpace(f.State), "charging_active")
}

// powerDrop finds the first sharp drop in a session that went on charging. The last minutes before a session ends are its normal end, so the
// low power must hold for dropHold with the truck still charging.
func powerDrop(fs []PowerFrame) (ProblemEvent, bool) {
	var on []PowerFrame
	for _, f := range fs {
		if charging(f) {
			on = append(on, f)
		}
	}
	for i := 1; i < len(on); i++ {
		if on[i].SoC == nil || *on[i].SoC >= dropMaxSoC || on[i].At.Sub(on[i-1].At) > dropWithin {
			continue
		}
		before := medianKW(on[:i], on[i].At.Add(-dropLook), on[i].At)
		if before < dropFromKW || *on[i-1].KW < before*0.8 || *on[i].KW >= before*0.8 {
			continue // not steady at high power right before, or this reading hasn't fallen
		}
		low, j := true, i
		for ; j < len(on) && on[j].At.Sub(on[i].At) <= dropLook; j++ {
			// The first reading can catch the fall half way.
			if *on[j].KW > before*dropTo && on[j].At.Sub(on[i].At) > dropWithin/6 {
				low = false
				break
			}
		}
		if !low || j-i < 2 || on[j-1].At.Sub(on[i].At) < dropHold {
			continue
		}
		// How long it is known to have stayed low: to the reading that shows it back, else to the last one.
		back := j
		for back < len(on) && *on[back].KW <= before*dropBack {
			back++
		}
		resumed := back < len(on)
		if !resumed {
			back--
		}
		m := math.Round(on[back].At.Sub(on[i].At).Minutes())
		b, a := math.Round(before), math.Round(medianKW(on[i:j], on[i].At, on[j-1].At.Add(time.Second)))
		return ProblemEvent{Kind: ProblemPowerDrop, At: on[i].At.UTC(), Text: "Power dropped sharply while charging", KWBefore: &b, KWAfter: &a, SoC: on[i].SoC,
			Minutes: &m, Resumed: resumed}, true
	}
	return ProblemEvent{}, false
}

// medianKW is the middle power reading in [from, to); 0 with none.
func medianKW(fs []PowerFrame, from, to time.Time) float64 {
	var v []float64
	for _, f := range fs {
		if f.KW != nil && !f.At.Before(from) && f.At.Before(to) {
			v = append(v, *f.KW)
		}
	}
	if len(v) == 0 {
		return 0
	}
	sort.Float64s(v)
	return v[len(v)/2]
}

// endPower is the power a session ran at just before it ended.
func endPower(fs []PowerFrame) *float64 {
	var on []PowerFrame
	for _, f := range fs {
		if charging(f) && *f.KW > 0 {
			on = append(on, f)
		}
	}
	if len(on) == 0 {
		return nil
	}
	last := on[len(on)-1].At
	kw := math.Round(medianKW(on, last.Add(-dropHold), last.Add(time.Second)))
	return &kw
}

// traceOf thins a session's readings to a chart, keeping the highest and the lowest of each step so a drop is never smoothed away.
func traceOf(c Charge, fs []PowerFrame) (PowerTrace, bool) {
	t := PowerTrace{ChargeID: c.ID, StartedAt: c.StartedAt.UTC()}
	var pts []PowerPoint
	for _, f := range fs {
		if f.KW != nil {
			pts = append(pts, PowerPoint{S: int(f.At.Sub(c.StartedAt).Seconds()), KW: math.Round(*f.KW*10) / 10, SoC: roundPtr(f.SoC, 0)})
		}
	}
	if len(pts) < 3 {
		return t, false
	}
	step := (2*len(pts) + maxTracePoints - 1) / maxTracePoints
	if len(pts) <= maxTracePoints {
		t.Points = pts
		return t, true
	}
	for i := 0; i < len(pts); i += step {
		lo, hi := i, i
		for j := i; j < len(pts) && j < i+step; j++ {
			if pts[j].KW < pts[lo].KW {
				lo = j
			}
			if pts[j].KW > pts[hi].KW {
				hi = j
			}
		}
		if lo > hi {
			lo, hi = hi, lo
		}
		t.Points = append(t.Points, pts[lo])
		if hi != lo {
			t.Points = append(t.Points, pts[hi])
		}
	}
	return t, true
}

// workedNext is the next session after stop i's last problem that went through: at that stop, else at the next one of its kind (home after
// home, away after away).
func workedNext(stops []chargeStop, i int, bad map[string]bool) *ProblemWorked {
	from := 0
	for k, c := range stops[i].charges {
		if bad[c.ID] {
			from = k + 1
		}
	}
	for k := i; k < len(stops); k++ {
		if stops[k].home != stops[i].home {
			continue
		}
		cs := stops[k].charges
		if k == i {
			cs = cs[from:]
		}
		for _, c := range cs {
			if addedCharge(c) && !bad[c.ID] {
				return &ProblemWorked{StartedAt: c.StartedAt.UTC(), KWh: roundPtr(c.EnergyKWh, 1), PeakKW: roundPtr(c.PeakKW, 0), Minutes: math.Round(chargeMinutes(c)),
					SameStop: k == i, Network: strings.TrimSpace(c.Network), lat: c.Lat, lon: c.Lon}
			}
		}
	}
	return nil
}

// numberSites gives stops at one place one number, and counts the sessions there that went through.
func numberSites(ps []ProblemStop, all []chargeStop, bad map[string]bool) {
	var sites []LatLon
	for i := range ps {
		lat, lon, ok := ps[i].Position()
		if !ok {
			continue
		}
		for k, s := range sites {
			if within(&lat, &lon, s, siteKM) {
				ps[i].Site = k + 1
				break
			}
		}
		if ps[i].Site == 0 {
			sites = append(sites, LatLon{lat, lon})
			ps[i].Site = len(sites)
		}
	}
	worked := make([]int, len(sites))
	for _, s := range all {
		for _, c := range s.charges {
			if !addedCharge(c) || bad[c.ID] {
				continue
			}
			for k, at := range sites {
				if within(c.Lat, c.Lon, at, siteKM) {
					worked[k]++
					break
				}
			}
		}
	}
	for i := range ps {
		if ps[i].Site > 0 {
			ps[i].SiteWorked = worked[ps[i].Site-1]
		}
	}
}
