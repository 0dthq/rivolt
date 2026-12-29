package tripshare

import (
	"encoding/json"
	"regexp"
	"strings"
	"testing"
	"time"
)

func view(t *testing.T, stored string) (map[string]any, string) {
	t.Helper()
	b, err := PublicView([]byte(stored))
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	return m, string(b)
}

var anyDate = regexp.MustCompile(`\d{4}-\d\d-\d\d`)

// Whoever opens a link gets no date of the drive, whether the link was made before this rule or after: only the day the plan was saved.
func TestPublicViewHasNoDateOfTheTrip(t *testing.T) {
	stops := `"stops":[
	  {"kind":"charger","name":"Mid","lat":35,"lon":-116,"at_m":1000,"arrive_at":"2026-11-21T18:40:00Z","depart_at":"2026-11-21T19:00:00Z","arrive_soc":58,"depart_soc":80,"charge_s":1200,"max_kw":250},
	  {"kind":"stop","lat":35,"lon":-115.5,"at_m":null,"arrive_at":"2026-11-22T08:15:00Z","depart_at":"2026-11-22T08:30:00.5Z","arrive_soc":40,"depart_soc":40},
	  {"kind":"stop","lat":35,"lon":-115.4,"at_m":null,"arrive_soc":40,"depart_soc":40}]`
	rest := `"version":1,"title":"Trip","planned_at":"2026-11-13T10:00:00Z","start_soc":90,"totals":{"distance_m":1000,"drive_s":10,"charge_s":0,"arrival_soc":30},
	  "start":{"label":"Start area","lat":34.05,"lon":-118.25},"end":{"label":"Destination area","lat":36.15,"lon":-115.15},"route":{"segments":["x"]}`
	for name, stored := range map[string]string{
		"a link that named its zone and departure": `{` + rest + `,"depart_at":"2026-11-21T15:00:00Z","tz":"America/Los_Angeles",` + stops + `}`,
		"a link from before plans named a zone":    `{` + rest + `,` + stops + `}`,
	} {
		m, body := view(t, stored)
		if got := anyDate.FindAllString(body, -1); len(got) != 1 || got[0] != "2026-11-13" {
			t.Errorf("%s: dates %v in %s", name, got, body)
		}
		if strings.Contains(body, "depart_at") || strings.Contains(body, "arrive_at") {
			t.Errorf("%s: a moment is left in %s", name, body)
		}
		s := m["stops"].([]any)
		for i, want := range []string{
			`{"arrive":{"day":1,"time":"10:40","zone":"PST"},"depart":{"day":1,"time":"11:00","zone":"PST"}}`,
			`{"arrive":{"day":2,"time":"00:15","zone":"PST"},"depart":{"day":2,"time":"00:30","zone":"PST"}}`, `{}`,
		} {
			st := s[i].(map[string]any)
			got := map[string]any{}
			for _, k := range []string{"arrive", "depart"} {
				if v, ok := st[k]; ok {
					got[k] = v
				}
			}
			if b, _ := json.Marshal(got); string(b) != want {
				t.Errorf("%s: stop %d has %s, want %s", name, i+1, b, want)
			}
		}
		// Everything else the page draws is as it was stored.
		first := s[0].(map[string]any)
		if m["tz"] != "America/Los_Angeles" || m["title"] != "Trip" || first["name"] != "Mid" || first["at_m"] != 1000.0 || first["max_kw"] != 250.0 || first["charge_s"] != 1200.0 || m["route"] == nil || m["totals"] == nil {
			t.Errorf("%s: %s", name, body)
		}
	}
}

func TestPublicViewOfANewLink(t *testing.T) {
	line := eastLine(36.0123, -115.0371, 1000, 120)
	wps := basicWps(line)
	wps[1].ArrivalTimeUTC, wps[1].DepartureTimeUTC = "2026-07-04T18:40:00Z", "2026-07-04T19:00:00Z"
	s, err := Build(Input{Title: "Trip", Plan: planJSON(t, line, wps, nil), DepartAt: "2026-07-04T15:00:00Z", PlannedAt: time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC), CutM: 4000})
	if err != nil {
		t.Fatal(err)
	}
	stored, _ := json.Marshal(s)
	if _, body := view(t, string(stored)); strings.Contains(body, "2026-07") || !strings.Contains(body, `"time":"11:40"`) || !strings.Contains(body, "PDT") {
		t.Errorf("%s", body)
	}
}

func TestPublicViewWithNoZoneIsUTC(t *testing.T) {
	m, _ := view(t, `{"end":{"lat":2,"lon":2},"stops":[{"arrive_at":"2026-11-21T18:40:00Z"}]}`)
	b, _ := json.Marshal(m["stops"].([]any)[0].(map[string]any)["arrive"])
	if m["tz"] != "UTC" || string(b) != `{"day":1,"time":"18:40","zone":"UTC"}` {
		t.Errorf("tz %v arrive %s", m["tz"], b)
	}
	if _, err := PublicView([]byte("not json")); err == nil {
		t.Error("an unreadable copy must fail, not be served as it is")
	}
}
