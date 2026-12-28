package ledger

import "time"

// ProblemsSince compares the charging problems recorded before a service visit with those after it.
type ProblemsSince struct {
	VisitAt time.Time `json:"visit_at"`
	// FastCharges and OtherCharges count the sessions after the visit that added energy, so "none since" is never read into a truck that
	// hasn't charged.
	FastCharges  int           `json:"fast_charges"`
	OtherCharges int           `json:"other_charges"`
	Kinds        []ProblemKind `json:"kinds"`
}

// ProblemKind counts the stops where one kind of problem was recorded.
type ProblemKind struct {
	Kind   string `json:"kind"`
	Fast   bool   `json:"fast"`
	Before int    `json:"before"`
	After  int    `json:"after"`
}

// SinceVisit sorts ps's stops around visit. A stop that isn't worth reporting by itself (ProblemStop.Suggested) doesn't count: a home session
// that was only stopped says nothing about the repair.
func SinceVisit(in Input, ps ChargeProblems, visit time.Time) ProblemsSince {
	out := ProblemsSince{VisitAt: visit.UTC(), Kinds: []ProblemKind{}}
	charges, _ := EffectiveCharges(in.Charges)
	for _, c := range charges {
		if isOpen(chargeState(c)) || !addedCharge(c) || !c.StartedAt.After(visit) {
			continue
		}
		if isDCFC(c) {
			out.FastCharges++
		} else {
			out.OtherCharges++
		}
	}
	type key struct {
		kind string
		fast bool
	}
	at := map[key]int{}
	for _, fast := range []bool{true, false} {
		for _, k := range []string{ProblemFailed, ProblemCutOff, ProblemPowerDrop, ProblemError} {
			at[key{k, fast}] = len(out.Kinds)
			out.Kinds = append(out.Kinds, ProblemKind{Kind: k, Fast: fast})
		}
	}
	for _, s := range ps.Stops {
		if !s.Suggested {
			continue
		}
		seen := map[string]bool{}
		for _, e := range s.Events {
			i, ok := at[key{e.Kind, s.Fast}]
			if !ok || seen[e.Kind] {
				continue
			}
			seen[e.Kind] = true
			if s.StartedAt.After(visit) {
				out.Kinds[i].After++
			} else {
				out.Kinds[i].Before++
			}
		}
	}
	kept := out.Kinds[:0]
	for _, k := range out.Kinds {
		if k.Before+k.After > 0 {
			kept = append(kept, k)
		}
	}
	out.Kinds = kept
	return out
}
