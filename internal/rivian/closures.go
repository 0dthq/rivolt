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
	s.markClosureMembers(data)
	s.deriveClosures()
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
	out.ClosuresSeen |= next.ClosuresSeen
	out.ClosuresOpen = out.ClosuresOpen&^next.ClosuresSeen | next.ClosuresOpen
	out.deriveClosures()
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
	// Kept across states: a reading that came once counts, whatever the last state says.
	if m.liveSeen == nil {
		m.liveSeen = map[string]uint32{}
	}
	m.liveSeen[vehicleID] |= liveFieldsIn(st)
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
		logUnreportedLiveFields(logger, v, m.liveSeen[vehicleID])
	}
}

// One bit per door, closure and lock the truck can report (State.ClosuresSeen and ClosuresOpen): a frame carries only what changed, so one
// door's word must not stand for the other three.
const (
	lockFL uint32 = 1 << iota
	lockFR
	lockRL
	lockRR
	lockFrunk
	lockLiftgate
	lockTonneau
	lockTailgate
	lockBinL
	lockBinR
	doorFL
	doorFR
	doorRL
	doorRR
	shutFrunk
	shutLiftgate
	shutTailgate
	shutTonneau

	allDoorLocks = lockFL | lockFR | lockRL | lockRR
	anyLock      = allDoorLocks | lockFrunk | lockLiftgate | lockTonneau | lockTailgate | lockBinL | lockBinR
	anyDoor      = doorFL | doorFR | doorRL | doorRR
)

// closureModels: what a model must have reported before "everything closed and locked" may be said. A model not listed never qualifies.
// The R1T is not listed: no feed we read says whether its gear tunnel doors are closed, only whether they are locked.
var closureModels = map[string]uint32{
	"R1S": anyDoor | shutFrunk | shutLiftgate | shutTailgate | allDoorLocks | lockFrunk | lockLiftgate | lockTailgate,
	"R2":  anyDoor | shutFrunk | shutLiftgate | allDoorLocks | lockFrunk | lockLiftgate,
}

func closuresComplete(model string, seen uint32) bool {
	need := closureModels[strings.ToUpper(strings.TrimSpace(model))]
	return need != 0 && seen&need == need
}

// setClosure records what one member said: open means not closed, or for a lock not locked.
func (s *State) setClosure(member uint32, open bool) {
	s.ClosuresSeen |= member
	if open {
		s.ClosuresOpen |= member
	} else {
		s.ClosuresOpen &^= member
	}
}

// deriveClosures sets each group's boolean from its members. A group with no member seen keeps what it has (an older snapshot, a replay).
func (s *State) deriveClosures() {
	group := func(c ClosureSet, mask uint32, dst *bool) {
		if s.ClosuresSeen&mask != 0 {
			*dst = s.ClosuresOpen&mask == 0
			s.ClosuresUnreported &^= c
		}
	}
	group(closureLocked, anyLock, &s.Locked)
	// Four doors share one word: "closed" needs all four to have said so, "not closed" needs only one.
	if s.ClosuresSeen&anyDoor != 0 {
		s.DoorsClosed = s.ClosuresOpen&anyDoor == 0
		if !s.DoorsClosed || s.ClosuresSeen&anyDoor == anyDoor {
			s.ClosuresUnreported &^= closureDoors
		} else {
			s.ClosuresUnreported |= closureDoors
		}
	}
	group(closureFrunk, shutFrunk, &s.FrunkClosed)
	group(closureLiftgate, shutLiftgate, &s.LiftgateClosed)
	group(closureTailgate, shutTailgate, &s.TailgateClosed)
	group(closureTonneau, shutTonneau, &s.TonneauClosed)
}

// markClosureMembers records each member this vehicleState names.
func (s *State) markClosureMembers(data vehicleStateData) {
	vs := data.VehicleState
	s.ClosuresSeen, s.ClosuresOpen = 0, 0
	for member, v := range map[uint32]permissiveString{
		lockFL: vs.DoorFrontLeftLocked.Value, lockFR: vs.DoorFrontRightLocked.Value, lockRL: vs.DoorRearLeftLocked.Value, lockRR: vs.DoorRearRightLocked.Value,
		lockFrunk: vs.ClosureFrunkLocked.Value, lockLiftgate: vs.ClosureLiftgateLocked.Value, lockTonneau: vs.ClosureTonneauLocked.Value,
		lockTailgate: vs.ClosureTailgateLocked.Value, lockBinL: vs.ClosureSideBinLeftLocked.Value, lockBinR: vs.ClosureSideBinRightLocked.Value,
	} {
		if w := strings.TrimSpace(string(v)); reportedAs("locked", "unlocked", w) {
			s.setClosure(member, !strings.EqualFold(w, "locked"))
		}
	}
	for member, v := range map[uint32]permissiveString{
		doorFL: vs.DoorFrontLeftClosed.Value, doorFR: vs.DoorFrontRightClosed.Value, doorRL: vs.DoorRearLeftClosed.Value, doorRR: vs.DoorRearRightClosed.Value,
		shutFrunk: vs.ClosureFrunkClosed.Value, shutLiftgate: vs.ClosureLiftgateClosed.Value, shutTailgate: vs.ClosureTailgateClosed.Value,
		shutTonneau: vs.ClosureTonneauClosed.Value,
	} {
		// "ajar" is a word too: not closed.
		if w := strings.TrimSpace(string(v)); reportedAs("open", "closed", w) || strings.EqualFold(w, "ajar") {
			s.setClosure(member, !strings.EqualFold(w, "closed"))
		}
	}
}
