package ledger

import (
	"testing"
	"time"

	"github.com/apohor/rivolt/internal/charges"
)

// An imported row with neither battery nor energy says nothing about what went in: it is not a failed plug-in. A live row is, and so is an
// imported one whose battery did not move.
func TestAnImportWithoutFiguresIsNotAFailedPlugIn(t *testing.T) {
	at := time.Date(2026, 3, 2, 8, 0, 0, 0, time.UTC)
	for name, c := range map[string]struct {
		source     string
		start, end float64
		nothing    bool
	}{
		"csv, no figures":    {source: "csv_import"},
		"rivnly, no figures": {source: "rivnly_import"},
		"import, start only": {source: "csv_import", start: 40},
		"live, no figures":   {source: "live", nothing: true},
		"import, level":      {source: "csv_import", start: 40, end: 40, nothing: true},
	} {
		got := AddedNothing(FromCharge(charges.Charge{Source: c.source, StartedAt: at, EndedAt: at.Add(time.Hour), StartSoCPct: c.start, EndSoCPct: c.end}))
		if got != c.nothing {
			t.Errorf("%s: added nothing %v, want %v", name, got, c.nothing)
		}
	}
}
