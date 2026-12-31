package rivian

// What arrives on energy.high_voltage.battery_state, counted per truck generation, and what a frame without cell temperatures
// is made of. No value from a frame is ever logged or counted here.

import (
	"encoding/binary"
	"fmt"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// What one battery_state frame held (BatteryTemp.Outcome).
const (
	BatteryFrameTemps      = "temps"                // cell temperatures decoded
	BatteryFrameZeroTemps  = "zero_temps"           // temperature_state present, average cell zero or missing
	BatteryFrameNoState    = "no_temperature_state" // no temperature_state field at all
	BatteryFrameEmpty      = "empty_payload"
	BatteryFrameUnreadable = "unreadable" // envelope, base64 or protobuf did not parse
	BatteryFrameOtherTopic = "other_topic"
)

// How one battery_state subscription session ended.
const (
	BatterySessionFrames   = "frames"
	BatterySessionNoFrames = "no_frames"
	BatterySessionRefused  = "refused"
	BatterySessionError    = "error"
)

// BatteryFrameOutcomes and BatterySessionResults are the fixed label values, for the metrics adapter.
var (
	BatteryFrameOutcomes = []string{BatteryFrameTemps, BatteryFrameZeroTemps, BatteryFrameNoState, BatteryFrameEmpty,
		BatteryFrameUnreadable, BatteryFrameOtherTopic}
	BatterySessionResults = []string{BatterySessionFrames, BatterySessionNoFrames, BatterySessionRefused, BatterySessionError}
	TruckGenerations      = []string{"gen1", "gen2", "r2", "unknown"}
)

// BatteryObserver is optionally implemented by the SleepObserver (main's metrics adapter).
type BatteryObserver interface {
	OnBatteryFrame(generation, outcome string)
	OnBatterySession(generation, result string)
}

// truckGeneration is gen1, gen2 or r2 from the model, model year and trim; Gen 2 R1 began with model year 2025.
func truckGeneration(v *Vehicle) string {
	if v == nil {
		return "unknown"
	}
	m := strings.ToUpper(strings.TrimSpace(v.Model))
	switch {
	case strings.HasPrefix(m, "R2"):
		return "r2"
	case !strings.HasPrefix(m, "R1"):
		return "unknown"
	case v.ModelYear >= 2025 || strings.HasPrefix(strings.ToUpper(v.TrimID), "G2-"):
		return "gen2"
	case v.ModelYear > 0:
		return "gen1"
	}
	return "unknown"
}

// batteryShapesPerVehicle bounds the shape lines of one truck in one process.
const batteryShapesPerVehicle = 6

const (
	shapeMaxDepth    = 6
	shapeMaxFields   = 32 // distinct entries in one message
	shapeMaxChars    = 600
	shapeMaxFieldNum = 64 // a larger number in a nested value means it is not a message
	shapeCut         = "..."
)

// payloadShape describes a protobuf payload by its layout. text is the length, the top-level field numbers, then each field as
// number:wire-type; a length-delimited field adds /length and, when it parses as a message and is not printable text, its fields
// in braces; fields of one layout in one message are written once with xN, and anything left out is marked "...". key is the
// same without lengths and counts, so a frame that only differs in size is not a new shape.
//
// No field value is written. Protobuf does not say whether a length-delimited field is a message, so a packed or binary value
// that happens to parse as one shows as a layout, and some of its bytes then read as field numbers.
func payloadShape(raw []byte) (key, text string) {
	if len(raw) >= 2 && raw[0] == 0x1f && raw[1] == 0x8b {
		return "gzip", fmt.Sprintf("bytes=%d gzip", len(raw))
	}
	var walk func(buf []byte, depth int) (keys, texts []string, ok bool)
	walk = func(buf []byte, depth int) (keys, texts []string, ok bool) {
		var counts []int
		at := map[string]int{}
		plausible, cut := true, false
		err := pbScan(buf, func(field, wire int, val []byte) {
			if field < 1 || (depth > 0 && field > shapeMaxFieldNum) {
				plausible = false
				return
			}
			k := fmt.Sprintf("%d:%d", field, wire)
			s := k
			if wire == 2 {
				s += fmt.Sprintf("/%d", len(val))
				if !printableText(val) {
					if depth+1 >= shapeMaxDepth {
						s += "{" + shapeCut + "}"
					} else if ck, ct, ok := walk(val, depth+1); ok && len(ck) > 0 {
						k += "{" + strings.Join(ck, ",") + "}"
						s += "{" + strings.Join(ct, ",") + "}"
					}
				}
			}
			if n, seen := at[k]; seen {
				counts[n]++
				return
			}
			if len(keys) == shapeMaxFields {
				cut = true
				return
			}
			at[k] = len(keys)
			keys, texts, counts = append(keys, k), append(texts, s), append(counts, 1)
		})
		for i, n := range counts {
			if n > 1 {
				texts[i] += fmt.Sprintf("x%d", n)
			}
		}
		if cut {
			keys, texts = append(keys, shapeCut), append(texts, shapeCut)
		}
		return keys, texts, err == nil && plausible
	}
	keys, texts, ok := walk(raw, 0)
	if !ok {
		keys, texts = append(keys, "unreadable"), append(texts, "unreadable")
	}
	// The top-level numbers come first, so that the length cut below cannot hide that a field is there.
	var top []string
	seen := map[int]bool{}
	_ = pbScan(raw, func(field, _ int, _ []byte) {
		if !seen[field] && len(top) < shapeMaxFields {
			seen[field] = true
			top = append(top, strconv.Itoa(field))
		}
	})
	head := []string{fmt.Sprintf("bytes=%d", len(raw))}
	if len(top) > 0 {
		head = append(head, "top="+strings.Join(top, ","))
	}
	text = strings.Join(append(head, texts...), " ")
	if len(text) > shapeMaxChars {
		text = text[:shapeMaxChars-len(shapeCut)] + shapeCut
	}
	key = strings.Join(keys, " ")
	return key[:min(len(key), shapeMaxChars)], text
}

// printableText reports whether b reads as text, which is never looked into.
func printableText(b []byte) bool {
	if len(b) == 0 || !utf8.Valid(b) {
		return false
	}
	for _, r := range string(b) {
		if !unicode.IsPrint(r) {
			return false
		}
	}
	return true
}

// validVarintLen reports whether a length prefix l fits in the rest bytes left, without overflowing int.
func validVarintLen(l uint64, rest int) bool { return rest >= 0 && l <= uint64(rest) }

// lengthPrefix reads a length-delimited field's prefix at buf[i:], returning the value's start and end.
func lengthPrefix(buf []byte, i int) (start, end int, ok bool) {
	l, m := binary.Uvarint(buf[i:])
	if m <= 0 || !validVarintLen(l, len(buf)-i-m) {
		return 0, 0, false
	}
	return i + m, i + m + int(l), true
}

// countBatteryFrame tells the observer what one frame held.
func (m *StateMonitor) countBatteryFrame(generation, outcome string) {
	m.mu.RLock()
	obs := m.sleepObserver
	m.mu.RUnlock()
	if o, ok := obs.(BatteryObserver); ok {
		o.OnBatteryFrame(generation, outcome)
	}
}

// countBatterySession tells the observer how one subscription session ended.
func (m *StateMonitor) countBatterySession(vehicleID, result string) {
	gen := truckGeneration(m.VehicleInfo(vehicleID))
	m.mu.RLock()
	obs := m.sleepObserver
	m.mu.RUnlock()
	if o, ok := obs.(BatteryObserver); ok {
		o.OnBatterySession(gen, result)
	}
}

// logBatteryShape logs what a frame without cell temperatures is made of, once per truck and distinct shape.
func (m *StateMonitor) logBatteryShape(vehicleID, generation string, bt *BatteryTemp) {
	m.mu.Lock()
	seen := m.batteryShapes[vehicleID]
	if seen == nil {
		seen = map[string]bool{}
		m.batteryShapes[vehicleID] = seen
	}
	key := bt.Outcome + " " + bt.shapeKey
	first := !seen[key] && len(seen) < batteryShapesPerVehicle
	if first {
		seen[key] = true
	}
	m.mu.Unlock()
	if first {
		m.logger.Info("parallax battery_state shape", "vehicle", logVehicle(vehicleID), "generation", generation,
			"outcome", bt.Outcome, "shape", bt.Shape)
	}
}
