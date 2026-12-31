package histimport

import (
	"slices"
	"sort"
	"strings"
	"time"
)

// A CSV of the user's own: they say which column is which, so there are no aliases to match. The fields and their dimensions are TezLab's.

// csvBase is the fields of a kind of row: "drives" or "charges". Cost and currency are not offered: an import stores no cost, and a
// picked cost column with a currency sign would refuse the whole file.
func csvBase(kind string) (Format, bool) {
	var f Format
	switch kind {
	case "drives":
		f = TezLabDrives
	case "charges":
		f = TezLabCharges
	default:
		return Format{}, false
	}
	f.Fields = slices.DeleteFunc(slices.Clone(f.Fields), func(x Field) bool { return x.Name == FCost || x.Name == FCurrency })
	return f, true
}

var suggestAlso = map[string][]string{
	FStart:       {"starttime", "startedat", "starttimestamp", "startdatetime"},
	FEnd:         {"endtime", "endedat", "endtimestamp", "enddatetime"},
	FStartSoC:    {"startsocpct", "startbatterypct", "batterystartlevel"},
	FEndSoC:      {"endsocpct", "endbatterypct", "batteryendlevel"},
	FEnergyAdded: {"totalenergy", "energyaddedtotal", "kwhadded"},
}

// PickedField is one field a user can give a column to.
type PickedField struct {
	Name     string `json:"name"`
	Required bool   `json:"required"`
}

// CSVChoices lists the fields of a kind and, for each the header's names suggest, the column to start the picker on.
func CSVChoices(kind string, header []string) (fields []PickedField, suggested map[string]int, ok bool) {
	base, ok := csvBase(kind)
	if !ok {
		return nil, nil, false
	}
	suggested = map[string]int{}
	optional := base
	optional.Fields = append([]Field(nil), base.Fields...)
	for i := range optional.Fields {
		optional.Fields[i].Required = false
	}
	cols, _ := resolve(header, optional)
	// Spellings only good enough to suggest: the person sees each one and can change it.
	for name, spellings := range suggestAlso {
		if _, have := cols[name]; have {
			continue
		}
		for i, h := range header {
			// A nested key ("start.lat") reads the same as "start lat".
			if base, unit := splitHeader(h); slices.Contains(spellings, base) {
				cols[name] = column{idx: i, unit: unit}
				break
			}
		}
	}
	for _, f := range base.Fields {
		fields = append(fields, PickedField{Name: f.Name, Required: f.Required})
		if c, found := cols[f.Name]; found {
			suggested[f.Name] = c.idx
		}
	}
	return fields, suggested, true
}

// CSVFormat reads the columns the user picked: field name to the column's number, from 0. By number, two columns of one name stay two and
// a header that is not UTF-8 is still found.
func CSVFormat(kind string, pick map[string]int) (Format, bool) {
	base, ok := csvBase(kind)
	if !ok {
		return Format{}, false
	}
	base.Source, base.Pick = "csv_import", pick
	return base, true
}

// Sample reads the first rows of a file for the picker: each column's first filled value, and whether any value is a time. Without one a
// file is neither drives nor charges. It consumes rows.
func Sample(t Table, columns int) (examples []string, hasTimes bool) {
	examples = make([]string, columns)
	for range 50 {
		row, err := t.Next()
		if err != nil {
			break
		}
		for i, cell := range row {
			if !hasTimes {
				_, _, err := parseTime(cell, time.UTC)
				hasTimes = err == nil
			}
			if i < columns && examples[i] == "" {
				examples[i] = truncate(strings.TrimSpace(cell), 60)
			}
		}
	}
	return examples, hasTimes
}

// truncate cuts at a rune boundary; the copy lets the row's own memory go.
func truncate(s string, n int) string {
	for i := range s {
		if i >= n {
			return strings.Clone(s[:i])
		}
	}
	return strings.Clone(s)
}

// resolvePicked matches fields to the user's columns. A required field with no column, or one the file does not have, refuses the file.
func resolvePicked(header []string, f Format) (map[string]column, error) {
	cols := map[string]column{}
	var missing []string
	for _, fld := range f.Fields {
		i, picked := f.Pick[fld.Name]
		if picked && i >= 0 && i < len(header) {
			_, unit := splitHeader(header[i])
			cols[fld.Name] = column{idx: i, unit: unit, f: fld}
		} else if picked || fld.Required {
			missing = append(missing, fld.Name)
		}
	}
	if len(missing) > 0 {
		sort.Strings(missing)
		return nil, &MissingColumnsError{Missing: missing, Header: append([]string(nil), header...)}
	}
	return cols, nil
}
