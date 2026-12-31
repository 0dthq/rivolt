package forward

import "time"

// SetBusyClock replaces the clock of the wait for a busy owner.
func (f *Forwarder) SetBusyClock(now func() time.Time, after func(time.Duration) <-chan time.Time) {
	f.now, f.after = now, after
}
