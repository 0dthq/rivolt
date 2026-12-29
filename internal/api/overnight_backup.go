package api

import (
	"context"
	"errors"
	"log/slog"
	"math"
	"time"

	"github.com/apohor/rivolt/internal/chargers"
	"github.com/apohor/rivolt/internal/maps"
	"github.com/apohor/rivolt/internal/overnight"
	"github.com/apohor/rivolt/internal/rivian"
	"github.com/apohor/rivolt/internal/tripmultiday"
)

// hotelBackupKey is the design key for the backup of an overnight stop: named on each suggested stay before it is picked, stays with one
// first, and a word on a hotel whose charger is Tesla only. Off, only the plan's own line of whole_trip is there.
const hotelBackupKey = "hotel_backup"

// overnightBackup goes with a night the plan charges on. Rivolt can't tell whether the charger there works, is free or is for guests only, so
// the plan says that and names the nearest listed fast charger instead.
type overnightBackup struct {
	overnight.Backup
	// TeslaCharger: the stop's own listed charger has Tesla connectors only (design key hotel_backup).
	TeslaCharger bool `json:"tesla_charger,omitempty"`
	// DriveM is the drive from the stop to Charger in metres: by road when our router answered, else estimated. NeedsPct is the charge that
	// takes, with backupSparePct left over. Reach is whether the plan arrives with that much: reachOK, reachAdded (the plan charges more on
	// the way for it) or reachShort. All only with design key hotel_backup, and absent when the plan doesn't say how far a charge goes.
	DriveM   float64 `json:"drive_m,omitempty"`
	NeedsPct float64 `json:"needs_soc_pct,omitempty"`
	Reach    string  `json:"reach,omitempty"`
	// CorrectedPct is the arrival charge Reach was judged on, when the weather and vehicle correction makes it another number than the day's
	// own arrival charge. A pointer: 0 is a real answer.
	CorrectedPct *float64 `json:"corrected_soc_pct,omitempty"`
}

const (
	reachOK    = "ok"
	reachAdded = "added"
	reachShort = "short"

	backupSparePct = 5.0 // left when the truck gets to the backup
	// roadFactor turns a straight line into a road when the router has no answer.
	roadFactor         = 1.4
	backupRouteTimeout = 3 * time.Second
)

// needPct is the charge (percent) the drive to the backup takes, at the consumption of the day's plan and, when known, the correction
// of its last leg; 0 when there is no backup this truck can use or the plan doesn't say how far a charge goes.
func (b *overnightBackup) needPct(plan *rivian.TripPlan, adj *tripWeatherAdjustmentDTO, noTesla bool) float64 {
	if b == nil || b.Charger == nil || b.DriveM <= 0 || (noTesla && b.Charger.TeslaOnly) || plan == nil || len(plan.Routes) == 0 {
		return 0
	}
	perM := pctPerMeter(plan.Routes[0])
	if !plan.Simulated {
		// Never less than the range says: a tailwind or a descent on the way to the hotel doesn't help on the way to the backup.
		perM = math.Max(perM, drivenPctPerMeter(plan.Routes[0]))
	}
	if perM <= 0 {
		return 0
	}
	mult := 1.0
	if adj != nil && len(adj.Legs) > 0 {
		mult = math.Max(1, adj.Legs[len(adj.Legs)-1].Multiplier)
	}
	return math.Ceil(b.DriveM*mult*perM + backupSparePct)
}

// enoughDriven is how much charge (percent) the legs must use to read a consumption from them: over a short leg the rounding is too much of it.
const enoughDriven = 10.0

// drivenPctPerMeter is the consumption of a plan from Rivian: what its last legs use over how long they are, as many of them as it takes for
// enoughDriven. The legs hold the cold and the wind of that road. The range in meters does not: it is a fixed conversion of the percentage. A leg
// that arrives with nothing says less than it uses, so it counts only when there is no other. 0 when the plan gives no distances.
func drivenPctPerMeter(rt rivian.TripRoute) float64 {
	read := func(empty bool) float64 {
		used, m := 0.0, 0.0
		for i := len(rt.Waypoints) - 1; i > 0 && used < enoughDriven; i-- {
			from, to := rt.Waypoints[i-1], rt.Waypoints[i]
			u, d := from.DepartureSoC-to.ArrivalSoC, to.DistanceFromOriginMeters-from.DistanceFromOriginMeters
			if u > 0 && d > 0 && (empty || to.ArrivalSoC > 0) {
				used, m = used+u, m+d
			}
		}
		if m <= 0 {
			return 0
		}
		return used / m
	}
	if p := read(false); p > 0 {
		return p
	}
	return read(true)
}

// pctPerMeter is the consumption behind the range the plan gives (Rivian's is the same in any weather): charge over range at the stop where the charge is highest, because near empty both are
// too small to divide, and at 0 % there is nothing to read. 0 when the plan gives no range.
func pctPerMeter(rt rivian.TripRoute) float64 {
	soc, m := 0.0, 0.0
	at := func(s, r float64) {
		if s > soc && r > 0 {
			soc, m = s, r
		}
	}
	at(rt.ArrivalSoC, rt.ArrivalReachableMeters)
	for _, w := range rt.Waypoints {
		at(w.ArrivalSoC, w.ArrivalReachableMeters)
		at(w.DepartureSoC, w.DepartureReachableMeters)
	}
	if m <= 0 {
		return 0
	}
	return soc / m
}

// setReach says whether the day, as finally planned, arrives with the charge the backup needs.
func (b *overnightBackup) setReach(d tripmultiday.Day, adj *tripWeatherAdjustmentDTO, noTesla bool) {
	need := b.needPct(d.Plan, adj, noTesla)
	if need <= 0 || !d.DestinationReached {
		return
	}
	arr := d.ArrivalSoC
	if adj != nil {
		arr = math.Min(arr, adj.FinalArrivalSoC)
	}
	b.NeedsPct = need
	// Whole percents, as both are shown: "14%, too little, 14% needed" would make no sense.
	arr = math.Round(arr)
	if arr != math.Round(d.ArrivalSoC) {
		b.CorrectedPct = &arr
	}
	switch {
	case arr < need:
		b.Reach = reachShort
	case d.RaisedForFloor:
		b.Reach = reachAdded
	default:
		b.Reach = reachOK
	}
}

// roadMeters is the drive between two places: by our own router, else estimated from the straight line.
func roadMeters(ctx context.Context, r pathRouter, lat, lon float64, to *overnight.FastCharger) float64 {
	if r != nil && r.Enabled() {
		ctx, cancel := context.WithTimeout(ctx, backupRouteTimeout)
		defer cancel()
		if rt, err := r.Route(ctx, [][2]float64{{lat, lon}, {to.Lat, to.Lon}}, maps.RouteOpts{}); err == nil && len(rt.Legs) == 1 && rt.Legs[0].LengthMeters > 0 {
			return math.Round(rt.Legs[0].LengthMeters)
		}
	}
	return math.Round(to.DistanceM * roadFactor)
}

// backupFinder looks up the backup for an overnight stop. noTesla is a truck that can't charge at a Tesla connector.
type backupFinder func(ctx context.Context, lat, lon float64, noTesla bool) (*overnightBackup, error)

type overnightBackupKey struct{}

// withOvernightBackup turns the backup on for a multi-day plan; nil leaves the plan as it was.
func withOvernightBackup(ctx context.Context, find backupFinder) context.Context {
	if find == nil {
		return ctx
	}
	return context.WithValue(ctx, overnightBackupKey{}, find)
}

// overnightBackupFor is the finder of this server: the charger archive, when it is loaded and design key whole_trip or hotel_backup is on.
func overnightBackupFor(d Deps) backupFinder {
	hotel := designPreviewOn(d, hotelBackupKey)
	if d.ChargersArchive == nil || !(hotel || designPreviewOn(d, wholeTripKey)) {
		return nil
	}
	return archiveBackup(d.ChargersArchive, d.pathRouter(), hotel)
}

var errListingNotLoaded = errors.New("the charger listing is not loaded")

// archiveBackup reads the listing. hotel adds what design key hotel_backup brings: the truck's own connector, the stop's, and the drive there.
func archiveBackup(a *chargers.Archive, router pathRouter, hotel bool) backupFinder {
	var own []overnight.OwnCharge
	read := false // the account's own charges, once per request (a finder belongs to one)
	return func(ctx context.Context, lat, lon float64, noTesla bool) (*overnightBackup, error) {
		// An archive that isn't loaded answers "nothing here" (and starts loading in the background): that is not "none listed".
		loaded := !a.LoadedAt().IsZero()
		id, err := overnight.ListingAt(ctx, a, lat, lon)
		var backup overnight.Backup
		if err == nil {
			backup, err = overnight.BackupFor(ctx, a, lat, lon, id, hotel && noTesla)
		}
		if err == nil && !loaded {
			err = errListingNotLoaded
		}
		if err != nil {
			return nil, err
		}
		if hotel {
			if !read {
				own, read = ownChargesFrom(ctx), true
			}
			// Own charges that can't be placed leave the listed backup as it is.
			backup, _ = overnight.WithOwnCharge(ctx, a, backup, own, lat, lon, noTesla)
		}
		b := &overnightBackup{Backup: backup}
		if hotel {
			// Not knowing the stop's connector only leaves the word on it out.
			b.TeslaCharger, _ = overnight.TeslaChargerAt(a, lat, lon)
			if fc := backup.Charger; fc != nil {
				b.DriveM = roadMeters(ctx, router, lat, lon, fc)
			}
		}
		return b, nil
	}
}

// onceEach asks a finder once per place, for a plan that reads a night's backup while it is worked out and again for the answer.
func onceEach(find backupFinder) backupFinder {
	if find == nil {
		return nil
	}
	type found struct {
		b   *overnightBackup
		err error
	}
	seen := map[[2]float64]found{}
	return func(ctx context.Context, lat, lon float64, noTesla bool) (*overnightBackup, error) {
		at := [2]float64{lat, lon}
		f, ok := seen[at]
		if !ok {
			f.b, f.err = find(ctx, lat, lon, noTesla)
			seen[at] = f
		}
		if f.b == nil {
			return nil, f.err
		}
		b := *f.b // each night has its own answer on reach
		return &b, f.err
	}
}

// addOvernightBackups sets the backup of every night the plan counts on for charge. A lookup that fails leaves it out: "none listed" is said
// only when the listing was read.
func addOvernightBackups(ctx context.Context, find backupFinder, days []tripPlanMultidayDay, noTesla bool) {
	if find == nil {
		return
	}
	for i := range days {
		d := &days[i]
		if d.Overnight == nil || d.Overnight.AddedKWh <= 0 {
			continue
		}
		b, err := find(ctx, d.End.Latitude, d.End.Longitude, noTesla)
		if err != nil {
			slog.WarnContext(ctx, "multi-day plan: no backup charger lookup", "day", d.Index, "err", err)
			continue
		}
		b.setReach(d.Day, d.WeatherAdjustment, noTesla)
		d.OvernightBackup = b
	}
}
