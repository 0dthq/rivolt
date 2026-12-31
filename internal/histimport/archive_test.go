package histimport

import (
	"archive/zip"
	"bytes"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"
)

func archiveOf(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var b bytes.Buffer
	w := zip.NewWriter(&b)
	for n, body := range files {
		f, err := w.Create(n)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = f.Write([]byte(body))
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func TestArchiveOfJSONLines(t *testing.T) {
	data := archiveOf(t, map[string]string{
		"README.txt": "made up",
		"drives.jsonl": `{"began":"2026-04-13T16:00:00Z","ended":"2026-04-13T16:30:00Z","trip":{"km":16.09344},"tags":["a"]}` + "\n\n" +
			`{"ended":"2026-04-14T16:30:00Z","began":"2026-04-14T16:00:00Z","trip":{"km":null},"extra":true}` + "\n",
	})
	names, err := ArchiveEntries(data)
	if err != nil || !reflect.DeepEqual(names, []string{"drives.jsonl"}) {
		t.Fatalf("%v %v", names, err)
	}
	tb, err := OpenArchiveEntry(data, 0)
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"began", "ended", "trip.km", "extra"}; !reflect.DeepEqual(tb.Header(), want) {
		t.Fatalf("header %v", tb.Header())
	}
	f, _ := CSVFormat("drives", map[string]int{"start": 0, "end": 1, "distance": 2})
	r, err := Parse(tb, f, Options{DistanceUnit: "km", Now: time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC)})
	if err != nil || len(r.Drives) != 1 || r.Drives[0].DistanceMi < 9.99 || r.Drives[0].DistanceMi > 10.01 {
		t.Fatalf("%+v %v", r, err)
	}
}

func TestArchiveLimits(t *testing.T) {
	if _, err := ArchiveEntries(archiveOf(t, map[string]string{"notes.txt": "x"})); err == nil {
		t.Fatal("nothing to read")
	}
	if _, err := ArchiveEntries([]byte("not a zip")); err == nil {
		t.Fatal("not a zip")
	}
	long := archiveOf(t, map[string]string{"a.jsonl": `{"a":"` + strings.Repeat("x", maxJSONLine) + `"}`})
	if _, err := OpenArchiveEntry(long, 0); !errors.Is(err, ErrTooBig) {
		t.Fatalf("a line over the cap: %v", err)
	}
	if _, err := OpenArchiveEntry(long, 1); err == nil {
		t.Fatal("a number the ZIP does not hold")
	}
}

// Nested fields are offered one level down, no deeper.
func TestJSONLinesNestOneLevel(t *testing.T) {
	tb, err := OpenArchiveEntry(archiveOf(t, map[string]string{"a.jsonl": `{"start":"x","energy":{"kwh":1,"cost":{"usd":2}}}`}), 0)
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(tb.Header(), " "); got != "energy.kwh start" {
		t.Fatalf("columns %q", got)
	}
}

func TestArchiveCountAndSizeLimits(t *testing.T) {
	many := map[string]string{}
	for i := range maxPickEntries + 1 {
		many[fmt.Sprintf("%d.csv", i)] = "a\n1\n"
	}
	if _, err := ArchiveEntries(archiveOf(t, many)); !errors.Is(err, ErrTooManyFiles) {
		t.Fatalf("too many files: %v", err)
	}
	// An entry that says it unpacks over the cap is refused before it is read.
	var b bytes.Buffer
	w := zip.NewWriter(&b)
	if _, err := w.CreateRaw(&zip.FileHeader{Name: "big.csv", Method: zip.Store, UncompressedSize64: maxArchiveBytes + 1}); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := OpenArchiveEntry(b.Bytes(), 0); !errors.Is(err, ErrTooBig) {
		t.Fatalf("too big unpacked: %v", err)
	}
}

// One key too long to offer loses only itself, and the columns come out in the same order every time. A byte order mark is not data.
func TestJSONLinesColumnsAreStable(t *testing.T) {
	line := "\ufeff{\"" + strings.Repeat("k", maxEntryName+1) + "\":1,\"d\":1,\"c\":1,\"b\":1,\"a\":1}"
	data := archiveOf(t, map[string]string{"a.jsonl": line})
	for range 20 {
		tb, err := OpenArchiveEntry(data, 0)
		if err != nil {
			t.Fatal(err)
		}
		if got := strings.Join(tb.Header(), " "); got != "a b c d" {
			t.Fatalf("columns %q", got)
		}
	}
}

func TestOtherSpellingsAreSuggested(t *testing.T) {
	_, got, _ := CSVChoices("charges", []string{"started.at", "ended_at", "total_energy"})
	if want := map[string]int{FStart: 0, FEnd: 1, FEnergyAdded: 2}; !reflect.DeepEqual(got, want) {
		t.Fatalf("suggested %v", got)
	}
}

// A time without a zone must be reported, so the preview names the zone it was read in; one with its own zone must not.
func TestLocalTimesAreReported(t *testing.T) {
	f, _ := CSVFormat("drives", map[string]int{"start": 0, "end": 1, "distance": 2})
	for row, want := range map[string]bool{
		"2026-04-13 16:00:00,2026-04-13 16:30:00,5":   true,
		"2026-04-13T16:00:00Z,2026-04-13T16:30:00Z,5": false,
	} {
		tb, err := OpenCSV(strings.NewReader("a,b,c\n" + row + "\n"))
		if err != nil {
			t.Fatal(err)
		}
		r, err := Parse(tb, f, Options{DistanceUnit: "mi", Location: time.UTC, Now: time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC)})
		if err != nil || r.Report.LocalTimes != want {
			t.Errorf("%s: local %v, want %v (%v)", row, r.Report.LocalTimes, want, err)
		}
	}
}
