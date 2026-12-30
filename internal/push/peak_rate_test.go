package push

import (
	"testing"
	"time"
)

func TestPeakRatePayload(t *testing.T) {
	now := time.Date(2026, 6, 10, 18, 0, 0, 0, time.UTC)
	p := PeakRatePayload(0.38, 0.12, "USD", now.Add(3*time.Hour), now, 12, 80)
	if p.Title != "Charging at the peak rate" || p.Body != "$0.38 a kWh now, $0.12 from 9:00 PM. Waiting saves about $12.00 to reach 80%." {
		t.Fatalf("%q %q", p.Title, p.Body)
	}
	if got := PeakRatePayload(0.38, 0.12, "USD", now.Add(30*time.Hour), now, 0, 0).Body; got != "$0.38 a kWh now, $0.12 from Friday 12:00 AM." {
		t.Fatal(got)
	}
}
