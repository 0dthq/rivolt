package geocoding

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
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

// The map has "Saint Louis" and "St. George"; a search for one spelling may leave the city of the other out.
func TestSaintAndStAreOneNameForACityTypedWithItsState(t *testing.T) {
	row := func(name, key, value, state string, lat float64) string {
		return fmt.Sprintf(`{"geometry":{"coordinates":[-93,%v]},"properties":{"name":%q,"state":%q,"countrycode":"US","osm_key":%q,"osm_value":%q}}`, lat, name, state, key, value)
	}
	louis, airport := row("Saint Louis", "place", "city", "Missouri", 38.6), row("St. Louis Airport", "aeroway", "aerodrome", "Missouri", 38.7)
	paul, seminary := row("Saint Paul", "place", "city", "Minnesota", 44.95), row("St. Paul Seminary", "amenity", "university", "Minnesota", 44.94)
	george, street := row("St. George", "place", "city", "Utah", 37.1), row("Saint George Boulevard", "highway", "primary", "Utah", 37.11)
	regis, mountain := row("St Regis", "tourism", "hotel", "New York", 40.76), row("Saint Regis Mountain", "natural", "peak", "New York", 44.4)
	answers := map[string]string{
		"St. Louis, MO": airport + "," + louis, "St. Paul, MN": seminary, "Saint Paul, MN": paul, "St. George, UT": george, "Saint George, UT": street,
		"St. Regis New York": regis, "Saint Regis New York": mountain, "Main St, MN": seminary,
	}
	for _, tc := range []struct {
		q     string
		lat   float64
		rows  int
		asked int
	}{
		{"St. Louis, MO", 38.6, 2, 1},
		{"St. Paul, MN", 44.95, 1, 2},
		{"Saint Paul, MN", 44.95, 1, 1},
		{"St. George, UT", 37.1, 1, 1},
		{"Saint George, UT", 37.1, 1, 2},
		{"St. Regis New York", 40.76, 1, 2}, // a hotel: the other spelling has no city either, so nothing changes
		{"Main St, MN", 44.94, 1, 1},
	} {
		var asked atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			asked.Add(1)
			_, _ = w.Write([]byte(`{"features":[` + answers[r.URL.Query().Get("q")] + `]}`))
		}))
		c := NewPhotonClient(srv.URL)
		far, err := c.SearchNear(context.Background(), tc.q, 5, nil)
		if err != nil || len(far) != tc.rows || far[0].Latitude != tc.lat || int(asked.Load()) != tc.asked {
			t.Errorf("%q: %+v, %v after %d searches; want latitude %v first of %d after %d", tc.q, far, err, asked.Load(), tc.lat, tc.rows, tc.asked)
		}
		asked.Store(0)
		near, err := c.SearchNear(context.Background(), tc.q, 5, &Near{Lat: 32.7, Lon: -117.1})
		if err != nil || len(near) != tc.rows || near[0].Latitude != tc.lat || int(asked.Load()) != tc.asked+1 {
			t.Errorf("%q near a point: %+v, %v after %d searches; want latitude %v first of %d after %d", tc.q, near, err, asked.Load(), tc.lat, tc.rows, tc.asked+1)
		}
		srv.Close()
	}
}
