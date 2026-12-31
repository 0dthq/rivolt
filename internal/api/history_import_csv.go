package api

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/apohor/rivolt/internal/histimport"
)

// csvSource is a CSV of the user's own, one file of drives or of charges, with the columns they picked.
const csvSource = "csv"

const csvMaxHeader = 200

const nothingFits = "We couldn't find drives or charges in this file."

// readCSVChoices takes the kind and the column picks. With no picks yet it answers with the file's header for the picker and returns false.
func readCSVChoices(w http.ResponseWriter, req *importRequest, fields map[string]string) bool {
	if len(req.files) != 1 || req.files[0].ext() == "xlsx" {
		importError(w, http.StatusBadRequest, "bad_upload", "Add one CSV file or one ZIP at a time.")
		return false
	}
	kind := fields["kind"]
	if _, _, ok := histimport.CSVChoices(kind, nil); !ok {
		importError(w, http.StatusBadRequest, "bad_kind", "Say whether the file holds drives or charges.")
		return false
	}
	var pick map[string]int
	if v := fields["columns"]; v != "" {
		if err := json.Unmarshal([]byte(v), &pick); err != nil {
			importError(w, http.StatusBadRequest, "bad_columns", "The column choices could not be read.")
			return false
		}
	}
	if req.files[0].ext() == "zip" {
		entries, err := histimport.ArchiveEntries(req.files[0].data)
		if err != nil {
			archiveError(w, err, nothingFits)
			return false
		}
		req.files[0].entry = fields["entry"]
		if i, err := strconv.Atoi(req.files[0].entry); err != nil || i < 0 || i >= len(entries) {
			req.files[0].entry = ""
			writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"error": "Say which file in the ZIP to read.", "code": "need_columns",
				"entries": entries, "columns": []string{}, "fields": []string{}, "suggested": map[string]string{}})
			return false
		}
	}
	if len(pick) == 0 {
		t, err := openTable(req.files[0])
		if err != nil {
			archiveError(w, err, "That file could not be read.")
			return false
		}
		header := t.Header()
		if len(header) > csvMaxHeader {
			header = header[:csvMaxHeader]
		}
		examples, hasTimes := histimport.Sample(t, len(header))
		if !hasTimes {
			// Dates in a form we don't read land here too, so say what was looked for.
			importError(w, http.StatusUnprocessableEntity, "bad_file", strings.TrimSuffix(nothingFits, ".")+": no date and time we can read, like 2026-03-02 08:14.")
			return false
		}
		list, suggested, _ := histimport.CSVChoices(kind, header)
		var entries []string
		if req.files[0].entry != "" {
			entries, _ = histimport.ArchiveEntries(req.files[0].data)
		}
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"error": "Say which column is which.", "code": "need_columns",
			"entries": entries, "columns": header, "examples": examples, "fields": list, "suggested": suggested})
		return false
	}
	fm, _ := histimport.CSVFormat(kind, pick)
	req.formats = []histimport.Format{fm}
	// The same file read another way is another import: one file may hold both drives and charges.
	canon, _ := json.Marshal(pick) // map keys are sorted
	sum := sha256.Sum256([]byte(req.sha + "\n" + req.files[0].entry + "\n" + kind + "\n" + string(canon)))
	req.sha = hex.EncodeToString(sum[:])
	return true
}

// archiveError answers for a file that would not open: over a limit says so, anything else gets msg.
func archiveError(w http.ResponseWriter, err error, msg string) {
	switch {
	case errors.Is(err, histimport.ErrTooManyFiles):
		importError(w, http.StatusUnprocessableEntity, "bad_file", "That ZIP has more than 100 files. Put the one you want in its own ZIP.")
	case errors.Is(err, histimport.ErrTooBig):
		pf := failureOf(err)
		importError(w, pf.status, pf.code, pf.msg)
	default:
		importError(w, http.StatusUnprocessableEntity, "bad_file", msg)
	}
}
