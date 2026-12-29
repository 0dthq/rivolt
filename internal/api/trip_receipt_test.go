package api

import (
	"encoding/json"
	"testing"
)

func TestSavedDeparture(t *testing.T) {
	const denver = `"origin":{"lat":39.74,"lon":-104.99}`
	for name, c := range map[string]struct{ inputs, viewer, at, tz string }{
		"on the start's clock, whoever looks":      {`{"departure_at":"2026-11-21T09:00","departure_local":"2026-11-21T08:00","departure_tz":"America/Denver",` + denver + `}`, "America/New_York", "2026-11-21T15:00:00Z", "America/Denver"},
		"saved before that: the viewer's":          {`{"departure_at":"2026-11-21T09:00",` + denver + `}`, "America/Chicago", "2026-11-21T15:00:00Z", "America/Denver"},
		"the clock skips that hour":                {`{"departure_local":"2027-03-14T02:30","departure_tz":"America/Denver"}`, "", "2027-03-14T09:30:00Z", "America/Denver"},
		"an unknown zone is not guessed":           {`{"departure_at":"2026-11-21T09:00","departure_local":"2026-11-21T08:00","departure_tz":"Nowhere/Here"}`, "America/Chicago", "2026-11-21T15:00:00Z", ""},
		"no zone and no viewer":                    {`{"departure_at":"2026-11-21T09:00",` + denver + `}`, "", "", ""},
		"the server's own zone is no answer":       {`{"departure_at":"2026-11-21T09:00"}`, "Local", "", ""},
		"on the start's clock, its zone not saved": {`{"departure_local":"2026-11-21T08:00",` + denver + `}`, "America/Chicago", "2026-11-21T15:00:00Z", "America/Denver"},
		"leaves now":                {`{"departure_at":"",` + denver + `}`, "America/Chicago", "", ""},
		"the old field is not read": {`{"depart_at":"2026-11-21T15:00:00Z"}`, "America/Chicago", "", ""},
		"nothing stored":            {``, "America/Chicago", "", ""},
	} {
		if at, tz := savedDeparture(json.RawMessage(c.inputs), c.viewer); at != c.at || tz != c.tz {
			t.Errorf("%s: %q in %q, want %q in %q", name, at, tz, c.at, c.tz)
		}
	}
}
