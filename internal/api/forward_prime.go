package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/forward"
	"github.com/apohor/rivolt/internal/rivian"
)

// errPrimePending: the vehicle lookup after a sign-in was not made by the pod that took the sign-in (it does not hold the user's group) and the
// owner did not answer in time. The owner's own pass looks the user up shortly (the sign-in nudge), so this is not a failed lookup.
var errPrimePending = errors.New("vehicles prime: left to the group's owner")

// vehiclesPrimeWire is the owner's answer to a forwarded vehicles_prime.
type vehiclesPrimeWire struct {
	Count int `json:"count"`
}

// primeFailedClass marks an owner reply that says Rivian (or the database) failed the lookup, as opposed to the owner not answering.
const primeFailedClass = "prime_failed"

// ServeVehiclesPrime is the owner's side of a forwarded vehicles_prime: the same lookup the sign-in makes, run on the pod that holds the
// group (the caller's context carries the forward runner's permit and the user).
func ServeVehiclesPrime(ctx context.Context, lc rivian.Account, d *sql.DB, uid uuid.UUID, logger *slog.Logger) forward.Result {
	n, err := primeUserVehicles(ctx, lc, d, uid, logger)
	if err != nil {
		return forward.Result{Status: http.StatusBadGateway, Class: primeFailedClass, Body: json.RawMessage(`{}`)}
	}
	raw, _ := json.Marshal(vehiclesPrimeWire{Count: n})
	return forward.Result{Status: http.StatusOK, Body: raw}
}

// primeForward moves the post-sign-in vehicle lookup to the owner of the user's group when this pod does not hold it.
type primeForward struct {
	fw      StateForwarder
	groupOf func(ctx context.Context, uid string) (group string, ok bool, err error)
	// between asks for a group with no owner yet, and the time no further ask starts after; zero: primeOwnerEvery, primeOwnerWait
	every, wait time.Duration
}

// A first connect's group has no lease until the lead pass (every 5 s) sees the stored session, and a pod that serves nothing locally answers
// `no_local` at once. Ask again until an owner is there: no Rivian call was made. The interval outlasts the lease view's 2 s cache and the wait
// outlasts a pass. `no_local` also covers Redis down or a draining owner, where one ask itself takes seconds, so the bound is on time, not on
// the number of asks: the last ask may start at primeOwnerWait and still has to fit the sign-in's route deadline.
const (
	primeOwnerEvery = 2200 * time.Millisecond
	primeOwnerWait  = 9 * time.Second
)

// prime reports handled=false when this pod should look the user up itself, as before: nothing is forwarded (no forwarder, group not known
// yet, a read error) or the forwarder served the call here without a permit (nobody to ask). handled=true means n and err are the answer:
//   - this pod holds the group (local ran under its permit): the local result;
//   - the owner answered: its count, or a plain error when its lookup failed;
//   - the owner was asked and did not answer in time: errPrimePending. No Rivian call is made from this pod, and none is repeated.
func (p *primeForward) prime(ctx context.Context, uid uuid.UUID, local func(context.Context) (int, error)) (n int, handled bool, err error) {
	if p == nil || p.fw == nil || p.groupOf == nil {
		return 0, false, nil
	}
	group, ok, gerr := p.groupOf(ctx, uid.String())
	if gerr != nil || !ok {
		return 0, false, nil
	}
	// local is not run inside Do: the forwarder calls it for a held or acquired group (the context it passes carries the group's permit) and
	// also on its fail-soft path, where a call would be refused by the lease guard. Do's outcome says which, so the lookup runs below,
	// and only for the first two.
	var called bool
	var permitCtx context.Context
	every, wait := p.every, p.wait
	if every <= 0 {
		every = primeOwnerEvery
	}
	if wait <= 0 {
		wait = primeOwnerWait
	}
	var res forward.Result
	var outcome string
	var derr error
	for start := time.Now(); ; {
		res, outcome, derr = p.fw.Do(ctx, forward.Call{Kind: forward.KindVehiclesPrime, User: uid.String(), Group: group, Args: forward.VehiclesPrimeArgs{}},
			func(c context.Context) (forward.Result, error) {
				called, permitCtx = true, c
				return forward.Result{Status: http.StatusServiceUnavailable, Class: forward.ClassUnavailable}, nil
			})
		if outcome != "no_local" || time.Since(start)+every > wait {
			break
		}
		select {
		case <-ctx.Done():
			return 0, true, errPrimePending
		case <-time.After(every):
		}
	}
	ran := called && (outcome == "held" || outcome == "acquired")
	unpermitted := called && !ran
	if ran {
		n, err = local(permitCtx)
	}
	switch {
	case ran:
		return n, true, err
	case unpermitted:
		return 0, false, nil
	case derr != nil:
		return 0, true, errPrimePending
	case res.Status == http.StatusOK:
		var w vehiclesPrimeWire
		if json.Unmarshal(res.Body, &w) != nil || w.Count < 0 {
			return 0, true, errPrimePending
		}
		return w.Count, true, nil
	case res.Class == primeFailedClass:
		return 0, true, errors.New("vehicles prime: the group's owner could not look the vehicles up")
	}
	return 0, true, errPrimePending
}

type vehiclesPrimeKey struct{}

// withVehiclesPrime puts the forwarded lookup on the request context, where finishRivianConnect (the shared tail of the password and MFA legs)
// reads it.
func withVehiclesPrime(p *primeForward) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), vehiclesPrimeKey{}, p)))
		})
	}
}

func vehiclesPrimeFrom(ctx context.Context) *primeForward {
	p, _ := ctx.Value(vehiclesPrimeKey{}).(*primeForward)
	return p
}
