package api

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestOwnCSVPicksItsColumns(t *testing.T) {
	file := []importFile{{name: "mine.csv", data: []byte("Left,Arrived,How far (km),Note\n2026-04-13T16:02:09+00:00,2026-04-13T16:32:09+00:00,16.09344,x\n")}}
	req := &importRequest{files: file, sha: combinedSHA(file)}
	w := httptest.NewRecorder()
	if readCSVChoices(w, req, map[string]string{"kind": "drives"}) {
		t.Fatal("no columns picked yet")
	}
	var ask struct {
		Code    string
		Columns []string
	}
	if err := json.Unmarshal(w.Body.Bytes(), &ask); err != nil || ask.Code != "need_columns" || len(ask.Columns) != 4 {
		t.Fatalf("%s", w.Body)
	}
	pick := `{"start":"Left","end":"Arrived","distance":"How far (km)"}`
	if !readCSVChoices(httptest.NewRecorder(), req, map[string]string{"kind": "drives", "columns": pick}) {
		t.Fatal("refused")
	}
	p, fail := req.parse(time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC))
	if fail != nil || len(p.drives) != 1 || p.drives[0].DistanceMi < 9.99 || p.drives[0].DistanceMi > 10.01 || p.drives[0].Source != "csv_import" {
		t.Fatalf("%+v %+v", fail, p)
	}
	if req.sha == combinedSHA(file) {
		t.Fatal("the hash must cover the picks")
	}
	// A column the file does not have refuses it.
	bad := &importRequest{files: file, sha: combinedSHA(file)}
	readCSVChoices(httptest.NewRecorder(), bad, map[string]string{"kind": "drives", "columns": strings.Replace(pick, "Left", "Gone", 1)})
	if _, fail := bad.parse(time.Now()); fail == nil || fail.code != "unknown_columns" {
		t.Fatalf("%+v", fail)
	}
}

func TestOwnZIPAsksForItsFileThenItsColumns(t *testing.T) {
	var b bytes.Buffer
	zw := zip.NewWriter(&b)
	f, _ := zw.Create("copy/charges.jsonl")
	_, _ = f.Write([]byte(`{"began":"2026-04-13T16:00:00Z","ended":"2026-04-13T17:00:00Z","added":{"kwh":12.5}}` + "\n"))
	_ = zw.Close()
	file := []importFile{{name: "copy.zip", data: b.Bytes()}}
	ask := func(fields map[string]string) (*importRequest, bool, string) {
		req := &importRequest{files: append([]importFile(nil), file...), sha: combinedSHA(file)}
		w := httptest.NewRecorder()
		return req, readCSVChoices(w, req, fields), w.Body.String()
	}
	if _, ok, body := ask(map[string]string{"kind": "charges"}); ok || !strings.Contains(body, `"copy/charges.jsonl"`) {
		t.Fatalf("want the entries: %s", body)
	}
	if _, ok, body := ask(map[string]string{"kind": "charges", "entry": "copy/charges.jsonl"}); ok || !strings.Contains(body, `"added.kwh"`) {
		t.Fatalf("want the columns: %s", body)
	}
	req, ok, body := ask(map[string]string{"kind": "charges", "entry": "copy/charges.jsonl", "columns": `{"start":"began","end":"ended","energy_added":"added.kwh"}`})
	if !ok {
		t.Fatal(body)
	}
	req.opts.EnergyUnit = "kwh"
	p, fail := req.parse(time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC))
	if fail != nil || len(p.charges) != 1 || p.charges[0].EnergyAddedKWh != 12.5 {
		t.Fatalf("%+v %+v", fail, p)
	}
}
