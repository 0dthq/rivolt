// Package soc holds the one rule for a session's battery ends: a level of 0 is unknown. An import without battery columns
// saves NULL, which the stores read back as 0, so 0 is never a reading to print or to subtract from.
package soc

// Known reports whether v is a real battery level.
func Known(v float64) bool { return v > 0 }

// Change is to - from in percentage points, or 0 when either end is unknown.
func Change(from, to float64) float64 {
	if !Known(from) || !Known(to) {
		return 0
	}
	return to - from
}
