package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/chargers"
	"github.com/apohor/rivolt/internal/drives"
	"github.com/apohor/rivolt/internal/histwin"
	"github.com/apohor/rivolt/internal/ledger"
	"github.com/apohor/rivolt/internal/maps"
	"github.com/apohor/rivolt/internal/trips"
	"github.com/apohor/rivolt/internal/tripshare"
)

// wholeTripKey is the design key that turns the whole-trip page on (preview first). Off, the route is a 404.
const wholeTripKey = "whole_trip"

// maxWholeTripPlans bounds the comparisons one request makes (each loads its own window); confirmed plans go first.
const maxWholeTripPlans = 10

// wholeTripSpan is how much is loaded after the outing's first drive: the longest trip shown whole.
const wholeTripSpan = 60 * 24 * time.Hour

// wholeTripAPI serves GET /api/ledger/trips/{id}: one outing there and back, with the saved plans beside the days they cover. The trip follows
// the history window like the other ledger reads; the plans are Pro, as plan vs actual is. It reads only: nothing is linked by looking.
type wholeTripAPI struct {
	ledger ledgerAPI
	// driveStart is when the caller's drive with this external id began; sql.ErrNoRows when there is none.
	driveStart func(ctx context.Context, uid uuid.UUID, driveID string) (time.Time, error)
	// saved lists the caller's saved trips, whole.
	saved func(ctx context.Context, uid uuid.UUID) ([]trips.SavedTrip, error)
	// linkedDays are the saved trips' days (0: a single-day trip) linked to an outing overlapping [from, to].
	linkedDays func(ctx context.Context, uid uuid.UUID, from, to time.Time) (map[planDayKey]bool, error)
	plans      *planActualAPI
	// routes are the stored lines (precision-5 polylines) of the caller's drives, by id.
	routes func(ctx context.Context, uid uuid.UUID, ids []string) (map[string]string, error)
	pro    func(ctx context.Context, uid uuid.UUID) bool
	// setName stores the caller's name for a trip; empty takes it away.
	setName func(ctx context.Context, uid uuid.UUID, t ledger.Trip, name string) error
	// area names the town or county around a point (tripshare.AreaNamer), and charger a public fast charger at one, of the network when that is
	// known; "" when there is no name. Both are for the share card only.
	area    tripshare.AreaNamer
	charger func(lat, lon float64, network string) string
}

type planDayKey struct {
	trip uuid.UUID
	day  int
}

func newWholeTripAPI(d Deps, la ledgerAPI) *wholeTripAPI {
	a := &wholeTripAPI{
		ledger: la,
		driveStart: func(ctx context.Context, uid uuid.UUID, id string) (time.Time, error) {
			var t time.Time
			err := d.DB.QueryRowContext(ctx, `SELECT started_at FROM drives WHERE user_id = $1 AND external_id = $2 ORDER BY started_at DESC LIMIT 1`, uid, id).Scan(&t)
			return t.UTC(), err
		},
		linkedDays: func(ctx context.Context, uid uuid.UUID, from, to time.Time) (map[planDayKey]bool, error) {
			return linkedPlanDays(ctx, d.DB, uid, from, to)
		},
		pro: func(ctx context.Context, uid uuid.UUID) bool {
			return d.Entitlements == nil || d.Entitlements.Pro(ctx, uid)
		},
		setName: func(ctx context.Context, uid uuid.UUID, t ledger.Trip, name string) error {
			return setTripName(ctx, d.DB, uid, t, name, la.now())
		},
	}
	if d.Photon != nil {
		a.area = func(ctx context.Context, lat, lon float64) string {
			n, _ := d.Photon.ReverseArea(ctx, lat, lon) // no name leaves the place out
			return n
		}
	}
	if d.ChargersArchive != nil {
		a.charger = func(lat, lon float64, network string) string {
			near, err := d.ChargersArchive.Within(lat, lon, chargerNameM, chargers.FilterDCFC)
			if err != nil {
				return ""
			}
			return stationName(near, network)
		}
	}
	if d.Trips != nil {
		a.saved = func(ctx context.Context, uid uuid.UUID) ([]trips.SavedTrip, error) { return d.Trips.For(uid).List(ctx) }
		a.plans = newPlanActualAPI(d.DB, d.Trips, d.Settings)
		// The day's cost beside the trip's must be the same figure: billed amounts count here as they do in Money.
		load := a.plans.input
		a.plans.input = func(ctx context.Context, uid uuid.UUID, from, to time.Time) (ledger.Input, error) {
			in, err := load(ctx, uid, from, to)
			in.Config.Billed = la.billed != nil && la.billed(uid)
			return ledger.WithBilled(in), err
		}
	}
	if d.Drives != nil {
		a.routes = func(ctx context.Context, uid uuid.UUID, ids []string) (map[string]string, error) {
			rows, err := d.Drives.For(uid).RoutesByIDs(ctx, ids, "")
			out := make(map[string]string, len(rows))
			for _, r := range rows {
				out[r.ID] = r.RoutePolyline
			}
			return out, err
		}
	}
	return a
}

func linkedPlanDays(ctx context.Context, db *sql.DB, uid uuid.UUID, from, to time.Time) (map[planDayKey]bool, error) {
	rows, err := db.QueryContext(ctx, `
		SELECT saved_trip_id, day_index FROM trip_plan_links
		 WHERE user_id = $1 AND status = 'linked' AND started_at < $3 AND ended_at > $2`, uid, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[planDayKey]bool{}
	for rows.Next() {
		var k planDayKey
		if err := rows.Scan(&k.trip, &k.day); err != nil {
			return nil, err
		}
		out[k] = true
	}
	return out, rows.Err()
}

// Plan states of a day.
const (
	planNone      = "none"      // no saved plan covers it
	planCompared  = "compared"  // a plan's leg begins on it: see plans
	planContinues = "continues" // still on a leg that began an earlier day
	planLocked    = "pro"       // the account's plan doesn't include comparisons
)

type wholeTripDay struct {
	ledger.TripDay
	PlanStatus string          `json:"plan_status"`
	Plans      []wholeTripPlan `json:"plans"`
}

// wholeTripPlan is one saved plan (or one day of a multi-day one) beside the day its leg began.
type wholeTripPlan struct {
	SavedTripID string `json:"saved_trip_id"`
	Name        string `json:"name"`
	Day         int    `json:"day,omitempty"`
	// Status is linked (confirmed) or suggested (a likely match nobody confirmed yet).
	Status     string                 `json:"status"`
	Comparison *ledger.PlanComparison `json:"comparison"`
}

type wholeTripResponse struct {
	ledger.WholeTrip
	Days []wholeTripDay `json:"days"`
}

// find is the trip the address names, what it was worked out from and the zone its days are in. When there is none, or the caller can't see it,
// the answer is written and ok is false.
func (a *wholeTripAPI) find(uid uuid.UUID, w http.ResponseWriter, r *http.Request) (trip ledger.WholeTrip, in ledger.Input, loc *time.Location, ok bool) {
	p, ok := a.ledger.params(w, r, uid)
	if !ok {
		return trip, in, nil, false
	}
	id := chi.URLParam(r, "id")
	driveID, isTrip := strings.CutPrefix(id, "trip_")
	if !isTrip || !validDriveID(driveID) {
		http.NotFound(w, r)
		return trip, in, nil, false
	}
	start, err := a.driveStart(r.Context(), uid, driveID)
	if errors.Is(err, sql.ErrNoRows) {
		http.NotFound(w, r)
		return trip, in, nil, false
	}
	if err != nil {
		a.fail(w, r, "drive", err)
		return trip, in, nil, false
	}
	if !histwin.Allows(r.Context(), start) {
		writeOutsideFreeWindow(w, r)
		return trip, in, nil, false
	}
	cfg, err := a.ledger.config(r.Context(), uid)
	if err != nil {
		a.fail(w, r, "config", err)
		return trip, in, nil, false
	}
	cfg.Billed = a.ledger.billed != nil && a.ledger.billed(uid)
	cs, ds, err := a.ledger.load(r.Context(), uid, p.vehicleID, start.Add(-ledger.TripMaxParkedAway), start.Add(wholeTripSpan))
	if err != nil {
		a.fail(w, r, "load", err)
		return trip, in, nil, false
	}
	in = ledger.WithBilled(ledger.Input{Charges: cs, Drives: ds, Config: cfg, Now: a.ledger.now()})
	trip, ok = ledger.BuildWholeTrip(in, id, p.loc)
	if !ok {
		http.NotFound(w, r)
		return trip, in, nil, false
	}
	// The trip can have begun with a charge before that first drive.
	if !histwin.Allows(r.Context(), trip.Trip.StartedAt) {
		writeOutsideFreeWindow(w, r)
		return trip, in, nil, false
	}
	return trip, in, p.loc, true
}

func (a *wholeTripAPI) get(uid uuid.UUID, w http.ResponseWriter, r *http.Request) {
	trip, in, loc, ok := a.find(uid, w, r)
	if !ok {
		return
	}
	if a.ledger.tripNames != nil {
		names, err := a.ledger.tripNames(r.Context(), uid, trip.Trip.StartedAt, trip.Trip.EndedAt)
		if err != nil {
			a.fail(w, r, "name", err)
			return
		}
		trip.Trip.Name = nameOf(trip.Trip, names)
	}
	out := wholeTripResponse{WholeTrip: trip}
	status := planNone
	if a.plans != nil && !a.pro(r.Context(), uid) {
		status = planLocked
	}
	for _, d := range trip.Days {
		out.Days = append(out.Days, wholeTripDay{TripDay: d, PlanStatus: status, Plans: []wholeTripPlan{}})
	}
	if a.plans != nil && status != planLocked {
		if err := a.attachPlans(r.Context(), uid, in, loc, &out); err != nil {
			a.fail(w, r, "plans", err)
			return
		}
	}
	writeJSON(w, http.StatusOK, out)
}

// attachPlans finds the saved plans this outing carried out and puts each beside the day its leg began, with the lines it supports first
// among the insights (they explain the day; the rest are about the whole trip).
func (a *wholeTripAPI) attachPlans(ctx context.Context, uid uuid.UUID, in ledger.Input, loc *time.Location, out *wholeTripResponse) error {
	saved, err := a.saved(ctx, uid)
	if err != nil {
		return err
	}
	linked, err := a.linkedDays(ctx, uid, out.Trip.StartedAt, out.Trip.EndedAt)
	if err != nil {
		return err
	}
	dayOf := map[string]int{} // drive id -> index in out.Days
	for i, d := range out.Days {
		for _, id := range d.DriveIDs {
			dayOf[id] = i
		}
	}
	type pick struct {
		st  *trips.SavedTrip
		sub planSubject
	}
	var confirmed, maybe []pick
	for i := range saved {
		for _, sub := range planSubjects(&saved[i]) {
			switch {
			case linked[planDayKey{saved[i].ID, sub.day}]:
				confirmed = append(confirmed, pick{&saved[i], sub})
			case a.mayMatch(&saved[i], sub, in, out.Trip.TripID):
				maybe = append(maybe, pick{&saved[i], sub})
			}
		}
	}
	picks := append(confirmed, maybe...)
	if len(picks) > maxWholeTripPlans {
		picks = picks[:maxWholeTripPlans]
	}
	var lines []ledger.TripInsight
	said := map[string]bool{} // two plans for one leg say a thing once
	for _, k := range picks {
		res, err := a.plans.build(ctx, uid, k.st, k.sub)
		if err != nil {
			return err
		}
		cmp := res.Comparison
		if cmp == nil || len(cmp.Leg.DriveIDs) == 0 {
			continue
		}
		first, ok := dayOf[cmp.Leg.DriveIDs[0]]
		if !ok {
			continue // the plan's best match is another outing
		}
		day := &out.Days[first]
		day.PlanStatus = planCompared
		day.Plans = append(day.Plans, wholeTripPlan{SavedTripID: k.st.ID.String(), Name: k.st.Name, Day: k.sub.day, Status: res.Status, Comparison: cmp})
		last := first
		for _, id := range cmp.Leg.DriveIDs {
			if j, ok := dayOf[id]; ok {
				last = max(last, j)
			}
		}
		// Every day up to the leg's last drive, quiet ones included.
		for j := first + 1; j <= last; j++ {
			if out.Days[j].PlanStatus == planNone {
				out.Days[j].PlanStatus = planContinues
			}
		}
		// Only a confirmed plan speaks among the insights: a suggestion may be the wrong plan.
		if res.Status != "linked" {
			continue
		}
		found := ledger.PlanInsights(*cmp, in, loc)
		if l, ok := a.routeLine(ctx, uid, k.st, k.sub, cmp.Leg.DriveIDs, day.Date); ok {
			found = append(found, l)
		}
		for _, l := range found {
			if key := l.Code + " " + cmp.Leg.DriveIDs[0]; !said[key] {
				said[key] = true
				lines = append(lines, l)
			}
		}
	}
	out.Insights = append(lines, out.Insights...)
	return nil
}

// mayMatch is the cheap test before the full comparison: is this outing among the plan's candidates.
func (a *wholeTripAPI) mayMatch(st *trips.SavedTrip, sub planSubject, in ledger.Input, tripID string) bool {
	p, err := a.plans.parse(sub.inputs, sub.plan, st.CreatedAt)
	if err != nil {
		return false
	}
	for _, c := range a.plans.match(p, in) {
		if c.TripID == tripID {
			return true
		}
	}
	return false
}

// routeLine compares the leg's stored lines with the plan's road line: the plan as linked, which is what the comparison used.
// A plan or a drive without a line says nothing, and a failed read drops the line, not the page.
func (a *wholeTripAPI) routeLine(ctx context.Context, uid uuid.UUID, st *trips.SavedTrip, sub planSubject, driveIDs []string, date string) (ledger.TripInsight, bool) {
	if a.routes == nil {
		return ledger.TripInsight{}, false
	}
	rows, err := a.plans.links.List(ctx, uid, st.ID, sub.day)
	if err != nil {
		slog.WarnContext(ctx, "whole trip: links", "err", err.Error())
		return ledger.TripInsight{}, false
	}
	var plan json.RawMessage
	for _, l := range rows {
		if l.Status == "linked" {
			plan = l.Snapshot.Plan
		}
	}
	var pj struct {
		Routes []struct {
			Geometry          string
			GeometryPrecision int
		}
	}
	if json.Unmarshal(plan, &pj) != nil || len(pj.Routes) == 0 {
		return ledger.TripInsight{}, false
	}
	rt := pj.Routes[0]
	if rt.Geometry == "" || (rt.GeometryPrecision != 0 && rt.GeometryPrecision != 6) {
		return ledger.TripInsight{}, false
	}
	stored, err := a.routes(ctx, uid, driveIDs)
	if err != nil {
		slog.WarnContext(ctx, "whole trip: routes", "err", err.Error())
		return ledger.TripInsight{}, false
	}
	var driven [][][2]float64
	for _, id := range driveIDs {
		if line := drives.DecodeRoute(stored[id]); len(line) >= 2 {
			driven = append(driven, line)
		}
	}
	return ledger.RouteInsight(maps.DecodePolyline6(rt.Geometry), driven, date)
}

// planSubjects are what a saved trip can be compared as: its days when it is multi-day, else the whole of it.
func planSubjects(st *trips.SavedTrip) []planSubject {
	days, multi := savedMultiday(st.Plan)
	if !multi {
		return []planSubject{{inputs: st.Inputs, plan: st.Plan}}
	}
	var out []planSubject
	for n := 1; n <= len(days); n++ {
		if sub, ok := subjectForDay(days, n); ok {
			out = append(out, sub)
		}
	}
	return out
}

func (a *wholeTripAPI) fail(w http.ResponseWriter, r *http.Request, what string, err error) {
	slog.ErrorContext(r.Context(), "whole trip", "op", what, "err", err.Error())
	http.Error(w, "whole trip unavailable", http.StatusInternalServerError)
}
