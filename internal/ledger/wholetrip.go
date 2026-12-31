package ledger

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"time"
)

// The whole-trip page (GET /api/ledger/trips/{id}): one outing, there and back,
// day by day, with what stood out on it. Built from the same effective rows,
// classification and cost sources as Money and /api/ledger/trips. The plans
// beside the days come from plan vs actual; the API layer attaches them.

const (
	// wholeTripFarKM is how near the furthest point a drive must end (or start) to count as having got there (or as leaving it).
	wholeTripFarKM = 25.0
	// siteKM and siteGap bound one charging stop: plug-ins this near each other, no longer than this apart, with no real drive between.
	siteKM = 0.5
	// sameChargerKM is how near two sessions must be to be at the same charger rather than at the next network over.
	sameChargerKM = 0.1
	siteGap       = 3 * time.Hour
	siteMi        = 1.0
	// cutGap is how soon a new session must follow a cut-off one to belong to the same trouble.
	cutGap = 30 * time.Minute
	// parkedMinPts is the least charge lost while parked, over the trip, worth a line.
	parkedMinPts = 3.0
	parkedMin    = time.Hour
)

// Directions of a drive on the outing.
const (
	DirectionOut   = "out"   // up to the first arrival at the furthest point
	DirectionLocal = "local" // around it
	DirectionBack  = "back"  // from the last departure from it
)

// WholeTrip is one outing with its days, insights and charging trouble.
type WholeTrip struct {
	Version  int    `json:"version"`
	TZ       string `json:"tz"`
	Currency string `json:"currency"`
	Trip     Trip   `json:"trip"`
	// InProgress: the truck is still out, so every figure is so far.
	InProgress bool `json:"in_progress"`
	// ChargingMin is the time spent in sessions that added energy; FastMin the DC fast part of it.
	ChargingMin float64 `json:"charging_min"`
	FastMin     float64 `json:"fast_min"`
	// Directions maps a drive id to out / local / back; empty when positions are missing.
	Directions map[string]string `json:"directions"`
	Days       []TripDay         `json:"days"`
	Insights   []TripInsight     `json:"insights"`
	Trouble    []ChargingTrouble `json:"trouble"`
	// Own is set for a trip the user put together (owntrips.go).
	Own *OwnTripInfo `json:"own,omitempty"`
	// ReplacedBy is the user's own trip that has activities of this automatic one: the lists show that one.
	ReplacedBy *OwnTripRef `json:"replaced_by,omitempty"`
}

// TripDay is one calendar day (in the request's zone) of the outing; a drive or charge belongs to the day it started.
type TripDay struct {
	Date            string   `json:"date"` // YYYY-MM-DD
	DriveIDs        []string `json:"drive_ids"`
	ChargeIDs       []string `json:"charge_ids"`
	Miles           float64  `json:"miles"`
	KWhUsed         float64  `json:"kwh_used"`
	KWhAdded        float64  `json:"kwh_added"`
	EfficiencyMiKWh *float64 `json:"efficiency_mi_per_kwh"`
	ChargingMin     float64  `json:"charging_min"`
	FastMin         float64  `json:"fast_min"`
	// Cost is the priced part; UnpricedSessions says how many are missing from it.
	Cost             float64  `json:"cost"`
	EstimatedCost    float64  `json:"estimated_cost"`
	UnpricedSessions int      `json:"unpriced_sessions"`
	StartSoC         *float64 `json:"start_soc"`
	EndSoC           *float64 `json:"end_soc"`
}

// TripInsight is one plain line about the trip. Detail is ready-to-show copy; the fields let a client word it itself.
type TripInsight struct {
	Code      string   `json:"code"` // left_low | different_route | extra_stops | skipped_stops | parked_loss | unpriced | other_currency
	Detail    string   `json:"detail"`
	Date      string   `json:"date,omitempty"`
	SoC       *float64 `json:"soc,omitempty"`
	PlanSoC   *float64 `json:"plan_soc,omitempty"`
	Points    *float64 `json:"points,omitempty"`
	Hours     *float64 `json:"hours,omitempty"`
	Miles     *float64 `json:"miles,omitempty"`
	Count     *int     `json:"count,omitempty"`
	ChargeIDs []string `json:"charge_ids,omitempty"`
}

// ChargingTrouble is one stop where plugging in failed, or a session was cut off and started again.
type ChargingTrouble struct {
	StartedAt time.Time `json:"started_at"`
	Date      string    `json:"date"`
	Network   string    `json:"network"`
	ChargeIDs []string  `json:"charge_ids"`
	// FailedAtLeast counts the recorded plug-ins that added nothing. Several can share one row, so it is a floor.
	FailedAtLeast int `json:"failed_at_least"`
	// CutOff counts sessions that ended early and were followed by a new one here.
	CutOff  int             `json:"cut_off"`
	Reasons []TroubleReason `json:"reasons"`
	// Worked is the first session here that added energy after the last failure; nil when none did.
	Worked *TroubleWorked `json:"worked"`
}

// TroubleReason is a reason the truck recorded, with how many rows carry it.
type TroubleReason struct {
	State string `json:"state"`
	Text  string `json:"text"`
	Count int    `json:"count"`
}

// TroubleWorked is the session that went through.
type TroubleWorked struct {
	ChargeID  string    `json:"charge_id"`
	StartedAt time.Time `json:"started_at"`
	KWh       *float64  `json:"kwh"` // null when the meter's count was lost
	Minutes   float64   `json:"minutes"`
}

// WithBilled returns in with Rivian's billed amounts in place of the stored estimates, as Money shows them, for a user whose receipts are on
// (cfg.Billed); otherwise in unchanged.
func WithBilled(in Input) Input {
	in.Charges = applyBilled(in.Charges, in.Config)
	return in
}

// BuildWholeTrip describes the outing named tripID (Trip.TripID). False when no outing in `in` has that id or it isn't a trip.
func BuildWholeTrip(in Input, tripID string, loc *time.Location) (WholeTrip, bool) {
	if loc == nil {
		loc = time.UTC
	}
	for _, o := range outingsOf(in) {
		if outingID(o) != tripID {
			continue
		}
		t, ok := tripFrom(o, in.Config)
		if !ok {
			return WholeTrip{}, false
		}
		w := WholeTrip{Version: Version, TZ: loc.String(), Currency: in.Config.Currency, Trip: t, InProgress: outingLive(o, in),
			Directions: directionsOf(o, in.Config.Home, outingLive(o, in)), Insights: []TripInsight{}}
		w.Days = tripDays(o, in.Config, loc, nil)
		for _, d := range w.Days {
			w.ChargingMin += d.ChargingMin
			w.FastMin += d.FastMin
		}
		w.Trouble = troubleOf(o, in.Config, loc)
		if i, ok := parkedLoss(o, nil); ok {
			w.Insights = append(w.Insights, i)
		}
		w.Insights = append(w.Insights, missingCost(o, in.Config)...)
		return w, true
	}
	return WholeTrip{}, false
}

// broken (nil: never) says for an event that the truck did something before it that isn't in o: the days before it are then not known to be quiet.
func tripDays(o []tripEvent, cfg Config, loc *time.Location, broken []bool) []TripDay {
	var out []TripDay
	unknown := map[string]bool{}
	at := map[string]int{}
	milesWithEnergy := map[string]float64{}
	for n, e := range o {
		key := e.start.In(loc).Format("2006-01-02")
		i, ok := at[key]
		if !ok {
			unknown[key] = broken != nil && broken[n]
			i = len(out)
			at[key] = i
			out = append(out, TripDay{Date: key, DriveIDs: []string{}, ChargeIDs: []string{}})
		}
		d := &out[i]
		switch {
		case e.drive != nil:
			d.DriveIDs = append(d.DriveIDs, e.drive.ID)
			mi := val(e.drive.DistanceMi)
			d.Miles += mi
			if positive(e.drive.EnergyKWh) {
				d.KWhUsed += *e.drive.EnergyKWh
				milesWithEnergy[key] += mi
			}
			if d.StartSoC == nil {
				d.StartSoC = roundPtr(e.drive.StartSoC, 0)
			}
			if e.drive.EndSoC != nil {
				d.EndSoC = roundPtr(e.drive.EndSoC, 0)
			}
		case e.charge != nil:
			c := *e.charge
			d.ChargeIDs = append(d.ChargeIDs, c.ID)
			v := viewOf(c, cfg)
			if hasEnergy(c) {
				d.KWhAdded += *c.EnergyKWh
				m := chargeMinutes(c)
				d.ChargingMin += m
				if v.kind == "dcfc" {
					d.FastMin += m
				}
			}
			// The same rule as tripFrom, so the days add up to the trip: a cost counts even when its energy wasn't recorded.
			switch {
			case v.spendOK:
				d.Cost += *c.Cost
				if v.source == SourceNetworkEstimate || v.source == SourceObservedEstimate {
					d.EstimatedCost += *c.Cost
				}
			case hasEnergy(c) && !hasFlag(v.flags, FlagCurrencyMismatch):
				d.UnpricedSessions++
			}
		}
	}
	out = fillDays(out, unknown)
	for i := range out {
		d := &out[i]
		if d.KWhUsed > 0 && milesWithEnergy[d.Date] > 0 {
			d.EfficiencyMiKWh = ptrRound2(milesWithEnergy[d.Date] / d.KWhUsed)
		}
		d.Miles, d.KWhUsed, d.KWhAdded = round1(d.Miles), round1(d.KWhUsed), round1(d.KWhAdded)
		d.Cost, d.EstimatedCost = round2(d.Cost), round2(d.EstimatedCost)
		d.ChargingMin, d.FastMin = math.Round(d.ChargingMin), math.Round(d.FastMin)
	}
	return out
}

// fillDays adds the days between the first and the last on which nothing started, so a stay reads as the days it was; not
// the days before one in unknown.
func fillDays(days []TripDay, unknown map[string]bool) []TripDay {
	sort.Slice(days, func(i, j int) bool { return days[i].Date < days[j].Date })
	var out []TripDay
	for _, d := range days {
		for len(out) > 0 && !unknown[d.Date] {
			prev, err := time.Parse("2006-01-02", out[len(out)-1].Date)
			next := prev.AddDate(0, 0, 1).Format("2006-01-02")
			if err != nil || next >= d.Date {
				break
			}
			out = append(out, TripDay{Date: next, DriveIDs: []string{}, ChargeIDs: []string{}})
		}
		out = append(out, d)
	}
	return out
}

// chargeMinutes is the time a session drew power when recorded, else its whole length.
func chargeMinutes(c Charge) float64 {
	if positive(c.ActiveSeconds) {
		return *c.ActiveSeconds / 60
	}
	return math.Max(0, c.EndedAt.Sub(c.StartedAt).Minutes())
}

// directionsOf splits the drives at the outing's furthest point from home (or from where it began, with no saved home). While the truck is still
// out, a drive away from that point is the way back only once the truck is more than halfway home: before that it may be a day out.
func directionsOf(o []tripEvent, home *LatLon, live bool) map[string]string {
	out := map[string]string{}
	ds := outingDrives(o)
	if home == nil && len(ds) > 0 && ds[0].StartLat != nil && ds[0].StartLon != nil {
		home = &LatLon{*ds[0].StartLat, *ds[0].StartLon}
	}
	var far *LatLon
	best := 0.0
	for _, d := range ds {
		if km, ok := kmFrom(d.EndLat, d.EndLon, home); ok && km > best {
			best, far = km, &LatLon{*d.EndLat, *d.EndLon}
		}
	}
	if far == nil {
		return out
	}
	arrive, leave := -1, len(ds)
	for i, d := range ds {
		if arrive < 0 && within(d.EndLat, d.EndLon, *far, wholeTripFarKM) {
			arrive = i
		}
		if arrive >= 0 && i > arrive && within(d.StartLat, d.StartLon, *far, wholeTripFarKM) && !within(d.EndLat, d.EndLon, *far, wholeTripFarKM) {
			leave = i
		}
	}
	if live {
		last := ds[len(ds)-1]
		if km, ok := kmFrom(last.EndLat, last.EndLon, home); !ok || km > best/2 {
			leave = len(ds)
		}
	}
	for i, d := range ds {
		switch {
		case i <= arrive:
			out[d.ID] = DirectionOut
		case i >= leave:
			out[d.ID] = DirectionBack
		default:
			out[d.ID] = DirectionLocal
		}
	}
	return out
}

// parkedLoss adds up the charge lost between one recorded event's end and the next one's start. A park where the charge rose (a charge that
// wasn't recorded) or has no reading on a side is left out, and so is one whose two ends aren't the same place: a drive is missing there.
// broken is as in tripDays: a park with something else in it isn't one.
func parkedLoss(o []tripEvent, broken []bool) (TripInsight, bool) {
	pts, hours := 0.0, 0.0
	for i := 1; i < len(o); i++ {
		gap := o[i].start.Sub(o[i-1].end)
		a, b := endSoC(o[i-1]), startSoC(o[i])
		if broken != nil && broken[i] || gap < parkedMin || a == nil || b == nil || *b >= *a || !samePlace(o[i-1], o[i]) {
			continue
		}
		pts += *a - *b
		hours += gap.Hours()
	}
	if pts < parkedMinPts {
		return TripInsight{}, false
	}
	p, h := math.Round(pts), math.Round(hours)
	return TripInsight{Code: "parked_loss", Points: &p, Hours: &h,
		Detail: fmt.Sprintf("Lost %.0f%% of charge while parked, over %.0f hours.", p, h)}, true
}

// samePlace reports whether a ends where b starts; false when a position is missing.
func samePlace(a, b tripEvent) bool {
	var lat, lon *float64
	if a.drive != nil {
		lat, lon = a.drive.EndLat, a.drive.EndLon
	} else {
		lat, lon = a.charge.Lat, a.charge.Lon
	}
	if lat == nil || lon == nil {
		return false
	}
	at := LatLon{*lat, *lon}
	if b.drive != nil {
		return within(b.drive.StartLat, b.drive.StartLon, at, siteKM)
	}
	return within(b.charge.Lat, b.charge.Lon, at, siteKM)
}

func endSoC(e tripEvent) *float64 {
	if e.drive != nil {
		return e.drive.EndSoC
	}
	return e.charge.EndSoC
}

func startSoC(e tripEvent) *float64 {
	if e.drive != nil {
		return e.drive.StartSoC
	}
	return e.charge.StartSoC
}

// missingCost says which charges the trip's cost leaves out: those with no price, and those priced in another currency.
func missingCost(o []tripEvent, cfg Config) []TripInsight {
	var unpriced, foreign []string
	for _, e := range o {
		if e.charge == nil {
			continue
		}
		v := viewOf(*e.charge, cfg)
		switch {
		case v.spendOK:
		case hasFlag(v.flags, FlagCurrencyMismatch):
			if positive(e.charge.Cost) {
				foreign = append(foreign, e.charge.ID)
			}
		case hasEnergy(*e.charge):
			unpriced = append(unpriced, e.charge.ID)
		}
	}
	var out []TripInsight
	if n := len(unpriced); n > 0 {
		out = append(out, TripInsight{Code: "unpriced", Count: &n, ChargeIDs: unpriced,
			Detail: countText(n, "charge has no price, so the cost is incomplete.", "charges have no price, so the cost is incomplete.")})
	}
	if n := len(foreign); n > 0 {
		out = append(out, TripInsight{Code: "other_currency", Count: &n, ChargeIDs: foreign,
			Detail: countText(n, "charge is in another currency and isn't in the cost.", "charges are in another currency and aren't in the cost.")})
	}
	return out
}

// PlanInsights are the lines a day's comparison supports: left with less charge than planned, and extra or skipped stops.
//
// Stops are counted again here rather than taken from the comparison, which pairs one session with one planned stop: a session cut off and
// started again is still one stop, and a planned stop where the truck plugged in at all, even if nothing worked, wasn't skipped. When a
// charge on the leg has no position, neither can be told.
func PlanInsights(cmp PlanComparison, in Input, loc *time.Location) []TripInsight {
	if loc == nil {
		loc = time.UTC
	}
	date := cmp.Leg.StartedAt.In(loc).Format("2006-01-02")
	var out []TripInsight
	for _, m := range cmp.Metrics {
		for _, r := range m.Reasons {
			if m.Metric == "arrival_soc" && r.Code == "start_soc_differed" && r.SoC != nil && r.PlanSoC != nil && *r.SoC < *r.PlanSoC {
				out = append(out, TripInsight{Code: "left_low", Date: date, SoC: r.SoC, PlanSoC: r.PlanSoC,
					Detail: fmt.Sprintf("Left with %.0f%%; the plan had %.0f%%.", *r.SoC, *r.PlanSoC)})
			}
		}
	}
	onLeg := map[string]bool{}
	for _, id := range cmp.Leg.ChargeIDs {
		onLeg[id] = true
	}
	var charges []Charge
	for _, c := range in.Charges {
		if !onLeg[c.ID] {
			continue
		}
		if c.Lat == nil || c.Lon == nil || (*c.Lat == 0 && *c.Lon == 0) {
			return out
		}
		charges = append(charges, c)
	}
	var planned []LatLon
	skipped := 0
	for _, s := range cmp.Stops {
		if s.Planned == nil {
			continue
		}
		at := LatLon{s.Planned.Lat, s.Planned.Lon}
		planned = append(planned, at)
		used := false
		for _, c := range charges {
			used = used || within(c.Lat, c.Lon, at, planStopNearKM)
		}
		if !used {
			skipped++
		}
	}
	var extra []LatLon
	for _, c := range charges {
		if !hasEnergy(c) || kindOf(c) != "dcfc" {
			continue
		}
		known := false
		for _, at := range planned {
			known = known || within(c.Lat, c.Lon, at, planStopNearKM)
		}
		for _, at := range extra {
			known = known || within(c.Lat, c.Lon, at, siteKM)
		}
		if !known {
			extra = append(extra, LatLon{*c.Lat, *c.Lon})
		}
	}
	if n := len(extra); n > 0 {
		out = append(out, TripInsight{Code: "extra_stops", Date: date, Count: &n,
			Detail: countText(n, "fast-charging stop that wasn't in the plan.", "fast-charging stops that weren't in the plan.")})
	}
	// A stop is only known to be skipped once the leg is done.
	if skipped > 0 && cmp.Status == "complete" {
		out = append(out, TripInsight{Code: "skipped_stops", Date: date, Count: &skipped,
			Detail: countText(skipped, "planned stop skipped.", "planned stops skipped.")})
	}
	return out
}

func countText(n int, one, many string) string {
	if n == 1 {
		return "1 " + one
	}
	return fmt.Sprintf("%d %s", n, many)
}

const (
	routeOffKM    = 8.0  // this far from the planned line is off it
	routeOffShare = 0.10 // and this much of the driven distance must be, to say so
	routeOffMinMi = 10.0
)

// RouteInsight compares where the leg was driven with the planned line ([lat, lon] points each). It speaks only when at least a tenth of the
// driven distance, and 10 miles of it, was well away from the plan.
func RouteInsight(planned [][2]float64, driven [][][2]float64, date string) (TripInsight, bool) {
	if len(planned) < 2 {
		return TripInsight{}, false
	}
	planned = thinLine(planned)
	total, off := 0.0, 0.0
	for _, line := range driven {
		line = thinLine(line)
		for i := 1; i < len(line); i++ {
			km := haversineKM(line[i-1][0], line[i-1][1], line[i][0], line[i][1])
			// Long straight pieces are judged at several points, so a sparse line isn't decided by its ends.
			n := int(math.Ceil(km / 5))
			for k := 0; k < n; k++ {
				f := (float64(k) + 0.5) / float64(n)
				lat := line[i-1][0] + f*(line[i][0]-line[i-1][0])
				lon := line[i-1][1] + f*(line[i][1]-line[i-1][1])
				total += km / float64(n)
				if !nearLine(planned, lat, lon, routeOffKM) {
					off += km / float64(n)
				}
			}
		}
	}
	mi := math.Round(off / 1.609344)
	if total == 0 || off/total < routeOffShare || mi < routeOffMinMi {
		return TripInsight{}, false
	}
	return TripInsight{Code: "different_route", Date: date, Miles: &mi,
		Detail: fmt.Sprintf("Took a different route from the plan for about %.0f miles.", mi)}, true
}

// thinLine keeps points at least a kilometre apart, and the ends: plenty for a comparison at routeOffKM, and it bounds the work.
func thinLine(line [][2]float64) [][2]float64 {
	if len(line) < 3 {
		return line
	}
	out := [][2]float64{line[0]}
	for i := 1; i < len(line)-1; i++ {
		last := out[len(out)-1]
		if haversineKM(last[0], last[1], line[i][0], line[i][1]) >= 1 {
			out = append(out, line[i])
		}
	}
	return append(out, line[len(line)-1])
}

// nearLine reports whether the point is within km of the line, on a local flat projection (fine at this scale).
func nearLine(line [][2]float64, lat, lon, km float64) bool {
	kx := 111.32 * math.Cos(lat*math.Pi/180)
	const ky = 110.57
	for i := 1; i < len(line); i++ {
		ax, ay := (line[i-1][1]-lon)*kx, (line[i-1][0]-lat)*ky
		bx, by := (line[i][1]-lon)*kx, (line[i][0]-lat)*ky
		dx, dy := bx-ax, by-ay
		t := 0.0
		if l2 := dx*dx + dy*dy; l2 > 0 {
			t = math.Max(0, math.Min(1, -(ax*dx+ay*dy)/l2))
		}
		if math.Hypot(ax+t*dx, ay+t*dy) <= km {
			return true
		}
	}
	return false
}

// troubleReasons words the states the truck records. charging_user_stopped is also how a stop at a failing charger can be recorded, so it is
// never told as the driver's doing.
var troubleReasons = map[string]string{
	"charging_station_error":               "The charger reported an error",
	"charging_station_err":                 "The charger reported an error",
	"charging_payment_error":               "The payment didn't go through",
	"charger_not_ready_or_incompatible":    "The charger wasn't ready or isn't compatible",
	"charging_error_incompatible_charger":  "The charger isn't compatible",
	"charging_error_ac_adapter_used_on_dc": "An AC adapter was used on a DC charger",
	"charging_error_dc_adapter_used_on_ac": "A DC adapter was used on an AC charger",
	"charging_tls_error":                   "The truck and the charger couldn't make a secure connection",
	"charging_vehicle_error":               "The truck reported a problem of its own",
	"charging_station_stopped":             "The charger ended the session",
	"charging_user_stopped":                "Recorded as stopped, which a failing charger can also cause",
}

const troubleNoReason = "No reason recorded"

// troubleError: the state names a fault, not just an end.
func troubleError(state string) bool {
	return strings.Contains(state, "error") || state == "charging_station_err" || state == "charger_not_ready_or_incompatible"
}

func chargeState(c Charge) string { return strings.ToLower(strings.TrimSpace(c.FinalState)) }

// addedCharge: the session put energy in, by its meter or, when that was lost, by the battery level.
func addedCharge(c Charge) bool {
	return hasEnergy(c) || (c.StartSoC != nil && c.EndSoC != nil && *c.EndSoC-*c.StartSoC >= 1)
}

// putNothing: the figures say nothing went in. A 0% start is stored as missing, so an end level with no start says
// nothing either way, and nothing is claimed. Nor for an imported row with no energy and a battery end missing: the file just did not have them.
func putNothing(c Charge) bool {
	if (c.StartSoC == nil || c.EndSoC == nil) && c.EnergyKWh == nil && strings.HasSuffix(c.Source, "_import") {
		return false
	}
	if c.StartSoC == nil && val(c.EndSoC) >= 1 {
		return false
	}
	return !addedCharge(c)
}

// failedPlugIn: a finished row that added nothing. A full battery or a charger waiting for its schedule isn't a failure.
func failedPlugIn(c Charge) bool {
	s := chargeState(c)
	return putNothing(c) && !isOpen(s) && s != "charging_complete" && s != "charging_scheduled"
}

// troubleOf groups the outing's charges into stops away from home and returns those with trouble: a plug-in that failed with a fault, two or
// more that added nothing, or a session cut off and followed by a new one.
func troubleOf(o []tripEvent, cfg Config, loc *time.Location) []ChargingTrouble {
	out := []ChargingTrouble{}
	for _, stop := range chargeStops(o, cfg) {
		if stop.home {
			continue
		}
		if t, ok := troubleAt(stop.charges, loc); ok {
			out = append(out, t)
		}
	}
	return out
}

// chargeStop is the sessions of one stop at one place, with no real drive between them, in order.
type chargeStop struct {
	home    bool
	charges []Charge
}

// chargeStops groups time-ordered events into charging stops. Home and away never share one.
func chargeStops(o []tripEvent, cfg Config) []chargeStop {
	var out []chargeStop
	var site []Charge
	home := false
	flush := func() {
		if len(site) > 0 {
			out = append(out, chargeStop{home, site})
		}
		site = nil
	}
	for _, e := range o {
		if e.drive != nil {
			if val(e.drive.DistanceMi) >= siteMi {
				flush()
			}
			continue
		}
		c := *e.charge
		if h := viewOf(c, cfg).place == "home"; h != home {
			flush()
			home = h
		}
		if n := len(site); n > 0 {
			km, known := 0.0, false
			if site[0].Lat != nil && site[0].Lon != nil {
				km, known = kmFrom(c.Lat, c.Lon, &LatLon{*site[0].Lat, *site[0].Lon})
			}
			if (known && km > siteKM) || c.StartedAt.Sub(site[n-1].EndedAt) > siteGap {
				flush()
			}
		}
		site = append(site, c)
	}
	flush()
	return out
}

// troubleAt describes one stop's trouble; false when nothing there went wrong.
func troubleAt(site []Charge, loc *time.Location) (ChargingTrouble, bool) {
	if len(site) == 0 {
		return ChargingTrouble{}, false
	}
	t := ChargingTrouble{ChargeIDs: []string{}, Reasons: []TroubleReason{}}
	faults, lastBad := 0, -1
	counts := map[string]int{}
	for i, c := range site {
		s := chargeState(c)
		switch {
		case failedPlugIn(c):
			t.FailedAtLeast++
			if troubleError(s) {
				faults++
			}
		case addedCharge(c) && (troubleError(s) || s == "charging_station_stopped" || s == "charging_user_stopped") &&
			i+1 < len(site) && site[i+1].StartedAt.Sub(c.EndedAt) <= cutGap && addedAfter(site[i+1:]):
			t.CutOff++
		default:
			continue
		}
		lastBad = i
		counts[s]++
		t.ChargeIDs = append(t.ChargeIDs, c.ID)
		if t.StartedAt.IsZero() {
			t.StartedAt = c.StartedAt.UTC()
		}
	}
	if faults == 0 && t.FailedAtLeast < 2 && t.CutOff == 0 {
		return ChargingTrouble{}, false
	}
	t.Date = t.StartedAt.In(loc).Format("2006-01-02")
	for s, n := range counts {
		text := troubleReasons[s]
		if text == "" {
			text = troubleNoReason
		}
		t.Reasons = append(t.Reasons, TroubleReason{State: s, Text: text, Count: n})
	}
	sort.Slice(t.Reasons, func(i, j int) bool {
		if t.Reasons[i].Count != t.Reasons[j].Count {
			return t.Reasons[i].Count > t.Reasons[j].Count
		}
		return t.Reasons[i].State < t.Reasons[j].State
	})
	t.Network = siteNetwork(site)
	for _, c := range site[lastBad+1:] {
		if addedCharge(c) {
			t.Worked = &TroubleWorked{ChargeID: c.ID, StartedAt: c.StartedAt.UTC(), KWh: roundPtr(c.EnergyKWh, 1), Minutes: math.Round(chargeMinutes(c))}
			break
		}
	}
	return t, true
}

// siteNetwork is the stop's network when its sessions agree on one; two chargers of different networks side by side have no single name.
// A session with no network of its own (a failed plug-in is rarely matched to one) must be at the same charger as a named one, within
// sameChargerKM: the one that worked may be another network's, across the road.
func siteNetwork(site []Charge) string {
	name := ""
	for _, c := range site {
		n := strings.TrimSpace(c.Network)
		if n == "" {
			continue
		}
		if name != "" && !strings.EqualFold(n, name) {
			return ""
		}
		name = n
	}
	for _, c := range site {
		if strings.TrimSpace(c.Network) != "" {
			continue
		}
		near := false
		for _, o := range site {
			if strings.TrimSpace(o.Network) == "" || o.Lat == nil || o.Lon == nil {
				continue // no network, or nowhere to measure from
			}
			near = near || within(c.Lat, c.Lon, LatLon{*o.Lat, *o.Lon}, sameChargerKM)
		}
		if !near {
			return ""
		}
	}
	return name
}

func addedAfter(cs []Charge) bool {
	for _, c := range cs {
		if addedCharge(c) {
			return true
		}
	}
	return false
}
