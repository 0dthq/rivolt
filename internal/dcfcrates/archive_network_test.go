package dcfcrates

import (
	"encoding/json"
	"os"
	"testing"
)

// Every value the NREL station archive's network field held in the Oct 25 build, and how a driver reads it. Shared with the web app
// (web/src/lib/archiveNetwork.ts, which reads the tiles itself): both must pass every row.
func TestArchiveNetworkNameReadsEveryCode(t *testing.T) {
	raw, err := os.ReadFile("testdata/archive_networks.json")
	if err != nil {
		t.Fatal(err)
	}
	var rows [][2]string
	if err := json.Unmarshal(raw, &rows); err != nil || len(rows) < 100 {
		t.Fatalf("%d rows: %v", len(rows), err)
	}
	for _, c := range rows {
		if got := ArchiveNetworkName(c[0]); got != c[1] {
			t.Errorf("ArchiveNetworkName(%q) = %q, want %q", c[0], got, c[1])
		}
	}
}
