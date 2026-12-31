package histimport

import (
	"archive/zip"
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"path"
	"sort"
	"strings"
)

// A user's own copy of their data as a ZIP of CSV or JSON Lines files. Everything is read from the uploaded bytes in memory: no entry is
// written anywhere, so an entry's name is only ever a label.

const (
	maxEntryName    = 200
	maxJSONLine     = 256 << 10
	maxJSONDepth    = 2 // "outer.inner"
	maxPickEntries  = 100
	maxArchiveBytes = 100 << 20 // one entry, unpacked: twice the upload cap; a hostile 200 MB took 18 s of CPU to decode
)

var errNotArchive = errors.New("histimport: not a readable ZIP of CSV or JSON Lines files")

// ErrTooManyFiles: the ZIP holds more readable files than the picker lists.
var ErrTooManyFiles = errors.New("histimport: too many files in the ZIP")

func pickable(name string) bool {
	switch strings.ToLower(path.Ext(name)) {
	case ".csv", ".jsonl", ".ndjson":
		return !strings.HasPrefix(path.Base(name), ".") && len(name) <= maxEntryName
	}
	return false
}

func openArchive(data []byte) (*zip.Reader, error) {
	src := bytes.NewReader(data)
	if err := checkZipDirectory(src, int64(len(data))); err != nil {
		if errors.Is(err, ErrTooBig) {
			return nil, err
		}
		return nil, errNotArchive
	}
	zr, err := zip.NewReader(src, int64(len(data)))
	if err != nil {
		return nil, errNotArchive
	}
	return zr, nil
}

// archiveFiles is the ZIP's readable files in name order; files of one name keep their order, so a number names one file.
func archiveFiles(data []byte) ([]*zip.File, error) {
	zr, err := openArchive(data)
	if err != nil {
		return nil, err
	}
	var out []*zip.File
	for _, f := range zr.File {
		if pickable(f.Name) {
			out = append(out, f)
		}
	}
	if len(out) == 0 {
		return nil, errNotArchive
	}
	if len(out) > maxPickEntries {
		return nil, ErrTooManyFiles
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

// ArchiveEntries lists the names of the files of a ZIP that can be read.
func ArchiveEntries(data []byte) ([]string, error) {
	files, err := archiveFiles(data)
	if err != nil {
		return nil, err
	}
	out := make([]string, len(files))
	for i, f := range files {
		out[i] = f.Name
	}
	return out, nil
}

// OpenArchiveEntry reads one file of the ZIP, by its number in ArchiveEntries, as a table.
func OpenArchiveEntry(data []byte, i int) (Table, error) {
	files, err := archiveFiles(data)
	if err != nil {
		return nil, err
	}
	if i < 0 || i >= len(files) {
		return nil, errNotArchive
	}
	f := files[i]
	if f.UncompressedSize64 > maxArchiveBytes {
		return nil, ErrTooBig
	}
	open := func() (io.Reader, error) {
		rc, err := f.Open()
		if err != nil {
			return nil, errNotArchive
		}
		return &capReader{r: rc, left: maxArchiveBytes}, nil
	}
	if strings.EqualFold(path.Ext(f.Name), ".csv") {
		r, err := open()
		if err != nil {
			return nil, err
		}
		return OpenCSV(r)
	}
	return openJSONL(open)
}

// jsonTable turns JSON Lines into a table. The columns are the keys found in the file, nested objects as "outer.inner"; lists are left out.
type jsonTable struct {
	sc     *bufio.Scanner
	header []string
	col    map[string]int
	rows   int
}

// openJSONL reads the file twice: once for every key, then for the rows.
func openJSONL(open func() (io.Reader, error)) (Table, error) {
	scan := func() (*bufio.Scanner, error) {
		r, err := open()
		if err != nil {
			return nil, err
		}
		sc := bufio.NewScanner(r)
		sc.Buffer(make([]byte, 64<<10), maxJSONLine)
		return sc, nil
	}
	sc, err := scan()
	if err != nil {
		return nil, err
	}
	t := &jsonTable{col: map[string]int{}}
	first := &jsonTable{sc: sc}
	for {
		rec, err := first.record()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, err
		}
		keys := make([]string, 0, len(rec))
		for k := range rec {
			if _, ok := t.col[k]; !ok {
				keys = append(keys, k)
			}
		}
		sort.Strings(keys)
		for _, k := range keys {
			if len(t.header) >= MaxCols {
				return nil, ErrTooBig
			}
			t.col[k] = len(t.header)
			t.header = append(t.header, strings.Clone(k))
		}
	}
	if len(t.header) == 0 {
		return nil, errNotArchive
	}
	if t.sc, err = scan(); err != nil {
		return nil, err
	}
	return t, nil
}

// record is the next line's fields as text, or io.EOF.
func (t *jsonTable) record() (map[string]string, error) {
	for t.sc.Scan() {
		line := bytes.TrimSpace(bytes.TrimPrefix(t.sc.Bytes(), []byte("\ufeff")))
		if len(line) == 0 {
			continue
		}
		if t.rows++; t.rows > MaxRows {
			return nil, ErrTooBig
		}
		dec := json.NewDecoder(bytes.NewReader(line))
		dec.UseNumber()
		var obj map[string]any
		if err := dec.Decode(&obj); err != nil {
			return nil, errNotArchive
		}
		out := map[string]string{}
		flatten(out, "", obj, 1)
		return out, nil
	}
	if err := t.sc.Err(); err != nil {
		if errors.Is(err, bufio.ErrTooLong) {
			return nil, ErrTooBig
		}
		return nil, err
	}
	return nil, io.EOF
}

func flatten(out map[string]string, prefix string, obj map[string]any, depth int) {
	// In key order: the columns are picked by number, so the same file must give the same columns every time.
	keys := make([]string, 0, len(obj))
	for k := range obj {
		if len(k) <= maxEntryName {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	for _, k := range keys {
		if len(out) > MaxCols {
			return
		}
		name := prefix + k
		switch x := obj[k].(type) {
		case map[string]any:
			if depth < maxJSONDepth {
				flatten(out, name+".", x, depth+1)
			}
		case string:
			out[name] = x
		case json.Number:
			out[name] = x.String()
		case bool:
			out[name] = "false"
			if x {
				out[name] = "true"
			}
		case nil:
			out[name] = ""
		}
	}
}

func (t *jsonTable) Header() []string { return t.header }

func (t *jsonTable) Next() ([]string, error) {
	rec, err := t.record()
	if err != nil {
		return nil, err
	}
	row := make([]string, len(t.header))
	for k, v := range rec {
		if i, ok := t.col[k]; ok {
			row[i] = v
		}
	}
	return row, nil
}
