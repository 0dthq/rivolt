package api

import (
	"context"
	"net/http"
	"strings"
	"time"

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
	// chargerStopMax is the longest stop that still counts as one for the charge: a night beside a fast charger is a place to stay.
	chargerStopMax = 3 * time.Hour
	// tripCardLookups bounds the place names' lookups together: a slow geocoder costs names, not the card.
	tripCardLookups = 8 * time.Second
)

// tripCard is GET /api/ledger/trips/{id}/card: what the share card adds when the user turns on places or the map. Places are areas (a town or a
// county) and public fast chargers' listed names, never a street address or a coordinate. The route is cut on the server, so the browser draws
// only what may be shared: see tripshare.TrimTrip.
type tripCard struct {
	Version  int            `json:"version"`
	Start    string         `json:"start"`
	End      string         `json:"end"`  // the furthest stop; where the trip ended when it never turned back
	Back     bool           `json:"back"` // it ended in the area it began in, having been elsewhere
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
	var lines [][][2]float64
	var ends [][][2]float64 // where each drive began and where it ended: two entries a drive, by its record and by its line
	for _, id := range t.Trip.DriveIDs {
		d := byID[id]
		var from, to [][2]float64
		if line := drives.DecodeRoute(routes[id]); len(line) >= 2 {
			lines = append(lines, line)
			from, to = append(from, line[0]), append(to, line[len(line)-1])
		}
		if d.StartLat != nil && d.StartLon != nil {
			from = append(from, [2]float64{*d.StartLat, *d.StartLon})
		}
		if d.EndLat != nil && d.EndLon != nil {
			to = append(to, [2]float64{*d.EndLat, *d.EndLon})
		}
		ends = append(ends, from, to)
	}
	// Every place the truck stood is private, except a stop between two drives that was for a fast charge. A house across the road from a
	// charger is its own stop, with no charge in it. In an own trip with something left out in between, the two drives don't share a stop.
	var private [][2]float64
	for i, at := range ends {
		var fast [][2]float64
		if k := (i + 1) / 2; k > 0 && k < len(t.Trip.DriveIDs) && (t.Own == nil || !t.Own.GapBefore[t.Trip.DriveIDs[k]]) {
			fast = fastStop(t.Trip.ChargeIDs, charge, byID[t.Trip.DriveIDs[k-1]].EndedAt, byID[t.Trip.DriveIDs[k]].StartedAt)
		}
		for _, p := range at {
			if !nearAny(p, fast, chargerStopM) {
				private = append(private, p)
			}
		}
	}
	var home *tripshare.Circle
	if h := in.Config.Home; h != nil {
		home = &tripshare.Circle{Lat: h.Lat, Lon: h.Lon, RadiusM: rivian.HomeRadiusM}
	}
	// One radius for the trip, so asking again never gives a shorter cut.
	cutKey := t.Trip.TripID
	if t.Trip.Own && len(t.Trip.DriveIDs) > 0 {
		// The radius of the automatic trip that begins with the same drive: grouping the same drives again gives the same cut. A set that
		// begins with another drive has its own radius, like any other trip that ends there.
		cutKey = "trip_" + t.Trip.DriveIDs[0]
	}
	cut := postcardCut(uid.String(), cutKey)
	out := tripCard{Version: 1, Stops: []tripCardStop{}, Segments: tripshare.TrimTrip(lines, private, home, cut)}
	if out.Segments == nil {
		out.Segments = []string{}
	}

	ctx, cancel := context.WithTimeout(r.Context(), tripCardLookups)
	defer cancel()
	named := map[[2]float64]string{} // by the rounded point
	area := func(lat, lon float64) string {
		return tripshare.AreaName(ctx, func(ctx context.Context, lat, lon float64) string {
			k := [2]float64{lat, lon}
			if _, ok := named[k]; !ok && a.area != nil {
				named[k] = a.area(ctx, lat, lon)
			}
			return named[k]
		}, lat, lon)
	}
	if len(ends) > 0 && len(ends[0]) > 0 && len(ends[len(ends)-1]) > 0 {
		out.Start = area(ends[0][0][0], ends[0][0][1])
		far := ends[len(ends)-1][0]
		for _, id := range t.Trip.DriveIDs {
			if d := byID[id]; t.Directions[id] == ledger.DirectionOut && d.EndLat != nil && d.EndLon != nil {
				far = [2]float64{*d.EndLat, *d.EndLon}
			}
		}
		last := ends[len(ends)-1][0]
		out.End = area(far[0], far[1])
		if out.End == out.Start && area(last[0], last[1]) == out.Start {
			// A round trip whose way there and back isn't known, such as an own trip with drives left out: the furthest place the truck stayed.
			best := 0.0
			for i, id := range t.Trip.DriveIDs[:len(t.Trip.DriveIDs)-1] {
				at := ends[2*i+1]
				if len(at) == 0 || byID[t.Trip.DriveIDs[i+1]].StartedAt.Sub(byID[id].EndedAt) <= chargerStopMax {
					continue
				}
				if m := tripshare.DistM(at[0][0], at[0][1], ends[0][0][0], ends[0][0][1]); m > best {
					best, far = m, at[0]
				}
			}
			out.End = area(far[0], far[1])
		}
		out.Back = out.Start != "" && out.End != "" && out.End != out.Start && area(last[0], last[1]) == out.Start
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
			town := ""
			if a.town != nil && (name != "" || c.Network != "") {
				town = a.town(ctx, *c.Lat, *c.Lon)
			}
			name = chargerStopName(name, c.Network, town)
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

// fastStop is where the truck fast charged between two drives; none when it stood there longer than a charge takes.
func fastStop(ids []string, charge map[string]ledger.Charge, from, to time.Time) [][2]float64 {
	if to.Sub(from) > chargerStopMax {
		return nil
	}
	var out [][2]float64
	for _, id := range ids {
		c := charge[id]
		// The charge and the drives are recorded apart: a few minutes' overlap is the same stop.
		if c.Lat != nil && c.Lon != nil && ledger.IsFast(c) && c.StartedAt.After(from.Add(-5*time.Minute)) && c.StartedAt.Before(to) {
			out = append(out, [2]float64{*c.Lat, *c.Lon})
		}
	}
	return out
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
	// The archive writes some networks as codes: RIVIAN_ADVENTURE for Rivian Adventure Network.
	plain := func(s string) string {
		return strings.ToLower(strings.TrimSpace(strings.ReplaceAll(s, "_", " ")))
	}
	n := plain(network)
	for _, p := range near {
		ev := plain(p.EVNetwork)
		if n == "" || (ev != "" && (strings.Contains(n, ev) || strings.Contains(ev, n))) || strings.Contains(strings.ToLower(p.Name), n) {
			return strings.TrimSpace(p.Name)
		}
	}
	return ""
}
