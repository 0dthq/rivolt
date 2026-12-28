package api

import (
	"context"
	"errors"
	"log/slog"

	"github.com/apohor/rivolt/internal/chargers"
	"github.com/apohor/rivolt/internal/overnight"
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
	return archiveBackup(d.ChargersArchive, hotel)
}

var errListingNotLoaded = errors.New("the charger listing is not loaded")

// archiveBackup reads the listing. hotel adds what design key hotel_backup brings: the truck's own connector, and the stop's.
func archiveBackup(a *chargers.Archive, hotel bool) backupFinder {
	return func(ctx context.Context, lat, lon float64, noTesla bool) (*overnightBackup, error) {
		// An archive that isn't loaded answers "nothing here" (and starts loading in the background): that is not "none listed".
		loaded := !a.LoadedAt().IsZero()
		fc, err := overnight.BackupChargerFor(ctx, a, lat, lon, hotel && noTesla)
		if err == nil && !loaded {
			err = errListingNotLoaded
		}
		if err != nil {
			return nil, err
		}
		b := &overnightBackup{Backup: overnight.Backup{Charger: fc, WithinKm: overnight.BackupKm}}
		if hotel {
			// Not knowing the stop's connector only leaves the word on it out.
			b.TeslaCharger, _ = overnight.TeslaChargerAt(a, lat, lon)
		}
		return b, nil
	}
}

// addOvernightBackups sets the backup of every night the plan counts on for charge. A lookup that fails leaves it out: "none listed" is said
// only when the listing was read.
func addOvernightBackups(ctx context.Context, days []tripPlanMultidayDay, noTesla bool) {
	find, _ := ctx.Value(overnightBackupKey{}).(backupFinder)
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
		d.OvernightBackup = b
	}
}
