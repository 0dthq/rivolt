package geocoding

import (
	"context"
	"strings"
)

// USStateNames spells a US state code the way the OpenStreetMap place rows do ("TX" is "Texas"), so rows from other sources read alike.
var USStateNames = map[string]string{"AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas", "CA": "California", "CO": "Colorado", "CT": "Connecticut", "DE": "Delaware", "DC": "District of Columbia", "FL": "Florida", "GA": "Georgia", "HI": "Hawaii", "ID": "Idaho", "IL": "Illinois", "IN": "Indiana", "IA": "Iowa", "KS": "Kansas", "KY": "Kentucky", "LA": "Louisiana", "ME": "Maine", "MD": "Maryland", "MA": "Massachusetts", "MI": "Michigan", "MN": "Minnesota", "MS": "Mississippi", "MO": "Missouri", "MT": "Montana", "NE": "Nebraska", "NV": "Nevada", "NH": "New Hampshire", "NJ": "New Jersey", "NM": "New Mexico", "NY": "New York", "NC": "North Carolina", "ND": "North Dakota", "OH": "Ohio", "OK": "Oklahoma", "OR": "Oregon", "PA": "Pennsylvania", "RI": "Rhode Island", "SC": "South Carolina", "SD": "South Dakota", "TN": "Tennessee", "TX": "Texas", "UT": "Utah", "VT": "Vermont", "VA": "Virginia", "WA": "Washington", "WV": "West Virginia", "WI": "Wisconsin", "WY": "Wyoming"}

// splitCityState reads a search that ends in a US state's name or code, with or without the comma: "San Francisco, California", "denver co".
// state is the full name; both are empty when the text doesn't end so, or is a state alone.
func splitCityState(query string) (city, state string) {
	q := strings.Join(strings.Fields(strings.ReplaceAll(query, ",", " , ")), " ")
	for code, name := range USStateNames {
		for _, end := range []string{name, code} {
			cut := len(q) - len(end)
			if len(name) <= len(state) || cut < 0 || (cut > 0 && q[cut-1] != ' ') || !strings.EqualFold(q[cut:], end) {
				continue
			}
			// The longest state name wins: "Charleston West Virginia" is not a place in Virginia.
			city, state = strings.ReplaceAll(strings.Trim(q[:cut], " ,"), " ,", ","), name
		}
	}
	if city == "" {
		return "", ""
	}
	return city, state
}

// isTypedCityState reports a US city or town that the query names together with its state.
func isTypedCityState(p photonProps, city, state string) bool {
	if city == "" || !isTypedSettlement(p, city) || (p.CountryCode != "" && !strings.EqualFold(p.CountryCode, "US")) {
		return false
	}
	return strings.EqualFold(p.State, state) || strings.EqualFold(USStateNames[strings.ToUpper(p.State)], state)
}

// cityStateFirst puts the city typed with its state on top: plain is Photon's own order, by importance, so of two places of that name in one
// state the city comes before the small one, however near the small one is. Without such a city, the list is as it was.
func cityStateFirst(out, plain []Result) ([]Result, bool) {
	for _, top := range plain {
		if !top.CityState {
			continue
		}
		top.Exact = true
		res := []Result{top}
		for _, r := range out {
			if !duplicateOf([]Result{top}, r) {
				res = append(res, r)
			}
		}
		return res[:min(len(res), max(len(out), 1))], true
	}
	return out, false
}

// cutSaint reads a name that starts with Saint, St. or St; ok is false for any other ("Stamford", "Main St").
func cutSaint(name string) (first, rest string, ok bool) {
	first, rest, ok = strings.Cut(strings.TrimSpace(name), " ")
	switch strings.ToLower(first) {
	case "saint", "st.", "st":
		return first, strings.TrimSpace(rest), ok
	}
	return "", "", false
}

// saintSpelled writes a leading St. or St out: the map has "Saint Louis" and "St. George", and people type either.
func saintSpelled(name string) string {
	if _, rest, ok := cutSaint(name); ok {
		return "Saint " + rest
	}
	return strings.TrimSpace(name)
}

// withOtherSaint adds the city typed with its state when the map spells its Saint the other way and so left it out ("St. Paul, MN" has no Saint
// Paul in its answer): one more search with that spelling, only then, and only the city is taken from it.
func (c *PhotonClient) withOtherSaint(ctx context.Context, name string, plain []Result) []Result {
	first, rest, ok := cutSaint(name)
	if city, _ := splitCityState(name); !ok || city == "" {
		return plain
	}
	for _, r := range plain {
		if r.CityState {
			return plain
		}
	}
	other := "Saint "
	if strings.EqualFold(first, "saint") {
		other = "St. "
	}
	rows, err := c.searchRows(ctx, other+rest, maxPhotonRows, nil)
	if err != nil {
		return plain
	}
	for _, r := range rows {
		if r.CityState {
			return append([]Result{r}, plain...)
		}
	}
	return plain
}
