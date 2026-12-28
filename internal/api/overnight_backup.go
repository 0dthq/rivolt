package api

import (
	"context"
	"errors"
	"log/slog"

	"github.com/apohor/rivolt/internal/chargers"
	"github.com/apohor/rivolt/internal/overnight"
)

// overnightBackup goes with a night the plan charges on. Rivolt can't tell whether the charger there works, is free or is for guests only, so
// the plan says that and names the nearest listed fast charger instead.
type overnightBackup struct {
	// Charger is the nearest one; null when none is listed within WithinKm. The distance is a straight line.
	Charger  *overnight.FastCharger `json:"charger"`
	WithinKm float64                `json:"within_km"`
}

// backupFinder looks up the backup for an overnight stop.
type backupFinder func(ctx context.Context, lat, lon float64) (*overnight.FastCharger, error)

type overnightBackupKey struct{}

// withOvernightBackup turns the backup on for a multi-day plan (design key whole_trip); nil leaves the plan as it was.
func withOvernightBackup(ctx context.Context, find backupFinder) context.Context {
	if find == nil {
		return ctx
	}
	return context.WithValue(ctx, overnightBackupKey{}, find)
}

// overnightBackupFor is the finder of this server: the charger archive, when it is loaded and the design key is on.
func overnightBackupFor(d Deps) backupFinder {
	if d.ChargersArchive == nil || !designPreviewOn(d, "whole_trip") {
		return nil
	}
	return archiveBackup(d.ChargersArchive)
}

var errListingNotLoaded = errors.New("the charger listing is not loaded")

func archiveBackup(a *chargers.Archive) backupFinder {
	return func(ctx context.Context, lat, lon float64) (*overnight.FastCharger, error) {
		// An archive that isn't loaded answers "nothing here" (and starts loading in the background): that is not "none listed".
		loaded := !a.LoadedAt().IsZero()
		fc, err := overnight.BackupCharger(ctx, a, lat, lon)
		if err == nil && !loaded {
			err = errListingNotLoaded
		}
		return fc, err
	}
}

// addOvernightBackups sets the backup of every night the plan counts on for charge. A lookup that fails leaves it out: "none listed" is said
// only when the listing was read.
func addOvernightBackups(ctx context.Context, days []tripPlanMultidayDay) {
	find, _ := ctx.Value(overnightBackupKey{}).(backupFinder)
	if find == nil {
		return
	}
	for i := range days {
		d := &days[i]
		if d.Overnight == nil || d.Overnight.AddedKWh <= 0 {
			continue
		}
		fc, err := find(ctx, d.End.Latitude, d.End.Longitude)
		if err != nil {
			slog.WarnContext(ctx, "multi-day plan: no backup charger lookup", "day", d.Index, "err", err)
			continue
		}
		d.OvernightBackup = &overnightBackup{Charger: fc, WithinKm: overnight.BackupKm}
	}
}
