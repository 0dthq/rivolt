package push

import "testing"

func TestTripTomorrowPayload(t *testing.T) {
	p := TripTomorrowPayload(48, 65, 0)
	if p.Title != "Plug in tonight" || p.Body != "Battery at 48%. Your trip tomorrow needs 65% to leave." {
		t.Errorf("unplugged: %q %q", p.Title, p.Body)
	}
	p = TripTomorrowPayload(48, 65, 60)
	if p.Title != "Raise your charge limit" || p.Body != "Limit 60%. Your trip tomorrow needs 65% to leave." {
		t.Errorf("limit: %q %q", p.Title, p.Body)
	}
}
