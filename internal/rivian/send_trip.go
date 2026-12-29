package rivian

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"regexp"
	"strings"
	"sync"
	"time"
)

// Sending a planned trip to the truck (flag send_to_truck): the only thing Rivolt can write at Rivian besides signing in. It is sent once per
// tap of the button and never by itself, a timer or a retry. checkMutation refuses every other mutation at the point where requests leave, and
// this one too unless SendTrip sends it (TestClientMutations).
//
// The input's shape is from reading Rivian's app. `true` means accepted; the first real send (Dec 29, 2026, one truck) did show up in the truck.

const opSendTrip = "sendTripToVehicle"

const qSendTrip = `mutation sendTripToVehicle($attrs: SendTripToVehicleInput!) { sendTripToVehicle(attrs: $attrs) }`

// qTripRoles reads what decides whether a trip may be offered: the account's roles on each vehicle, and whether the vehicle has the active-trip
// feature, which is when Rivian's app asks to wake it.
const (
	opTripRoles = "VehiclesAndEnrollments"
	qTripRoles  = `query VehiclesAndEnrollments {
  currentUser { vehicles { id roles vehicle { vehicleState { supportedFeatures { name status } } } } }
}`
	featureActiveTrip = "ACTIVE_TRIP"
)

// The owner's work for one tap stays under the forward kind's 20 s: the roles, then the send.
const (
	tripRolesTimeout = 5 * time.Second
	sendTripTimeout  = 12 * time.Second
	tripRolesTTL     = 10 * time.Minute
	tripRolesRetry   = 30 * time.Second
)

// ErrMutationNotAllowed: a request that would write something at Rivian that Rivolt has no business writing. Nothing was sent.
var ErrMutationNotAllowed = errors.New("rivian: this mutation is not allowed")

// signInMutations are the documents of the sign-in, the other mutations the client may send.
var signInMutations = map[string]bool{qCreateCSRF: true, qLogin: true, qLoginOTP: true}

// mutationWord finds the keyword anywhere, also after a query in the same document. "mutationType" (introspection) isn't it.
var mutationWord = regexp.MustCompile(`\bmutation\b`)

type sendTripKey struct{}

// checkMutation is called at the point where every GraphQL request to Rivian leaves (doGraphQLAt).
func checkMutation(ctx context.Context, doc string) error {
	if !mutationWord.MatchString(doc) || signInMutations[doc] {
		return nil
	}
	if own, _ := ctx.Value(sendTripKey{}).(bool); own && doc == qSendTrip {
		return nil
	}
	return ErrMutationNotAllowed
}

// Results of a send.
const (
	TripSent    = "sent"     // Rivian answered true
	TripRefused = "refused"  // Rivian answered that it won't
	TripUnknown = "unknown"  // the request left and no clear answer came back
	TripNotSent = "not_sent" // nothing left Rivolt
)

// Reasons that go with a result.
const (
	TripReasonInService  = "in_service"  // refused: the truck is in service
	TripReasonPaused     = "paused"      // not sent: we have stopped calling Rivian for now
	TripReasonBusy       = "busy"        // not sent: the request budget is spent
	TripReasonSignIn     = "sign_in"     // not sent: the Rivian sign-in is over
	TripReasonNoRole     = "role"        // not sent: the account isn't known to be an owner or a driver of the vehicle
	TripReasonNotOffered = "not_offered" // not sent: this account has no Rivian connection that can send
)

// SendTripOutcome is how one send ended. It carries nothing Rivian wrote.
type SendTripOutcome struct {
	Result string `json:"result"`
	Reason string `json:"reason,omitempty"`
}

// MaxSendStops bounds a trip. Rivian's own limit isn't known; the planner's (MaxPlanWaypoints) counts places without the chargers it adds.
const MaxSendStops = 25

// SendTripStop is a place of the trip.
type SendTripStop struct {
	Name      string
	Address   string // "" when unknown
	PlaceID   string // a charger's id at Rivian, as the planner gave it; "" for any other place
	Latitude  float64
	Longitude float64
}

// SendTripInput is one trip in driving order: the start, the stops with the planned chargers among them, the destination. The input has no kind
// of stop, so a charger goes as Rivian's app sends one the user added: a place with its id. The truck showed them as charging stops (seen once).
type SendTripInput struct {
	VehicleID            string
	Stops                []SendTripStop
	ArrivalPercent       *int     // charge to arrive with
	NetworkIDs           []string // preferred charging networks
	AvoidAdapterRequired bool
	RoutePreferences     *RoutePreferences
}

// TripSender is what the send-to-truck button needs from a Rivian account. Only a live connection has it: replay, sample and stub clients don't,
// so a trip of a sample truck has no way out.
type TripSender interface {
	// CanSendTrip says why the account can't send trips to the vehicle ("" when it can). A read.
	CanSendTrip(ctx context.Context, vehicleID string) (reason string)
	// SendTrip sends the trip once.
	SendTrip(ctx context.Context, in SendTripInput) SendTripOutcome
}

var _ TripSender = (*LiveClient)(nil)

type tripRolesData struct {
	CurrentUser struct {
		Vehicles []struct {
			ID      string             `json:"id"`
			Roles   []permissiveString `json:"roles"`
			Vehicle struct {
				VehicleState struct {
					SupportedFeatures []struct {
						Name   string `json:"name"`
						Status string `json:"status"`
					} `json:"supportedFeatures"`
				} `json:"vehicleState"`
			} `json:"vehicle"`
		} `json:"vehicles"`
	} `json:"currentUser"`
}

type tripVehicle struct {
	role string // "owner" or "driver"; "" for any other, which may not send
	wake bool
}

// tripRoles holds the last answer about the account's vehicles in memory.
type tripRoles struct {
	mu       sync.Mutex
	vehicles map[string]tripVehicle
	err      error
	sess     string
	at       time.Time
}

func (c *LiveClient) tripVehicle(ctx context.Context, vehicleID string) (v tripVehicle, listed bool, err error) {
	headers, err := c.sessionHeaders()
	if err != nil {
		return tripVehicle{}, false, err
	}
	r := &c.tripRoles
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return tripVehicle{}, false, err // gave up while waiting
	}
	ttl := tripRolesTTL
	if r.err != nil {
		ttl = tripRolesRetry
	}
	if r.sess != headers["u-sess"] || time.Since(r.at) >= ttl {
		rctx, cancel := context.WithTimeout(withServiceRead(ctx), tripRolesTimeout)
		defer cancel()
		data, err := doGraphQLAt[tripRolesData](rctx, c, c.receiptsEndpoint(), graphQLRequest{OperationName: opTripRoles, Query: qTripRoles, Variables: struct{}{}}, headers)
		if ctx.Err() != nil {
			return tripVehicle{}, false, ctx.Err() // the user left: this says nothing about the account
		}
		if err != nil && !isUpstream(err) {
			return tripVehicle{}, false, err // our own gates: not worth remembering
		}
		r.vehicles, r.err, r.sess, r.at = tripVehicles(data), err, headers["u-sess"], time.Now()
	}
	v, listed = r.vehicles[vehicleID]
	return v, listed, r.err
}

func tripVehicles(data tripRolesData) map[string]tripVehicle {
	out := map[string]tripVehicle{}
	for _, v := range data.CurrentUser.Vehicles {
		var t tripVehicle
		for _, role := range v.Roles {
			switch strings.ToLower(string(role)) {
			case "primary-owner", "owner":
				t.role = "owner"
			case "driver": // Rivian's app offers it to drivers too
				t.role = cmp.Or(t.role, "driver")
			}
		}
		for _, f := range v.Vehicle.VehicleState.SupportedFeatures {
			if f.Name == featureActiveTrip && f.Status == FeatureStatusAvailable {
				t.wake = true
			}
		}
		out[v.ID] = t
	}
	return out
}

// CanSendTrip implements TripSender. A role Rivian doesn't tell us counts as "may not".
func (c *LiveClient) CanSendTrip(ctx context.Context, vehicleID string) string {
	_, reason := c.tripTarget(ctx, vehicleID)
	return reason
}

func (c *LiveClient) tripTarget(ctx context.Context, vehicleID string) (tripVehicle, string) {
	v, listed, err := c.tripVehicle(ctx, vehicleID)
	switch {
	case err != nil:
		if reason := notSentReason(err); reason != "" {
			return v, reason
		}
		return v, TripReasonNoRole
	case !listed || v.role == "":
		return v, TripReasonNoRole
	}
	return v, ""
}

type sendTripAddress struct {
	Name      string  `json:"name"`
	Address   string  `json:"address"`
	PlaceID   string  `json:"addressSourceId,omitempty"`
	Latitude  float64 `json:"latitude"`
	Longitude float64 `json:"longitude"`
}

type sendTripWaypoint struct {
	Address       sendTripAddress `json:"address"`
	MinArrivalSoC *int            `json:"minArrivalSoC,omitempty"`
}

type sendTripNetwork struct {
	NetworkID string `json:"networkId"`
}

type sendTripAttrs struct {
	VehicleID   string             `json:"vehicleId"`
	Waypoints   []sendTripWaypoint `json:"waypoints"`
	Preferences struct {
		Networks             []sendTripNetwork `json:"networks"`
		AvoidAdapterRequired bool              `json:"avoidAdapterRequired"`
	} `json:"preferences"`
	RoutePreferences struct {
		AvoidTolls    bool `json:"avoidTolls"`
		AvoidFerries  bool `json:"avoidFerries"`
		AvoidHighways bool `json:"avoidHighways"`
	} `json:"routePreferences"`
	RequiresWakeup *bool `json:"requiresWakeup,omitempty"` // true or left out, as Rivian's app does
}

type sendTripVars struct {
	Attrs sendTripAttrs `json:"attrs"`
}

func (in SendTripInput) attrs(wake bool) (sendTripAttrs, error) {
	out := sendTripAttrs{VehicleID: in.VehicleID}
	if n := len(in.Stops); strings.TrimSpace(in.VehicleID) == "" || n < 2 || n > MaxSendStops {
		return out, fmt.Errorf("%w: a vehicle and 2 to %d places are required", ErrInvalidTrip, MaxSendStops)
	}
	for _, s := range in.Stops {
		if s.Name == "" || math.IsNaN(s.Latitude) || math.IsNaN(s.Longitude) || math.Abs(s.Latitude) > 90 || math.Abs(s.Longitude) > 180 {
			return out, fmt.Errorf("%w: a place needs a name and coordinates", ErrInvalidTrip)
		}
		out.Waypoints = append(out.Waypoints, sendTripWaypoint{Address: sendTripAddress(s)})
	}
	if p := in.ArrivalPercent; p != nil {
		if *p < 0 || *p > 100 {
			return out, fmt.Errorf("%w: arrival charge", ErrInvalidTrip)
		}
		out.Waypoints[len(out.Waypoints)-1].MinArrivalSoC = p
	}
	out.Preferences.Networks = []sendTripNetwork{}
	for _, id := range in.NetworkIDs {
		out.Preferences.Networks = append(out.Preferences.Networks, sendTripNetwork{NetworkID: id})
	}
	out.Preferences.AvoidAdapterRequired = in.AvoidAdapterRequired
	if p := in.RoutePreferences; p != nil {
		out.RoutePreferences.AvoidTolls, out.RoutePreferences.AvoidFerries, out.RoutePreferences.AvoidHighways = p.AvoidTolls, p.AvoidFerries, p.AvoidHighways
	}
	if wake {
		out.RequiresWakeup = &wake
	}
	return out, nil
}

// SendTrip implements TripSender: one request at most, straight through doGraphQLAt because doGraphQL would send again after a refused session.
// It leaves no mark on the account or on recording (withServiceRead). Once the request may have left, a caller that goes away doesn't cut it
// off: that would only turn a clear answer into an unknown one.
func (c *LiveClient) SendTrip(ctx context.Context, in SendTripInput) SendTripOutcome {
	v, reason := c.tripTarget(ctx, in.VehicleID)
	if reason != "" {
		return SendTripOutcome{Result: TripNotSent, Reason: reason}
	}
	attrs, err := in.attrs(v.wake)
	if err != nil {
		return SendTripOutcome{Result: TripNotSent}
	}
	headers, err := c.sessionHeaders()
	if err != nil {
		return SendTripOutcome{Result: TripNotSent, Reason: notSentReason(err)}
	}
	if ctx.Err() != nil {
		return SendTripOutcome{Result: TripNotSent}
	}
	slog.InfoContext(ctx, "sending a trip to the truck", "op", opSendTrip, "role", v.role) // whether Rivian takes it from a driver isn't known yet
	sctx, cancel := context.WithTimeout(context.WithValue(withServiceRead(context.WithoutCancel(ctx)), sendTripKey{}, true), sendTripTimeout)
	defer cancel()
	data, err := doGraphQLAt[struct {
		Sent *bool `json:"sendTripToVehicle"`
	}](sctx, c, c.receiptsEndpoint(), graphQLRequest{OperationName: opSendTrip, Query: qSendTrip,
		Variables: sendTripVars{Attrs: attrs}}, headers)
	switch {
	case err != nil:
		return sendTripFailure(err)
	case data.Sent == nil:
		return SendTripOutcome{Result: TripUnknown}
	case !*data.Sent:
		return SendTripOutcome{Result: TripRefused}
	}
	return SendTripOutcome{Result: TripSent}
}

// turnedDown are the error codes that say the request itself was not taken, besides those Classify knows.
var turnedDown = map[string]bool{"FORBIDDEN": true, "BAD_REQUEST": true, "BAD_USER_INPUT": true, "GRAPHQL_VALIDATION_FAILED": true, "NOT_FOUND": true}

// sendTripFailure: only an answer that is known to turn the request down is a refusal. Any other error, one on Rivian's side, or none that we could read, may have come
// after the trip went through.
func sendTripFailure(err error) SendTripOutcome {
	var ue *UpstreamError
	if !errors.As(err, &ue) {
		return SendTripOutcome{Result: TripNotSent, Reason: notSentReason(err)} // our own gates
	}
	switch {
	case ue.ExtReason == "VEHICLE_IN_SERVICE":
		return SendTripOutcome{Result: TripRefused, Reason: TripReasonInService}
	case ue.HTTPStatus >= 400 && ue.HTTPStatus < 500 && ue.HTTPStatus != 408,
		ue.GraphQL && (ue.Class == ClassUserAction || ue.Class == ClassRateLimited || turnedDown[strings.ToUpper(ue.ExtCode)]):
		return SendTripOutcome{Result: TripRefused}
	}
	return SendTripOutcome{Result: TripUnknown}
}

func notSentReason(err error) string {
	var limited *ErrRateLimited
	switch {
	case errors.Is(err, ErrUpstreamPaused), errors.Is(err, ErrUpstreamBreakerOpen):
		return TripReasonPaused
	case errors.As(err, &limited):
		return TripReasonBusy
	case errors.Is(err, ErrNeedsReauth), errors.Is(err, ErrNotAuthenticated):
		return TripReasonSignIn
	}
	return ""
}
