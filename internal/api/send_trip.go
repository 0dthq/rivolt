package api

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"

	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/forward"
	"github.com/apohor/rivolt/internal/rivian"
	"github.com/apohor/rivolt/internal/settings"
)

// "Send to truck" (flag send_to_truck): the planner's trip, sent to the truck's navigation by the owner of the vehicle's group. One tap is one
// send at most, whichever pods handle it: the web makes an id per tap, and the pod that sends claims it first (SendTripClaims). Nothing about the
// trip is stored or logged, only how it ended.

const (
	sendTripClaimTTL = 24 * time.Hour
	sendTripClaimOp  = 2 * time.Second
	// claimPending: taken, and not known yet how it ended.
	claimPending = "pending"
	// sendTripPerHour is how many sends one person may make at once, from the web and the app together: each day of the longest trip (10), and some
	// again. After that one more every 1/sendTripPerHour of an hour (4 minutes). Asking whether they may is not counted.
	sendTripPerHour = 15
)

// SendTripClaims remembers which taps were taken and how they ended: in Redis, or in memory on an install without it (a single pod).
type SendTripClaims struct {
	rdb    redis.Cmdable
	prefix string
	mu     sync.Mutex
	local  map[string]sendTripClaim
}

type sendTripClaim struct {
	val   string
	until time.Time
}

// NewSendTripClaims takes the install's Redis client, or nil.
func NewSendTripClaims(rdb *redis.Client, prefix string) *SendTripClaims {
	c := &SendTripClaims{prefix: prefix, local: map[string]sendTripClaim{}}
	if rdb != nil {
		c.rdb = rdb
	}
	return c
}

func (c *SendTripClaims) key(user, sendID string) string {
	h := sha256.Sum256([]byte(user + "|" + sendID))
	return c.prefix + ":send_trip:" + hex.EncodeToString(h[:])
}

// take claims the tap. When it was taken before, won is false and out is how that ended (unknown while it is still running). An error means the
// claim isn't certain, so the caller must not send.
func (c *SendTripClaims) take(ctx context.Context, user, sendID string) (won bool, out rivian.SendTripOutcome, err error) {
	k, val := c.key(user, sendID), ""
	if c.rdb != nil {
		cctx, cancel := context.WithTimeout(ctx, sendTripClaimOp)
		defer cancel()
		if won, err = c.rdb.SetNX(cctx, k, claimPending, sendTripClaimTTL).Result(); err != nil || won {
			return won, out, err
		}
		if val, err = c.rdb.Get(cctx, k).Result(); err != nil {
			return false, out, err
		}
	} else {
		c.mu.Lock()
		defer c.mu.Unlock()
		now := time.Now()
		for kk, e := range c.local {
			if now.After(e.until) {
				delete(c.local, kk)
			}
		}
		e, ok := c.local[k]
		if !ok {
			c.local[k] = sendTripClaim{val: claimPending, until: now.Add(sendTripClaimTTL)}
			return true, out, nil
		}
		val = e.val
	}
	if val == claimPending || json.Unmarshal([]byte(val), &out) != nil {
		out = rivian.SendTripOutcome{Result: rivian.TripUnknown}
	}
	return false, out, nil
}

// done writes how a claimed tap ended.
func (c *SendTripClaims) done(ctx context.Context, user, sendID string, out rivian.SendTripOutcome) {
	k := c.key(user, sendID)
	raw, _ := json.Marshal(out)
	if c.rdb != nil {
		cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), sendTripClaimOp)
		defer cancel()
		_ = c.rdb.SetArgs(cctx, k, raw, redis.SetArgs{Mode: "XX", KeepTTL: true}).Err() // it stays pending: a repeat reads "unknown"
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if e, ok := c.local[k]; ok {
		e.val = string(raw)
		c.local[k] = e
	}
}

// ServeSendTrip does the work of one send_trip on the pod that holds the vehicle: the send, or without a trip the question whether the account
// may (a "not_sent" with the reason, or an empty result when it may).
func ServeSendTrip(ctx context.Context, c rivian.Client, claims *SendTripClaims, user string, a *forward.SendTripArgs) rivian.SendTripOutcome {
	s, ok := c.(rivian.TripSender)
	if !ok || claims == nil {
		return rivian.SendTripOutcome{Result: rivian.TripNotSent, Reason: rivian.TripReasonNotOffered}
	}
	if a.Trip == nil {
		if reason := s.CanSendTrip(ctx, a.VehicleID); reason != "" {
			return rivian.SendTripOutcome{Result: rivian.TripNotSent, Reason: reason}
		}
		return rivian.SendTripOutcome{}
	}
	won, out, err := claims.take(ctx, user, a.SendID)
	if err != nil {
		return rivian.SendTripOutcome{Result: rivian.TripUnknown} // nothing sent here, but another pod may have sent this tap before
	}
	if !won {
		return out
	}
	out = s.SendTrip(ctx, sendTripInput(a))
	claims.done(ctx, user, a.SendID, out)
	return out
}

func sendTripInput(a *forward.SendTripArgs) rivian.SendTripInput {
	in := rivian.SendTripInput{VehicleID: a.VehicleID, ArrivalPercent: a.Trip.ArrivalPercent, NetworkIDs: a.Trip.NetworkIDs, AvoidAdapterRequired: a.Trip.AvoidAdapterRequired}
	for _, s := range a.Trip.Stops {
		in.Stops = append(in.Stops, rivian.SendTripStop(s))
	}
	if p := a.Trip.RoutePreferences; p != nil {
		in.RoutePreferences = &rivian.RoutePreferences{AvoidTolls: p.AvoidTolls, AvoidFerries: p.AvoidFerries, AvoidHighways: p.AvoidHighways}
	}
	return in
}

// sendTrip runs a on the pod that holds the vehicle's group.
func (sf *stateForward) sendTrip(ctx context.Context, c rivian.Client, claims *SendTripClaims, user string, a *forward.SendTripArgs) rivian.SendTripOutcome {
	if sf == nil || sf.fw == nil || sf.groupOf == nil || !sf.forwardable(c) {
		return ServeSendTrip(ctx, c, claims, user, a)
	}
	group, ok := sf.groupOf(a.VehicleID)
	if !ok {
		if !sf.fw.NoGroup(forward.KindSendTrip) {
			return rivian.SendTripOutcome{Result: rivian.TripNotSent}
		}
		return ServeSendTrip(ctx, c, claims, user, a)
	}
	var out rivian.SendTripOutcome
	ran := false
	res, _, err := sf.fw.Do(ctx, forward.Call{Kind: forward.KindSendTrip, User: user, Group: group, Args: a},
		func(ctx context.Context) (forward.Result, error) {
			ran = true
			out = ServeSendTrip(ctx, c, claims, user, a)
			return forward.Result{Status: http.StatusOK}, nil
		})
	if ran {
		return out
	}
	if err == nil && res.Status == http.StatusOK && json.Unmarshal(res.Body, &out) == nil && (out.Result != "" || a.Trip == nil) {
		return out
	}
	if a.Trip == nil {
		return rivian.SendTripOutcome{Result: rivian.TripNotSent, Reason: rivian.TripReasonNoRole}
	}
	// No answer from the owner, which may still be sending or may never have got the message. Taking the tap ourselves settles it: if it was free,
	// nobody can send it any more.
	won, out, err := claims.take(context.WithoutCancel(ctx), user, a.SendID)
	switch {
	case err != nil:
		return rivian.SendTripOutcome{Result: rivian.TripUnknown}
	case won:
		out = rivian.SendTripOutcome{Result: rivian.TripNotSent}
		claims.done(ctx, user, a.SendID, out)
	}
	return out
}

type sendTripAPI struct {
	client   func(uuid.UUID) rivian.Client
	forward  func(uuid.UUID) *stateForward
	networks func(context.Context, uuid.UUID) []string
	claims   *SendTripClaims
	logger   *slog.Logger
}

func newSendTripAPI(d Deps) *sendTripAPI {
	return &sendTripAPI{
		client:  func(uid uuid.UUID) rivian.Client { return clientFor(d, uid) },
		forward: d.stateForward,
		networks: func(ctx context.Context, uid uuid.UUID) []string {
			nets, err := settings.GetChargingNetworks(ctx, d.Settings.For(uid))
			if err != nil {
				return nil // as the planner: without them
			}
			var ids []string
			for _, p := range settings.NetworkPreferenceList(nets) {
				ids = append(ids, p.NetworkID)
			}
			return ids
		},
		claims: NewSendTripClaims(d.Redis, d.RedisPrefix),
		logger: d.Logger,
	}
}

// check answers whether the button may be shown for the vehicle.
func (a *sendTripAPI) check(uid uuid.UUID, w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	if auth.IsImpersonating(r.Context()) { // an admin viewing as someone can't send, and Rivian isn't asked on that person's session
		writeJSON(w, http.StatusOK, map[string]any{"can_send": false, "reason": rivian.TripReasonNotOffered})
		return
	}
	out := a.forward(uid).sendTrip(r.Context(), a.client(uid), a.claims, uid.String(), &forward.SendTripArgs{VehicleID: chi.URLParam(r, "vehicleID")})
	writeJSON(w, http.StatusOK, map[string]any{"can_send": out.Result == "", "reason": out.Reason})
}

type sendTripRequest struct {
	SendID               string                 `json:"send_id"`
	Stops                []forward.SendTripStop `json:"stops"`
	ArrivalPercent       *int                   `json:"arrival_percent"`
	AvoidAdapterRequired bool                   `json:"avoid_adapter_required"`
	RoutePreferences     *forward.RoutePrefs    `json:"route_preferences"`
}

// send answers 200 with the outcome for every tap it understood: a 5xx would reach the page as Cloudflare's own.
func (a *sendTripAPI) send(uid uuid.UUID, w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	var req sendTripRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		badRequest(w, "invalid body")
		return
	}
	for i := range req.Stops {
		req.Stops[i].Name, req.Stops[i].Address = placeText(req.Stops[i].Name), placeText(req.Stops[i].Address)
	}
	args := &forward.SendTripArgs{VehicleID: chi.URLParam(r, "vehicleID"), SendID: req.SendID, Trip: &forward.SendTrip{Stops: req.Stops,
		ArrivalPercent: req.ArrivalPercent, NetworkIDs: a.networks(r.Context(), uid), AvoidAdapterRequired: req.AvoidAdapterRequired, RoutePreferences: req.RoutePreferences}}
	raw, err := json.Marshal(args)
	if err == nil {
		_, err = forward.Kinds[forward.KindSendTrip].Validate(raw)
	}
	if err != nil {
		msg := "invalid trip"
		if errors.Is(err, forward.ErrBadArgs) {
			msg = strings.TrimPrefix(err.Error(), "forward: ") // names the field, never its value
		}
		badRequest(w, msg)
		return
	}
	out := a.forward(uid).sendTrip(r.Context(), a.client(uid), a.claims, uid.String(), args)
	if a.logger != nil {
		a.logger.Info("send to truck", "user_id", uid.String(), "op", "sendTripToVehicle", "result", out.Result, "reason", out.Reason)
	}
	writeJSON(w, http.StatusOK, out)
}

// placeText is s on one line, cut to what the forwarder takes.
func placeText(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	if len(s) > forward.MaxPlaceText {
		s = strings.ToValidUTF8(s[:forward.MaxPlaceText], "")
	}
	return s
}
