package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/api"
	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/engage"
	"github.com/apohor/rivolt/internal/push"
	"github.com/apohor/rivolt/internal/settings"
)

// networkConfirmFor maps a just-closed charge to the confirm-or-change
// push, or false when the charge carries no open auto-detection state
// (AC, Rivian-billed, user-priced, legacy, or detection off).
func networkConfirmFor(c charges.Charge) (push.NetworkConfirm, bool) {
	if c.NetworkState != "estimated" && c.NetworkState != "needs_confirmation" {
		return push.NetworkConfirm{}, false
	}
	e := push.NetworkConfirm{
		ChargeID: c.ID,
		Network:  c.Network,
		Cost:     c.Cost,
		Rate:     c.PricePerKWh,
		KWh:      c.EnergyAddedKWh,
		State:    c.NetworkState,
		// Nothing matched: no estimate was written.
		Matched: c.CostSource == "network_estimate" && c.Network != "",
	}
	var ev struct {
		Candidates []struct {
			Network string `json:"network"`
		} `json:"candidates"`
	}
	if len(c.NetworkEvidence) > 0 && json.Unmarshal(c.NetworkEvidence, &ev) == nil {
		names := make([]string, 0, len(ev.Candidates))
		for _, cand := range ev.Candidates {
			names = append(names, cand.Network)
		}
		e.Other = push.CandidateOther(c.Network, names)
	}
	return e, true
}

// networkConfirmKind is the engagement kind that makes the confirm-or-change push once per charge across every replica: a charge's close
// hook can run on two pods around a handover, and a push is not taken back. It is the transactional push that replaces "charging
// complete", so it is claimed as a utility (outside the budget and quiet hours) and only deduplicated.
const networkConfirmKind = "network_confirm"

// claimNetworkConfirm reports whether this pod may send charge chargeID's confirm push, and returns the function that records how
// the send went. A claim that cannot be made (a database fault) still allows the send, as before: a duplicate is better than none.
func claimNetworkConfirm(ctx context.Context, claims engage.Store, uid uuid.UUID, chargeID string, now time.Time) (bool, func(status string)) {
	noop := func(string) {}
	if claims == nil || chargeID == "" {
		return true, noop
	}
	msg := engage.Msg{User: uid, Kind: networkConfirmKind, Key: chargeID, Channel: engage.Push, Utility: true}
	claimed, _, err := claims.Claim(ctx, msg, now, now.Add(-engage.BudgetWindow), engage.MonthlyBudget)
	if err != nil {
		return true, noop
	}
	if !claimed {
		return false, noop
	}
	return true, func(status string) { _ = claims.Mark(ctx, uid, networkConfirmKind, chargeID, status, time.Now()) }
}

const chargeCostKind = "charge_cost"

// sendChargeCost sends the "charge cost" notification when the Money tab has a cost for the session, once per charge across all copies of
// the server (a claim that cannot be made sends nothing). No cost, or settings that cannot be read, sends nothing.
func sendChargeCost(hctx context.Context, svc *push.Service, to *push.Store, claims engage.Store, pool *sql.DB, sf *settings.Factory,
	uid uuid.UUID, c charges.Charge) {
	if pool == nil || sf == nil {
		return
	}
	st := sf.For(uid)
	if st == nil {
		return
	}
	// hctx carries the monitor's fence token, so a copy that no longer owns the truck cannot claim.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(hctx), 10*time.Second)
	defer cancel()
	cfg, err := api.LedgerConfig(ctx, st)
	if err != nil {
		return
	}
	cc, err := settings.GetChargingConfig(ctx, st)
	if err != nil {
		return
	}
	gas := push.GasCompare{PricePerGallon: cc.GasPricePerGallon, MPG: cc.ComparisonMPG}
	if _, priced := push.ChargeCostPayload(c, cfg, gas); !priced {
		return
	}
	gas.MiPerKWh = milesLookup(ctx, milesLookupLimit, func(lctx context.Context) (float64, bool) {
		return api.DrivingMiPerKWh(lctx, pool, sf, uid, c.VehicleID, time.Now())
	})
	p, ok := push.ChargeCostPayload(c, cfg, gas)
	if !ok {
		return
	}
	if !claimChargeCost(ctx, claims, uid, c.ID, time.Now()) {
		return
	}
	svc.NotifyChargingDone(to, p)
	_ = claims.Mark(ctx, uid, chargeCostKind, c.ID, "sent", time.Now())
}

// milesLookupLimit is shorter than the send's own limit, so a slow lookup loses the gas comparison and not the whole notification.
const milesLookupLimit = 3 * time.Second

// milesLookup runs the miles-per-kWh read under its own limit; 0 means no comparison.
func milesLookup(ctx context.Context, limit time.Duration, read func(context.Context) (float64, bool)) float64 {
	lctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	v, ok := read(lctx)
	if !ok {
		return 0
	}
	return v
}

// claimChargeCost is true for the one copy that sends this charge's cost. Unlike the confirm prompt it fails closed: with no claim there is
// no send, so two copies can never both send.
func claimChargeCost(ctx context.Context, claims engage.Store, uid uuid.UUID, chargeID string, now time.Time) bool {
	if claims == nil || chargeID == "" {
		return false
	}
	msg := engage.Msg{User: uid, Kind: chargeCostKind, Key: chargeID, Channel: engage.Push, Utility: true}
	claimed, _, err := claims.Claim(ctx, msg, now, now.Add(-engage.BudgetWindow), engage.MonthlyBudget)
	return err == nil && claimed
}
