package rivian

import (
	"math"
	"time"
)

// sampleParkedHeadingDeg is the way the sample truck faces whenever it stands.
const sampleParkedHeadingDeg = 265.0

// stateAt is the segment's i-th frame as a sample truck reports it: the recorded columns, plus what a real R1S says that vehicle_state keeps
// no column for, so Live on the sample has the rows a real truck's has. An R1S never reports a tailgate or a tonneau, so this one does not.
func (s sampleSeg) stateAt(i int) State {
	st := s.frameAt(i).toState()
	st.ClosuresUnreported = closureTailgate | closureTonneau
	for _, m := range []uint32{lockFL, lockFR, lockRL, lockRR, lockFrunk, lockLiftgate, doorFL, doorFR, doorRL, doorRR, shutFrunk, shutLiftgate} {
		st.setClosure(m, false)
	}
	st.deriveClosures()
	st.WindowFrontLeftClosed, st.WindowFrontRightClosed, st.WindowRearLeftClosed, st.WindowRearRightClosed = "closed", "closed", "closed", "closed"
	st.TwelveVoltBatteryHealth, st.WiperFluidState, st.AlarmSoundStatus = "normal_operation", "normal", "false"
	st.CabinPreconditioningStatus, st.RemoteChargingAvailable = "not_preconditioning", "true"
	st.GearGuardLocked, st.HeadingDeg = "locked", sampleParkedHeadingDeg
	st.ChargePortState = "closed"
	if st.ChargerStatus == "chrgr_sts_connected_charging" {
		st.ChargePortState = "open"
	}
	switch s.kind {
	case segDrive:
		st.GearGuardLocked = "unlocked"
		st.HeadingDeg = s.headingAt(i)
	case segCharge:
		st.TimeToEndMins = math.Max(1, math.Round(s.end.Sub(s.start.Add(time.Duration(i)*s.step)).Minutes()))
	}
	return st
}

// headingAt is the compass bearing the truck drives at the i-th frame: toward the next place it gets to, or from the last one at the end.
// North is 360, since 0 reads as not reported.
func (s sampleSeg) headingAt(i int) float64 {
	here := s.frameAt(i)
	for _, step := range []int{1, -1} {
		for j := i + step; j >= 0 && j < s.frames(); j += step {
			there := s.frameAt(j)
			if there.Lat == here.Lat && there.Lon == here.Lon {
				continue
			}
			from, to := here, there
			if step < 0 {
				from, to = there, here
			}
			deg := math.Atan2((to.Lon-from.Lon)*math.Cos(from.Lat*math.Pi/180), to.Lat-from.Lat) * 180 / math.Pi
			return 360 - math.Mod(360-deg, 360)
		}
	}
	return sampleParkedHeadingDeg
}
