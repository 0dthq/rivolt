package api

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/dcfcrates"
	"github.com/apohor/rivolt/internal/histwin"
	"github.com/apohor/rivolt/internal/ledger"
	"github.com/apohor/rivolt/internal/tripshare"
)

// ownTripsKey is the design key for road trips a person puts together (preview first). It needs wholeTripKey too: their page is that one.
const ownTripsKey = "own_trips"

const (
	// maxOwnTripItems and maxOwnTripDays bound one trip: opening it loads all of that.
	maxOwnTripItems = 500
	maxOwnTripDays  = 366
	// maxOwnTripSpan is what those days can come to: with a clock change, and the last drive going on into the next day.
	maxOwnTripSpan = (maxOwnTripDays + 2) * 24 * time.Hour
	maxOwnTripBody = 128 << 10
)

func ownTripsOn(d Deps) bool {
	return d.DB != nil && designPreviewOn(d, wholeTripKey) && designPreviewOn(d, ownTripsKey)
}

// ownTripsIn lists the user's own trips with an activity in [from, to], each whole, oldest first. vehicleID "" is every truck.
func ownTripsIn(ctx context.Context, d rowQuerier, uid uuid.UUID, vehicleID string, from, to time.Time) (out []ledger.OwnTrip, err error) {
	err = queryOwnTrips(ctx, d, func(t ledger.OwnTrip) error { out = append(out, t); return nil }, `
		AND ($2 = '' OR t.vehicle_id = $2)
		AND EXISTS (SELECT 1 FROM own_trip_items x WHERE x.user_id = t.user_id AND x.trip_id = t.id AND x.started_at <= $4 AND x.ended_at >= $3)`,
		uid, vehicleID, from, to)
	return out, err
}

// ownTripByID is one own trip; sql.ErrNoRows when the user has none with this id.
func ownTripByID(ctx context.Context, d rowQuerier, uid, id uuid.UUID) (t ledger.OwnTrip, err error) {
	err = queryOwnTrips(ctx, d, func(v ledger.OwnTrip) error { t = v; return nil }, `AND t.id = $2`, uid, id)
	if err == nil && t.ID == "" {
		err = sql.ErrNoRows
	}
	return t, err
}

func eachOwnTrip(ctx context.Context, d *sql.DB, uid uuid.UUID, fn func(ledger.OwnTrip) error) error {
	return queryOwnTrips(ctx, d, fn, ``, uid)
}

// queryOwnTrips reads the trips `where` picks (args[0] is the user). A trip without a single activity isn't one and isn't returned.
func queryOwnTrips(ctx context.Context, d rowQuerier, fn func(ledger.OwnTrip) error, where string, args ...any) error {
	rows, err := d.QueryContext(ctx, `
		SELECT t.id, t.vehicle_id, t.title, t.created_at, t.updated_at, i.kind, i.activity_id, i.started_at, i.ended_at
		  FROM own_trips t JOIN own_trip_items i ON i.user_id = t.user_id AND i.trip_id = t.id
		 WHERE t.user_id = $1 `+where+`
		 ORDER BY t.created_at, t.id, i.started_at, i.kind, i.activity_id`, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	var cur ledger.OwnTrip
	for rows.Next() {
		var t ledger.OwnTrip
		var it ledger.OwnItem
		if err := rows.Scan(&t.ID, &t.VehicleID, &t.Title, &t.CreatedAt, &t.UpdatedAt, &it.Kind, &it.ID, &it.StartedAt, &it.EndedAt); err != nil {
			return err
		}
		if t.ID != cur.ID {
			if cur.ID != "" {
				if err := fn(cur); err != nil {
					return err
				}
			}
			t.CreatedAt, t.UpdatedAt = t.CreatedAt.UTC(), t.UpdatedAt.UTC()
			cur = t
		}
		it.StartedAt, it.EndedAt = it.StartedAt.UTC(), it.EndedAt.UTC()
		cur.Items = append(cur.Items, it)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if cur.ID != "" {
		return fn(cur)
	}
	return nil
}

// ownInWindow leaves out the trips that began before the history the plan shows: they can't be opened, so they don't stand in for anything either.
func ownInWindow(ctx context.Context, own []ledger.OwnTrip) []ledger.OwnTrip {
	return slices.DeleteFunc(own, func(t ledger.OwnTrip) bool { from, _ := t.Span(); return !histwin.Allows(ctx, from) })
}

// refInWindow is a trip named to someone who picks one of its activities: only by its id when it began before the history the plan shows.
func refInWindow(ctx context.Context, r *ledger.OwnTripRef) *ledger.OwnTripRef {
	if r == nil || histwin.Allows(ctx, r.StartedAt) {
		return r
	}
	return &ledger.OwnTripRef{TripID: r.TripID}
}

// putOwnTrip stores the trip as it is given: its title, its truck and these activities, except those another own trip has. stored is how many.
func putOwnTrip(ctx context.Context, tx *sql.Tx, uid uuid.UUID, t ledger.OwnTrip) (stored int, err error) {
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO own_trips (user_id, id, vehicle_id, title, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6)
		ON CONFLICT (user_id, id) DO UPDATE SET vehicle_id = EXCLUDED.vehicle_id, title = EXCLUDED.title, updated_at = EXCLUDED.updated_at`,
		uid, t.ID, t.VehicleID, t.Title, t.CreatedAt, t.UpdatedAt); err != nil {
		return 0, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM own_trip_items WHERE user_id = $1 AND trip_id = $2`, uid, t.ID); err != nil {
		return 0, err
	}
	items, err := json.Marshal(t.Items)
	if err != nil {
		return 0, err
	}
	res, err := tx.ExecContext(ctx, `
		INSERT INTO own_trip_items (user_id, vehicle_id, kind, activity_id, trip_id, started_at, ended_at)
		SELECT $1, $2, x.kind, x.id, $3, x.started_at, x.ended_at
		  FROM jsonb_to_recordset($4::jsonb) AS x(kind text, id text, started_at timestamptz, ended_at timestamptz)
		ON CONFLICT DO NOTHING`, uid, t.VehicleID, t.ID, string(items))
	if err != nil {
		return 0, err
	}
	n, err := res.RowsAffected()
	return int(n), err
}

// inOwnTripTx runs fn with the account's own trips to itself, whichever pod another request is on: two saves at once must not both take an activity.
func inOwnTripTx(ctx context.Context, d *sql.DB, uid uuid.UUID, fn func(*sql.Tx) error) error {
	tx, err := d.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck // no-op after Commit
	if _, err := tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('own_trips:' || $1::text, 0))`, uid); err != nil {
		return err
	}
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}

// restoreOwnTrip is the restore side: the backup's version of a trip replaces the one in the account, as a restored name does. When all of the backup's
// activities belong to another trip by now nothing is written, so a trip that is still there keeps what it has.
func restoreOwnTrip(ctx context.Context, d *sql.DB, uid uuid.UUID, t ledger.OwnTrip) error {
	return inOwnTripTx(ctx, d, uid, func(tx *sql.Tx) error {
		items, err := json.Marshal(t.Items)
		if err != nil {
			return err
		}
		var free bool
		if err := tx.QueryRowContext(ctx, `
			SELECT EXISTS (SELECT 1 FROM jsonb_to_recordset($4::jsonb) AS x(kind text, id text)
			                WHERE NOT EXISTS (SELECT 1 FROM own_trip_items i WHERE i.user_id = $1 AND i.vehicle_id = $3 AND i.kind = x.kind
			                                     AND i.activity_id = x.id AND i.trip_id <> $2))`,
			uid, t.ID, t.VehicleID, string(items)).Scan(&free); err != nil || !free {
			return err
		}
		_, err = putOwnTrip(ctx, tx, uid, t)
		return err
	})
}

// validOwnTrip reports whether a backup's own trip is one this app could have stored, and cleans its title.
func validOwnTrip(t *ledger.OwnTrip) bool {
	title, ok := cleanTripName(t.Title)
	id, err := uuid.Parse(t.ID)
	if err != nil || !ok || t.VehicleID == "" || len(t.Items) == 0 || len(t.Items) > maxOwnTripItems {
		return false
	}
	t.Title, t.ID = title, id.String() // one spelling: Postgres doesn't take every form uuid.Parse does
	for _, it := range t.Items {
		if it.Kind != ledger.KindDrive && it.Kind != ledger.KindCharge || !validDriveID(it.ID) || it.EndedAt.Before(it.StartedAt) {
			return false
		}
	}
	from, to := t.Span()
	return to.Sub(from) <= maxOwnTripSpan
}

func renameOwnTrip(ctx context.Context, d *sql.DB, uid, id uuid.UUID, title string, now time.Time) error {
	_, err := d.ExecContext(ctx, `UPDATE own_trips SET title = $3, updated_at = $4 WHERE user_id = $1 AND id = $2`, uid, id, title, now)
	return err
}

func deleteOwnTrip(ctx context.Context, d *sql.DB, uid, id uuid.UUID) (bool, error) {
	var n int64
	err := inOwnTripTx(ctx, d, uid, func(tx *sql.Tx) error { // not in the middle of a save, which would bring it back
		res, err := tx.ExecContext(ctx, `DELETE FROM own_trips WHERE user_id = $1 AND id = $2`, uid, id)
		if err != nil {
			return err
		}
		n, err = res.RowsAffected()
		return err
	})
	return n > 0, err
}

// ownTripID reads "own_<uuid>".
func ownTripID(s string) (uuid.UUID, bool) {
	v, ok := strings.CutPrefix(s, ledger.OwnTripPrefix)
	if !ok {
		return uuid.Nil, false
	}
	id, err := uuid.Parse(v)
	return id, err == nil
}

// ownTripsAPI lists what can be picked (GET /api/ledger/activities) and writes own trips: POST /api/ledger/trips, PUT and DELETE /api/ledger/trips/{id}. Reading one is the whole-trip page's own route.
// Only the grouping is ever written or removed: no drive or charge changes.
type ownTripsAPI struct {
	db     *sql.DB
	ledger ledgerAPI
	// area and charger name places as on the share card (wholeTripAPI); nil leaves the names out.
	area    func(ctx context.Context, lat, lon float64) string
	charger func(lat, lon float64, network string) string
}

const (
	// pickNamesWait bounds all area lookups of one list together: a slow geocoder costs names, not the list.
	pickNamesWait = 3 * time.Second
	// maxPickAreas is how many different areas one list asks for. A list with more (months of driving) leaves the rest unnamed.
	maxPickAreas = 150
)

// pickable is an activity in the list with the place it was at: a charger's name, its network or an area.
type pickable struct {
	ledger.OwnActivity
	Name string `json:"name,omitempty"`
}

// maxAreaNames bounds what areaNames keeps; when it is full it starts over.
const maxAreaNames = 20_000

// areaNames keeps the names of areas already looked up, for every account: a rounded point and a town, nothing about who asked. A point without
// a name is asked again, since a failed lookup looks the same.
func areaNames(look func(ctx context.Context, lat, lon float64) string) func(ctx context.Context, lat, lon float64) string {
	if look == nil {
		return nil
	}
	var mu sync.Mutex
	kept := map[[2]float64]string{}
	return func(ctx context.Context, lat, lon float64) string {
		k := [2]float64{lat, lon}
		mu.Lock()
		name := kept[k]
		mu.Unlock()
		if name != "" {
			return name
		}
		if name = look(ctx, lat, lon); name != "" {
			mu.Lock()
			if len(kept) >= maxAreaNames {
				clear(kept)
			}
			kept[k] = name
			mu.Unlock()
		}
		return name
	}
}

// names says where each activity was, so that drives of the same length can be told apart: where a drive ended, and which charger it was.
// Home needs no name.
func (a ownTripsAPI) names(ctx context.Context, list []pickable) {
	type point = [2]float64
	var points []point
	found := map[point]string{}
	ask := func(x *pickable, n tripshare.AreaNamer) string { return tripshare.AreaName(ctx, n, x.At.Lat, x.At.Lon) }
	var unnamed []*pickable
	for i := range list {
		x := &list[i]
		network := x.Network
		x.Network = dcfcrates.StationQuery(network, "") // some are stored as codes
		if x.Place == "home" {
			continue
		}
		if x.Place == "fast" && x.At != nil && a.charger != nil {
			x.Name = a.charger(x.At.Lat, x.At.Lon, network)
		}
		if x.Name != "" {
			continue
		}
		if x.At == nil || a.area == nil {
			x.Name = x.Network
			continue
		}
		unnamed = append(unnamed, x)
		ask(x, func(_ context.Context, lat, lon float64) string { // only collects the rounded points
			p := point{lat, lon}
			if _, ok := found[p]; !ok && len(points) < maxPickAreas {
				found[p], points = "", append(points, p)
			}
			return ""
		})
	}
	ctx, cancel := context.WithTimeout(ctx, pickNamesWait)
	defer cancel()
	names := make([]string, len(points))
	next := make(chan int)
	var wg sync.WaitGroup
	for range min(8, len(points)) {
		wg.Go(func() {
			for i := range next {
				if ctx.Err() == nil {
					names[i] = a.area(ctx, points[i][0], points[i][1])
				}
			}
		})
	}
	for i := range points {
		next <- i
	}
	close(next)
	wg.Wait()
	for i, p := range points {
		found[p] = names[i]
	}
	for _, x := range unnamed {
		x.Name = cmp.Or(ask(x, func(_ context.Context, lat, lon float64) string { return found[point{lat, lon}] }), x.Network)
	}
}

// activities serves GET /api/ledger/activities?from=&to=[&tz][&vehicle_id]: what can be picked for an own trip, by the day it began. from and to are
// the first and last day (YYYY-MM-DD, both included).
func (a ownTripsAPI) activities(uid uuid.UUID, w http.ResponseWriter, r *http.Request) {
	p, ok := a.ledger.params(w, r, uid)
	if !ok {
		return
	}
	from, err := time.ParseInLocation(time.DateOnly, r.URL.Query().Get("from"), p.loc)
	last, err2 := time.ParseInLocation(time.DateOnly, r.URL.Query().Get("to"), p.loc)
	if err != nil || err2 != nil || last.Before(from) {
		http.Error(w, "from and to must be YYYY-MM-DD, from the first day to the last", http.StatusBadRequest)
		return
	}
	to := last.AddDate(0, 0, 1)
	if to.After(from.AddDate(0, 0, maxOwnTripDays)) {
		http.Error(w, "a road trip covers at most 366 days", http.StatusBadRequest)
		return
	}
	ctx := r.Context()
	if !histwin.Allows(ctx, from.AddDate(0, 0, 1).Add(-time.Nanosecond)) {
		writeOutsideFreeWindow(w, r)
		return
	}
	from = histwin.Clamp(ctx, from) // the day the window begins in: a trip that began later that day opens, so its activities are listed
	cfg, err := a.ledger.config(ctx, uid)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	cs, ds, err := a.ledger.load(ctx, uid, p.vehicleID, from.Add(-ledger.OwnTripPad), to.Add(ledger.OwnTripPad))
	if err != nil {
		a.fail(w, r, err)
		return
	}
	own, err := ownTripsIn(ctx, a.db, uid, p.vehicleID, from.Add(-ledger.OwnTripPad), to.Add(ledger.OwnTripPad))
	if err != nil {
		a.fail(w, r, err)
		return
	}
	list := []pickable{}
	for _, x := range ledger.OwnActivities(ledger.Input{Charges: cs, Drives: ds, Config: cfg, Now: a.ledger.now(), Own: own}, from, to, p.loc) {
		x.Trip = refInWindow(ctx, x.Trip)
		list = append(list, pickable{OwnActivity: x})
	}
	a.names(ctx, list)
	writeJSON(w, http.StatusOK, map[string]any{"activities": list})
}

type ownTripTaken struct {
	Error string `json:"error"`
	// Trip is the first own trip that has some of the activities; DriveIDs and ChargeIDs are all that are taken.
	Trip      *ledger.OwnTripRef `json:"trip"`
	DriveIDs  []string           `json:"drive_ids"`
	ChargeIDs []string           `json:"charge_ids"`
}

func (a ownTripsAPI) create(uid uuid.UUID, w http.ResponseWriter, r *http.Request) {
	a.save(uid, uuid.New(), true, w, r)
}

func (a ownTripsAPI) update(uid uuid.UUID, w http.ResponseWriter, r *http.Request) {
	id, ok := ownTripID(chi.URLParam(r, "id"))
	if !ok {
		http.NotFound(w, r)
		return
	}
	a.save(uid, id, false, w, r)
}

// save stores {"title", "drive_ids", "charge_ids"} as the trip: exactly the activities given, one truck's, at least one drive among them.
func (a ownTripsAPI) save(uid, id uuid.UUID, create bool, w http.ResponseWriter, r *http.Request) {
	if auth.IsImpersonating(r.Context()) {
		http.Error(w, "not available while viewing as another user", http.StatusForbidden)
		return
	}
	var body struct {
		Title     string   `json:"title"`
		DriveIDs  []string `json:"drive_ids"`
		ChargeIDs []string `json:"charge_ids"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxOwnTripBody)).Decode(&body); err != nil {
		http.Error(w, "invalid json", http.StatusBadRequest)
		return
	}
	title, ok := cleanTripName(body.Title)
	if !ok {
		http.Error(w, "a trip name is at most 80 characters of plain text", http.StatusBadRequest)
		return
	}
	ids := slices.Concat(body.DriveIDs, body.ChargeIDs)
	switch {
	case len(body.DriveIDs) == 0:
		http.Error(w, "pick at least one drive", http.StatusBadRequest)
		return
	case len(ids) > maxOwnTripItems:
		http.Error(w, fmt.Sprintf("a road trip holds at most %d drives and charges", maxOwnTripItems), http.StatusBadRequest)
		return
	case slices.ContainsFunc(ids, func(s string) bool { return !validDriveID(s) }):
		http.Error(w, "invalid drive or charge", http.StatusBadRequest)
		return
	}
	p, ok := a.ledger.params(w, r, uid)
	if !ok {
		return
	}
	ctx := r.Context()
	if !create {
		// Before anything is said about the activities: an id that isn't the caller's is a 404, whatever came with it.
		had, err := ownTripByID(ctx, a.db, uid, id)
		if errors.Is(err, sql.ErrNoRows) || err == nil && p.vehicleID != "" && had.VehicleID != p.vehicleID {
			http.NotFound(w, r)
			return
		}
		if err != nil {
			a.fail(w, r, err)
			return
		}
		if from, _ := had.Span(); !histwin.Allows(ctx, from) {
			writeOutsideFreeWindow(w, r)
			return
		}
	}
	from, to, err := a.span(ctx, uid, body.DriveIDs, body.ChargeIDs)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		http.Error(w, "some of these drives or charges aren't in your history any more", http.StatusBadRequest)
		return
	case err != nil:
		a.fail(w, r, err)
		return
	case !histwin.Allows(ctx, from):
		writeOutsideFreeWindow(w, r)
		return
	case to.Sub(from) > maxOwnTripSpan:
		http.Error(w, "a road trip covers at most 366 days", http.StatusBadRequest)
		return
	}
	cs, ds, err := a.ledger.load(ctx, uid, p.vehicleID, from.Add(-ledger.OwnTripPad), to.Add(ledger.OwnTripPad))
	if err != nil {
		a.fail(w, r, err)
		return
	}
	var pick ledger.OwnPick
	gone := false
	err = inOwnTripTx(ctx, a.db, uid, func(tx *sql.Tx) error {
		now := a.ledger.now().UTC()
		trip := ledger.OwnTrip{ID: id.String(), Title: title, CreatedAt: now, UpdatedAt: now}
		if !create {
			if _, err := ownTripByID(ctx, tx, uid, id); err != nil { // deleted since
				gone = errors.Is(err, sql.ErrNoRows)
				return err
			}
		}
		own, err := ownTripsIn(ctx, tx, uid, "", from.Add(-ledger.OwnTripPad), to.Add(ledger.OwnTripPad))
		if err != nil {
			return err
		}
		pick = ledger.PickOwn(ledger.Input{Charges: cs, Drives: ds, Own: own}, trip.ID, body.DriveIDs, body.ChargeIDs)
		if len(pick.Unknown) > 0 || pick.Vehicles != 1 || pick.TakenBy != nil {
			return errOwnPick
		}
		trip.VehicleID, trip.Items = pick.VehicleID, pick.Items
		n, err := putOwnTrip(ctx, tx, uid, trip)
		if err == nil && n != len(trip.Items) {
			err = fmt.Errorf("own trip: stored %d of %d activities", n, len(trip.Items)) // never a trip with less than was picked
		}
		return err
	})
	switch {
	case gone:
		http.NotFound(w, r)
	case errors.Is(err, errOwnPick) && len(pick.Unknown) > 0:
		http.Error(w, "some of these drives or charges aren't in your history any more", http.StatusBadRequest)
	case errors.Is(err, errOwnPick) && pick.TakenBy != nil:
		out := ownTripTaken{Error: "in_another_trip", Trip: refInWindow(ctx, pick.TakenBy), DriveIDs: []string{}, ChargeIDs: []string{}}
		for _, it := range pick.Taken {
			if it.Kind == ledger.KindDrive {
				out.DriveIDs = append(out.DriveIDs, it.ID)
			} else {
				out.ChargeIDs = append(out.ChargeIDs, it.ID)
			}
		}
		writeJSON(w, http.StatusConflict, out)
	case errors.Is(err, errOwnPick):
		http.Error(w, "a road trip has the drives and charges of one vehicle", http.StatusBadRequest)
	case err != nil:
		a.fail(w, r, err)
	case create:
		writeJSON(w, http.StatusCreated, map[string]string{"trip_id": ledger.OwnTripPrefix + id.String()})
	default:
		writeJSON(w, http.StatusOK, map[string]string{"trip_id": ledger.OwnTripPrefix + id.String()})
	}
}

var errOwnPick = errors.New("own trip: the choice can't be stored")

// span is the time the picked rows cover; sql.ErrNoRows when none is there.
func (a ownTripsAPI) span(ctx context.Context, uid uuid.UUID, driveIDs, chargeIDs []string) (from, to time.Time, err error) {
	d, err := json.Marshal(driveIDs)
	if err != nil {
		return from, to, err
	}
	c, err := json.Marshal(nonNil(chargeIDs))
	if err != nil {
		return from, to, err
	}
	var f, t sql.NullTime
	err = a.db.QueryRowContext(ctx, `
		SELECT min(started_at), max(ended_at) FROM (
			SELECT started_at, ended_at FROM drives WHERE user_id = $1 AND external_id IN (SELECT jsonb_array_elements_text($2::jsonb))
			UNION ALL
			SELECT started_at, ended_at FROM charges WHERE user_id = $1 AND external_id IN (SELECT jsonb_array_elements_text($3::jsonb))) x`,
		uid, string(d), string(c)).Scan(&f, &t)
	if err == nil && !f.Valid {
		err = sql.ErrNoRows
	}
	return f.Time.UTC(), t.Time.UTC(), err
}

// remove deletes the grouping. Whatever the account's plan: deleting one's own things is always open.
func (a ownTripsAPI) remove(uid uuid.UUID, w http.ResponseWriter, r *http.Request) {
	if auth.IsImpersonating(r.Context()) {
		http.Error(w, "not available while viewing as another user", http.StatusForbidden)
		return
	}
	id, ok := ownTripID(chi.URLParam(r, "id"))
	if !ok {
		http.NotFound(w, r)
		return
	}
	found, err := deleteOwnTrip(r.Context(), a.db, uid, id)
	switch {
	case err != nil:
		a.fail(w, r, err)
	case !found:
		http.NotFound(w, r)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

func (a ownTripsAPI) fail(w http.ResponseWriter, r *http.Request, err error) {
	(&wholeTripAPI{}).fail(w, r, "own trip", err)
}
