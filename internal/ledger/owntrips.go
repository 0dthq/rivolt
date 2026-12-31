package ledger

import (
	"slices"
	"sort"
	"strings"
	"time"
)

// Own road trips: a set of drives and charges the user picked. The set is stored (internal/api/own_trips.go); everything shown about it is worked
// out here on every read, from the same effective rows as the automatic trips. A set needn't be continuous, so nothing here speaks about the time
// between two picked activities unless the truck did nothing else in it.

const (
	KindDrive  = "drive"
	KindCharge = "charge"
	// OwnTripPrefix starts an own trip's id, as "trip_" starts an automatic one's.
	OwnTripPrefix = "own_"
	// OwnTripPad is how much is loaded around an own trip's activities, so a charging stop at either end is seen whole.
	OwnTripPad = 24 * time.Hour
)

// OwnItem is one picked activity: its id, and the stretch it covered when it was picked. A row that was since merged, split, rebuilt or imported
// again under another id is found by that stretch.
type OwnItem struct {
	Kind      string    `json:"kind"`
	ID        string    `json:"id"`
	StartedAt time.Time `json:"started_at"`
	EndedAt   time.Time `json:"ended_at"`
}

// OwnTrip is a stored own road trip.
type OwnTrip struct {
	ID        string    `json:"id"` // without OwnTripPrefix
	VehicleID string    `json:"vehicle_id"`
	Title     string    `json:"title"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
	Items     []OwnItem `json:"items"`
}

// Span is the time the picked activities covered when they were picked.
func (t OwnTrip) Span() (from, to time.Time) {
	for i, it := range t.Items {
		if i == 0 || it.StartedAt.Before(from) {
			from = it.StartedAt
		}
		if it.EndedAt.After(to) {
			to = it.EndedAt
		}
	}
	return from, to
}

// OwnTripRef names an own trip.
type OwnTripRef struct {
	TripID    string    `json:"trip_id"`
	Name      string    `json:"name,omitempty"`
	StartedAt time.Time `json:"started_at,omitzero"`
	EndedAt   time.Time `json:"ended_at,omitzero"`
}

func (t OwnTrip) ref() OwnTripRef {
	from, to := t.Span()
	return OwnTripRef{TripID: OwnTripPrefix + t.ID, Name: t.Title, StartedAt: from.UTC(), EndedAt: to.UTC()}
}

// OwnTripInfo is what only an own trip has to say about itself.
type OwnTripInfo struct {
	// MissingDrives and MissingCharges are picked activities that are no longer in the history.
	MissingDrives  int `json:"missing_drives"`
	MissingCharges int `json:"missing_charges"`
	// Gaps: the truck did something between the picked activities that isn't in the trip, a picked one that is gone included.
	Gaps bool `json:"gaps"`
	// GapBefore holds the ids of the trip's drives with such a gap between the drive before and them: that isn't one stop.
	GapBefore map[string]bool `json:"-"`
}

func eventKey(e tripEvent) string {
	if e.drive != nil {
		return KindDrive + ":" + e.drive.ID
	}
	return KindCharge + ":" + e.charge.ID
}

// ownIndex is which of today's rows belong to which own trip.
type ownIndex struct {
	trips   []OwnTrip
	byVeh   map[string][]tripEvent
	owner   map[string]int // eventKey -> index in trips
	missing []OwnTripInfo  // per trip; the gaps are set by whoever looks at one trip
	gone    [][]OwnItem    // per trip, the activities missing counts, by time
}

type vehicleKind struct{ vehicle, kind string }

// indexOwn finds the rows each picked activity stands for now: the row with its id (or the one that row is a duplicate of), and every row of the
// same kind whose time is mostly inside the picked stretch, or covers most of it. A row two trips claim goes to the one that stored its very id
// (at most one can: own_trip_items' primary key), then to the one that stored a duplicate's, then to the one covering more of it, then to the
// older trip.
func indexOwn(in Input) ownIndex {
	x := ownIndex{trips: in.Own, owner: map[string]int{}, missing: make([]OwnTripInfo, len(in.Own)), gone: make([][]OwnItem, len(in.Own))}
	if len(in.Own) == 0 {
		return x
	}
	_, byVeh, dup := eventsByVehicle(in)
	x.byVeh = byVeh
	rows := map[vehicleKind][]tripEvent{}
	at := map[string]tripEvent{}
	for v, evs := range byVeh {
		for _, e := range evs {
			k := vehicleKind{v, KindCharge}
			if e.drive != nil {
				k.kind = KindDrive
			}
			rows[k] = append(rows[k], e)
			at[v+"/"+eventKey(e)] = e
		}
	}
	const byTime, byDuplicate, byID = 0, 1, 2
	type claim struct {
		how int
		d   time.Duration
	}
	best := map[string]claim{}
	take := func(trip int, e tripEvent, c claim) {
		k := eventKey(e)
		if b, ok := best[k]; ok && (b.how > c.how || b.how == c.how && b.d >= c.d) {
			return
		}
		best[k], x.owner[k] = c, trip
	}
	for i, t := range in.Own {
		for _, it := range t.Items {
			found := false
			id, how := it.ID, byID
			if w := dup[it.Kind+":"+id]; w != "" {
				id, how = w, byDuplicate
			}
			if e, ok := at[t.VehicleID+"/"+it.Kind+":"+id]; ok {
				found = true
				take(i, e, claim{how: how, d: overlap(e, it)})
			}
			// Rows of one kind never overlap each other, so their ends are in order too.
			rs := rows[vehicleKind{t.VehicleID, it.Kind}]
			for j := sort.Search(len(rs), func(j int) bool { return rs[j].end.After(it.StartedAt) }); j < len(rs) && rs[j].start.Before(it.EndedAt); j++ {
				d := overlap(rs[j], it)
				if d > 0 && (2*d > it.EndedAt.Sub(it.StartedAt) || 2*d > rs[j].end.Sub(rs[j].start)) {
					found = true
					take(i, rs[j], claim{how: byTime, d: d})
				}
			}
			if found {
				continue
			}
			x.gone[i] = append(x.gone[i], it)
			if it.Kind == KindDrive {
				x.missing[i].MissingDrives++
			} else {
				x.missing[i].MissingCharges++
			}
		}
		sort.SliceStable(x.gone[i], func(a, b int) bool { return x.gone[i][a].StartedAt.Before(x.gone[i][b].StartedAt) })
	}
	return x
}

func overlap(e tripEvent, it OwnItem) time.Duration {
	from, to := e.start, e.end
	if it.StartedAt.After(from) {
		from = it.StartedAt
	}
	if it.EndedAt.Before(to) {
		to = it.EndedAt
	}
	return max(0, to.Sub(from))
}

// events are the trip's rows in time order. broken[i]: between events i-1 and i the truck did something that isn't in the trip, or that was and is
// no longer in the history.
func (x ownIndex) events(i int) (evs []tripEvent, broken []bool) {
	other, gone := false, x.gone[i]
	for _, e := range x.byVeh[x.trips[i].VehicleID] {
		for len(gone) > 0 && gone[0].StartedAt.Before(e.start) {
			other, gone = true, gone[1:]
		}
		if o, ok := x.owner[eventKey(e)]; !ok || o != i {
			other = true
			continue
		}
		evs, broken = append(evs, e), append(broken, other && len(evs) > 0)
		other = false
	}
	return evs, broken
}

// trip sums up an own trip. With none of its activities left it still has its title and dates, so it can be found and deleted.
func (x ownIndex) trip(i int, evs []tripEvent, cfg Config) Trip {
	t, _ := sumTrip(evs, cfg)
	o := x.trips[i]
	if len(evs) == 0 {
		from, to := o.Span()
		t.StartedAt, t.EndedAt = from.UTC(), to.UTC()
	}
	t.TripID, t.VehicleID, t.Name, t.Own = OwnTripPrefix+o.ID, o.VehicleID, o.Title, true
	return t
}

// of is the first own trip that has one of these activities.
func (x ownIndex) of(evs []tripEvent) (int, bool) {
	for _, e := range evs {
		if i, ok := x.owner[eventKey(e)]; ok {
			return i, true
		}
	}
	return 0, false
}

// BuildOwnTrip describes the own trip with this id (OwnTripPrefix included), as BuildWholeTrip does an automatic one. in.Own holds it and every
// other own trip near it; the rows are loaded with OwnTripPad around it.
func BuildOwnTrip(in Input, tripID string, loc *time.Location) (WholeTrip, bool) {
	if loc == nil {
		loc = time.UTC
	}
	x := indexOwn(in)
	for i, o := range x.trips {
		if OwnTripPrefix+o.ID != tripID {
			continue
		}
		evs, broken := x.events(i)
		info := x.missing[i]
		info.GapBefore = map[string]bool{}
		cut := false
		for n, b := range broken {
			info.Gaps = info.Gaps || b
			cut = cut || b
			if d := evs[n].drive; d != nil {
				info.GapBefore[d.ID], cut = cut, false
			}
		}
		w := WholeTrip{Version: Version, TZ: loc.String(), Currency: in.Config.Currency, Trip: x.trip(i, evs, in.Config), Own: &info,
			Directions: ownDirections(evs, x.byVeh[o.VehicleID], in.Config.Home, info), Days: tripDays(evs, in.Config, loc, broken), Insights: []TripInsight{}, Trouble: []ChargingTrouble{}}
		if w.Days == nil {
			w.Days = []TripDay{}
		}
		for _, e := range evs {
			// The set doesn't grow by itself: only a charge still running makes its figures "so far".
			w.InProgress = w.InProgress || e.charge != nil && isOpen(e.charge.FinalState)
		}
		for _, d := range w.Days {
			w.ChargingMin += d.ChargingMin
			w.FastMin += d.FastMin
		}
		// Told from everything that happened at the stop, and only when all of it is in the trip: "nothing worked" must not come from a
		// charge that was left out.
		for _, t := range troubleOf(x.byVeh[o.VehicleID], in.Config, loc) {
			ids := t.ChargeIDs
			if t.Worked != nil {
				ids = append(append([]string{}, ids...), t.Worked.ChargeID)
			}
			all := true
			for _, id := range ids {
				j, ok := x.owner[KindCharge+":"+id]
				all = all && ok && j == i
			}
			if all {
				w.Trouble = append(w.Trouble, t)
			}
		}
		if p, ok := parkedLoss(evs, broken); ok {
			w.Insights = append(w.Insights, p)
		}
		w.Insights = append(w.Insights, missingCost(evs, in.Config)...)
		return w, true
	}
	return WholeTrip{}, false
}

// ownDirections are the way there and back, told only for a set that begins at home with no picked drive gone and gets farther than
// wholeTripFarKM from it: nearer than that there is no there to be at. With something left out it is told
// only when leaving it out can't have changed anything (stayed), and then it is read from every drive from the first picked to the last. One that
// doesn't end at home is read like a trip still under way.
func ownDirections(evs, history []tripEvent, home *LatLon, info OwnTripInfo) map[string]string {
	picked := outingDrives(evs)
	if len(picked) == 0 || info.MissingDrives > 0 || !isHomePoint(picked[0].StartLat, picked[0].StartLon, home) {
		return map[string]string{}
	}
	if !slices.ContainsFunc(picked, func(d *Drive) bool {
		km, ok := kmFrom(d.EndLat, d.EndLon, home)
		return ok && km > wholeTripFarKM
	}) {
		return map[string]string{}
	}
	span := evs
	if info.Gaps {
		var ok bool
		if span, ok = stayed(picked, history, home); !ok {
			return map[string]string{}
		}
	}
	last := picked[len(picked)-1]
	dirs := directionsOf(span, home, !isHomePoint(last.EndLat, last.EndLon, home))
	out := map[string]string{}
	for _, d := range picked {
		if w, ok := dirs[d.ID]; ok {
			out[d.ID] = w
		}
	}
	return out
}

// stayed is everything from the first picked drive to the last, and whether what was left out of it can't turn a way around: every position is
// known, each drive starts where the one before ended (no hole in the history), each picked drive starts where the picked one before it ended,
// the truck didn't come home from far away and go far again (moving it at or near home isn't that), and what was left out didn't go past the furthest picked point and away from it.
func stayed(picked []*Drive, history []tripEvent, home *LatLon) ([]tripEvent, bool) {
	first, last := picked[0], picked[len(picked)-1]
	mine := map[string]bool{}
	var far LatLon
	best := 0.0
	for i, d := range picked {
		a, b := pointOf(d.StartLat, d.StartLon), pointOf(d.EndLat, d.EndLon)
		if a == nil || b == nil || i > 0 && !within(d.StartLat, d.StartLon, *pointOf(picked[i-1].EndLat, picked[i-1].EndLon), HomeRadiusKM) {
			return nil, false
		}
		mine[d.ID] = true
		if km, ok := kmFrom(d.EndLat, d.EndLon, home); ok && km > best {
			best, far = km, *b
		}
	}
	var span []tripEvent
	var prev *Drive
	gone, back := false, false
	for _, e := range history {
		d := e.drive
		if d == nil || prev == nil && d.ID != first.ID {
			continue
		}
		at := pointOf(d.EndLat, d.EndLon)
		if at == nil || prev != nil && !within(d.StartLat, d.StartLon, *pointOf(prev.EndLat, prev.EndLon), HomeRadiusKM) {
			return nil, false
		}
		span, prev = append(span, e), d
		km, _ := kmFrom(d.EndLat, d.EndLon, home)
		if km > wholeTripFarKM {
			if back {
				return nil, false
			}
			gone = true
		}
		back = back || gone && isHomePoint(d.EndLat, d.EndLon, home)
		if d.ID == last.ID {
			return span, true
		}
		if !mine[d.ID] && km > best && !within(d.EndLat, d.EndLon, far, wholeTripFarKM) {
			return nil, false
		}
	}
	return nil, false
}

// OwnTripOf is the own trip that has any of an automatic trip's activities: while it exists, that one is listed instead.
func OwnTripOf(in Input, t Trip) *OwnTripRef {
	x := indexOwn(in)
	keys := make([]string, 0, len(t.DriveIDs)+len(t.ChargeIDs))
	for _, id := range t.DriveIDs {
		keys = append(keys, KindDrive+":"+id)
	}
	for _, id := range t.ChargeIDs {
		keys = append(keys, KindCharge+":"+id)
	}
	for _, k := range keys {
		if i, ok := x.owner[k]; ok {
			r := x.trips[i].ref()
			return &r
		}
	}
	return nil
}

// OwnPick is a choice of activities checked against the history.
type OwnPick struct {
	VehicleID string
	Items     []OwnItem
	// Unknown are ids with no drive or charge behind them.
	Unknown []string
	// Vehicles is how many trucks the choice spans.
	Vehicles int
	// Taken are the picked activities another own trip shows, and TakenBy the first such trip.
	Taken   []OwnItem
	TakenBy *OwnTripRef
}

// PickOwn turns picked ids into what is stored. A duplicate stands for the row it duplicates. in.Own holds every own trip near them, the one being
// changed (its id is self; "" for a new trip) included: what is taken is decided as the pages decide it, so a trip can be saved as its page shows it.
func PickOwn(in Input, self string, driveIDs, chargeIDs []string) OwnPick {
	_, byVeh, dup := eventsByVehicle(in)
	x := indexOwn(in)
	want := map[string]bool{}
	for _, l := range []struct {
		kind string
		ids  []string
	}{{KindDrive, driveIDs}, {KindCharge, chargeIDs}} {
		for _, id := range l.ids {
			if w := dup[l.kind+":"+id]; w != "" {
				id = w
			}
			want[l.kind+":"+id] = true
		}
	}
	var p OwnPick
	for v, evs := range byVeh {
		n := 0
		for _, e := range evs {
			k := eventKey(e)
			if !want[k] {
				continue
			}
			n++
			delete(want, k)
			it := OwnItem{Kind: KindCharge, StartedAt: e.start.UTC(), EndedAt: e.end.UTC()}
			if e.drive != nil {
				it.Kind, it.ID = KindDrive, e.drive.ID
			} else {
				it.ID = e.charge.ID
			}
			p.Items = append(p.Items, it)
			if i, ok := x.owner[k]; ok && x.trips[i].ID != self {
				p.Taken = append(p.Taken, it)
				if p.TakenBy == nil {
					r := x.trips[i].ref()
					p.TakenBy = &r
				}
			}
		}
		if n > 0 {
			p.Vehicles++
			p.VehicleID = v
		}
	}
	for k := range want {
		p.Unknown = append(p.Unknown, k)
	}
	sort.Strings(p.Unknown)
	return p
}

// OwnActivity is one drive or charge as the picking screen lists it.
type OwnActivity struct {
	Kind      string    `json:"kind"`
	ID        string    `json:"id"`
	VehicleID string    `json:"vehicle_id"`
	Date      string    `json:"date"` // the day it began on, in the request's time zone
	StartedAt time.Time `json:"started_at"`
	EndedAt   time.Time `json:"ended_at"`
	Miles     float64   `json:"miles,omitempty"`
	KWhAdded  float64   `json:"kwh_added,omitempty"`
	// Place is fast, home, away or "" (a charge whose place isn't known), as charges are labelled everywhere. For a drive it is home when it
	// ended there, else "".
	Place string `json:"place,omitempty"`
	// Failed: a plug-in that added nothing.
	Failed bool `json:"failed,omitempty"`
	// Trip is the own trip that has it.
	Trip *OwnTripRef `json:"trip,omitempty"`
	// At is where the charge was or the drive ended, for the caller to name.
	At      *LatLon `json:"-"`
	Network string  `json:"-"`
}

func pointOf(lat, lon *float64) *LatLon {
	if lat == nil || lon == nil || (*lat == 0 && *lon == 0) {
		return nil
	}
	return &LatLon{Lat: *lat, Lon: *lon}
}

// OwnActivities lists what can be picked for an own trip: the drives and charges that began in [from, to), oldest first, each row once, with the
// own trip (in.Own) that already has it.
func OwnActivities(in Input, from, to time.Time, loc *time.Location) []OwnActivity {
	if loc == nil {
		loc = time.UTC
	}
	vehicles, byVeh, _ := eventsByVehicle(in)
	x := indexOwn(in)
	out := []OwnActivity{}
	for _, v := range vehicles {
		for _, e := range byVeh[v] {
			if e.start.Before(from) || !e.start.Before(to) {
				continue
			}
			a := OwnActivity{Kind: KindCharge, VehicleID: v, Date: e.start.In(loc).Format("2006-01-02"), StartedAt: e.start.UTC(), EndedAt: e.end.UTC()}
			if e.drive != nil {
				a.Kind, a.ID, a.Miles = KindDrive, e.drive.ID, round1(val(e.drive.DistanceMi))
				a.At = pointOf(e.drive.EndLat, e.drive.EndLon)
				if isHomePoint(e.drive.EndLat, e.drive.EndLon, in.Config.Home) {
					a.Place = "home"
				}
			} else {
				a.ID, a.KWhAdded, a.Failed = e.charge.ID, round1(val(e.charge.EnergyKWh)), failedPlugIn(*e.charge)
				a.At, a.Network = pointOf(e.charge.Lat, e.charge.Lon), strings.TrimSpace(e.charge.Network)
				switch p, _ := place(*e.charge, in.Config.Home); {
				case isDCFC(*e.charge):
					a.Place = "fast"
				case p != "unknown":
					a.Place = p
				}
			}
			if i, ok := x.owner[eventKey(e)]; ok {
				r := x.trips[i].ref()
				a.Trip = &r
			}
			out = append(out, a)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].StartedAt.Before(out[j].StartedAt) })
	return out
}
