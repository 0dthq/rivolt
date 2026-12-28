package overnight

import (
	"context"
	"testing"

	"github.com/apohor/rivolt/internal/chargers"
)

// backupCharger is the backup of a stop with no listing of its own.
func backupCharger(ctx context.Context, a Archive, lat, lon float64, noTesla bool) (*FastCharger, error) {
	b, err := BackupFor(ctx, a, lat, lon, "", noTesla)
	return b.Charger, err
}

// sites answers each query with the listings that have that kind of charger.
type sites []chargers.POI

func (s sites) QueryCorridor(path [][2]float64, filter chargers.Filter, o chargers.QueryCorridorOptions) ([]chargers.POI, error) {
	var out []chargers.POI
	for _, p := range s {
		if (filter == chargers.FilterL2 && p.IsL2) || (filter == chargers.FilterDCFC && p.IsDCFC && p.MaxPowerKW >= o.MinPowerKW) || (filter == chargers.FilterHotels && p.FacilityType != "") {
			out = append(out, p)
		}
	}
	return out, nil
}

func TestAHotelIsNotItsOwnBackup(t *testing.T) {
	const lat, lon = 34.0, -118.0
	km := func(n float64) float64 { return lat + n/111.195 }
	inn := chargers.POI{Name: "Sample Inn", EntityID: "inn", Lat: lat, Lon: lon, IsL2: true, IsDCFC: true, SocketCCS1: true, SocketJ1772: true, MaxPowerKW: 150, FacilityType: "HOTEL"}
	nextDoor := chargers.POI{Name: "Next Door", EntityID: "next", Lat: km(0.02), Lon: lon, IsDCFC: true, SocketCCS1: true, MaxPowerKW: 250}
	far := chargers.POI{Name: "Far", EntityID: "far", Lat: km(5), Lon: lon, IsDCFC: true, SocketCCS1: true, MaxPowerKW: 250}
	ask := func(a sites, noTesla bool) Backup {
		t.Helper()
		id, err := ListingAt(context.Background(), a, lat, lon)
		if err != nil {
			t.Fatal(err)
		}
		b, err := BackupFor(context.Background(), a, lat, lon, id, noTesla)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	for _, noTesla := range []bool{false, true} {
		if b := ask(sites{inn, far}, noTesla); b.Charger == nil || b.Charger.Name != "Far" || b.OnSite == nil || b.OnSite.MaxPowerKW != 150 || b.OnSite.TeslaOnly {
			t.Errorf("own listing: %+v, on site %+v; want Far, and the hotel's own said apart", b.Charger, b.OnSite)
		}
	}
	// A separate site, 20 m away, is a real backup: told apart by the listing, not the distance.
	plain := inn
	plain.IsDCFC = false
	if b := ask(sites{plain, nextDoor, far}, false); b.Charger == nil || b.Charger.Name != "Next Door" || b.OnSite != nil {
		t.Errorf("a site next door: %+v, on site %+v", b.Charger, b.OnSite)
	}
	if b := ask(sites{inn, nextDoor, far}, false); b.Charger == nil || b.Charger.Name != "Next Door" || b.OnSite == nil {
		t.Errorf("both: %+v, on site %+v", b.Charger, b.OnSite)
	}
	// Nothing else listed: no backup, and the hotel's own is still named.
	if b := ask(sites{inn}, false); b.Charger != nil || b.OnSite == nil || b.WithinKm != BackupKm {
		t.Errorf("alone: %+v", b)
	}
	// A CHAdeMO-only one is of no use to the truck.
	chademo := inn
	chademo.SocketCCS1, chademo.SocketChademo = false, true
	if b := ask(sites{chademo, far}, false); b.OnSite != nil || b.Charger == nil {
		t.Errorf("CHAdeMO on site: %+v", b)
	}
	// The suggested stay says the same.
	stay := inn
	stay.Lat = 34 + 800/111.195
	other := far
	other.Lat = stay.Lat + 5/111.195
	res, err := Suggest(sites{stay, other}, Request{Path: route(1000), DriveSec: 10 * 3600, BudgetHours: 8, Backup: true})
	if err != nil || len(res.Candidates) != 1 {
		t.Fatalf("%+v, %v", res, err)
	}
	if b := res.Candidates[0].Backup; b == nil || b.Charger == nil || b.Charger.Name != "Far" || b.OnSite == nil {
		t.Errorf("suggested stay: %+v", b)
	}
}

// The same through the real archive's own search: the hotel 10 m from the stop is found, a fast-charge site as close is not taken for it.
func TestListingAtInTheRealArchive(t *testing.T) {
	const lat, lon = 41.0, -100.0
	ctx := context.Background()
	a := builtArchive(t, map[string][2]float64{"hotel": {lat + 0.01/111.195, lon}, "far": {lat + 0.1, lon}}, "socket:type1_combo")
	id, err := ListingAt(ctx, a, lat, lon)
	if err != nil || id != "hotel" {
		t.Fatalf("%q, %v", id, err)
	}
	if b, err := BackupFor(ctx, a, lat, lon, id, false); err != nil || b.Charger == nil || b.Charger.EntityID != "far" || b.OnSite == nil {
		t.Errorf("%+v, %v", b, err)
	}
	next := builtArchive(t, map[string][2]float64{"site": {lat + 0.01/111.195, lon}}, "socket:type1_combo")
	if id, err := ListingAt(ctx, next, lat, lon); err != nil || id != "" {
		t.Errorf("a fast-charge site is not the stop's own listing: %q, %v", id, err)
	}
	if _, err := ListingAt(ctx, &fakeArchive{err: context.Canceled}, lat, lon); err == nil {
		t.Error("a listing that couldn't be read is not \"none\"")
	}
}
