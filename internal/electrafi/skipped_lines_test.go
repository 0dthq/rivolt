package electrafi

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/drives"
)

// A preview names the lines it could not read, so the person can look at them in the file.
func TestUnreadableRowsAreNamedByLine(t *testing.T) {
	const header = "Date,battery_level,odometer,latitude,longitude,speed,shift_state,charging_state,driveNumber,chargeNumber\n"
	const good = "2024-03-02 08:10:00,80,1000,0,0,0,P,,0,0\n"
	imp := &Importer{VehicleID: "v1", Plan: func([]drives.Drive, []charges.Charge) {}}
	res, err := imp.ImportReader(context.Background(), "f.csv", strings.NewReader(header+good+"not a date,80,1000,0,0,0,P,,0,0\n"+good+"nonsense\n"))
	if err != nil {
		t.Fatal(err)
	}
	if res.SkippedRows != 2 || !slices.Equal(res.SkippedLines, []int{3, 5}) {
		t.Fatalf("skipped %d rows at lines %v, want 2 at [3 5]", res.SkippedRows, res.SkippedLines)
	}
}
