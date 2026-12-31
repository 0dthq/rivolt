package api

import (
	"context"
	"errors"
	"hash/fnv"
	"math"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/apohor/rivolt/internal/drives"
	"github.com/apohor/rivolt/internal/histwin"
	"github.com/apohor/rivolt/internal/rivian"
	"github.com/apohor/rivolt/internal/settings"
	"github.com/apohor/rivolt/internal/tripshare"
)

// drivePostcard is GET /api/drives/{id}/postcard: what the Activity "Share trip" card draws a finished drive from. The route is cut on
// the server with the trip-share code (both ends and the saved home), so the client never holds the untrimmed line and trims nothing.
// The two ends are only "Start area"/"Destination area" unless the caller asks with ?places=1; then they are named like the trip receipt's, by
// town or county (tripshare.AreaName), and no lookup is made otherwise.
// It carries no vehicle id, no cost, no energy and no date or time: the client formats the drive's own started_at in the viewer's
// timezone (the server has no account timezone, and a UTC date would mislabel an evening drive), and the distance is whole miles, so
// distance minus the visible length does not give the hidden road at the ends.
type drivePostcard struct {
	Version    int                `json:"version"`
	DistanceMi float64            `json:"distance_mi"` // whole miles
	Start      tripshare.Area     `json:"start"`
	End        tripshare.Area     `json:"end"`
	Route      tripshare.RouteOut `json:"route"`
}

// postcardCut is the cut radius for one drive: drawn once from the drive, not per request, so asking again never gives a shorter cut.
func postcardCut(userKey, driveID string) float64 {
	h := fnv.New64a()
	_, _ = h.Write([]byte(userKey + "/" + driveID))
	return tripshare.RandomCut(float64(h.Sum64()>>11) / (1 << 53))
}

func handleDrivePostcard(store *drives.Store, settingsStore *settings.Store, area tripshare.AreaNamer, userKey string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if store == nil {
			http.NotFound(w, r)
			return
		}
		id := strings.TrimSpace(chi.URLParam(r, "id"))
		if legs := r.URL.Query().Get("legs"); legs != "" {
			writeLegsPostcard(w, r, store, settingsStore, userKey, id, strings.Split(legs, ","))
			return
		}
		d, err := store.Get(r.Context(), id)
		if err != nil {
			http.Error(w, "could not read the drive", http.StatusInternalServerError)
			return
		}
		if d == nil {
			http.NotFound(w, r)
			return
		}
		if !histwin.Allows(r.Context(), d.StartedAt) {
			writeOutsideFreeWindow(w, r)
			return
		}
		home := postcardHome(r.Context(), settingsStore)
		line := drives.DecodeRoute(d.RoutePolyline)
		trim, err := tripshare.TrimDrive(line, home, postcardCut(userKey, d.ID))
		switch {
		case errors.Is(err, tripshare.ErrNoRoute):
			writeJSON(w, http.StatusConflict, map[string]any{"error": "this drive has no route to share", "code": "no_route"})
			return
		case errors.Is(err, tripshare.ErrTooShort):
			writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"error": "this drive is too short to share without showing where it starts", "code": "too_short"})
			return
		case err != nil:
			http.Error(w, "could not build the postcard", http.StatusInternalServerError)
			return
		}
		if r.URL.Query().Get("places") == "1" {
			ctx, cancel := context.WithTimeout(r.Context(), tripCardLookups)
			defer cancel()
			// An end with no name stays empty: the picture then leaves the places out.
			trim.Start.Label = tripshare.AreaName(ctx, area, line[0][0], line[0][1])
			trim.End.Label = tripshare.AreaName(ctx, area, line[len(line)-1][0], line[len(line)-1][1])
		}
		w.Header().Set("Cache-Control", "private, no-store")
		writeJSON(w, http.StatusOK, drivePostcard{
			Version:    1,
			DistanceMi: math.Round(d.DistanceMi),
			Start:      trim.Start,
			End:        trim.End,
			Route:      tripshare.RouteOut{Segments: trim.Segments},
		})
	}
}

func postcardHome(ctx context.Context, settingsStore *settings.Store) *tripshare.Circle {
	if h, err := settings.GetHomeLocation(ctx, settingsStore); err == nil && h.Set {
		return &tripshare.Circle{Lat: h.Latitude, Lon: h.Longitude, RadiusM: rivian.HomeRadiusM}
	}
	return nil
}

// maxPostcardLegs bounds the drive reads of one merged round trip.
const maxPostcardLegs = 50

// legsPostcard is GET /api/drives/{id}/postcard?legs=id,id,…: the map of a merged round trip, whose id is its first leg's. No places.
type legsPostcard struct {
	Version int                `json:"version"`
	Route   tripshare.RouteOut `json:"route"`
	Of      []int              `json:"of"` // which leg each segment is from
}

// writeLegsPostcard cuts the legs together with the trip-share rule (tripshare.TrimTrip): every place a leg began or ended is cut out of
// every line, so a leg passing the start or a stop does not show it. A leg with no route, or cut away whole, is left out.
func writeLegsPostcard(w http.ResponseWriter, r *http.Request, store *drives.Store, settingsStore *settings.Store, userKey, id string, legs []string) {
	if len(legs) < 2 || len(legs) > maxPostcardLegs || legs[0] != id {
		http.Error(w, "bad legs", http.StatusBadRequest)
		return
	}
	var private [][2]float64
	var routes [][][2]float64
	var leg []int // of each route
	vehicle := ""
	for i, legID := range legs {
		d, err := store.Get(r.Context(), legID)
		if err != nil {
			http.Error(w, "could not read the drive", http.StatusInternalServerError)
			return
		}
		// One truck only: the vehicle limit was checked on the first leg.
		if d == nil || (i > 0 && d.VehicleID != vehicle) {
			http.NotFound(w, r)
			return
		}
		if !histwin.Allows(r.Context(), d.StartedAt) {
			writeOutsideFreeWindow(w, r)
			return
		}
		vehicle = d.VehicleID
		for _, p := range [][2]float64{{d.StartLat, d.StartLon}, {d.EndLat, d.EndLon}} {
			if p != ([2]float64{}) {
				private = append(private, p)
			}
		}
		if line := drives.DecodeRoute(d.RoutePolyline); len(line) >= 2 {
			routes, leg = append(routes, line), append(leg, i)
			private = append(private, line[0], line[len(line)-1])
		}
	}
	if len(routes) == 0 {
		writeJSON(w, http.StatusConflict, map[string]any{"error": "this drive has no route to share", "code": "no_route"})
		return
	}
	// The same radius the whole-trip card uses for an own trip that begins with this drive.
	segments, of := tripshare.TrimTrip(routes, private, postcardHome(r.Context(), settingsStore), postcardCut(userKey, "trip_"+id))
	if len(segments) == 0 {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"error": "this drive is too short to share without showing where it starts", "code": "too_short"})
		return
	}
	for i := range of {
		of[i] = leg[of[i]]
	}
	w.Header().Set("Cache-Control", "private, no-store")
	writeJSON(w, http.StatusOK, legsPostcard{Version: 1, Route: tripshare.RouteOut{Segments: segments}, Of: of})
}
