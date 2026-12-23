package settings

import "context"

// keyRivianReceipts is the user's opt-in to reading their Rivian charging
// receipts (what Rivian billed). Absent or anything but "1" means off.
const keyRivianReceipts = "privacy.rivian_receipts"

// RivianReceiptsOptIn reports whether the user opted in. Off by default, and off when the setting cannot be read: nothing is fetched from Rivian on
// a guess. A page that shows the switch uses ReadRivianReceiptsOptIn, so a failed read is not shown as "off".
func RivianReceiptsOptIn(ctx context.Context, s *Store) bool {
	if s == nil {
		return false
	}
	on, err := ReadRivianReceiptsOptIn(ctx, s)
	return err == nil && on
}

// ReadRivianReceiptsOptIn is the stored choice, or the error of reading it.
func ReadRivianReceiptsOptIn(ctx context.Context, s *Store) (bool, error) {
	all, err := s.GetAll(ctx)
	if err != nil {
		return false, err
	}
	return all[keyRivianReceipts] == "1", nil
}

// SetRivianReceiptsOptIn records the choice.
func SetRivianReceiptsOptIn(ctx context.Context, s *Store, on bool) error {
	v := "0"
	if on {
		v = "1"
	}
	return s.Set(ctx, keyRivianReceipts, v)
}
