package rivian

import (
	"encoding/json"
	"math"
	"testing"

	"github.com/apohor/rivolt/internal/drives"
)

func values(p *DrivePieces) []float64 {
	if p == nil {
		return nil
	}
	out := make([]float64, len(p.Values))
	for i, v := range p.Values {
		if v == nil {
			out[i] = -1
		} else {
			out[i] = math.Round(*v*1000) / 1000
		}
	}
	return out
}

func same(t *testing.T, got []float64, want ...float64) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("values %v, want %v", got, want)
	}
	for i := range got {
		if got[i] != want[i] {
			t.Fatalf("values %v, want %v", got, want)
		}
	}
}

// The web's example values: with 1 kWh per point of battery, pieces of 2.5, unknown (it gained charge) and 5/3 mi/kWh.
func TestDrivePieces(t *testing.T) {
	var p pieceMarks
	for _, r := range [][2]float64{{1000, 80}, {1005, 78}, {1010, 79}, {1015, 76}, {1017, 75}} {
		p.note(1000, 80, r[0], r[1])
	}
	e := p.efficiency(80, 17, 100)
	if e == nil || e.Mi == nil || e.Mi.Size != 5 {
		t.Fatalf("efficiency %+v", e)
	}
	same(t, values(e.Mi), 2.5, -1, 1.667)
	if e.Km == nil || e.Km.Size != 10 || len(e.Km.Values) != 2 {
		t.Fatalf("km pieces %+v", e.Km)
	}
}

// A long drive uses longer pieces, so the chart keeps at most twenty.
func TestDrivePiecesGrow(t *testing.T) {
	var p pieceMarks
	for mi := 0.0; mi <= 150; mi++ {
		p.note(1000, 90, 1000+mi, 90-mi*0.4)
	}
	e := p.efficiency(90, 150, 100)
	if e.Mi.Size != 10 || len(e.Mi.Values) != 15 {
		t.Fatalf("size %d, %d pieces", e.Mi.Size, len(e.Mi.Values))
	}
	if e.Km.Size != 20 || len(e.Km.Values) != 12 {
		t.Fatalf("km size %d, %d pieces", e.Km.Size, len(e.Km.Values))
	}
}

func TestDrivePiecesUnknown(t *testing.T) {
	var p pieceMarks
	p.note(1000, 80, 1007, 77)
	if e := p.efficiency(80, 7, 100); e != nil {
		t.Fatalf("one late reading made pieces: %+v", e)
	}
	// Seen from mile 12: the two pieces passed unseen stay unknown, and so does the one that starts in them.
	p = pieceMarks{}
	for mi := 12.0; mi <= 30; mi++ {
		p.note(1000, 80, 1000+mi, 80-mi*0.4)
	}
	e := p.efficiency(80, 30, 100)
	same(t, values(e.Mi), -1, -1, -1, 2.5, 2.5, 2.5)
	var short pieceMarks
	short.note(1000, 80, 1000, 80)
	short.note(1000, 80, 1006, 78)
	if e := short.efficiency(80, 6, 100); e != nil {
		t.Fatalf("one piece is not a chart: %+v", e)
	}
	if e := p.efficiency(80, 30, 0); e != nil {
		t.Fatalf("no pack size, no pieces: %+v", e)
	}
}

// The pod that takes a drive over shows the same pieces: they travel in the snapshot. From the stored row alone, what was driven is unknown.
func TestDrivePiecesHandover(t *testing.T) {
	drive := func(d *liveDrive, from, to float64) {
		for mi := from; mi <= to; mi++ {
			d.endOdoMi, d.endSoC = 1000+mi, 80-mi*0.4-math.Sin(mi)
			d.notePieces()
		}
	}
	start := func() *liveDrive { return &liveDrive{startOdoMi: 1000, startSoC: 80} }
	whole := start()
	drive(whole, 1, 40)

	first := start()
	drive(first, 1, 18)
	raw, err := json.Marshal((&liveSessions{drive: first}).snapshot())
	if err != nil {
		t.Fatal(err)
	}
	var snap LiveStateSnapshot
	if err := json.Unmarshal(raw, &snap); err != nil {
		t.Fatal(err)
	}
	second := liveSessionsFromSnapshot(snap).drive
	drive(second, 19, 40)
	same(t, values(second.pieces.efficiency(80, 40, 100).Mi), values(whole.pieces.efficiency(80, 40, 100).Mi)...)

	fromRow := liveDriveFromRow(&drives.Drive{StartOdometerMi: 1000, StartSoCPct: 80, EndOdometerMi: 1018, EndSoCPct: 72})
	drive(fromRow, 19, 40)
	got := values(fromRow.pieces.efficiency(80, 40, 100).Mi)
	if len(got) != 8 || got[0] != -1 || got[3] != -1 || got[5] < 0 {
		t.Fatalf("after a resume from the row: %v", got)
	}
}
