//go:build integration

package api

import (
	"os"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/apohor/rivolt/internal/metrics"
)

// An upload too large for memory is spooled to a temp file, which holds the person's positions: no request may leave it behind,
// whether the file is read, refused or the form is turned down.
func TestElectrafiUploadLeavesNoTempFile(t *testing.T) {
	e, _ := newHIEnv(t)
	d := e.api.d
	d.Metrics = metrics.New()
	r := chi.NewRouter()
	r.Post("/api/import/electrafi", handleImportElectrafi(d))
	r.Post("/api/import/electrafi/preview", handlePreviewElectrafi(d))
	e.h = r

	big := efHeader + strings.Repeat("x", 45<<20)
	dir := t.TempDir()
	t.Setenv("TMPDIR", dir)
	for _, c := range []struct{ path, vehicle string }{
		{"/api/import/electrafi/preview", "rv-hi-a"},
		{"/api/import/electrafi", "rv-hi-a"},
		{"/api/import/electrafi/preview", "rv-someone-else"},
		{"/api/import/electrafi", "rv-someone-else"},
	} {
		e.post(e.uid, c.path, map[string]string{"vehicle_id": c.vehicle, "tz": "UTC"}, big)
		left, err := os.ReadDir(dir)
		if err != nil {
			t.Fatal(err)
		}
		if len(left) != 0 {
			t.Errorf("POST %s into %s left %d temp files", c.path, c.vehicle, len(left))
		}
	}
}
