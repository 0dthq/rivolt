package tripshare

import (
	"encoding/json"
	"strings"
	"time"

	"github.com/apohor/rivolt/internal/zonelookup"
)

// ClockTime is a time on a trip with no date: what a clock reads there, its zone's short name, and the day of the trip.
type ClockTime struct {
	Time string `json:"time"` // "10:40"
	Zone string `json:"zone"` // "PST"
	// Day counts from the day of the trip's first stop, which is 1.
	Day int `json:"day"`
}

type viewStop struct {
	Stop
	// Shadow the stored moments: they carry the date.
	ArriveAt *struct{}  `json:"arrive_at,omitempty"`
	DepartAt *struct{}  `json:"depart_at,omitempty"`
	Arrive   *ClockTime `json:"arrive,omitempty"`
	Depart   *ClockTime `json:"depart,omitempty"`
}

// PublicView is the answer to whoever opens a link: the stored snapshot without the day the trip is driven, so the page's data tells no more
// than the page. It is made when the link is opened, not when it is created, so it holds for every link there is.
func PublicView(stored []byte) ([]byte, error) {
	var s Snapshot
	if err := json.Unmarshal(stored, &s); err != nil {
		return nil, err
	}
	// The zone at the end of the trip, as the plan named it; a link from before plans did gets it from the (rounded) end area.
	if s.TZ == "" {
		s.TZ = zonelookup.For(s.End.Lat, s.End.Lon)
	}
	loc, err := time.LoadLocation(s.TZ)
	if err != nil || s.TZ == "" {
		s.TZ, loc = "UTC", time.UTC
	}
	var first time.Time
	clock := func(iso string) *ClockTime {
		t := parseTime(iso)
		if t.IsZero() {
			return nil
		}
		t = t.In(loc)
		day := time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC)
		if first.IsZero() {
			first = day
		}
		zone := t.Format("MST")
		if strings.HasPrefix(zone, "+") || strings.HasPrefix(zone, "-") {
			zone = "UTC" + zone // a zone with no letters of its own
		}
		return &ClockTime{Time: t.Format("15:04"), Zone: zone, Day: int(day.Sub(first).Hours()/24) + 1}
	}
	stops := make([]viewStop, len(s.Stops))
	for i, st := range s.Stops {
		stops[i] = viewStop{Stop: st, Arrive: clock(st.ArriveAt), Depart: clock(st.DepartAt)}
	}
	return json.Marshal(struct {
		Snapshot
		Stops []viewStop `json:"stops"`
	}{s, stops})
}
