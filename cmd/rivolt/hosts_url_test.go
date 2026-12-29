package main

import "testing"

func TestHostsURL(t *testing.T) {
	for _, c := range []struct{ own, tiles, want string }{
		{"", "", ""},
		{"", "https://tiles.example/", "https://tiles.example/hosts.pmtiles"},
		{"https://names.example/h.pmtiles", "https://tiles.example", "https://names.example/h.pmtiles"},
		{"https://names.example/h.pmtiles", "", "https://names.example/h.pmtiles"},
	} {
		env := map[string]string{"RIVOLT_HOSTS_URL": c.own, "RIVOLT_TILES_BASE_URL": c.tiles}
		if got := hostsURL(func(k string) string { return env[k] }); got != c.want {
			t.Errorf("own %q tiles %q: got %q, want %q", c.own, c.tiles, got, c.want)
		}
	}
}
