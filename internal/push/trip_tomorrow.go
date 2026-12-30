package push

import (
	"context"
	"errors"
	"fmt"
)

// TripTomorrowDefault is the switch for a device that never touched it, as SQL: the one place to turn it round.
const TripTomorrowDefault = "TRUE"

// TripTomorrowPayload is "Plug in tonight" (limitPct 0), or "Raise your charge limit" for a truck already plugged in whose
// limit is below what the trip needs. The charge is the last recorded one, so the text does not say "now".
func TripTomorrowPayload(batteryPct, needPct, limitPct int) Payload {
	p := Payload{Title: "Plug in tonight", Body: fmt.Sprintf("Battery at %d%%. Your trip tomorrow needs %d%% to leave.", batteryPct, needPct),
		Tag: "rivolt-trip-tomorrow", URL: "/", Kind: "trip_tomorrow"}
	if limitPct > 0 {
		p.Title, p.Body = "Raise your charge limit", fmt.Sprintf("Limit %d%%. Your trip tomorrow needs %d%% to leave.", limitPct, needPct)
	}
	return p
}

// DeliverTripTomorrow sends the alert to every device of the store's user that has it on, and waits. An error means none got it.
func (s *Service) DeliverTripTomorrow(ctx context.Context, store *Store, p Payload) (int, error) {
	if s == nil || store == nil {
		return 0, errors.New("push: not configured")
	}
	subs, err := store.List(ctx)
	if err != nil {
		return 0, err
	}
	var ok int
	var last error
	for _, sub := range subs {
		if !sub.OnTripTomorrow {
			continue
		}
		if err := s.sendOne(ctx, store, sub, p); err != nil {
			last = err
			continue
		}
		ok++
	}
	n, aerr := s.fanAPNsErr(ctx, store, p, false)
	ok += n
	if ok == 0 {
		if aerr != nil {
			return 0, aerr
		}
		if last == nil {
			last = errors.New("push: no device has the trip-tomorrow alert on")
		}
		return 0, last
	}
	return ok, nil
}
