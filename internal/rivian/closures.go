package rivian

import (
	"encoding/json"
	"strings"
	"time"
)

// ClosureSet names closure fields of a State. State.ClosuresUnreported holds the ones the truck never reported: for those, the "closed" booleans
// are true and Locked is false (nothing is claimed either way), and clients show nothing. A value type, so copies of a State never share it.
// On the wire it is a list of names, left out when empty.
type ClosureSet uint8

const (
	closureLocked ClosureSet = 1 << iota
	closureDoors
	closureFrunk
	closureLiftgate
	closureTailgate
	closureTonneau

	allClosures = closureLocked | closureDoors | closureFrunk | closureLiftgate | closureTailgate | closureTonneau
)

var closureNames = []string{"locked", "doors", "frunk", "liftgate", "tailgate", "tonneau"}

func (s ClosureSet) has(c ClosureSet) bool { return s&c != 0 }

func (s ClosureSet) names() []string {
	out := []string{}
	for i, n := range closureNames {
		if s.has(1 << i) {
			out = append(out, n)
		}
	}
	return out
}

// MarshalJSON writes the names.
func (s ClosureSet) MarshalJSON() ([]byte, error) { return json.Marshal(s.names()) }

// UnmarshalJSON reads the names; one it does not know is ignored.
func (s *ClosureSet) UnmarshalJSON(b []byte) error {
	var names []string
	if err := json.Unmarshal(b, &names); err != nil {
		return err
	}
	*s = 0
	for _, n := range names {
		for i, known := range closureNames {
			if n == known {
				*s |= 1 << i
			}
		}
	}
	return nil
}

// reportedAs reports whether any of vs is one of the two words Rivian uses for that kind of field.
func reportedAs(a, b string, vs ...string) bool {
	for _, v := range vs {
		if v = strings.TrimSpace(v); strings.EqualFold(v, a) || strings.EqualFold(v, b) {
			return true
		}
	}
	return false
}

// markUnreportedClosures names the closures a vehicleState says nothing about. The aggregates read "locked" for no input, so that is taken back.
func (s *State) markUnreportedClosures(data vehicleStateData) {
	vs := data.VehicleState
	s.ClosuresUnreported = 0
	mark := func(c ClosureSet, reported bool) {
		if !reported {
			s.ClosuresUnreported |= c
		}
	}
	lock := func(vals ...permissiveString) bool {
		for _, v := range vals {
			if reportedAs("locked", "unlocked", string(v)) {
				return true
			}
		}
		return false
	}
	shut := func(vals ...permissiveString) bool {
		for _, v := range vals {
			if reportedAs("open", "closed", string(v)) {
				return true
			}
		}
		return false
	}
	mark(closureLocked, lock(vs.DoorFrontLeftLocked.Value, vs.DoorFrontRightLocked.Value, vs.DoorRearLeftLocked.Value, vs.DoorRearRightLocked.Value,
		vs.ClosureFrunkLocked.Value, vs.ClosureLiftgateLocked.Value, vs.ClosureTonneauLocked.Value, vs.ClosureTailgateLocked.Value,
		vs.ClosureSideBinLeftLocked.Value, vs.ClosureSideBinRightLocked.Value))
	mark(closureDoors, shut(vs.DoorFrontLeftClosed.Value, vs.DoorFrontRightClosed.Value, vs.DoorRearLeftClosed.Value, vs.DoorRearRightClosed.Value))
	mark(closureFrunk, shut(vs.ClosureFrunkClosed.Value))
	mark(closureLiftgate, shut(vs.ClosureLiftgateClosed.Value))
	mark(closureTailgate, shut(vs.ClosureTailgateClosed.Value))
	mark(closureTonneau, shut(vs.ClosureTonneauClosed.Value))
	if s.ClosuresUnreported.has(closureLocked) {
		s.Locked = false
	}
}

// mergeClosures takes from next the closures it reports; the rest stay as out has them, so a silent frame never turns an open door shut.
func mergeClosures(out, next *State) {
	take := func(c ClosureSet, dst *bool, v bool) {
		if !next.ClosuresUnreported.has(c) {
			*dst = v
			out.ClosuresUnreported &^= c
		}
	}
	take(closureLocked, &out.Locked, next.Locked)
	take(closureDoors, &out.DoorsClosed, next.DoorsClosed)
	take(closureFrunk, &out.FrunkClosed, next.FrunkClosed)
	take(closureLiftgate, &out.LiftgateClosed, next.LiftgateClosed)
	take(closureTailgate, &out.TailgateClosed, next.TailgateClosed)
	take(closureTonneau, &out.TonneauClosed, next.TonneauClosed)
}

// closuresSettle is how long after a truck's first state its unreported closures are logged: the other feeds fill some in.
const closuresSettle = 10 * time.Minute

// logUnreportedClosuresLocked says once per truck and pod start which closures its model never reports: the model and the field names, nothing
// that names the truck or its owner, no values. Live monitors only (a replay reports none at all). Caller holds mu.
func (m *StateMonitor) logUnreportedClosuresLocked(vehicleID string, st *State) {
	if !m.parallaxDriveDynamics || st == nil {
		return
	}
	v := m.vehicleInfo[vehicleID]
	if v == nil || v.Model == "" {
		return
	}
	due, seen := m.closuresLogAt[vehicleID]
	switch {
	case !seen:
		if m.closuresLogAt == nil {
			m.closuresLogAt = map[string]time.Time{}
		}
		m.closuresLogAt[vehicleID] = m.clock().Add(closuresSettle)
	case !due.IsZero() && !m.clock().Before(due):
		m.closuresLogAt[vehicleID] = time.Time{}
		logger := m.logger
		if m.closuresLogger != nil {
			logger = m.closuresLogger
		}
		logger.Info("closures never reported", "model", v.Model, "fields", strings.Join(st.ClosuresUnreported.names(), ","))
	}
}
