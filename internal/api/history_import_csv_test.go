package api

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/apohor/rivolt/internal/histimport"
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
	pick := `{"start":0,"end":1,"distance":2}`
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
	readCSVChoices(httptest.NewRecorder(), bad, map[string]string{"kind": "drives", "columns": strings.Replace(pick, `"start":0`, `"start":9`, 1)})
	if _, fail := bad.parse(time.Now()); fail == nil || fail.code != "unknown_columns" {
		t.Fatalf("%+v", fail)
	}
}

// No cost is stored from an import, so none is offered; a file of two cars is asked about.
func TestOwnCSVOffersNoCostAndAsksWhichVehicle(t *testing.T) {
	for _, kind := range []string{"drives", "charges"} {
		offered, _, _ := histimport.CSVChoices(kind, []string{"Car"})
		if !slices.ContainsFunc(offered, func(f histimport.PickedField) bool { return f.Name == "vehicle" }) {
			t.Errorf("%s: vehicle is not offered", kind)
		}
	}
	list, _, _ := histimport.CSVChoices("charges", []string{"Cost", "Currency"})
	for _, f := range list {
		if f.Name == "cost" || f.Name == "currency" {
			t.Errorf("%s is offered", f.Name)
		}
	}
	file := []importFile{{name: "two.csv", data: []byte("Left,Arrived,Miles,Car\n2026-04-13T16:02:09Z,2026-04-13T16:32:09Z,10,A\n2026-04-14T16:02:09Z,2026-04-14T16:32:09Z,10,B\n")}}
	req := &importRequest{files: file, sha: combinedSHA(file)}
	if !readCSVChoices(httptest.NewRecorder(), req, map[string]string{"kind": "drives", "columns": `{"start":0,"end":1,"distance":2,"vehicle":3}`}) {
		t.Fatal("refused")
	}
	if _, fail := req.parse(time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC)); fail == nil || fail.code != "need_choice" || len(fail.vehicles) != 2 {
		t.Fatalf("%+v", fail)
	}
}

// The column step shows the file's first filled value under each choice, so a wrong column is noticed.
func TestOwnCSVGivesAnExamplePerColumn(t *testing.T) {
	file := []importFile{{name: "a.csv", data: []byte("Left,Note,Miles\n2026-04-13T16:02:09Z,,22.8\n2026-04-14T16:02:09Z,home,9\n")}}
	w := httptest.NewRecorder()
	readCSVChoices(w, &importRequest{files: file, sha: "x"}, map[string]string{"kind": "drives"})
	if !strings.Contains(w.Body.String(), `"examples":["2026-04-13T16:02:09Z","home","22.8"]`) {
		t.Fatal(w.Body.String())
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
	if _, ok, body := ask(map[string]string{"kind": "charges", "entry": "0"}); ok || !strings.Contains(body, `"added.kwh"`) {
		t.Fatalf("want the columns: %s", body)
	}
	req, ok, body := ask(map[string]string{"kind": "charges", "entry": "0", "columns": `{"start":1,"end":2,"energy_added":0}`})
	if !ok {
		t.Fatal(body)
	}
	req.opts.EnergyUnit = "kwh"
	p, fail := req.parse(time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC))
	if fail != nil || len(p.charges) != 1 || p.charges[0].EnergyAddedKWh != 12.5 {
		t.Fatalf("%+v %+v", fail, p)
	}
}

// A file with no times in it cannot be drives or charges: say so instead of an empty or useless picker.
func TestOwnFileWithNothingThatFits(t *testing.T) {
	var b bytes.Buffer
	zw := zip.NewWriter(&b)
	_, _ = zw.Create("copy/readme.txt")
	_ = zw.Close()
	for _, f := range []importFile{{name: "names.csv", data: []byte("Left,Arrived\n02.03.2026 16:02,02.03.2026 16:30\n")}, {name: "copy.zip", data: b.Bytes()}} {
		w := httptest.NewRecorder()
		if readCSVChoices(w, &importRequest{files: []importFile{f}, sha: "x"}, map[string]string{"kind": "drives"}) {
			t.Fatalf("%s: accepted", f.name)
		}
		if !strings.Contains(w.Body.String(), "find drives or charges in this file") || (f.name == "names.csv") != strings.Contains(w.Body.String(), "like 2026-03-02 08:14") {
			t.Errorf("%s: %s", f.name, w.Body)
		}
	}
}
