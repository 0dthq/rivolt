package api

import (
	"regexp"
	"strings"

	"github.com/apohor/rivolt/internal/geocoding"
)

var (
	// "Pine Hollow, CO - Tesla Supercharger": a listed name that already says the town.
	townThenName = regexp.MustCompile(`^(.+, [A-Z]{2})(?:\s+[-–—]\s+(.+))?$`)
	// "Example Plaza – Tesla Supercharger": the part after the last dash.
	afterDash = regexp.MustCompile(`^.+\s[-–—]\s+(.+)$`)
)

// chargerStopName writes a public charger's listed name in one form, the town first and then the network ("Pine Hollow, CO · Tesla Supercharger").
// town is only what the map knows for the charger's own address; with neither that nor a town in the name, the name stays as it is.
func chargerStopName(listed, network, town string) string {
	listed, network = strings.TrimSpace(listed), strings.TrimSpace(network)
	if strings.Contains(network, "_") {
		network = "" // a code of the archive, not a name
	}
	what := network
	if m := townThenName.FindStringSubmatch(listed); m != nil {
		town = m[1]
		if m[2] != "" {
			what = m[2]
		}
	} else if m := afterDash.FindStringSubmatch(listed); m != nil && network != "" && strings.Contains(strings.ToLower(m[1]), strings.ToLower(network)) {
		what = m[1] // "Tesla Supercharger" says more than "Tesla"
	} else if what == "" {
		what = listed
	}
	switch {
	case town == "" && listed != "":
		return listed
	case town == "":
		return network
	case what == "":
		return town
	}
	return town + " · " + what
}

// townOf is a looked-up address's town with its state's short form; "" when the map has no town for it.
func townOf(r *geocoding.Result) string {
	if r == nil || r.Locality == "" {
		return ""
	}
	if st := stateShort[r.Admin1]; st != "" {
		return r.Locality + ", " + st
	}
	return r.Locality
}

var stateShort = map[string]string{
	"Alabama": "AL", "Alaska": "AK", "Arizona": "AZ", "Arkansas": "AR", "California": "CA", "Colorado": "CO", "Connecticut": "CT", "Delaware": "DE",
	"District of Columbia": "DC", "Florida": "FL", "Georgia": "GA", "Hawaii": "HI", "Idaho": "ID", "Illinois": "IL", "Indiana": "IN", "Iowa": "IA",
	"Kansas": "KS", "Kentucky": "KY", "Louisiana": "LA", "Maine": "ME", "Maryland": "MD", "Massachusetts": "MA", "Michigan": "MI", "Minnesota": "MN",
	"Mississippi": "MS", "Missouri": "MO", "Montana": "MT", "Nebraska": "NE", "Nevada": "NV", "New Hampshire": "NH", "New Jersey": "NJ",
	"New Mexico": "NM", "New York": "NY", "North Carolina": "NC", "North Dakota": "ND", "Ohio": "OH", "Oklahoma": "OK", "Oregon": "OR",
	"Pennsylvania": "PA", "Rhode Island": "RI", "South Carolina": "SC", "South Dakota": "SD", "Tennessee": "TN", "Texas": "TX", "Utah": "UT",
	"Vermont": "VT", "Virginia": "VA", "Washington": "WA", "West Virginia": "WV", "Wisconsin": "WI", "Wyoming": "WY",
	"Alberta": "AB", "British Columbia": "BC", "Manitoba": "MB", "New Brunswick": "NB", "Newfoundland and Labrador": "NL", "Nova Scotia": "NS",
	"Ontario": "ON", "Prince Edward Island": "PE", "Quebec": "QC", "Saskatchewan": "SK",
}
