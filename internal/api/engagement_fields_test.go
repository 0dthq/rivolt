package api

import (
	"encoding/json"
	"slices"
	"testing"
)

// The settings log names only what a save changed, so an app save never reads as a change to the recaps or the R2 month.
func TestEngagementPutFields(t *testing.T) {
	for body, want := range map[string][]string{
		`{}`:                             nil,
		`{"timezone":"America/Chicago"}`: {"timezone"},
		`{"timezone":"UTC","plug_threshold_pct":30,"plug_remind_at":"19:00"}`:   {"timezone", "plug_threshold_pct", "plug_remind_at"},
		`{"weekly_recap":false,"trip_recap":true,"r2_arrival_month":"2027-03"}`: {"weekly_recap", "trip_recap", "r2_arrival_month"},
		`{"r2_arrival_month":null}`: {"r2_arrival_month"},
	} {
		var b engagementPut
		if err := json.Unmarshal([]byte(body), &b); err != nil {
			t.Fatal(err)
		}
		if got := b.fields(); !slices.Equal(got, want) {
			t.Errorf("%s: fields = %v, want %v", body, got, want)
		}
	}
}
