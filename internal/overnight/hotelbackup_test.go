package overnight

import (
	"context"
	"errors"
	"testing"

	"github.com/apohor/rivolt/internal/chargers"
)

// placedArchive answers the fast-charger query with what is near the middle of the asked path, so each hotel sees its own chargers.
type placedArchive struct {
	*fakeArchive
	failFast bool
}

func (p placedArchive) QueryCorridor(path [][2]float64, f chargers.Filter, o chargers.QueryCorridorOptions) ([]chargers.POI, error) {
	if f != chargers.FilterDCFC {
		return p.fakeArchive.QueryCorridor(path, f, o)
	}
	if p.failFast {
		return nil, errors.New("x")
	}
	mid := [2]float64{(path[0][0] + path[len(path)-1][0]) / 2, (path[0][1] + path[len(path)-1][1]) / 2}
	var out []chargers.POI
	for _, c := range p.dcfc {
		if haversine(mid, [2]float64{c.Lat, c.Lon}) <= o.CorridorKm*1000 {
			out = append(out, c)
		}
	}
	return out, nil
}

func fast(name string, km float64, tesla bool) chargers.POI {
	return chargers.POI{Name: name, EntityID: name, Lat: 34 + km/111.195, Lon: -118, IsDCFC: true, SocketTesla: tesla, SocketCCS1: !tesla}
}

func j1772(p chargers.POI) chargers.POI { p.SocketJ1772 = true; return p }
func teslaAC(p chargers.POI) chargers.POI {
	p.SocketTesla = true
	return p
}

func backupNames(t *testing.T, a Archive, noTesla bool) (*Result, []string) {
	t.Helper()
	res, err := Suggest(a, Request{Path: route(1000), DriveSec: 10 * 3600, BudgetHours: 8, Backup: true, NoTesla: noTesla})
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, c := range res.Candidates {
		names = append(names, c.Name)
	}
	return res, names
}

func same(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestStaysWithABackupComeFirst(t *testing.T) {
	a := placedArchive{fakeArchive: &fakeArchive{
		hotels: []chargers.POI{
			j1772(hotel("Strong, no backup", 755, 0.3, 11.5)),
			teslaAC(hotel("Tesla, backup", 842, 0.3, 11.5)),
			j1772(hotel("Weak, backup", 840, 0.3, 7)),
		},
		dcfc: []chargers.POI{fast("Fast", 845, false)},
	}}
	res, got := backupNames(t, a, false)
	if want := []string{"Weak, backup", "Tesla, backup", "Strong, no backup"}; !same(got, want) {
		t.Fatalf("order = %v, want %v", got, want)
	}
	c := res.Candidates
	if c[0].Backup == nil || c[0].Backup.Charger == nil || c[0].Backup.Charger.Name != "Fast" || c[0].TeslaCharger || !c[1].TeslaCharger {
		t.Errorf("first two = %+v, %+v", c[0], c[1])
	}
	// None listed is said, not left out.
	if c[2].Backup == nil || c[2].Backup.Charger != nil || c[2].Backup.WithinKm != BackupKm {
		t.Errorf("no backup = %+v", c[2].Backup)
	}

	// Off, the answer has neither the fields nor the order.
	off, err := Suggest(a, Request{Path: route(1000), DriveSec: 10 * 3600, BudgetHours: 8})
	if err != nil {
		t.Fatal(err)
	}
	for _, x := range off.Candidates {
		if x.Backup != nil || x.TeslaCharger {
			t.Errorf("off: %+v", x)
		}
	}
	if off.Candidates[0].Name == "Weak, backup" {
		t.Error("off: the order changed")
	}
}

func TestAFailedBackupLookupIsNotNoneListed(t *testing.T) {
	a := placedArchive{fakeArchive: &fakeArchive{hotels: []chargers.POI{j1772(hotel("A", 800, 0.3, 7))}}, failFast: true}
	if res, _ := backupNames(t, a, false); len(res.Candidates) != 1 || res.Candidates[0].Backup != nil {
		t.Errorf("candidates = %+v", res.Candidates)
	}
}

// A truck that can't use a Tesla connector is pointed at a charger it can use, and a Tesla-only one doesn't move a stay up.
func TestBackupForATruckWithoutATeslaAdapter(t *testing.T) {
	a := placedArchive{fakeArchive: &fakeArchive{
		hotels: []chargers.POI{j1772(hotel("Near a Supercharger", 760, 0.3, 11.5)), j1772(hotel("Near both", 840, 0.3, 7))},
		dcfc:   []chargers.POI{fast("Supercharger 1", 761, true), fast("Supercharger 2", 841, true), fast("CCS", 849, false)},
	}}
	res, got := backupNames(t, a, true)
	if !same(got, []string{"Near both", "Near a Supercharger"}) || res.Candidates[0].Backup.Charger.Name != "CCS" || !res.Candidates[1].Backup.Charger.TeslaOnly {
		t.Errorf("no adapter: %v, %+v, %+v", got, res.Candidates[0].Backup.Charger, res.Candidates[1].Backup.Charger)
	}
	res, got = backupNames(t, a, false)
	if !same(got, []string{"Near a Supercharger", "Near both"}) || res.Candidates[1].Backup.Charger.Name != "Supercharger 2" {
		t.Errorf("with an adapter: %v, %+v", got, res.Candidates[1].Backup.Charger)
	}
}

func TestLooksALittleWiderForAStayWithABackup(t *testing.T) {
	// The window is 750-850 km first, then 700-900, then 600-900, then 500-900.
	hotels := []chargers.POI{
		j1772(hotel("In the window", 800, 0.3, 11.5)), j1772(hotel("Two hours before", 615, 0.3, 7)), j1772(hotel("Same town 1", 612, 0.3, 7)),
		j1772(hotel("Same town 2", 611, 0.3, 7)), j1772(hotel("Three hours before", 510, 0.3, 7)),
	}
	a := placedArchive{fakeArchive: &fakeArchive{hotels: hotels, dcfc: []chargers.POI{fast("Fast", 613, false)}}}
	res, got := backupNames(t, a, false)
	// The closer stay keeps a place, last.
	if !same(got, []string{"Two hours before", "Same town 1", "In the window"}) || res.Target.WindowBeforeMin != 120 {
		t.Errorf("got %v, window %v", got, res.Target.WindowBeforeMin)
	}
	// No backup within two hours either: the closer stay stands, with its own window.
	a.dcfc = []chargers.POI{fast("Fast", 500, false)}
	res, got = backupNames(t, a, false)
	if !same(got, []string{"In the window"}) || res.Target.WindowBeforeMin != 30 {
		t.Errorf("none within two hours: %v, window %v", got, res.Target.WindowBeforeMin)
	}
}

func TestTeslaChargerAt(t *testing.T) {
	const lat, lon = 41.0, -100.0
	at := func(near []chargers.NearPOI, err error) (bool, error) {
		return TeslaChargerAt(within{near, err}, lat, lon)
	}
	tesla := chargers.NearPOI{POI: chargers.POI{IsL2: true, SocketTesla: true}}
	plain := chargers.NearPOI{POI: chargers.POI{IsL2: true, SocketJ1772: true}}
	for _, c := range []struct {
		near []chargers.NearPOI
		want bool
	}{{nil, false}, {[]chargers.NearPOI{tesla}, true}, {[]chargers.NearPOI{plain}, false}, {[]chargers.NearPOI{tesla, plain}, false}} {
		if got, err := at(c.near, nil); err != nil || got != c.want {
			t.Errorf("%+v = %v, %v", c.near, got, err)
		}
	}
	if _, err := at(nil, errors.New("x")); err == nil {
		t.Error("a listing that couldn't be read has no answer")
	}
	// The real listing: right there counts, down the road doesn't.
	a := builtArchive(t, map[string][2]float64{"s": {lat, lon}}, "socket:type1_combo")
	if got, err := TeslaChargerAt(a, lat, lon); got || err != nil {
		t.Errorf("a fast charger = %v, %v", got, err)
	}
}

type within struct {
	near []chargers.NearPOI
	err  error
}

func (w within) Within(_, _, _ float64, _ chargers.Filter) ([]chargers.NearPOI, error) {
	return w.near, w.err
}

func TestBackupChargerForReadsErrors(t *testing.T) {
	if _, err := BackupChargerFor(context.Background(), &fakeArchive{err: errors.New("x")}, 41, -100, true); err == nil {
		t.Error("a listing that couldn't be read is not \"none\"")
	}
}
