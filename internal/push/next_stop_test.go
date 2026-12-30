package push

import "testing"

func TestNextStopPayload(t *testing.T) {
	if p := NextStopPayload(72, "Second charger"); p.Title != "Enough to drive on" || p.Body != "72%: what your plan needs to reach Second charger." {
		t.Fatalf("%q %q", p.Title, p.Body)
	}
	if p := NextStopPayload(72, ""); p.Body != "72%: what your plan needs to reach your destination." {
		t.Fatalf("%q", p.Body)
	}
}
