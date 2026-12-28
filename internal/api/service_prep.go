package api

import (
	"context"
	"database/sql"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/histwin"
	"github.com/apohor/rivolt/internal/ledger"
	"github.com/apohor/rivolt/internal/zonelookup"
)

// The service report (flag service_prep): the charging problems of the last servicePrepMonths, from stored rows only (never Rivian), for the
// page that turns the ones its owner picks into a report for a service visit. Nothing is stored, and no coordinate leaves the server: a stop
// is named by its network and town.
const (
	servicePrepMonths = 12
	// maxPowerSessions bounds the fast sessions whose power readings one request reads (newest first); the response says how many it was.
	maxPowerSessions = 80
	// maxPowerRows bounds one session's readings: hours at the fastest rate the truck reports.
	maxPowerRows = 10000
	// servicePrepNaming bounds the time spent naming towns; a stop without a name is shown by its network alone.
	servicePrepNaming = 3 * time.Second
)

type serviceEnabled struct {
	Prep    bool `json:"prep"`
	Tracker bool `json:"tracker"`
	// SendToTruck is the planner's button (send_trip.go), asked here so the web reads its per-user switches in one call.
	SendToTruck bool `json:"send_to_truck"`
}

type servicePrepAPI struct {
	ledger ledgerAPI
	// power reads the stored readings of the vehicle's sessions, by charge id.
	power func(ctx context.Context, uid uuid.UUID, vehicleID string, cs []ledger.Charge) (map[string][]ledger.PowerFrame, error)
	// area names the town around a point ("" when unknown).
	area func(ctx context.Context, lat, lon float64) string
}

func newServicePrepAPI(d Deps) *servicePrepAPI {
	return &servicePrepAPI{
		ledger: newLedgerAPI(d.DB, d.Settings),
		power: func(ctx context.Context, uid uuid.UUID, vehicleID string, cs []ledger.Charge) (map[string][]ledger.PowerFrame, error) {
			return loadPowerFrames(ctx, d.DB, uid, vehicleID, cs)
		},
		area: func(ctx context.Context, lat, lon float64) string {
			if d.Photon == nil {
				return ""
			}
			n, _ := d.Photon.ReverseArea(ctx, lat, lon) // no name: the network alone
			return n
		},
	}
}

func (a *servicePrepAPI) get(uid uuid.UUID, w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	p, ok := a.ledger.params(w, r, uid)
	if !ok {
		return
	}
	ctx := r.Context()
	_, out, err := a.problems(ctx, uid, chi.URLParam(r, "vehicleID"))
	if err != nil {
		http.Error(w, "could not read charging history", http.StatusInternalServerError)
		return
	}
	a.name(ctx, out.Stops, p.loc)
	writeJSON(w, http.StatusOK, out)
}

// problems lists the vehicle's charging problems from stored rows, with what they were worked out from.
func (a *servicePrepAPI) problems(ctx context.Context, uid uuid.UUID, id string) (ledger.Input, ledger.ChargeProblems, error) {
	cfg, err := a.ledger.config(ctx, uid)
	if err != nil {
		return ledger.Input{}, ledger.ChargeProblems{}, err
	}
	to := a.ledger.now().UTC()
	from := to.AddDate(0, -servicePrepMonths, 0)
	if since, on := histwin.Since(ctx); on && since.After(from) {
		from = since
	}
	in := ledger.Input{Config: cfg, Now: to}
	if in.Charges, in.Drives, err = a.ledger.load(ctx, uid, id, from, to); err != nil {
		return ledger.Input{}, ledger.ChargeProblems{}, err
	}
	fast := ledger.PowerSessions(in)
	if len(fast) > maxPowerSessions {
		fast = fast[:maxPowerSessions]
	}
	frames, err := a.power(ctx, uid, id, fast)
	if err != nil {
		return ledger.Input{}, ledger.ChargeProblems{}, err
	}
	out := ledger.BuildChargeProblems(in, frames)
	out.From, out.To = from, to
	return in, out, nil
}

// name fills in each stop's zone and, away from home, its town.
func (a *servicePrepAPI) name(ctx context.Context, stops []ledger.ProblemStop, fallback *time.Location) {
	ctx, cancel := context.WithTimeout(ctx, servicePrepNaming)
	defer cancel()
	areas := map[int]string{}
	for i := range stops {
		s := &stops[i]
		s.TZ = fallback.String()
		if w := s.Worked; w != nil {
			w.TZ = s.TZ
			if lat, lon, ok := w.Position(); ok {
				if z := zonelookup.For(lat, lon); z != "" {
					w.TZ = z
				}
			}
		}
		lat, lon, ok := s.Position()
		if !ok {
			continue
		}
		if z := zonelookup.For(lat, lon); z != "" {
			s.TZ = z
		}
		if s.Place == "home" {
			continue
		}
		if _, seen := areas[s.Site]; !seen {
			areas[s.Site] = a.area(ctx, lat, lon)
		}
		s.Area = areas[s.Site]
	}
}

// loadPowerFrames reads each session's stored readings on its own: a short range of one vehicle's (vehicle_id, at) key, where a join over all
// of them would not stay on it.
func loadPowerFrames(ctx context.Context, pool *sql.DB, uid uuid.UUID, vehicleID string, cs []ledger.Charge) (map[string][]ledger.PowerFrame, error) {
	out := make(map[string][]ledger.PowerFrame, len(cs))
	if len(cs) == 0 {
		return out, nil
	}
	var vid uuid.UUID
	if err := pool.QueryRowContext(ctx, `SELECT id FROM vehicles WHERE user_id = $1 AND rivian_vehicle_id = $2`, uid, vehicleID).Scan(&vid); err != nil {
		return nil, err
	}
	for _, c := range cs {
		fs, err := sessionFrames(ctx, pool, uid, vid, c)
		if err != nil {
			return nil, err
		}
		out[c.ID] = fs
	}
	return out, nil
}

func sessionFrames(ctx context.Context, pool *sql.DB, uid, vid uuid.UUID, c ledger.Charge) ([]ledger.PowerFrame, error) {
	rows, err := pool.QueryContext(ctx, `
		SELECT at, charger_power_kw, battery_level_pct, COALESCE(charging_state, '')
		  FROM vehicle_state
		 WHERE user_id = $1 AND vehicle_id = $2 AND at >= $3::timestamptz AND at <= $4::timestamptz
		 ORDER BY at LIMIT $5`, uid, vid, c.StartedAt, c.EndedAt, maxPowerRows)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ledger.PowerFrame
	for rows.Next() {
		var f ledger.PowerFrame
		var kw, soc sql.NullFloat64
		if err := rows.Scan(&f.At, &kw, &soc, &f.State); err != nil {
			return nil, err
		}
		if kw.Valid {
			f.KW = &kw.Float64
		}
		if soc.Valid {
			f.SoC = &soc.Float64
		}
		out = append(out, f)
	}
	return out, rows.Err()
}
