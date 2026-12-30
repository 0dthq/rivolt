package histimport

import (
	"slices"
	"sort"
)

// A CSV of the user's own: they say which column is which, so there are no aliases to match. The fields and their dimensions are TezLab's.

// csvBase is the fields of a kind of row: "drives" or "charges".
func csvBase(kind string) (Format, bool) {
	switch kind {
	case "drives":
		return TezLabDrives, true
	case "charges":
		return TezLabCharges, true
	}
	return Format{}, false
}

var suggestAlso = map[string][]string{
	FStart:       {"starttime", "startedat", "starttimestamp", "startdatetime"},
	FEnd:         {"endtime", "endedat", "endtimestamp", "enddatetime"},
	FStartSoC:    {"startsocpct", "startbatterypct", "batterystartlevel"},
	FEndSoC:      {"endsocpct", "endbatterypct", "batteryendlevel"},
	FEnergyAdded: {"totalenergy", "energyaddedtotal", "kwhadded"},
	FCost:        {"costtotal", "amount"},
}

// PickedField is one field a user can give a column to.
type PickedField struct {
	Name     string `json:"name"`
	Required bool   `json:"required"`
}

// CSVChoices lists the fields of a kind and, for each the header's names suggest, the column to start the picker on.
func CSVChoices(kind string, header []string) (fields []PickedField, suggested map[string]string, ok bool) {
	base, ok := csvBase(kind)
	if !ok {
		return nil, nil, false
	}
	suggested = map[string]string{}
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
		if f.Name == FVehicle {
			continue
		}
		fields = append(fields, PickedField{Name: f.Name, Required: f.Required})
		if c, found := cols[f.Name]; found {
			suggested[f.Name] = header[c.idx]
		}
	}
	return fields, suggested, true
}

// CSVFormat reads the columns the user picked: field name to the header's exact text.
func CSVFormat(kind string, pick map[string]string) (Format, bool) {
	base, ok := csvBase(kind)
	if !ok {
		return Format{}, false
	}
	base.Source, base.Pick = "csv_import", pick
	return base, true
}

// resolvePicked matches fields to the user's columns. A required field with no column, or one the file does not have, refuses the file.
func resolvePicked(header []string, f Format) (map[string]column, error) {
	cols := map[string]column{}
	var missing []string
	for _, fld := range f.Fields {
		want := f.Pick[fld.Name]
		for i, h := range header {
			if want != "" && h == want {
				_, unit := splitHeader(h)
				cols[fld.Name] = column{idx: i, unit: unit, f: fld}
				break
			}
		}
		if _, ok := cols[fld.Name]; !ok && (fld.Required || want != "") {
			missing = append(missing, fld.Name)
		}
	}
	if len(missing) > 0 {
		sort.Strings(missing)
		return nil, &MissingColumnsError{Missing: missing, Header: append([]string(nil), header...)}
	}
	return cols, nil
}
