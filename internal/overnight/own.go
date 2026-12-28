package overnight

import (
	"context"
	"math"
	"time"

	"github.com/apohor/rivolt/internal/chargers"
)

// OwnCharge is a DC fast charge of the signed-in account itself (design key hotel_backup). It is private: it goes only into that account's own
// answers, never into a saved trip (trips.Store takes it out), a share link, receipt or picture.
type OwnCharge struct {
	Lat, Lon   float64
	At         time.Time
	MaxPowerKW float64
}

// OwnVisit is the account's latest fast charge at a place: when, and at up to what power. It says nothing about today.
type OwnVisit struct {
	At         time.Time `json:"at"`
	MaxPowerKW float64   `json:"max_power_kw"`
	// Unlisted: the charger list read here has no fast charger there. The list is not every charger: it has public ones in the US that its
	// source calls in service.
	Unlisted bool `json:"unlisted,omitempty"`
}

// OwnPlace is a place where the account fast charged, closer to the stop than the listed backup.
type OwnPlace struct {
	OwnVisit
	DistanceM float64 `json:"distance_m"`
}

const (
	ownPlaceM = 300.0 // charges within this of each other are one place
	// ownListedM: a listed fast charger within this of a charge may be the one it was at. Wider than a site, because the truck's position and
	// the listing's can each be off; only the claim that nothing is listed depends on it.
	ownListedM = 600.0
)

// WithOwnCharge adds the account's own past fast charges to the backup of a stop. A listed charger the truck can use stays the backup, also
// when an own place is closer: an old charge doesn't show that the place still works, and a closed charger looks just like an unlisted one. The
// closer place is then named next to it. Only when no listed one can be used is the own place the backup. b is not changed.
func WithOwnCharge(ctx context.Context, a Archive, b Backup, own []OwnCharge, lat, lon float64, noTesla bool) (Backup, error) {
	stop := [2]float64{lat, lon}
	dist := func(c OwnCharge) float64 { return haversine(stop, [2]float64{c.Lat, c.Lon}) }
	near := -1
	for i, c := range own {
		if d := dist(c); d <= BackupKm*1000 && (near < 0 || d < dist(own[near])) {
			near = i
		}
	}
	if near < 0 {
		return b, nil
	}
	last := own[near]
	for _, c := range own {
		if c.At.After(last.At) && haversine([2]float64{c.Lat, c.Lon}, [2]float64{own[near].Lat, own[near].Lon}) <= ownPlaceM {
			last = c
		}
	}
	at := [2]float64{last.Lat, last.Lon}
	pois, err := a.QueryCorridor(chargers.PointQueryPath(last.Lat, last.Lon, 1), chargers.FilterDCFC, chargers.QueryCorridorOptions{
		CorridorKm: 1, EndpointTrimMeter: 1, IncludeEndpoints: true, Context: ctx,
	})
	if err != nil {
		return b, err
	}
	var listed []chargers.POI
	for _, p := range pois {
		if haversine(at, [2]float64{p.Lat, p.Lon}) <= ownListedM {
			listed = append(listed, p)
		}
	}
	visit := OwnVisit{At: last.At, MaxPowerKW: last.MaxPowerKW, Unlisted: len(listed) == 0}
	usable := b.Charger != nil && !(noTesla && b.Charger.TeslaOnly)
	switch {
	case len(listed) > 1:
		// Several listed chargers close together: which of them it was isn't known, so nothing is said about any.
		return b, nil
	case len(listed) == 1:
		if c := b.Charger; c != nil && c.Lat == listed[0].Lat && c.Lon == listed[0].Lon {
			marked := *c
			marked.Own = &visit
			b.Charger = &marked
		}
		// Another listed one is not the backup for a reason (farther, or a connector the truck can't use).
		return b, nil
	case usable:
		if d := dist(last); d < b.Charger.DistanceM {
			b.OwnNear = &OwnPlace{OwnVisit: visit, DistanceM: math.Round(d)}
		}
		return b, nil
	}
	b.Charger = &FastCharger{Lat: last.Lat, Lon: last.Lon, DistanceM: math.Round(dist(last)), Own: &visit}
	return b, nil
}
