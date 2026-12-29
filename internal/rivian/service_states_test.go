package rivian

import (
	"bytes"
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"testing"
	"time"
)

// One request per state: which are listed and with what word. The titles name the case.
func TestServiceRequestStates(t *testing.T) {
	cases := []struct {
		name, status, flags, want string // want "" with listed false: left out
		listed                    bool
	}{
		{"just sent, not marked visible", "OPEN_IN_REVIEW", `{"isAwaitingReview":true,"isCustomerVisible":false}`, "awaiting_review", true},
		{"awaiting review, no status", "", `{"isAwaitingReview":true,"isCustomerVisible":false}`, "awaiting_review", true},
		{"in review, no flags", "OPEN_IN_REVIEW", `null`, "awaiting_review", true},
		{"staged", "OPEN_STAGED", `null`, "awaiting_review", true},
		{"ready", "OPEN_READY", `null`, "awaiting_review", true},
		{"scheduled", "OPEN_SCHEDULED", `{"isCustomerVisible":false}`, "scheduled", true},
		{"in progress", "OPEN_IN_PROGRESS", `null`, "in_progress", true},
		{"on hold", "OPEN_ON_HOLD", `null`, "on_hold", true},
		{"draft", "OPEN_DRAFT", `{"isCustomerVisible":false}`, "draft", true},
		{"a state we don't know", "OPEN_SOMETHING", `null`, "", true},
		{"no state at all", "", `null`, "", true},
		{"open though marked concluded", "OPEN_IN_REVIEW", `{"isConcluded":true}`, "awaiting_review", true},
		{"scheduled by flag, not marked visible", "", `{"isScheduled":true,"isCustomerVisible":false}`, "scheduled", true},
		{"started by flag, not marked visible", "", `{"isWorkStarted":true,"isCustomerVisible":false}`, "in_progress", true},
		{"awaiting review and marked concluded", "", `{"isAwaitingReview":true,"isConcluded":true}`, "awaiting_review", true},
		{"resolved", "CLOSED_RESOLVED", `null`, "", false},
		{"work complete", "CLOSED_WORK_COMPLETE", `null`, "", false},
		{"self resolved", "CLOSED_SELF_RESOLVED", `null`, "", false},
		{"cancelled", "CLOSED_CANCELLED", `{"isAwaitingReview":true}`, "", false},
		{"concluded, no status", "", `{"isConcluded":true}`, "", false},
		{"not visible and nothing says open", "", `{"isCustomerVisible":false}`, "", false},
	}
	for _, c := range cases {
		status := "null"
		if c.status != "" {
			status = `"` + c.status + `"`
		}
		g := newServiceGateway(t, map[string]string{opServiceRequests: fmt.Sprintf(
			`{"data":{"consumerServiceRequests":{"result":[{"title":"t","status":%s,"interpretations":%s}]}}}`, status, c.flags)})
		got, err := g.client().ServiceInfo(context.Background(), "v-1", false)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if listed := len(got.Requests) == 1; listed != c.listed || (listed && got.Requests[0].Status != c.want) {
			t.Errorf("%s: %+v, want listed=%v word %q", c.name, got.Requests, c.listed, c.want)
		}
	}
}

func TestServiceVisitStates(t *testing.T) {
	cases := []struct {
		name, status, sub, flags, want string
		listed                         bool
	}{
		{"draft", "DRAFT", "CREATED", `null`, "draft", true},
		{"scheduled", "SCHEDULED", "SCHEDULED", `null`, "scheduled", true},
		{"scheduled though not marked visible", "SCHEDULED", "", `{"isCustomerVisible":false}`, "scheduled", true},
		{"confirmed", "CONFIRMED", "CONFIRMED", `{"isCustomerVisible":true}`, "confirmed", true},
		{"waiting for approval", "PENDING_APPROVAL", "HOLD_FOR_APPROVAL", `null`, "awaiting_approval", true},
		{"pending, no hold", "PENDING_APPROVAL", "", `null`, "scheduled", true},
		{"pending, flags don't ask", "PENDING_APPROVAL", "HOLD_FOR_APPROVAL", `{"isAwaitingAuthorization":false}`, "scheduled", true},
		{"pending, already approved", "PENDING_APPROVAL", "HOLD_FOR_APPROVAL", `{"isAwaitingAuthorization":true,"isEstimateApproved":true}`, "scheduled", true},
		{"flags ask for approval", "SCHEDULED", "", `{"isAwaitingAuthorization":true}`, "awaiting_approval", true},
		{"in progress", "IN_PROGRESS", "WORK_IN_PROGRESS", `null`, "in_progress", true},
		{"work complete", "IN_PROGRESS", "WORK_COMPLETE", `null`, "ready", true},
		{"invoice paid", "INVOICE_PAID", "", `null`, "ready", true},
		{"delivered", "DELIVERED", "DELIVERED", `null`, "done", true},
		{"a state we don't know", "SOMETHING", "", `null`, "", true},
		{"cancelled", "CANCELLED", "", `{"isCustomerVisible":true}`, "", false},
		{"cancelled by sub-status", "SCHEDULED", "CANCELLED", `null`, "", false},
		{"not visible draft", "DRAFT", "", `{"isCustomerVisible":false}`, "", false},
		{"not visible, no status", "", "", `{"isCustomerVisible":false}`, "", false},
	}
	for _, c := range cases {
		g := newServiceGateway(t, map[string]string{opServiceVisits: fmt.Sprintf(
			`{"data":{"workOrders":[{"id":"w","status":%q,"subStatus":%q,"vehicle":{"id":"v-1"},"interpretations":%s}]}}`, c.status, c.sub, c.flags)})
		got, err := g.client().ServiceInfo(context.Background(), "v-1", false)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if listed := len(got.Visits) == 1; listed != c.listed || (listed && got.Visits[0].Status != c.want) {
			t.Errorf("%s: %+v, want listed=%v word %q", c.name, got.Visits, c.listed, c.want)
		}
	}
}

// A booked visit Rivian doesn't mark visible is listed with its time, window and place. A second account entry for the same truck doesn't
// make it another truck's, and the visit's own times stand in when the appointment ones are missing.
func TestServiceBookedVisitIsListed(t *testing.T) {
	g := newServiceGateway(t, map[string]string{
		opServiceAccount: `{"data":{"currentUser":{"id":"acct-1","vehicles":[{"id":"v-1","vin":"VIN1"},{"id":"v-old","vin":"VIN1"}]}}}`,
		opServiceVisits: `{"data":{"workOrders":[
			{"id":"w-1","status":"SCHEDULED","vehicle":{"id":"VIN1"},"interpretations":{"isCustomerVisible":false},
			 "appointmentStartAtIso":"2027-03-04T09:00-06:00","appointmentEndAtIso":"2027-03-04T16:00Z","technicianAppointment":{"location":{"locationDisplayName":"Example Service Center"}}},
			{"id":"w-2","status":"SCHEDULED","vehicle":{"id":"v-1"},
			 "technicianAppointment":{"visitStartAtIso":"2027-04-05T15:00:00Z","visitEndAtIso":"2027-04-05T16:00:00Z"}},
			{"id":"w-3","status":"SCHEDULED","vehicle":{"id":"v-old"}}]}}`})
	got, err := g.client().ServiceInfo(context.Background(), "v-1", false)
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Visits) != 3 {
		t.Fatalf("visits %+v, want all three: the last is on the truck's second entry", got.Visits)
	}
	if s := got.Visits[0].StartsAt; s == nil || !s.Equal(time.Date(2027, 3, 4, 15, 0, 0, 0, time.UTC)) {
		t.Errorf("a time without seconds: %v", s)
	}
	for _, v := range got.Visits[:2] {
		if v.Status != "scheduled" || v.StartsAt == nil || v.EndsAt == nil {
			t.Errorf("visit %+v, want scheduled with its window", v)
		}
	}
	if got.Visits[0].Location != "Example Service Center" {
		t.Errorf("place %q", got.Visits[0].Location)
	}
}

// One line per read, with numbers only; none for a held answer.
func TestServiceReadLogsCountsOnly(t *testing.T) {
	logs := &bytes.Buffer{}
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(logs, nil)))
	t.Cleanup(func() { slog.SetDefault(old) })

	g := newServiceGateway(t, nil)
	c := g.client()
	for range 2 {
		if _, err := c.ServiceInfo(context.Background(), "v-1", false); err != nil {
			t.Fatal(err)
		}
	}
	var lines []string
	for _, l := range strings.Split(logs.String(), "\n") {
		if strings.Contains(l, `msg="service tracker: read"`) {
			lines = append(lines, l)
		}
	}
	if len(lines) != 1 {
		t.Fatalf("%d lines, want 1: %v", len(lines), lines)
	}
	want := `msg="service tracker: read" role=none requests="got=2 shown=1 closed=1 not_visible=0" visits="got=5 shown=2 cancelled=0 not_visible=1 other_vehicle=2" warranty=2 maintenance=1`
	if !strings.HasSuffix(lines[0], want) {
		t.Errorf("line %q, want it to end %q", lines[0], want)
	}

	logs.Reset()
	g = newServiceGateway(t, map[string]string{opServiceRequests: svcForbidden})
	if _, err := g.client().ServiceInfo(context.Background(), "v-1", false); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(logs.String(), "requests=refused ") {
		t.Errorf("a part without an answer: %s", logs.String())
	}
}

// The account's email goes to the page and to a session that has none, never to the log; its role on the truck is logged as a fixed word.
func TestServiceAccountEmailAndRole(t *testing.T) {
	logs := &bytes.Buffer{}
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(logs, nil)))
	t.Cleanup(func() { slog.SetDefault(old) })

	g := newServiceGateway(t, map[string]string{opServiceAccount: `{"data":{"currentUser":{"id":"acct-1","email":"driver@example.com",
		"vehicles":[{"id":"v-1","vin":"VIN1","roles":["driver"]},{"id":"v-2","vin":"VIN2","roles":["primary-owner"]}]}}}`})
	c := g.client()
	got, err := c.ServiceInfo(context.Background(), "v-1", false)
	if err != nil {
		t.Fatal(err)
	}
	if got.AccountRole != "driver" {
		t.Errorf("role %q", got.AccountRole)
	}
	if got.AccountEmail != "driver@example.com" || c.Email() != "driver@example.com" {
		t.Errorf("email %q, session %q", got.AccountEmail, c.Email())
	}
	if !strings.Contains(logs.String(), "role=driver ") || strings.Contains(logs.String(), "example.com") {
		t.Errorf("log %s", logs)
	}

	c.Restore(Session{Email: "signed-in@example.com", UserSessionToken: "tok"})
	if _, err := c.ServiceInfo(context.Background(), "v-1", true); err != nil {
		t.Fatal(err)
	}
	if c.Email() != "signed-in@example.com" {
		t.Errorf("the sign-in's email was replaced by %q", c.Email())
	}
}

// Refused newer fields cost one more call, and the page is read as before.
func TestServiceAccountFallsBackWithoutNewFields(t *testing.T) {
	g := newServiceGateway(t, nil)
	answer := g.answers[opServiceAccount]
	g.status[opServiceAccount], g.answers[opServiceAccount] = http.StatusBadRequest, `{"errors":[{"message":"no such field","extensions":{"code":"GRAPHQL_VALIDATION_FAILED"}}]}`
	asked := 0
	g.onCall = func(op string) {
		if op != opServiceAccount {
			return
		}
		if asked++; asked == 2 {
			g.mu.Lock()
			defer g.mu.Unlock()
			g.status[op], g.answers[op] = 0, answer
		}
	}
	got, err := g.client().ServiceInfo(context.Background(), "v-1", false)
	if err != nil {
		t.Fatal(err)
	}
	if asked != 2 || got.VisitsState != ServiceOK || got.WarrantyState != ServiceOK || got.AccountEmail != "" {
		t.Errorf("%d account reads, %+v", asked, got)
	}
}

func TestRoleWord(t *testing.T) {
	for want, roles := range map[string][]permissiveString{
		"none": nil, "other": {"someone@example.com"}, "primary-owner": {"driver", "primary-owner"}, "driver": {"x", "driver"},
	} {
		if got := roleWord(roles); got != want {
			t.Errorf("%v: %q, want %q", roles, got, want)
		}
	}
}
