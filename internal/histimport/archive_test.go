package histimport

import (
	"archive/zip"
	"bytes"
	"errors"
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
	tb, err := OpenArchiveEntry(data, "drives.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"began", "ended", "trip.km", "extra"}; !reflect.DeepEqual(tb.Header(), want) {
		t.Fatalf("header %v", tb.Header())
	}
	f, _ := CSVFormat("drives", map[string]string{"start": "began", "end": "ended", "distance": "trip.km"})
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
	if _, err := OpenArchiveEntry(long, "a.jsonl"); !errors.Is(err, ErrTooBig) {
		t.Fatalf("a line over the cap: %v", err)
	}
	if _, err := OpenArchiveEntry(long, "../a.jsonl"); err == nil {
		t.Fatal("a name the ZIP does not hold")
	}
}
