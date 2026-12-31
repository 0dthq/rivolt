package api

import "testing"

func TestAnUnknownBatteryLevelExportsAsEmpty(t *testing.T) {
	if got := socCell(0); got != "" {
		t.Errorf("unknown level exported as %q", got)
	}
	if got := socCell(41.5); got != "41.5" {
		t.Errorf("41.5 exported as %q", got)
	}
}
