//go:build integration

package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
)

// A user's own CSV through the form and the database: picks, preview, commit with the same picks, undo.
func TestHistoryImportOwnCSV(t *testing.T) {
	e, _ := newHIEnv(t)
	file := "Left,Arrived,Miles driven\n2026-03-01T08:00:00Z,2026-03-01T08:30:00Z,20.5\n2026-03-02T08:00:00Z,2026-03-02T09:00:00Z,40\n"
	form := e.form("rv-hi-a", map[string]string{"source": "csv", "kind": "drives"})

	ask := e.post(e.uid, "/api/import/preview", form, file)
	if ask.Code != 422 || hiJSON(t, ask)["code"] != "need_columns" {
		t.Fatalf("no picks = %d %s", ask.Code, ask.Body)
	}
	form["columns"] = `{"start":0,"end":1,"distance":2}`
	pv := e.post(e.uid, "/api/import/preview", form, file)
	p := hiJSON(t, pv)
	if pv.Code != 200 || p["new_drives"] != 2.0 {
		t.Fatalf("preview %d %s", pv.Code, pv.Body)
	}
	// These times carry their zone, so the preview names none.
	if tz := p["assumptions"].(map[string]any)["tz"]; tz != "" {
		t.Errorf("tz = %v for times with an offset", tz)
	}
	form["sha256"] = p["sha256"].(string)

	other := map[string]string{}
	for k, v := range form {
		other[k] = v
	}
	other["columns"] = `{"start":1,"end":1,"distance":2}`
	if rec := e.post(e.uid, "/api/import/commit", other, file); rec.Code != 409 || hiJSON(t, rec)["code"] != "preview_stale" {
		t.Errorf("other picks than the preview's = %d %s", rec.Code, rec.Body)
	}

	cm := e.post(e.uid, "/api/import/commit", form, file)
	if cm.Code != 200 || !strings.Contains(cm.Body.String(), `"type":"done"`) {
		t.Fatalf("commit %d %s", cm.Code, cm.Body)
	}
	const stored = `SELECT count(*) FROM drives WHERE user_id = $1 AND source = 'csv_import'`
	if n := e.count(stored, e.uid); n != 2 {
		t.Fatalf("drives stored = %d", n)
	}
	// The file had no battery columns: nothing is saved for them, not 0%.
	if n := e.count(stored+` AND start_soc_pct IS NULL AND end_soc_pct IS NULL`, e.uid); n != 2 {
		t.Errorf("drives stored without a battery level = %d", n)
	}
	var id string
	if err := e.pool.QueryRow(`SELECT id FROM imports WHERE user_id = $1`, e.uid).Scan(&id); err != nil {
		t.Fatal(err)
	}
	if rec := e.undo(e.uid, id); rec.Code != 200 || e.count(stored, e.uid) != 0 {
		t.Errorf("undo = %d %s", rec.Code, rec.Body)
	}
}

func (e *hiEnv) undo(uid uuid.UUID, id string) *httptest.ResponseRecorder {
	return e.send(uid, httptest.NewRequest(http.MethodPost, "https://rivolt.dev/api/imports/"+id+"/undo", nil))
}
