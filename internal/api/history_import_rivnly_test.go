package api

import (
	"testing"
	"time"
)

// A drives file without its distance column must not pass as a file of charges: both have start_time and end_time.
func TestRivnlyDrivesWithoutDistanceAreRefused(t *testing.T) {
	req := &importRequest{formats: importSources["rivnly"], files: []importFile{{name: "drives.csv",
		data: []byte("start_time,end_time,start_battery,end_battery\n2026-04-13T16:02:09+00:00,2026-04-13T16:32:09+00:00,80,74\n")}}}
	got, fail := req.parse(time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC))
	if fail == nil || fail.code != "unknown_columns" {
		t.Fatalf("want unknown_columns, got %+v %+v", fail, got)
	}
}
