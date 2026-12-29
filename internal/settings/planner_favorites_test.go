package settings

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestShortAddress(t *testing.T) {
	if got := shortAddress("  Elm Street, Pierre  "); got != "Elm Street, Pierre" {
		t.Fatalf("trimmed = %q", got)
	}
	got := shortAddress(strings.Repeat("é", 150))
	if len(got) > 200 || !utf8.ValidString(got) {
		t.Fatalf("len %d, valid %v", len(got), utf8.ValidString(got))
	}
}
