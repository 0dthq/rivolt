package push

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/apohor/rivolt/internal/ledger"
)

// PeakRatePayload is "Charging at the peak rate": the rate now, the cheapest rate and when it starts (in the schedule's zone), and what
// waiting saves to reach the charge limit when that is known. No place.
func PeakRatePayload(rate, cheap float64, currency string, from, now time.Time, saving float64, targetPct int) Payload {
	at := from.Format("3:04 PM")
	if from.Sub(now) >= 20*time.Hour {
		at = from.Format("Monday 3:04 PM")
	}
	body := fmt.Sprintf("%s a kWh now, %s from %s.", ledger.FormatCost(rate, currency), ledger.FormatCost(cheap, currency), at)
	if saving > 0 && targetPct > 0 {
		body += fmt.Sprintf(" Waiting saves about %s to reach %d%%.", strings.TrimSuffix(ledger.FormatCost(math.Round(saving), currency), ".00"), targetPct)
	}
	return Payload{Title: "Charging at the peak rate", Body: body, Tag: "rivolt-peak-rate", URL: "/", Kind: "peak_rate"}
}

// DeliverPeakRate sends the alert to every device of the store's user that has it on, and waits. An error means none got it.
func (s *Service) DeliverPeakRate(ctx context.Context, store *Store, p Payload) (int, error) {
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
		if !selectPeakRate(sub) {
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
			last = errors.New("push: no device has the peak-rate alert on")
		}
		return 0, last
	}
	return ok, nil
}
