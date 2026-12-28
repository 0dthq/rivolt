package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/forward"
	"github.com/apohor/rivolt/internal/ledger"
	"github.com/apohor/rivolt/internal/rivian"
)

type fakeService struct {
	info  *rivian.ServiceInfo
	err   error
	calls int
	fresh bool
}

func (f *fakeService) ServiceInfo(_ context.Context, _ string, fresh bool) (*rivian.ServiceInfo, error) {
	f.calls++
	f.fresh = fresh
	return f.info, f.err
}

func serviceInfoAt(completed string) *rivian.ServiceInfo {
	t, _ := time.Parse(time.RFC3339, completed)
	return &rivian.ServiceInfo{FetchedAt: t.Add(time.Hour), VisitsState: "ok", RequestsState: "refused", Problems: []string{"GetActiveRequests user_action"},
		Visits: []rivian.ServiceVisit{{Status: "done", CompletedAt: &t, Location: "Example Service Center"}}}
}

func getTracker(src rivian.ServiceSource, sf *stateForward, target string, logs *bytes.Buffer) *httptest.ResponseRecorder {
	var loaded [2]time.Time
	a := &serviceTrackerAPI{source: func(uuid.UUID) rivian.ServiceSource { return src }, forward: func(uuid.UUID) *stateForward { return sf },
		prep: servicePrepFixture(&loaded), logger: slog.New(slog.NewTextHandler(logs, nil))}
	r := chi.NewRouter()
	r.Get("/service-tracker/{vehicleID}", func(w http.ResponseWriter, r *http.Request) { a.get(uuid.New(), w, r) })
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, target, nil))
	return rec
}

func TestServiceTracker(t *testing.T) {
	var logs bytes.Buffer
	src := &fakeService{info: serviceInfoAt("2026-10-04T18:00:00Z")}
	rec := getTracker(src, nil, "/service-tracker/veh-1?refresh=1", &logs)
	var got struct {
		RequestsState string                `json:"requests_state"`
		Visits        []rivian.ServiceVisit `json:"visits"`
		Since         *ledger.ProblemsSince `json:"since"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || rec.Code != 200 {
		t.Fatalf("status %d, %v: %s", rec.Code, err, rec.Body)
	}
	if got.RequestsState != "refused" || len(got.Visits) != 1 || !src.fresh || rec.Header().Get("Cache-Control") != "private, no-store" {
		t.Errorf("got %+v, fresh %v", got, src.fresh)
	}
	// The fixture has a failed fast stop before the visit and a home fault after it.
	if s := got.Since; s == nil || s.FastCharges != 0 || s.OtherCharges != 1 || len(s.Kinds) != 2 {
		t.Errorf("since %+v", got.Since)
	}
	if strings.Contains(rec.Body.String(), "problems") || strings.Contains(logs.String(), "Example Service Center") || !strings.Contains(logs.String(), "GetActiveRequests user_action") {
		t.Errorf("the log lines belong in the log only: body %s, log %s", rec.Body, logs.String())
	}
	// No visit that is over: nothing to compare.
	rec = getTracker(&fakeService{info: &rivian.ServiceInfo{FetchedAt: time.Now()}}, nil, "/service-tracker/veh-1", &logs)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"since":null`) {
		t.Errorf("status %d: %s", rec.Code, rec.Body)
	}
}

// A failed read never answers 401: the web app would read that as Rivolt's own sign-in being over.
func TestServiceTrackerFailures(t *testing.T) {
	for name, tc := range map[string]struct {
		src    rivian.ServiceSource
		status int
		code   string
	}{
		"paused":       {&fakeService{err: rivian.ErrUpstreamPaused}, 503, "paused"},
		"breaker":      {&fakeService{err: rivian.ErrUpstreamBreakerOpen}, 503, "paused"},
		"needs reauth": {&fakeService{err: rivian.ErrNeedsReauth}, 409, "sign_in"},
		"signed out":   {&fakeService{err: rivian.ErrNotAuthenticated}, 409, "sign_in"},
		"other":        {&fakeService{err: errors.New("SECRETTEXT")}, 502, "unavailable"},
		"no answer":    {&fakeService{err: &rivian.NoServiceAnswerError{Parts: []string{"getAppointments outage"}}}, 502, "unavailable"},
		"no tokens":    {rivian.NewUnheldClient().(rivian.ServiceSource), 503, "unavailable"},
		"no account":   {nil, 409, "not_connected"},
	} {
		var logs bytes.Buffer
		rec := getTracker(tc.src, nil, "/service-tracker/veh-1", &logs)
		if rec.Code != tc.status || !strings.Contains(rec.Body.String(), `"`+tc.code+`"`) || strings.Contains(logs.String()+rec.Body.String(), "SECRET") {
			t.Errorf("%s: status %d %s, log %s", name, rec.Code, rec.Body, logs.String())
		}
		if name == "no answer" && !strings.Contains(logs.String(), "getAppointments outage") {
			t.Errorf("the log doesn't say what failed: %s", logs.String())
		}
	}
}

type serviceClient struct {
	rivian.Client
	rivian.ServiceSource
}

// The live client's reads are made by the pod that holds the account; what it answers is what this pod shows.
func TestServiceTrackerForwarded(t *testing.T) {
	ctx := context.Background()
	answer := func(src rivian.ServiceSource) forward.Result {
		return ServeServiceInfo(ctx, serviceClient{ServiceSource: src}, "veh-1", false)
	}
	for name, tc := range map[string]struct {
		res    forward.Result
		status int
		want   string
	}{
		"answered":     {answer(&fakeService{info: serviceInfoAt("2026-10-04T18:00:00Z")}), 200, "Example Service Center"},
		"paused":       {answer(&fakeService{err: rivian.ErrUpstreamPaused}), 503, "paused"},
		"needs reauth": {answer(&fakeService{err: rivian.ErrNeedsReauth}), 409, "sign_in"},
		"no answer":    {answer(&fakeService{err: &rivian.NoServiceAnswerError{Parts: []string{"getAppointments outage"}}}), 502, "unavailable"},
		"other":        {answer(&fakeService{err: errors.New("SECRETTEXT")}), 502, "unavailable"},
		"no client":    {ServeServiceInfo(ctx, nil, "veh-1", false), 502, "unavailable"},
		"silent":       {forward.Result{Status: forward.StatusUnavailable, Class: forward.ClassUnavailable}, 503, "unavailable"},
		"nonsense":     {forward.Result{Status: 200, Body: []byte(`{}`)}, 502, "unavailable"},
	} {
		fw := &planForwarder{res: tc.res}
		sf := &stateForward{fw: fw, user: uuid.New(), groupOf: func(string) (string, bool) { return "g", true }}
		var logs bytes.Buffer
		rec := getTracker(rivian.NewLive(), sf, "/service-tracker/veh-1", &logs)
		if rec.Code != tc.status || !strings.Contains(rec.Body.String(), tc.want) || fw.count() != 1 || strings.Contains(string(tc.res.Body), "SECRET") {
			t.Errorf("%s: status %d %s after %d forwards", name, rec.Code, rec.Body, fw.count())
		}
	}
}
