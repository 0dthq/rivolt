package rivian

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"regexp"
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
	for op, doc := range serviceReads {
		if !allowed[op] || !permitted[op] {
			t.Errorf("%s isn't a known read, or isn't counted in PermitOps", op)
		}
		if !strings.HasPrefix(doc, "query "+op) || strings.Count(doc, "query "+op) != 1 {
			t.Errorf("%s: the document isn't one query of that name", op)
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
	answers map[string]string
	status  map[string]int
	breaker *Breaker
	reauth  int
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
		defer g.mu.Unlock()
		g.ops, g.bodies = append(g.ops, b.OperationName), append(g.bodies, string(raw))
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
		"all expired": {map[string]string{opServiceAccount: svcExpired, opServiceRequests: svcExpired, opServiceMaintenance: svcExpired},
			ServiceFailed, ServiceFailed, ServiceFailed, ServiceFailed},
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
		c.service.m = nil
		_, _ = c.ServiceInfo(context.Background(), "v-1", true)
	}
	if s := g.breaker.State(); s != BreakerClosed {
		t.Fatalf("failing service reads moved the breaker to %v", s)
	}
	for g.breaker.State() == BreakerClosed {
		g.breaker.Observe(ClassOutage)
	}
	c.service.m = nil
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
	g.status[opServiceRequests] = http.StatusTooManyRequests
	got, err := g.client().ServiceInfo(context.Background(), "v-1", true)
	if err != nil || len(g.calls()) != 2 || got.VisitsState != ServiceFailed || got.MaintenanceState != ServiceFailed {
		t.Errorf("rate limited: %+v, err %v, calls %v; want nothing sent after it", got, err, g.calls())
	}
	signedOut := NewLive().WithEndpoint(g.srv.URL)
	if _, err := signedOut.ServiceInfo(context.Background(), "v-1", true); err == nil {
		t.Error("signed out: no error")
	}
}
