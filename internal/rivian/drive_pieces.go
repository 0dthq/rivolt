package rivian

import "math"

// How far the truck went on each kWh, one equal piece of the open drive at a time. The battery reading at the end of each piece is kept with the
// drive as it passes (and travels with its snapshot to another pod), so showing the pieces reads nothing from the database.

const (
	pieceStepMi = 5.0               // the piece kept for miles
	pieceStepKm = 10 * 0.6213711922 // and for kilometres, in miles
	// maxPieceMarks bounds what one drive keeps.
	maxPieceMarks = 400
	// maxPieces is the most a chart shows: longer pieces are used beyond it.
	maxPieces = 20
	// Above this a piece is a long descent, not an efficiency: it is left unknown.
	maxPieceMiPerKWh = 8.0
	// pieceLateStartMi is how far into a drive the first reading may be and still count the drive's start as known.
	pieceLateStartMi = 1.0
)

// pieceMarks is the battery reading at the end of every whole piece so far; 0 is a piece end nobody saw.
type pieceMarks struct {
	Origin  float64   `json:"origin"`   // the drive's start odometer (mi) the marks are counted from
	PrevOdo float64   `json:"prev_odo"` // the last reading, to take the battery at a piece's end between two of them
	PrevSoC float64   `json:"prev_soc"`
	Mi      []float64 `json:"mi,omitempty"`
	Km      []float64 `json:"km,omitempty"`
}

func (p *pieceMarks) note(startOdo, startSoC, odo, soc float64) {
	if startOdo <= 0 || startSoC <= 0 || odo < startOdo || soc <= 0 {
		return
	}
	if p.Origin != startOdo {
		// A new drive, a start moved later, or one picked up from its stored row: what was passed unseen stays unknown.
		*p = pieceMarks{Origin: startOdo, PrevOdo: startOdo, PrevSoC: startSoC}
		if odo-startOdo > pieceLateStartMi {
			p.Mi = make([]float64, min(int((odo-startOdo)/pieceStepMi), maxPieceMarks))
			p.Km = make([]float64, min(int((odo-startOdo)/pieceStepKm), maxPieceMarks))
			p.PrevOdo, p.PrevSoC = odo, soc
			return
		}
	}
	if odo < p.PrevOdo {
		return
	}
	p.Mi = p.cross(p.Mi, pieceStepMi, odo, soc)
	p.Km = p.cross(p.Km, pieceStepKm, odo, soc)
	p.PrevOdo, p.PrevSoC = odo, soc
}

func (p *pieceMarks) cross(marks []float64, step, odo, soc float64) []float64 {
	for len(marks) < maxPieceMarks {
		end := p.Origin + float64(len(marks)+1)*step
		if end > odo+1e-6 {
			break
		}
		at := soc
		if odo > p.PrevOdo {
			at = p.PrevSoC + (soc-p.PrevSoC)*math.Min(1, math.Max(0, (end-p.PrevOdo)/(odo-p.PrevOdo)))
		}
		marks = append(marks, at)
	}
	return marks
}

func (p pieceMarks) clone() pieceMarks {
	p.Mi = append([]float64(nil), p.Mi...)
	p.Km = append([]float64(nil), p.Km...)
	return p
}

// DrivePieces is one unit's pieces: Size is a piece's length in that unit, Values the distance per kWh of each, null where unknown.
type DrivePieces struct {
	Size   int        `json:"size"`
	Values []*float64 `json:"values"`
}

// DriveEfficiency has the pieces in miles (mi/kWh) and in kilometres (km/kWh).
type DriveEfficiency struct {
	Mi *DrivePieces `json:"mi,omitempty"`
	Km *DrivePieces `json:"km,omitempty"`
}

// efficiency is nil until a unit has two whole pieces with one of them known.
func (p pieceMarks) efficiency(startSoC, distanceMi, packKWh float64) *DriveEfficiency {
	if packKWh <= 0 {
		return nil
	}
	out := DriveEfficiency{
		Mi: piecesOf(p.Mi, startSoC, distanceMi, packKWh, pieceStepMi, 5, []int{5, 10, 20, 50}),
		Km: piecesOf(p.Km, startSoC, distanceMi, packKWh, pieceStepKm, 10, []int{10, 20, 50, 100}),
	}
	if out.Mi == nil && out.Km == nil {
		return nil
	}
	return &out
}

// piecesOf groups the marks (every `base` units, stepMi miles each) into the smallest size that keeps the chart within maxPieces.
func piecesOf(marks []float64, startSoC, distanceMi, packKWh, stepMi float64, base int, sizes []int) *DrivePieces {
	size := sizes[len(sizes)-1]
	for _, n := range sizes {
		if distanceMi/(float64(n/base)*stepMi) <= maxPieces {
			size = n
			break
		}
	}
	group := size / base
	out := DrivePieces{Size: size, Values: make([]*float64, len(marks)/group)}
	known := false
	for k := range out.Values {
		from := startSoC
		if k > 0 {
			from = marks[k*group-1]
		}
		to := marks[(k+1)*group-1]
		kwh := (from - to) * packKWh / 100
		if from <= 0 || to <= 0 || kwh <= 0 || float64(group)*stepMi/kwh > maxPieceMiPerKWh {
			continue
		}
		v := float64(size) / kwh
		out.Values[k], known = &v, true
	}
	if len(out.Values) < 2 || !known {
		return nil
	}
	return &out
}

func (d *liveDrive) notePieces() { d.pieces.note(d.startOdoMi, d.startSoC, d.endOdoMi, d.endSoC) }
