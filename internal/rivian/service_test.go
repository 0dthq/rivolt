package rivian

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// The hard limit of the service tracker: it can only read, and only what the page shows.
func TestServiceClientOnlyReads(t *testing.T) {
	banned := regexp.MustCompile(`(?i)mutation|subscription|address|latitude|longitude|postal|phone|email|esign|message|invoice|payment|customerdetails|media|upload|cancel|reschedule|book`)
	allowed := map[string]bool{"getUserInfo": true, "GetActiveRequests": true, "getAppointments": true, "QueryByWorkOrderId": true, "warrantyPolicyFromSAP": true, "VehiclesAndEnrollments": true}
	permitted := map[string]bool{}
	for _, op := range PermitOps {
		permitted[op] = true
	}
	if len(serviceReads) != len(allowed) {
		t.Errorf("%d service operations, want %d", len(serviceReads), len(allowed))
	}
	for op, read := range serviceReads {
		doc := read.doc
		if !allowed[op] || !permitted[op] {
			t.Errorf("%s isn't a known read, or isn't counted in PermitOps", op)
		}
		if !strings.HasPrefix(doc, "query "+op) || strings.Count(doc, "query "+op) != 1 {
			t.Errorf("%s: the document isn't one query of that name", op)
		}
		if op == opServiceAccount {
			// The signed-in account's own email, which the page names to its own user when both lists are empty.
			doc = strings.Replace(doc, "id email vehicles", "id vehicles", 1)
		}
		if m := banned.FindString(doc); m != "" {
			t.Errorf("%s asks for %q", op, m)
		}
	}
	for _, op := range []string{"ConsumerScheduleService", "CancelAppointment", "Login", ""} {
		g := newServiceGateway(t, nil)
		if _, err := callService[struct{}](context.Background(), g.client(), op, nil); err == nil || len(g.calls()) != 0 {
			t.Errorf("%q: err %v after %d requests, want a refusal and none", op, err, len(g.calls()))
		}
	}
}

type serviceGateway struct {
	t       *testing.T
	srv     *httptest.Server
	mu      sync.Mutex
	ops     []string
	bodies  []string
	headers map[string]http.Header
	answers map[string]string
	status  map[string]int
	breaker *Breaker
	reauth  int
	onCall  func(op string)
}

const (
	svcAccount  = `{"data":{"currentUser":{"id":"acct-1","vehicles":[{"id":"v-1","vin":"VIN1"},{"id":"v-2","vin":"VIN2"}]}}}`
	svcRequests = `{"data":{"consumerServiceRequests":{"result":[
		{"title":"Charging  stops\nearly","createdAt":"2026-10-01T10:00:00Z","interpretations":{"isAwaitingReview":true}},
		{"title":"Over","createdAt":"2026-09-01T10:00:00Z","interpretations":{"isConcluded":true}}]}}}`
	svcVisits = `{"data":{"workOrders":[
		{"id":"w-1","workOrderType":"SERVICE_CENTER","completedAt":null,"appointmentStartAtIso":"2026-10-20T15:00:00Z","appointmentEndAtIso":null,"vehicle":{"id":"v-1"},
		 "interpretations":{"isAwaitingAuthorization":true,"isCustomerVisible":true},"technicianAppointment":{"location":{"name":"SC-1","locationDisplayName":"Example Service Center"}}},
		{"id":"w-2","workOrderType":"MOBILE_SERVICE","completedAt":"2026-08-02T15:00:00Z","vehicle":{"id":"asset-unknown"},"interpretations":null},
		{"id":"w-3","completedAt":null,"vehicle":{"id":"v-2"}},
		{"id":"w-4","completedAt":null,"vehicle":{"id":"VIN2"}},
		{"id":"w-5","completedAt":null,"vehicle":null,"interpretations":{"isCustomerVisible":false}}]}}`
	svcEstimate    = `{"data":{"queryByWorkOrderId":{"orderDetails":{"currency":"usd","total":"1,184.50"}}}}`
	svcWarranty    = `{"data":{"warrantyPolicyFromSAP":{"warrantyPolicies":[{"warrantyTypeName":"Battery","warrantyPolicyStatus":"ACTIVE","coverageEndDate":"2031-05-01","coverageDistance":"160934.4","distanceUnitOfMeasure":"KM"},{"warrantyTypeName":"Tires","warrantyPolicyStatus":"PAUSED","coverageEndDate":"soon","coverageDistance":null,"distanceUnitOfMeasure":"MI"}]}}}`
	svcMaintenance = `{"data":{"currentUser":{"vehicles":[{"id":"v-2","vehicle":{"maintenanceSchedule":{"sections":[{"items":[{"description":"Not mine","isDue":true}]}]}}},{"id":"v-1","vehicle":{"maintenanceSchedule":{"sections":[{"items":[{"description":"Cabin filter","isDue":true},{"description":"Later","isDue":false}]}]}}}]}}}`
	svcForbidden   = `{"errors":[{"message":"SECRETTEXT forbidden","extensions":{"code":"FORBIDDEN"}}]}`
	svcExpired     = `{"errors":[{"message":"SECRETTEXT session","extensions":{"code":"UNAUTHENTICATED"}}]}`
)

func newServiceGateway(t *testing.T, change map[string]string) *serviceGateway {
	g := &serviceGateway{t: t, status: map[string]int{}, breaker: NewBreaker(BreakerConfig{}, nil), answers: map[string]string{
		opServiceAccount: svcAccount, opServiceRequests: svcRequests, opServiceVisits: svcVisits, opServiceEstimate: svcEstimate,
		opServiceWarranty: svcWarranty, opServiceMaintenance: svcMaintenance}}
	for k, v := range change {
		g.answers[k] = v
	}
	g.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var b struct {
			OperationName string `json:"operationName"`
		}
		_ = json.Unmarshal(raw, &b)
		g.mu.Lock()
		g.ops, g.bodies = append(g.ops, b.OperationName), append(g.bodies, string(raw))
		if g.headers == nil {
			g.headers = map[string]http.Header{}
		}
		g.headers[b.OperationName] = r.Header.Clone()
		g.mu.Unlock()
		if g.onCall != nil {
			g.onCall(b.OperationName)
		}
		g.mu.Lock()
		defer g.mu.Unlock()
		if s := g.status[b.OperationName]; s != 0 {
			w.WriteHeader(s)
		}
		_, _ = io.WriteString(w, g.answers[b.OperationName])
	}))
	t.Cleanup(g.srv.Close)
	return g
}

func (g *serviceGateway) calls() []string {
	g.mu.Lock()
	defer g.mu.Unlock()
	return append([]string(nil), g.ops...)
}

func (g *serviceGateway) client() *LiveClient {
	c := NewLive().WithEndpoint(g.srv.URL).WithBreaker(g.breaker).WithReauthSink(func(context.Context, string) { g.reauth++ })
	c.Restore(Session{UserSessionToken: "tok", AppSessionToken: "app", CSRFToken: "csrf", AuthenticatedAt: time.Now()})
	return c
}

func TestServiceInfo(t *testing.T) {
	g := newServiceGateway(t, nil)
	c := g.client()
	got, err := c.ServiceInfo(context.Background(), "v-1", false)
	if err != nil {
		t.Fatal(err)
	}
	if got.RequestsState != ServiceOK || got.VisitsState != ServiceOK || got.WarrantyState != ServiceOK || got.MaintenanceState != ServiceOK || len(got.Problems) != 0 {
		t.Errorf("states %+v", got)
	}
	if len(got.Requests) != 1 || got.Requests[0].Title != "Charging stops early" || got.Requests[0].Status != "awaiting_review" {
		t.Errorf("requests %+v", got.Requests)
	}
	if len(got.Visits) != 2 {
		t.Fatalf("visits %+v, want the open one and the finished one, without the other vehicle's and the hidden one", got.Visits)
	}
	v := got.Visits[0]
	if v.Kind != "service_center" || v.Location != "Example Service Center" || v.Status != "awaiting_approval" || v.EstimateTotal == nil || *v.EstimateTotal != 1184.5 || v.Currency != "USD" {
		t.Errorf("open visit %+v", v)
	}
	if d := got.Visits[1]; d.Status != "done" || d.CompletedAt == nil || d.Kind != "mobile" || d.EstimateState != "" {
		t.Errorf("finished visit %+v", d)
	}
	w := got.Warranty
	if len(w) != 2 || w[0].Miles == nil || *w[0].Miles != 100000 || w[0].EndsOn != "2031-05-01" || w[0].Active == nil || !*w[0].Active || w[1].Active != nil || w[1].EndsOn != "" || w[1].Miles != nil {
		t.Errorf("warranty %+v", w)
	}
	if len(got.Maintenance) != 1 || got.Maintenance[0].Description != "Cabin filter" {
		t.Errorf("maintenance %+v", got.Maintenance)
	}
	// Opened again, or refreshed at once: the held answer.
	n := len(g.calls())
	for _, fresh := range []bool{false, true} {
		if again, err := c.ServiceInfo(context.Background(), "v-1", fresh); err != nil || again != got {
			t.Errorf("fresh=%v: a second read (%v)", fresh, err)
		}
	}
	if len(g.calls()) != n {
		t.Error("the held answer was asked for again")
	}
	// A minute later, Refresh asks and an open does not.
	got.FetchedAt = got.FetchedAt.Add(-time.Minute)
	if _, _ = c.ServiceInfo(context.Background(), "v-1", false); len(g.calls()) != n {
		t.Error("an open within the hold asked again")
	}
	if _, _ = c.ServiceInfo(context.Background(), "v-1", true); len(g.calls()) == n {
		t.Error("Refresh didn't ask")
	}
	if vehicleOf(map[string]any{"rivianId": "acct-1", "workOrderId": "w-1", "vin": "VIN1"}) != "" {
		t.Error("the variables' names would note an account id as a vehicle")
	}
	for op := range map[string]bool{"Login": true, "CreateCSRFToken": true} {
		if strings.Contains(strings.Join(g.calls(), " "), op) {
			t.Errorf("%s was sent", op)
		}
	}
}

// Every part stands alone, and no answer to a service read marks the account, counts against recording or carries Rivian's text.
func TestServiceInfoFailuresStayInTheirPart(t *testing.T) {
	for name, tc := range map[string]struct {
		change                                 map[string]string
		requests, visits, warranty, maintained string
	}{
		"requests refused":    {map[string]string{opServiceRequests: svcForbidden}, ServiceRefused, ServiceOK, ServiceOK, ServiceOK},
		"visits empty":        {map[string]string{opServiceVisits: `{"data":{"workOrders":null}}`}, ServiceOK, ServiceRefused, ServiceOK, ServiceOK},
		"warranty refused":    {map[string]string{opServiceWarranty: svcForbidden}, ServiceOK, ServiceOK, ServiceRefused, ServiceOK},
		"maintenance expired": {map[string]string{opServiceMaintenance: svcExpired}, ServiceOK, ServiceOK, ServiceOK, ServiceFailed},
		"account refused":     {map[string]string{opServiceAccount: svcForbidden}, ServiceOK, ServiceRefused, ServiceRefused, ServiceOK},
		"not json":            {map[string]string{opServiceVisits: `<html>SECRETTEXT`}, ServiceOK, ServiceFailed, ServiceOK, ServiceOK},
	} {
		t.Run(name, func(t *testing.T) {
			g := newServiceGateway(t, tc.change)
			c := g.client()
			got, err := c.ServiceInfo(context.Background(), "v-1", false)
			if err != nil {
				t.Fatal(err)
			}
			if got.RequestsState != tc.requests || got.VisitsState != tc.visits || got.WarrantyState != tc.warranty || got.MaintenanceState != tc.maintained {
				t.Errorf("requests %s, visits %s, warranty %s, maintenance %s", got.RequestsState, got.VisitsState, got.WarrantyState, got.MaintenanceState)
			}
			if len(got.Problems) == 0 || strings.Contains(strings.Join(got.Problems, " "), "SECRET") {
				t.Errorf("problems %q", got.Problems)
			}
			if needs, _ := c.NeedsReauth(); needs || g.reauth != 0 {
				t.Error("a service read marked the account as needing a new sign-in")
			}
		})
	}
}

func TestServiceReadsLeaveTheBreakerAlone(t *testing.T) {
	g := newServiceGateway(t, nil)
	for op := range serviceReads {
		g.status[op] = http.StatusBadGateway
	}
	c := g.client()
	for i := 0; i < 20; i++ {
		c.service.m, c.service.failed = nil, nil
		_, _ = c.ServiceInfo(context.Background(), "v-1", true)
	}
	if s := g.breaker.State(); s != BreakerClosed {
		t.Fatalf("failing service reads moved the breaker to %v", s)
	}
	for g.breaker.State() == BreakerClosed {
		g.breaker.Observe(ClassOutage)
	}
	c.service.m, c.service.failed = nil, nil
	n := len(g.calls())
	if _, err := c.ServiceInfo(context.Background(), "v-1", true); !errors.Is(err, ErrUpstreamBreakerOpen) || len(g.calls()) != n {
		t.Errorf("breaker open: err %v, %d new requests", err, len(g.calls())-n)
	}
}

func TestServiceInfoStopsWhenPausedOrLimited(t *testing.T) {
	g := newServiceGateway(t, nil)
	c := g.client().WithUpstreamGate(func(context.Context) error { return ErrUpstreamPaused })
	if _, err := c.ServiceInfo(context.Background(), "v-1", true); !errors.Is(err, ErrUpstreamPaused) || len(g.calls()) != 0 {
		t.Errorf("paused: err %v after %d requests", err, len(g.calls()))
	}
	g = newServiceGateway(t, nil)
	g.status[opServiceAccount] = http.StatusTooManyRequests
	if _, err := g.client().ServiceInfo(context.Background(), "v-1", true); err == nil || len(g.calls()) != 1 {
		t.Errorf("rate limited: err %v, calls %v; want nothing sent after it", err, g.calls())
	}
	g = newServiceGateway(t, nil)
	g.status[opServiceVisits] = http.StatusTooManyRequests
	got, err := g.client().ServiceInfo(context.Background(), "v-1", true)
	if err != nil || got.VisitsState != ServiceFailed || slices.Contains(g.calls(), opServiceEstimate) {
		t.Errorf("visits rate limited: %+v, err %v, calls %v", got, err, g.calls())
	}
	signedOut := NewLive().WithEndpoint(g.srv.URL)
	if _, err := signedOut.ServiceInfo(context.Background(), "v-1", true); err == nil {
		t.Error("signed out: no error")
	}
}

// A Refresh that gets nothing leaves the held answer alone, isn't repeated at once, and says so as an error.
func TestServiceRefreshThatFailsKeepsTheAnswer(t *testing.T) {
	g := newServiceGateway(t, nil)
	c := g.client()
	good, err := c.ServiceInfo(context.Background(), "v-1", false)
	if err != nil {
		t.Fatal(err)
	}
	good.FetchedAt = good.FetchedAt.Add(-time.Minute)
	for op := range serviceReads {
		g.status[op] = http.StatusBadGateway
	}
	var none *NoServiceAnswerError
	if _, err := c.ServiceInfo(context.Background(), "v-1", true); !errors.As(err, &none) || len(none.Parts) == 0 {
		t.Fatalf("outage: err %v, want no answer with its parts", err)
	}
	n := len(g.calls())
	if _, err := c.ServiceInfo(context.Background(), "v-1", true); err == nil || len(g.calls()) != n {
		t.Errorf("a second Refresh at once: err %v, %d more requests", err, len(g.calls())-n)
	}
	if again, err := c.ServiceInfo(context.Background(), "v-1", false); err != nil || again != good {
		t.Errorf("opened again: %+v, %v; want the held answer", again, err)
	}
	// The user leaves in the middle: nothing is kept from it, and the next Refresh asks.
	g = newServiceGateway(t, nil)
	c = g.client()
	good, _ = c.ServiceInfo(context.Background(), "v-1", false)
	good.FetchedAt = good.FetchedAt.Add(-time.Minute)
	n = len(g.calls())
	ctx, cancel := context.WithCancel(context.Background())
	g.onCall = func(op string) {
		if op == opServiceAccount {
			cancel()
			time.Sleep(20 * time.Millisecond) // the client gives up before this answers
		}
	}
	if _, err := c.ServiceInfo(ctx, "v-1", true); !errors.Is(err, context.Canceled) || len(g.calls()) != n+1 {
		t.Errorf("cancelled: err %v after %d requests, want it stopped at the first", err, len(g.calls())-n)
	}
	g.onCall = nil
	if again, err := c.ServiceInfo(context.Background(), "v-1", false); err != nil || again != good {
		t.Errorf("after a cancelled Refresh: %+v, %v", again, err)
	}
}

// One part fails on Refresh: it keeps its earlier content and says from when, also over several failures, until it answers again.
func TestServicePartThatFailsKeepsItsContent(t *testing.T) {
	g := newServiceGateway(t, nil)
	c := g.client()
	first, err := c.ServiceInfo(context.Background(), "v-1", false)
	if err != nil {
		t.Fatal(err)
	}
	first.FetchedAt = first.FetchedAt.Add(-time.Hour)
	readAt := first.FetchedAt
	g.status[opServiceVisits] = http.StatusBadGateway
	for i := 0; i < 2; i++ {
		got, err := c.ServiceInfo(context.Background(), "v-1", true)
		if err != nil || got == first || got.VisitsState != ServiceOK || len(got.Visits) != 2 || !got.Kept["visits"].Equal(readAt) || len(got.Kept) != 1 {
			t.Fatalf("refresh %d: %+v, %v", i, got, err)
		}
		got.FetchedAt = got.FetchedAt.Add(-time.Minute)
	}
	delete(g.status, opServiceVisits)
	if got, err := c.ServiceInfo(context.Background(), "v-1", false); err != nil || len(got.Kept) != 0 || len(got.Visits) != 2 {
		t.Errorf("after it answered: %+v, %v", got, err)
	}
}

// A session that is over stops at the first call and asks for a sign-in, without marking the account; and no refusal of a service read is
// counted as the user_action the auth-failure alert watches.
func TestServiceSessionOverAndRefusalsAreNotAlerts(t *testing.T) {
	for name, tc := range map[string]struct {
		status int
		answer string
		want   error
		calls  int
	}{
		"session over": {0, svcExpired, ErrNeedsReauth, 1},
		"http 401":     {http.StatusUnauthorized, "", ErrNeedsReauth, 1},
		// The account read is tried once more without the newer fields.
		"all forbidden": {http.StatusForbidden, "", nil, 4},
	} {
		t.Run(name, func(t *testing.T) {
			g := newServiceGateway(t, nil)
			for op := range serviceReads {
				g.status[op], g.answers[op] = tc.status, tc.answer
			}
			rec := &recordedResults{}
			c := g.client().WithResultObserver(rec)
			got, err := c.ServiceInfo(context.Background(), "v-1", true)
			if !errors.Is(err, tc.want) || len(g.calls()) != tc.calls {
				t.Fatalf("err %v after %v", err, g.calls())
			}
			if tc.want == nil && (got.VisitsState != ServiceRefused || got.RequestsState != ServiceRefused || got.MaintenanceState != ServiceRefused) {
				t.Errorf("states %+v", got)
			}
			if needs, _ := c.NeedsReauth(); needs || g.reauth != 0 {
				t.Error("the account was marked")
			}
			if len(rec.got) != tc.calls {
				t.Errorf("results %v", rec.got)
			}
			for _, r := range rec.got {
				if !strings.HasSuffix(r, "/"+serviceRefusedClass) {
					t.Errorf("counted as %s", r)
				}
			}
		})
	}
}

// Each read goes to the address Rivian's own app sends it to. The client has its real addresses; the guard names where it was going and
// nothing is sent.
func TestServiceReadsGoToTheirOwnAddress(t *testing.T) {
	const general, vehicle = "https://rivian.com/api/gql/gateway/graphql", "https://rivian.com/api/vs/gql-gateway"
	var said string
	old := failTest
	failTest = func(msg string) { said = msg }
	t.Cleanup(func() { failTest = old })
	for op, want := range map[string]string{
		"getUserInfo": general, "VehiclesAndEnrollments": general,
		"GetActiveRequests": vehicle, "getAppointments": vehicle, "QueryByWorkOrderId": vehicle, "warrantyPolicyFromSAP": vehicle,
	} {
		c := NewLive().WithHTTPClient(&http.Client{Transport: &noNetwork{}})
		c.Restore(Session{UserSessionToken: "tok", AppSessionToken: "app", CSRFToken: "csrf", AuthenticatedAt: time.Now()})
		said = ""
		_, err := callService[struct{}](context.Background(), c, op, nil)
		if !errors.Is(err, errRivianInTest) || !strings.Contains(said, "reach Rivian at "+want+";") {
			t.Errorf("%s: err %v, guard said %q, want %s", op, err, strings.SplitN(said, ";", 2)[0], want)
		}
	}
}

// An HTTP error's log line has the status and the GraphQL code, and nothing else from the body.
func TestServiceProblemLineCarriesStatusAndCode(t *testing.T) {
	for body, want := range map[string]string{
		`{"errors":[{"message":"SECRETTEXT VIN1","extensions":{"code":"GRAPHQL_VALIDATION_FAILED","reason":"SECRETTEXT"}}]}`: "GetActiveRequests transient http=400 code=GRAPHQL_VALIDATION_FAILED",
		`{"errors":[{"message":"SECRETTEXT","extensions":{"code":"SECRETTEXT 7FCTGAAA1PN000001"}}]}`:                         "GetActiveRequests transient http=400 code=other",
		`<html>SECRETTEXT</html>`: "GetActiveRequests transient http=400",
	} {
		g := newServiceGateway(t, map[string]string{opServiceRequests: body})
		g.status[opServiceRequests] = http.StatusBadRequest
		got, err := g.client().ServiceInfo(context.Background(), "v-1", false)
		if err != nil {
			t.Fatal(err)
		}
		if len(got.Problems) != 1 || !regexp.MustCompile("^"+regexp.QuoteMeta(want)+` \d+ms$`).MatchString(got.Problems[0]) {
			t.Errorf("problems %q, want %q and the time", got.Problems, want)
		}
		if got.RequestsState != ServiceFailed {
			t.Errorf("requests %s", got.RequestsState)
		}
	}
}

// hang holds every answer to the named operations until release is closed or the client gives up.
func (g *serviceGateway) hang(release <-chan struct{}, ops ...string) {
	g.onCall = func(op string) {
		if slices.Contains(ops, op) {
			<-release
		}
	}
}

func shortServiceLimits(t *testing.T, general, vehicle, all time.Duration) {
	a, b, c := serviceCallTimeout, serviceVehicleCallTimeout, serviceReadTimeout
	serviceCallTimeout, serviceVehicleCallTimeout, serviceReadTimeout = general, vehicle, all
	t.Cleanup(func() { serviceCallTimeout, serviceVehicleCallTimeout, serviceReadTimeout = a, b, c })
}

// A vehicle service gateway that answers nothing doesn't cost the maintenance read, which is asked at once, and each cut read is logged as
// our time limit with how long it waited.
func TestServiceSlowVehicleGatewayLeavesMaintenance(t *testing.T) {
	// The total is less than the three cut reads one after another, so reads that wait for each other fail here.
	shortServiceLimits(t, 2*time.Second, 400*time.Millisecond, 800*time.Millisecond)
	g := newServiceGateway(t, nil)
	release := make(chan struct{})
	t.Cleanup(func() { close(release) })
	g.hang(release, opServiceRequests, opServiceVisits, opServiceWarranty)
	got, err := g.client().ServiceInfo(context.Background(), "v-1", false)
	if err != nil {
		t.Fatal(err)
	}
	if got.MaintenanceState != ServiceOK || len(got.Maintenance) != 1 || got.RequestsState != ServiceFailed || got.VisitsState != ServiceFailed || got.WarrantyState != ServiceFailed {
		t.Errorf("states %+v", got)
	}
	want := regexp.MustCompile(`^GetActiveRequests transient timeout \d{3,}ms\|getAppointments transient timeout \d{3,}ms\|warrantyPolicyFromSAP transient timeout \d{3,}ms$`)
	if line := strings.Join(got.Problems, "|"); !want.MatchString(line) {
		t.Errorf("problems %q", line)
	}
	if g.reauth != 0 || g.breaker.State() != BreakerClosed {
		t.Errorf("reauth %d, breaker %v", g.reauth, g.breaker.State())
	}
}

// One part that hangs takes nothing else with it, estimate included.
func TestServiceOneHangingPart(t *testing.T) {
	shortServiceLimits(t, 2*time.Second, 300*time.Millisecond, 3*time.Second)
	g := newServiceGateway(t, nil)
	release := make(chan struct{})
	t.Cleanup(func() { close(release) })
	g.hang(release, opServiceRequests)
	got, err := g.client().ServiceInfo(context.Background(), "v-1", false)
	if err != nil {
		t.Fatal(err)
	}
	if got.RequestsState != ServiceFailed || got.VisitsState != ServiceOK || got.WarrantyState != ServiceOK || got.MaintenanceState != ServiceOK ||
		len(got.Visits) != 2 || got.Visits[0].EstimateState != ServiceOK || len(got.Problems) != 1 {
		t.Errorf("states %+v", got)
	}
}

// The vehicle service gateway gets the headers of the app's client for it; the general gateway keeps ours.
func TestServiceHeadersPerGateway(t *testing.T) {
	g := newServiceGateway(t, nil)
	if _, err := g.client().ServiceInfo(context.Background(), "v-1", false); err != nil {
		t.Fatal(err)
	}
	for _, op := range []string{opServiceRequests, opServiceVisits, opServiceEstimate, opServiceWarranty} {
		h := g.headers[op]
		if h.Get("u-sess") != "tok" || !strings.HasPrefix(h.Get("dc-cid"), "m-android-") || h.Get("apollographql-client-name") != DefaultClientName ||
			h.Get("apollographql-client-version") != "3.18.0-5066" || h.Get("User-Agent") != "okhttp/4.12.0" ||
			h.Get("Accept") != "multipart/mixed;deferSpec=20220824, application/graphql-response+json, application/json" {
			t.Errorf("%s: %v", op, h)
		}
		for _, k := range []string{"a-sess", "csrf-token", "Accept-Language", "X-Rivolt-Version"} {
			if h.Get(k) != "" {
				t.Errorf("%s sends %s", op, k)
			}
		}
	}
	for _, op := range []string{opServiceAccount, opServiceMaintenance} {
		h := g.headers[op]
		if h.Get("a-sess") != "app" || h.Get("csrf-token") != "csrf" || h.Get("u-sess") != "tok" || h.Get("dc-cid") != "" || h.Get("User-Agent") != DefaultUserAgent || h.Get("Accept") != DefaultAccept {
			t.Errorf("%s: %v", op, h)
		}
	}
}
