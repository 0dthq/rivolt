package api

import (
	"net/http"
	"time"

	"github.com/apohor/rivolt/internal/drives"
)

// The drive and charge lists answer the newest `limit` rows. ?before=<RFC 3339> asks for the rows that started before that time, and
// a full answer names, in olderBeforeHeader, the value that reads the next ones: nothing in a history is out of reach. The body is
// the same array as ever, so an app that knows neither is unaffected.
const olderBeforeHeader = "X-Older-Before"

// listBefore reads ?before; nil when absent. A value that isn't a time is a 400.
func listBefore(w http.ResponseWriter, r *http.Request) (before *time.Time, ok bool) {
	s := r.URL.Query().Get("before")
	if s == "" {
		return nil, true
	}
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		http.Error(w, "before must be an RFC 3339 time", http.StatusBadRequest)
		return nil, false
	}
	return &t, true
}

// noteOlder marks an answer that filled its limit. rows is what the database returned, newest first, before anything was
// dropped from it; oldest is the last one's start. The next read takes that instant again (rows that share it are not lost;
// the caller drops the ones it already has).
func noteOlder(w http.ResponseWriter, rows, limit int, oldest func() time.Time) {
	// The limit the store applied, not the one asked for (its default, and its most).
	if limit <= 0 {
		limit = 50
	}
	limit = min(limit, drives.MaxListRows+1)
	if limit > 1 && rows == limit {
		w.Header().Set(olderBeforeHeader, oldest().Add(time.Microsecond).UTC().Format(time.RFC3339Nano))
	}
}
