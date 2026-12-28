package rivian

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

const tripRolesAnswer = `{"data":{"currentUser":{"vehicles":[
	{"id":"v-1","roles":["primary-owner"],"vehicle":{"vehicleState":{"supportedFeatures":[{"name":"ACTIVE_TRIP","status":"AVAILABLE"}]}}},
	{"id":"v-2","roles":["owner"],"vehicle":{"vehicleState":{"supportedFeatures":[{"name":"ACTIVE_TRIP","status":"NOT_AVAILABLE"}]}}},
	{"id":"v-3","roles":["driver"],"vehicle":{"vehicleState":null}},
	{"id":"v-4","roles":null},
	{"id":"v-5","roles":["somebody"]}]}}}`

func tripGateway(t *testing.T, change map[string]string) *serviceGateway {
	g := newServiceGateway(t, map[string]string{opTripRoles: tripRolesAnswer, opSendTrip: `{"data":{"sendTripToVehicle":true}}`})
	for k, v := range change {
		g.answers[k] = v
	}
	return g
}

func (g *serviceGateway) sends() (n int, last string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	for i, op := range g.ops {
		if op == opSendTrip {
			n, last = n+1, g.bodies[i]
		}
	}
	return n, last
}

func sampleTrip(vehicle string) SendTripInput {
	arrive := 20
	return SendTripInput{VehicleID: vehicle, ArrivalPercent: &arrive, NetworkIDs: []string{"10027"}, AvoidAdapterRequired: true,
		RoutePreferences: &RoutePreferences{AvoidTolls: true},
		Stops:            []SendTripStop{{Name: "Start", Latitude: 1.5, Longitude: -2.5}, {Name: "Lunch", Address: "1 Example St", Latitude: 1.6, Longitude: -2.6}, {Name: "Example Charger", PlaceID: "charger-1", Latitude: 1.65, Longitude: -2.65}, {Name: "End", Latitude: 1.7, Longitude: -2.7}}}
}

// Everything the client could write at Rivian: signing in, and one trip per call of SendTrip. A new mutation anywhere in the server fails here.
func TestClientMutations(t *testing.T) {
	want := map[string]bool{"CreateCSRFToken": true, "Login": true, "LoginWithOTP": true, "sendTripToVehicle": true}
	found := map[string]bool{}
	doc := regexp.MustCompile(`\bmutation\s*(\w*)\s*[({@]`)
	for _, root := range []string{"../../internal", "../../cmd"} {
		err := filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() || !strings.HasSuffix(p, ".go") || strings.HasSuffix(p, "_test.go") {
				return err
			}
			raw, err := os.ReadFile(p)
			for _, m := range doc.FindAllStringSubmatch(string(raw), -1) {
				if !want[m[1]] {
					t.Errorf("%s has the mutation %q", p, m[1])
				}
				found[m[1]] = true
			}
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	if len(found) != len(want) {
		t.Errorf("found %v, want %v: the scan or the list is stale", found, want)
	}
	if len(signInMutations) != 3 {
		t.Errorf("%d sign-in mutations", len(signInMutations))
	}

	// Whatever asks for it, the request doesn't leave.
	g := tripGateway(t, nil)
	c := g.client()
	for name, q := range map[string]string{
		"a vehicle command":           `mutation sendVehicleCommand($attrs: VehicleCommandAttributes!) { sendVehicleCommand(attrs: $attrs) { id } }`,
		"saving a trip":               `mutation saveTrip { saveTrip { id } }`,
		"hidden behind a query":       "query a { x }\n#\nmutation b { y }",
		"no name":                     `mutation{ y }`,
		"the send, not by SendTrip":   qSendTrip,
		"the send, spelled otherwise": qSendTrip + " ",
	} {
		if _, err := c.RawGraphQL(context.Background(), "x", q, nil); !errors.Is(err, ErrMutationNotAllowed) {
			t.Errorf("%s: %v", name, err)
		}
		if err := checkMutation(context.WithValue(context.Background(), sendTripKey{}, true), q); (err == nil) != (q == qSendTrip) {
			t.Errorf("%s inside a send: %v", name, err)
		}
	}
	// The two ways out that don't go through doGraphQLAt. The probe's address is Rivian's own unless it is set.
	c.chargingEndpoint = g.srv.URL
	if _, err := c.ChargingFieldProbeWithSelection(context.Background(), "x", "", "y } } mutation z { w { v"); !errors.Is(err, ErrMutationNotAllowed) {
		t.Errorf("charging probe: %v", err)
	}
	if _, _, err := (&wsMux{}).subscribe(context.Background(), "x", `mutation z { w }`, nil); !errors.Is(err, ErrMutationNotAllowed) {
		t.Errorf("websocket: %v", err)
	}
	if len(g.calls()) != 0 {
		t.Errorf("requests left: %v", g.calls())
	}
	if err := checkMutation(context.Background(), `query { __schema { mutationType { name } } }`); err != nil {
		t.Errorf("introspection: %v", err)
	}
}

func TestSendTrip(t *testing.T) {
	g := tripGateway(t, nil)
	c := g.client()
	if out := c.SendTrip(context.Background(), sampleTrip("v-1")); out != (SendTripOutcome{Result: TripSent}) {
		t.Fatalf("%+v", out)
	}
	n, body := g.sends()
	var got struct{ Variables json.RawMessage }
	_ = json.Unmarshal([]byte(body), &got)
	want := `{"attrs":{"vehicleId":"v-1","waypoints":[` +
		`{"address":{"name":"Start","address":"","latitude":1.5,"longitude":-2.5}},` +
		`{"address":{"name":"Lunch","address":"1 Example St","latitude":1.6,"longitude":-2.6}},` +
		`{"address":{"name":"Example Charger","address":"","addressSourceId":"charger-1","latitude":1.65,"longitude":-2.65}},` +
		`{"address":{"name":"End","address":"","latitude":1.7,"longitude":-2.7},"minArrivalSoC":20}],` +
		`"preferences":{"networks":[{"networkId":"10027"}],"avoidAdapterRequired":true},` +
		`"routePreferences":{"avoidTolls":true,"avoidFerries":false,"avoidHighways":false},"requiresWakeup":true}}`
	if n != 1 || string(got.Variables) != want {
		t.Errorf("%d sends:\n%s\nwant\n%s", n, got.Variables, want)
	}
	// Without the active-trip feature the wake field is left out, as Rivian's app does.
	if out := c.SendTrip(context.Background(), sampleTrip("v-2")); out.Result != TripSent {
		t.Fatalf("%+v", out)
	}
	if _, body = g.sends(); strings.Contains(body, "requiresWakeup") {
		t.Error("asked to wake a truck without the feature")
	}
	if n := len(g.calls()); n != 3 {
		t.Errorf("%d requests, want the roles once and two sends", n)
	}
}

// Every failure is one request at most, says what is known, and leaves the account, the breaker and recording alone.
func TestSendTripFailures(t *testing.T) {
	ok := func(*serviceGateway) {}
	answer := func(s string) func(*serviceGateway) { return func(g *serviceGateway) { g.answers[opSendTrip] = s } }
	status := func(n int) func(*serviceGateway) { return func(g *serviceGateway) { g.status[opSendTrip] = n } }
	for name, tc := range map[string]struct {
		vehicle string
		set     func(*serviceGateway)
		want    SendTripOutcome
		sends   int
	}{
		"in service": {"v-1", answer(`{"errors":[{"message":"SECRET","extensions":{"code":"BAD_REQUEST","reason":"VEHICLE_IN_SERVICE"}}]}`), SendTripOutcome{TripRefused, TripReasonInService}, 1},
		"refused":    {"v-1", answer(svcForbidden), SendTripOutcome{Result: TripRefused}, 1},
		// doGraphQL would refresh the session and send again here.
		"session over":           {"v-1", answer(svcExpired), SendTripOutcome{Result: TripRefused}, 1},
		"401":                    {"v-1", status(http.StatusUnauthorized), SendTripOutcome{Result: TripRefused}, 1},
		"false":                  {"v-1", answer(`{"data":{"sendTripToVehicle":false}}`), SendTripOutcome{Result: TripRefused}, 1},
		"null":                   {"v-1", answer(`{"data":null}`), SendTripOutcome{Result: TripUnknown}, 1},
		"not JSON":               {"v-1", answer(`<html>`), SendTripOutcome{Result: TripUnknown}, 1},
		"500":                    {"v-1", status(http.StatusInternalServerError), SendTripOutcome{Result: TripUnknown}, 1},
		"error on their side":    {"v-1", answer(`{"errors":[{"message":"x","extensions":{"code":"INTERNAL_SERVER_ERROR"}}]}`), SendTripOutcome{Result: TripUnknown}, 1},
		"an error we don't know": {"v-1", answer(`{"errors":[{"message":"x","extensions":{"code":"SOMETHING_NEW"}}]}`), SendTripOutcome{Result: TripUnknown}, 1},
		"an error with no code":  {"v-1", answer(`{"errors":[{"message":"x"}]}`), SendTripOutcome{Result: TripUnknown}, 1},
		"a driver":               {"v-3", ok, SendTripOutcome{Result: TripSent}, 1},
		"no roles":               {"v-4", ok, SendTripOutcome{TripNotSent, TripReasonNoRole}, 0},
		"another role":           {"v-5", ok, SendTripOutcome{TripNotSent, TripReasonNoRole}, 0},
		"not on the account":     {"v-9", ok, SendTripOutcome{TripNotSent, TripReasonNoRole}, 0},
		"roles refused":          {"v-1", func(g *serviceGateway) { g.answers[opTripRoles] = svcForbidden }, SendTripOutcome{TripNotSent, TripReasonNoRole}, 0},
		"paused after failure":   {"v-1", func(g *serviceGateway) { g.breaker = openBreaker() }, SendTripOutcome{TripNotSent, TripReasonPaused}, 0},
	} {
		t.Run(name, func(t *testing.T) {
			g := tripGateway(t, nil)
			tc.set(g)
			c, before := g.client(), g.breaker.State()
			for i := 1; i <= 3; i++ {
				out := c.SendTrip(context.Background(), sampleTrip(tc.vehicle))
				if n, _ := g.sends(); out != tc.want || n != i*tc.sends {
					t.Fatalf("call %d: %+v after %d sends, want %+v after %d", i, out, n, tc.want, i*tc.sends)
				}
			}
			if needs, _ := c.NeedsReauth(); needs || g.reauth != 0 || g.breaker.State() != before {
				t.Errorf("needs reauth %v (%d), breaker %v", needs, g.reauth, g.breaker.State())
			}
		})
	}
}

func openBreaker() *Breaker {
	b := NewBreaker(BreakerConfig{}, nil)
	for i := 0; i < 100 && b.State() == BreakerClosed; i++ {
		b.Observe(ClassOutage)
	}
	return b
}

func TestSendTripBadInput(t *testing.T) {
	g := tripGateway(t, nil)
	c := g.client()
	for name, change := range map[string]func(*SendTripInput){
		"one place":     func(in *SendTripInput) { in.Stops = in.Stops[:1] },
		"no name":       func(in *SendTripInput) { in.Stops[1].Name = "" },
		"off the map":   func(in *SendTripInput) { in.Stops[1].Latitude = 91 },
		"arrive at 101": func(in *SendTripInput) { n := 101; in.ArrivalPercent = &n },
	} {
		in := sampleTrip("v-1")
		change(&in)
		if out := c.SendTrip(context.Background(), in); out.Result != TripNotSent {
			t.Errorf("%s: %+v", name, out)
		}
	}
	if n, _ := g.sends(); n != 0 {
		t.Errorf("%d sends", n)
	}
}

// The user closing the page after the tap doesn't cut the request off, and a page closed before it sends nothing.
func TestSendTripCallerGone(t *testing.T) {
	g := tripGateway(t, nil)
	ctx, cancel := context.WithCancel(context.Background())
	g.onCall = func(op string) {
		if op == opSendTrip {
			cancel()
			time.Sleep(50 * time.Millisecond)
		}
	}
	c := g.client()
	if out := c.SendTrip(ctx, sampleTrip("v-1")); out.Result != TripSent {
		t.Errorf("%+v", out)
	}
	if out := c.SendTrip(ctx, sampleTrip("v-1")); out.Result != TripNotSent {
		t.Errorf("after the page closed: %+v", out)
	}
	if n, _ := g.sends(); n != 1 {
		t.Errorf("%d sends", n)
	}
}

func TestCanSendTrip(t *testing.T) {
	g := tripGateway(t, nil)
	c := g.client()
	for v, want := range map[string]string{"v-1": "", "v-2": "", "v-3": "", "v-4": TripReasonNoRole, "v-5": TripReasonNoRole, "v-9": TripReasonNoRole} {
		if got := c.CanSendTrip(context.Background(), v); got != want {
			t.Errorf("%s: %q, want %q", v, got, want)
		}
	}
	if n := len(g.calls()); n != 1 {
		t.Errorf("%d reads for one account, want 1", n)
	}
	for name, other := range map[string]Client{"unheld": NewUnheldClient(), "replay": &ReplayClient{}} {
		if _, ok := other.(TripSender); ok {
			t.Errorf("the %s client can send trips", name)
		}
	}
}
