package api

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/drives"
	"github.com/apohor/rivolt/internal/electrafi"
	"github.com/apohor/rivolt/internal/histfloor"
	"github.com/apohor/rivolt/internal/imports"
)

// handlePreviewElectrafi reads the files POST /api/import/electrafi would take and says what that import would add, in the shape of
// POST /api/import/preview. Nothing is written. One unreadable file refuses them all, so the person fixes it before anything is saved.
// The files go one by one on commit, so a session an earlier file brings is counted as already there in a later one.
func handlePreviewElectrafi(d Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !sameSite(w, r) {
			return
		}
		defer removeUploadedFiles(r)
		up, ok := readElectrafiUpload(w, r, d)
		if !ok {
			return
		}
		ctx := up.r.Context()
		is, err := imports.New(d.DB, up.uid)
		if err != nil {
			serverError(w, r, "history import", err)
			return
		}
		pl := &plan{}
		resp := map[string]any{"source": "electrafi"}
		var hashes []importFile
		rows, badRows, existing, live := 0, 0, 0, 0
		unreadable := []map[string]any{}
		var seenDrives, seenCharges []span
		for _, fh := range up.files {
			f, err := fh.Open()
			if err != nil {
				serverError(w, r, "history import", err)
				return
			}
			sum := sha256.New()
			if _, err = io.Copy(sum, f); err == nil {
				_, err = f.Seek(0, io.SeekStart)
			}
			if err != nil {
				_ = f.Close()
				serverError(w, r, "history import", err)
				return
			}
			sha := hex.EncodeToString(sum.Sum(nil))
			hashes = append(hashes, importFile{data: []byte(sha)})
			var dup *imports.AlreadyImported
			if err := is.Check(ctx, electrafiBatchSource, sha); errors.As(err, &dup) {
				_ = f.Close()
				if resp["already_imported"] == nil {
					resp["already_imported"] = map[string]any{"id": dup.ID, "at": dup.At}
				}
				continue
			} else if err != nil {
				_ = f.Close()
				serverError(w, r, "history import", err)
				return
			}
			var fileDrives []drives.Drive
			var fileCharges []charges.Charge
			up.imp.Plan = func(ds []drives.Drive, cs []charges.Charge) { fileDrives, fileCharges = ds, cs }
			res, err := up.imp.ImportReader(ctx, fh.Filename, f)
			_ = f.Close() // read-only upload
			if err != nil {
				refuseElectrafiPreview(w, r, d, fh.Filename, err)
				return
			}
			rows += res.Rows
			badRows += res.SkippedRows
			if len(res.SkippedLines) > 0 {
				unreadable = append(unreadable, map[string]any{"file": fh.Filename, "lines": res.SkippedLines})
			}
			live += res.SkippedLive
			existing += res.SkippedExisting
			var newDrives, newCharges []span
			for _, v := range fileDrives {
				sp := span{v.StartedAt, v.EndedAt}
				if coveredByAny(seenDrives, sp) {
					existing++
					continue
				}
				pl.drives, newDrives = append(pl.drives, v), append(newDrives, sp)
			}
			for _, v := range fileCharges {
				sp := span{v.StartedAt, v.EndedAt}
				if coveredByAny(seenCharges, sp) {
					existing++
					continue
				}
				pl.charges, newCharges = append(pl.charges, v), append(newCharges, sp)
			}
			seenDrives, seenCharges = append(seenDrives, newDrives...), append(seenCharges, newCharges...)
		}
		var first, last time.Time
		for _, sp := range append(seenDrives, seenCharges...) {
			if first.IsZero() || sp.start.Before(first) {
				first = sp.start
			}
			if sp.end.After(last) {
				last = sp.end
			}
		}
		skipped := map[string]int{}
		for k, n := range map[string]int{skipLive: live, skipExisting: existing, "unreadable_rows": badRows} {
			if n > 0 {
				skipped[k] = n
			}
		}
		warnings := []string{}
		if !first.IsZero() {
			if below, err := histfloor.Below(ctx, d.DB, up.uid, first); err == nil && below {
				warnings = append(warnings, "brings_back_deleted_history")
			}
		}
		sort.Slice(hashes, func(i, j int) bool { return string(hashes[i].data) < string(hashes[j].data) })
		resp["sha256"] = combinedSHA(hashes)
		resp["first"], resp["last"], resp["rows"] = first, last, rows
		resp["new_drives"], resp["new_charges"] = len(pl.drives), len(pl.charges)
		resp["skipped"], resp["warnings"], resp["sample"] = skipped, warnings, pl.sample()
		resp["assumptions"] = map[string]any{"tz": up.tz}
		resp["unreadable"] = unreadable
		writeJSON(w, http.StatusOK, resp)
	}
}

// refuseElectrafiPreview names what is wrong with a file. The commit never sees it, so it is counted here as an attempt refused.
func refuseElectrafiPreview(w http.ResponseWriter, r *http.Request, d Deps, name string, err error) {
	reason, code, msg := "parse", "bad_file", fmt.Sprintf("%s could not be read as an ElectraFi export. Nothing was imported.", name)
	var mc *electrafi.MissingColumnError
	if errors.As(err, &mc) {
		reason, code = "unknown_header", "unknown_columns"
		msg = fmt.Sprintf("%s has no %q column, so it is not an ElectraFi export we can read. Nothing was imported.", name, mc.Column)
	} else if !strings.HasPrefix(err.Error(), "read header") {
		// Anything else failed while reading what is already stored, not in the file.
		serverError(w, r, "history import", err)
		return
	}
	if d.Metrics != nil {
		d.Metrics.HistoryImportAttempts.WithLabelValues(electrafiMetricSource).Inc()
	}
	electrafiRejected(r.Context(), d, reason, err)
	writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"error": msg, "code": code})
}

// coveredByAny is the stores' Covers rule against sessions not stored yet: overlapping by half of the shorter one, or starting within
// five minutes and overlapping at all.
func coveredByAny(seen []span, s span) bool {
	end := func(v span) time.Time {
		if v.end.Before(v.start) {
			return v.start
		}
		return v.end
	}
	for _, o := range seen {
		from, to := s.start, end(s)
		if o.start.After(from) {
			from = o.start
		}
		if e := end(o); e.Before(to) {
			to = e
		}
		over := to.Sub(from)
		if over <= 0 {
			continue
		}
		if over >= min(end(s).Sub(s.start), end(o).Sub(o.start))/2 || s.start.Sub(o.start).Abs() <= 5*time.Minute {
			return true
		}
	}
	return false
}
