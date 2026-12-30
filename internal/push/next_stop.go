package push

import (
	"context"
	"fmt"
)

// NextStopPayload is "Enough to drive on": the battery has the charge the saved plan leaves this stop with. It names the plan's next charger, and promises nothing.
// next is the charger the plan goes to next; empty for the destination, which is not named (it may be a home address).
func NextStopPayload(batteryPct int, next string) Payload {
	if next == "" {
		next = "your destination"
	}
	return Payload{Title: "Enough to drive on", Body: fmt.Sprintf("%d%%: what your plan needs to reach %s.", batteryPct, next), Tag: "rivolt-next-stop", URL: "/", Kind: "next_stop"}
}

// DeliverNextStop sends it to every device of the user: the switch is the trip's, checked before the send.
func (s *Service) DeliverNextStop(ctx context.Context, store *Store, p Payload) (int, error) {
	return s.DeliverTripRecap(ctx, store, p)
}
