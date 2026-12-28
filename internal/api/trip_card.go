package api

import (
	"net/http"
	"strings"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/chargers"
	"github.com/apohor/rivolt/internal/drives"
	"github.com/apohor/rivolt/internal/ledger"
	"github.com/apohor/rivolt/internal/rivian"
	"github.com/apohor/rivolt/internal/tripshare"
)

const (
	// chargerNameM is how far a listed charger may be from a fast charge and still give it its name.
	chargerNameM = 300.0
	// chargerStopM is how far from a drive's end a fast charge still makes that end a public charger stop.
	chargerStopM = 600.0
)

// tripCard is GET /api/ledger/trips/{id}/card: what the share card adds when the user turns on places or the map. Places are areas (a town or a
// county) and public fast chargers' listed names, never a street address or a coordinate. The route is cut on the server, so the browser draws
// only what may be shared: see tripshare.TrimTrip.
type tripCard struct {
	Version  int            `json:"version"`
	Start    string         `json:"start"`
	End      string         `json:"end"` // the furthest stop; where the trip ended when it never turned back
	Stops    []tripCardStop `json:"stops"`
	Segments []string       `json:"segments"` // polyline6
}

type tripCardStop struct {
	ChargeID string `json:"charge_id"`
	Name     string `json:"name"`
}

func (a *wholeTripAPI) card(uid uuid.UUID, w http.ResponseWriter, r *http.Request) {
	t, in, _, ok := a.find(uid, w, r)
	if !ok {
		return
	}
	var routes map[string]string
	if a.routes != nil {
		var err error
		if routes, err = a.routes(r.Context(), uid, t.Trip.DriveIDs); err != nil {
			a.fail(w, r, "routes", err)
			return
		}
	}
	byID := map[string]ledger.Drive{}
	for _, d := range in.Drives {
		byID[d.ID] = d
	}
	charge := map[string]ledger.Charge{}
	for _, c := range in.Charges {
		charge[c.ID] = c
	}
	var fast [][2]float64
	for _, id := range t.Trip.ChargeIDs {
		if c := charge[id]; c.Lat != nil && c.Lon != nil && ledger.IsFast(c) {
			fast = append(fast, [2]float64{*c.Lat, *c.Lon})
		}
	}
	var lines [][][2]float64
	var ends [][2]float64 // where the drives began and ended, in order
	for _, id := range t.Trip.DriveIDs {
		d := byID[id]
		line := drives.DecodeRoute(routes[id])
		if len(line) >= 2 {
			lines = append(lines, line)
		}
		if d.StartLat != nil && d.StartLon != nil {
			ends = append(ends, [2]float64{*d.StartLat, *d.StartLon})
		}
		if len(line) >= 2 {
			ends = append(ends, line[0], line[len(line)-1])
		}
		if d.EndLat != nil && d.EndLon != nil {
			ends = append(ends, [2]float64{*d.EndLat, *d.EndLon})
		}
	}
	var private [][2]float64
	for i, p := range ends {
		if i == 0 || i == len(ends)-1 || !nearAny(p, fast, chargerStopM) {
			private = append(private, p)
		}
	}
	var home *tripshare.Circle
	if h := in.Config.Home; h != nil {
		home = &tripshare.Circle{Lat: h.Lat, Lon: h.Lon, RadiusM: rivian.HomeRadiusM}
	}
	// One radius for the trip, so asking again never gives a shorter cut.
	cut := postcardCut(uid.String(), t.Trip.TripID)
	out := tripCard{Version: 1, Stops: []tripCardStop{}, Segments: tripshare.TrimTrip(lines, private, home, cut)}
	if out.Segments == nil {
		out.Segments = []string{}
	}

	named := map[[2]float64]string{}
	area := func(lat, lon float64) string {
		k := [2]float64{lat, lon}
		if n, ok := named[k]; ok {
			return n
		}
		named[k] = tripshare.AreaName(r.Context(), a.area, lat, lon)
		return named[k]
	}
	if len(ends) > 0 {
		out.Start = area(ends[0][0], ends[0][1])
		far := ends[len(ends)-1]
		for _, id := range t.Trip.DriveIDs {
			if d := byID[id]; t.Directions[id] == ledger.DirectionOut && d.EndLat != nil && d.EndLon != nil {
				far = [2]float64{*d.EndLat, *d.EndLon}
			}
		}
		out.End = area(far[0], far[1])
	}
	radius := tripshare.EffectiveCut(cut, home)
	hidden := private
	if home != nil {
		hidden = append(hidden, [2]float64{home.Lat, home.Lon})
	}
	for _, id := range t.Trip.ChargeIDs {
		c := charge[id]
		if c.Lat == nil || c.Lon == nil || !ledger.Added(c) || (home != nil && tripshare.DistM(*c.Lat, *c.Lon, home.Lat, home.Lon) <= radius) {
			continue // a charge at home isn't a stop of the trip
		}
		name := ""
		// A charger beside a private place would say where that place is: only its area is named.
		if ledger.IsFast(c) && !nearAny([2]float64{*c.Lat, *c.Lon}, hidden, radius) {
			if a.charger != nil {
				name = a.charger(*c.Lat, *c.Lon, c.Network)
			}
			if name == "" {
				name = strings.TrimSpace(c.Network)
			}
		}
		if name == "" {
			name = area(*c.Lat, *c.Lon)
		}
		if name != "" {
			out.Stops = append(out.Stops, tripCardStop{ChargeID: id, Name: name})
		}
	}
	w.Header().Set("Cache-Control", "private, no-store")
	writeJSON(w, http.StatusOK, out)
}

func nearAny(p [2]float64, of [][2]float64, m float64) bool {
	for _, q := range of {
		if tripshare.DistM(p[0], p[1], q[0], q[1]) <= m {
			return true
		}
	}
	return false
}

// stationName is the nearest listed charger's name; of the charge's own network when that is known, because two networks can share a car park.
func stationName(near []chargers.NearPOI, network string) string {
	n := strings.ToLower(strings.TrimSpace(network))
	for _, p := range near {
		ev := strings.ToLower(strings.TrimSpace(p.EVNetwork))
		if n == "" || (ev != "" && (strings.Contains(n, ev) || strings.Contains(ev, n))) || strings.Contains(strings.ToLower(p.Name), n) {
			return strings.TrimSpace(p.Name)
		}
	}
	return ""
}
