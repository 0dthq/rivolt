package push

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/apohor/rivolt/internal/leaseguard"
)

// WithAPNs turns on delivery to the iPhone app's installs. Chainable; a nil
// sender leaves it off.
func (s *Service) WithAPNs(a *APNs) *Service {
	s.apns = a
	return s
}

// APNsEnabled reports whether the iPhone app's push is on.
func (s *Service) APNsEnabled() bool { return s != nil && s.apns != nil }

// apnsSelector says whether a device's switches want a payload of the given kind.
func apnsSelector(kind string, p Preferences) bool {
	switch kind {
	case "charging_done", "network_confirm": // the confirm prompt replaces "charging complete" for that charge
		return p.OnChargingDone
	case "plug_in_reminder":
		return p.OnPlugInReminder
	case "anomaly":
		return p.OnAnomaly
	case "software_update":
		return p.OnSoftwareUpdate
	case "milestone":
		return p.OnMilestones
	case "left_open":
		return p.OnLeftOpen
	case "tire_low":
		return p.OnTireLow
	case "trip_tomorrow":
		return p.OnTripTomorrow
	case "peak_rate":
		return p.OnPeakRate
	}
	// "test", "trip_recap" and "next_stop" have no device switch: their senders pass everyDevice (the person's own test; the account's Trip
	// recap switch and the saved trip's own switch, checked before the send). A new kind needs a line here or there, and TestEverySentKindReachesTheApp says so.
	return false
}

// OptedIn reports whether any of the user's devices, a browser or a signed-in iPhone, has the kind on now. Kinds as in apnsSelector. A nil store
// (no user, or push not set up) has none.
func (s *Store) OptedIn(ctx context.Context, kind string) (bool, error) {
	if s == nil {
		return false, nil
	}
	subs, err := s.List(ctx)
	if err != nil {
		return false, err
	}
	for _, v := range subs {
		if apnsSelector(kind, v.prefs()) {
			return true, nil
		}
	}
	devs, err := s.ListLiveAPNsDevices(ctx)
	if err != nil {
		return false, err
	}
	for _, d := range devs {
		if apnsSelector(kind, d.Prefs) {
			return true, nil
		}
	}
	return false, nil
}

// fanAPNs delivers p to the user's live app installs that have its kind on and
// returns how many were accepted by Apple. The text is stored once
// (push_notifications) and fetched by the app; Apple is sent only its id. A device
// Apple reports dead is removed. Failures are logged by reason, never by token, and
// never affect the web sends. Does nothing when APNs is off or no device wants the kind.
func (s *Service) fanAPNs(ctx context.Context, store *Store, p Payload) int {
	return s.fanAPNsTo(ctx, store, p, false)
}

// fanAPNsTo is fanAPNs; everyDevice sends to every live install whatever its
// switches say (the user's own test).
func (s *Service) fanAPNsTo(ctx context.Context, store *Store, p Payload, everyDevice bool) int {
	n, _ := s.fanAPNsErr(ctx, store, p, everyDevice)
	return n
}

// fanAPNsErr is fanAPNsTo that also says when the HA lease refused the sends: it returns leaseguard.ErrNotHeld (wrapped) when no send was accepted
// and at least one was refused by the lease, so the caller can report "not attempted" instead of "failed" and the message stays pending.
func (s *Service) fanAPNsErr(ctx context.Context, store *Store, p Payload, everyDevice bool) (int, error) {
	if s == nil || s.apns == nil || store == nil {
		return 0, nil
	}
	devs, err := store.ListLiveAPNsDevices(ctx)
	if err != nil {
		s.logger.Warn("push: list app devices failed")
		return 0, nil
	}
	var want []APNsDevice
	for _, d := range devs {
		if d.BundleID == s.apns.Topic() && (everyDevice || apnsSelector(p.Kind, d.Prefs)) {
			want = append(want, d)
		}
	}
	if len(want) == 0 {
		return 0, nil
	}
	id, err := store.CreateNotification(ctx, p.Kind, p.Title, p.Body, p.URL)
	if err != nil {
		s.logger.Warn("push: store notification failed", "kind", p.Kind)
		return 0, nil
	}
	var (
		wg      sync.WaitGroup
		mu      sync.Mutex
		ok      int
		notHeld int
	)
	for _, d := range want {
		wg.Add(1)
		go func(d APNsDevice) {
			defer wg.Done()
			sctx, cancel := context.WithTimeout(ctx, 12*time.Second)
			defer cancel()
			err := s.apns.Send(sctx, d.Env, d.Token, id.String())
			if err == nil {
				s.observeSend("apns", "", "ok")
				store.touchAPNsDevice(ctx, d.ID)
				mu.Lock()
				ok++
				mu.Unlock()
				return
			}
			if errors.Is(err, leaseguard.ErrNotHeld) {
				mu.Lock()
				notHeld++
				mu.Unlock()
				return
			}
			var ae *APNsError
			if errors.As(err, &ae) {
				if ae.Dead() {
					s.observeSend("apns", "", "gone")
				} else {
					s.observeSend("apns", "", "rejected")
				}
				if ae.Dead() {
					_ = store.deleteAPNsDeviceByID(ctx, d.ID)
				}
				s.logger.Warn("push: apns refused", "status", ae.Status, "reason", ae.Reason, "device", d.ID.String(), "dead", ae.Dead())
				return
			}
			s.observeSend("apns", "", "error")
			s.logger.Warn("push: apns send failed", "device", d.ID.String())
		}(d)
	}
	wg.Wait()
	if ok == 0 && notHeld > 0 {
		return 0, fmt.Errorf("push: apns not attempted: %w", leaseguard.ErrNotHeld)
	}
	return ok, nil
}

// APNsTopic is the app bundle id notifications are sent for ("" when off).
func (s *Service) APNsTopic() string {
	if s == nil || s.apns == nil {
		return ""
	}
	return s.apns.Topic()
}

// SendAPNsTest sends the user's own test notification to each of their signed-in
// iPhones, whatever its switches say, and returns how many Apple accepted. The
// words are fixed here, so nothing a caller sends reaches Apple or the phone.
func (s *Service) SendAPNsTest(ctx context.Context, store *Store) int {
	return s.fanAPNsTo(ctx, store, Payload{
		Kind: "test", Title: "Rivolt test", Body: "Notifications work on this iPhone.", URL: "/",
	}, true)
}
