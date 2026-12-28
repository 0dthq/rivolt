package entitlements

import (
	"fmt"
	"time"

	"github.com/google/uuid"
)

// FreeYearGrantSQL is the SQL boolean "this entitlements row is the free year of an account created before the switch": a grant that is still
// active (a revoked one is ended) and ends on or after FreeYearEnd. ent and user are the aliases of the entitlements and users rows. It has no
// clock: the recording gate adds "and it is over", the notice job "and it ends soon", so an account that will be paused is one the job notices.
// The model off, or no free-year end: "FALSE".
func FreeYearGrantSQL(p Policy, ent, user string) string {
	if !p.On() || p.FreeYearEnd.IsZero() {
		return "FALSE"
	}
	return fmt.Sprintf("(%[1]s.source = 'grant' AND %[1]s.status = 'active' AND %[1]s.current_period_end >= %[3]s AND %[2]s.created_at < %[4]s)",
		ent, user, timeSQL(p.FreeYearEnd), timeSQL(p.From))
}

// timeSQL is a time as a timestamptz literal.
func timeSQL(t time.Time) string {
	return fmt.Sprintf("'%s'::timestamptz", t.UTC().Format(time.RFC3339Nano))
}

// RecordingAllowedSQL is Policy.AccessFor as a SQL boolean over one users row: true unless the account is paused (the phase is anything but
// PhasePaused). The lease coordinator and the Rivian user lists put it in their queries, so a paused account's session is never used and its
// truck is released within one reconcile, on every pod, from Postgres alone (docs/PRO_ONLY_MODEL.md, section 4).
//
// user is the alias of the users row in the caller's query. now is a SQL timestamptz expression: "now()" in the server, a literal in the parity
// test, which runs the same cases through AccessFor and through this with one clock. The policy's values are formatted as literals (a parsed
// time and whole seconds, never text from outside), so the expression has no parameters and fits any caller's query. A policy that is off
// gives "TRUE", so with the model off every query that includes it is unchanged in meaning. demo (uuid.Nil: none) is always allowed.
//
// The rules are AccessFor's, row for row (entitlements.go grantEnd and access.go stoppedAt are mirrored in the stop() and grants() pieces):
//   - an account of unknown creation time is allowed (a failed lookup shows more, never less);
//   - grandfathered: created before the switch, no founding row still granting at the switch, and no free year that ran to its end;
//   - Pro: any row granting now, or the synthetic trial (created at or after the switch, no real trial row: it has no end until the first
//     real truck, then runs the trial length from that truck's row);
//   - grace: any row (the synthetic trial included; a paid row from its own stop, its payment grace included) that stopped less than the
//     grace ago.
func RecordingAllowedSQL(p Policy, now string, demo uuid.UUID, user string) string {
	if !p.On() {
		return "TRUE"
	}
	f := timeSQL(p.From)
	secs := func(d time.Duration) string { return fmt.Sprintf("interval '%d seconds'", int64(d/time.Second)) }
	trial, grace, paidGrace := secs(p.Trial), secs(p.Grace), secs(Grace)
	// stop(T) is stoppedAt(row, T) for the entitlements row e: when it stopped granting, null while it still grants at T.
	stop := func(t string) string {
		return fmt.Sprintf(`(CASE e.status
		    WHEN 'active' THEN CASE WHEN e.current_period_end IS NOT NULL AND %[1]s >= e.current_period_end THEN e.current_period_end END
		    WHEN 'past_due' THEN CASE WHEN e.current_period_end IS NOT NULL AND %[1]s >= e.current_period_end + %[2]s THEN e.current_period_end + %[2]s END
		    WHEN 'ended' THEN LEAST(e.current_period_end, e.updated_at)
		  END)`, t, paidGrace)
	}
	// grants is grantEnd's "grants right now" for the row e.
	grants := fmt.Sprintf(`((e.status = 'active' AND (e.current_period_end IS NULL OR %[1]s < e.current_period_end))
		   OR (e.status = 'past_due' AND e.current_period_end IS NOT NULL AND %[1]s < e.current_period_end + %[2]s))`, now, paidGrace)
	truck := fmt.Sprintf(`(SELECT min(v.created_at) FROM vehicles v WHERE v.user_id = %[1]s.id AND v.rivian_vehicle_id <> '' AND v.rivian_vehicle_id NOT LIKE 'electrafi-%%')`, user)
	demoSQL := ""
	if demo != uuid.Nil {
		demoSQL = fmt.Sprintf("%s.id = '%s'::uuid OR ", user, demo)
	}
	return fmt.Sprintf(`(%[1]s%[2]s.created_at IS NULL
	  OR (%[2]s.created_at < %[3]s AND NOT EXISTS (SELECT 1 FROM entitlements e WHERE e.user_id = %[2]s.id AND e.source = 'founding'
	        AND (%[4]s IS NULL OR %[4]s > %[3]s))
	      AND NOT EXISTS (SELECT 1 FROM entitlements e WHERE e.user_id = %[2]s.id AND %[11]s AND e.current_period_end <= %[7]s))
	  OR EXISTS (SELECT 1 FROM entitlements e WHERE e.user_id = %[2]s.id AND %[5]s)
	  OR EXISTS (SELECT 1 FROM entitlements e WHERE e.user_id = %[2]s.id AND e.source IN ('trial', 'founding', 'grant', 'stripe', 'apple')
	        AND %[6]s IS NOT NULL AND %[7]s < %[6]s + %[8]s)
	  OR (%[2]s.created_at >= %[3]s AND NOT EXISTS (SELECT 1 FROM entitlements e WHERE e.user_id = %[2]s.id AND e.source = 'trial')
	        AND (%[9]s IS NULL OR %[7]s < %[9]s + %[10]s + %[8]s)))`,
		demoSQL, user, f, stop(f), grants, stop(now), now, grace, truck, trial, FreeYearGrantSQL(p, "e", user))
}
