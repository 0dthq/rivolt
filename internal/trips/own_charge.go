package trips

import (
	"bytes"
	"encoding/json"
)

// withoutOwnCharges takes the account's own past fast charges (overnight.OwnVisit, on the backup of a night) out of a plan before it is stored:
// a saved trip would keep the date after the charge itself was deleted, and others can read it (an admin viewing the account). The backup's
// place stays, as every stop's does, so the trip can still be planned again by way of it. Any other plan is returned as it came.
func withoutOwnCharges(plan json.RawMessage) json.RawMessage {
	if !bytes.Contains(plan, []byte(`"own"`)) && !bytes.Contains(plan, []byte(`"own_near"`)) {
		return plan
	}
	dec := json.NewDecoder(bytes.NewReader(plan))
	dec.UseNumber() // numbers go back as they came
	var v any
	if dec.Decode(&v) != nil {
		return plan // not JSON: the store refuses it
	}
	var strip func(any)
	strip = func(v any) {
		switch x := v.(type) {
		case map[string]any:
			if b, ok := x["overnight_backup"].(map[string]any); ok {
				delete(b, "own_near")
				if c, ok := b["charger"].(map[string]any); ok {
					delete(c, "own")
				}
			}
			for _, e := range x {
				strip(e)
			}
		case []any:
			for _, e := range x {
				strip(e)
			}
		}
	}
	strip(v)
	out, err := json.Marshal(v)
	if err != nil {
		return nil // never store what could not be cleaned
	}
	return out
}
