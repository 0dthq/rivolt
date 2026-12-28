package geocoding

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSplitCityState(t *testing.T) {
	for q, want := range map[string]string{
		"San Francisco, California": "San Francisco|California", "san francisco,ca": "san francisco|California", "Denver CO": "Denver|Colorado",
		"  Denver ,  Colorado ": "Denver|Colorado", "Charleston, West Virginia": "Charleston|West Virginia", "charleston wv": "charleston|West Virginia",
		"New York, New York": "New York|New York", "Indiana, PA": "Indiana|Pennsylvania", "Washington DC": "Washington|District of Columbia",
		"San Francisco": "|", "California": "|", "New York": "|", "West Virginia": "|", ", CA": "|", "Oklahoma City": "|", "Chicago": "|", "": "|",
	} {
		city, state := splitCityState(q)
		if got := city + "|" + state; got != want {
			t.Errorf("splitCityState(%q) = %q, want %q", q, got, want)
		}
	}
}

// Rows as Photon answers for a trip that starts near San Diego, Denver and so on: the biased list has what is close, the plain one what matters.
func TestACityTypedWithItsStateComesFirst(t *testing.T) {
	row := func(name, value, state string, lat, lon float64) string {
		key := "place"
		if value == "university" {
			key = "amenity"
		}
		return fmt.Sprintf(`{"geometry":{"coordinates":[%v,%v]},"properties":{"name":%q,"state":%q,"countrycode":"US","osm_key":%q,"osm_value":%q}}`, lon, lat, name, state, key, value)
	}
	sf := row("San Francisco", "city", "California", 37.78, -122.42)
	smallSF := row("San Francisco", "town", "California", 32.563, -117.014)
	denver := row("Denver", "city", "Colorado", 39.74, -104.98)
	uni := row("University of Denver", "university", "Colorado", 39.68, -104.96)
	mo, il := row("Springfield", "city", "Missouri", 37.2, -93.3), row("Springfield", "city", "Illinois", 39.8, -89.65)
	la := row("Los Angeles", "city", "California", 34.05, -118.24)
	for _, tc := range []struct {
		q, biased, plain string
		lat              float64
		exact            bool
	}{
		{"San Francisco, California", smallSF + "," + sf, sf + "," + smallSF, 37.78, true},
		{"San Francisco, CA", smallSF, sf, 37.78, true}, // the city is only in the plain list
		{"san francisco ca", smallSF, sf, 37.78, true},
		{"Denver, Colorado", uni + "," + denver, denver + "," + uni, 39.74, true},
		{"Springfield, IL", mo + "," + il, mo + "," + il, 39.8, true},
		{"Springfield, Missouri", il + "," + mo, il + "," + mo, 37.2, true},
		{"Los Angeles, California", la, la, 34.05, true},
		{"Springfield, Ohio", mo, mo, 37.2, false}, // no such city in the answer: nothing is moved
		{"San Francisco", smallSF, sf, 32.563, false},
	} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			rows := tc.plain
			if r.URL.Query().Get("lat") != "" {
				rows = tc.biased
			}
			_, _ = w.Write([]byte(`{"features":[` + rows + `]}`))
		}))
		c := NewPhotonClient(srv.URL)
		near, err := c.SearchNear(context.Background(), tc.q, 5, &Near{Lat: 32.7, Lon: -117.1})
		if err != nil || len(near) == 0 || near[0].Latitude != tc.lat || (near[0].CityState && near[0].Exact) != tc.exact {
			t.Errorf("%q near a point: %+v, %v; want latitude %v first", tc.q, near, err, tc.lat)
		}
		seen := map[string]bool{}
		for _, r := range near {
			k := fmt.Sprint(r.Name, r.Latitude)
			if seen[k] {
				t.Errorf("%q: %s twice", tc.q, k)
			}
			seen[k] = true
		}
		if tc.exact {
			far, err := c.SearchNear(context.Background(), tc.q, 5, nil)
			if err != nil || len(far) == 0 || far[0].Latitude != tc.lat || !far[0].Exact || !strings.EqualFold(far[0].Country, "") {
				t.Errorf("%q with no point: %+v, %v", tc.q, far, err)
			}
		}
		srv.Close()
	}
}
