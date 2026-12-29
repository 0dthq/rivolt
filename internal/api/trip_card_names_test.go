package api

import (
	"testing"

	"github.com/apohor/rivolt/internal/geocoding"
)

func TestChargerStopName(t *testing.T) {
	for _, c := range []struct{ listed, network, town, want string }{
		{"Pine Hollow, CO - Tesla Supercharger", "Tesla", "", "Pine Hollow, CO · Tesla Supercharger"},
		{"Pine Hollow, CO – Tesla Supercharger", "", "Other Town, CO", "Pine Hollow, CO · Tesla Supercharger"},
		{"Example Mart – Tesla Supercharger", "Tesla", "Lake Foo, NM", "Lake Foo, NM · Tesla Supercharger"},
		{"Example Plaza", "Example Charging", "Lake Foo, NM", "Lake Foo, NM · Example Charging"},
		{"Example Plaza", "RIVIAN_ADVENTURE", "Lake Foo, NM", "Lake Foo, NM · Example Plaza"},
		{"Pine Hollow, CO", "Example Charging", "", "Pine Hollow, CO · Example Charging"},
		{"", "Example Charging", "Lake Foo, NM", "Lake Foo, NM · Example Charging"},
		// No town known: nothing is made up.
		{"Example Mart – Tesla Supercharger", "Tesla", "", "Example Mart – Tesla Supercharger"},
		{"Example Plaza", "Example Charging", "", "Example Plaza"},
		{"", "Example Charging", "", "Example Charging"},
		{"", "", "", ""},
	} {
		if got := chargerStopName(c.listed, c.network, c.town); got != c.want {
			t.Errorf("%+v: %q", c, got)
		}
	}
}

func TestTownOf(t *testing.T) {
	for want, r := range map[string]*geocoding.Result{
		"Lake Foo, NM": {Locality: "Lake Foo", Admin1: "New Mexico"}, "Lake Foo": {Locality: "Lake Foo", Admin1: "Elsewhere"}, "": {Name: "Some Road", Admin1: "New Mexico"},
	} {
		if got := townOf(r); got != want {
			t.Errorf("%q, want %q", got, want)
		}
	}
	if townOf(nil) != "" {
		t.Error("no address has no town")
	}
}
