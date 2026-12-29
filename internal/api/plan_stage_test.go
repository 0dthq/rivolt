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

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/maps"
	"github.com/apohor/rivolt/internal/rivian"
	"github.com/apohor/rivolt/internal/syntheticplan"
)

type downRouter struct{}

func (downRouter) Route(context.Context, [][2]float64, maps.RouteOpts) (maps.Route, error) {
	return maps.Route{}, errors.New(`valhalla: do: Post "http://routes.internal:8002/route": context deadline exceeded`)
}

// The sample truck's planner never asks Rivian: when our route service hangs, the answer says so, and the log names the stage.
func TestRouteServiceDownIsNotRivian(t *testing.T) {
	var logs bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	defer slog.SetDefault(old)

	own := &syntheticplan.Planner{Vehicle: syntheticplan.SampleVehicle(), Router: downRouter{}}
	c := plannerClient{Client: rivian.NewStub(), TripPlanner: own}
	rec := httptest.NewRecorder()
	handleTripPlan(c, nil, nil, uuid.New(), nil, nil, nil, nil)(rec, httptest.NewRequest(http.MethodPost, "/api/trips/plan", bytes.NewBufferString(planBody)))
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	// No Retry-After: with it the page would say "Reconnecting to Rivian".
	if rec.Code != http.StatusServiceUnavailable || rec.Header().Get("Retry-After") != "" || body["class"] != classRouteService {
		t.Errorf("status %d, Retry-After %q, body %v", rec.Code, rec.Header().Get("Retry-After"), body)
	}
	if strings.Contains(rec.Body.String(), "internal") {
		t.Errorf("the answer names an internal address: %s", rec.Body)
	}
	if !strings.Contains(logs.String(), "stage=route_service") {
		t.Errorf("log without the stage: %s", logs.String())
	}

	_, err := own.PlanTrip(context.Background(), sampleInput())
	if got := plainPlanReason(err); !strings.HasPrefix(got, routeServiceDown) {
		t.Errorf("multi-day reason %q", got)
	}
}

// The stage survives the way from the pod that planned to the pod that answers.
func TestPlanStage(t *testing.T) {
	for want, err := range map[string]error{
		"route_service": syntheticplan.ErrRouteService,
		"chargers":      syntheticplan.ErrChargers,
		"rivian":        &rivian.UpstreamError{Class: rivian.ClassTransient, Op: "PlanTrip"},
		"quota":         &rivian.ErrRateLimited{},
		"paused":        rivian.ErrUpstreamPaused,
		"planner":       errors.New("something else"),
	} {
		if got := planStage(err); got != want {
			t.Errorf("planStage(%v) = %q, want %q", err, got, want)
		}
		if got := planStage(planFailureOf(err).err()); got != want {
			t.Errorf("forwarded: planStage(%v) = %q, want %q", err, got, want)
		}
	}
	// Rivian failed often enough that we stopped asking for a moment: still Rivian's failure.
	if got := planStage(planFailureOf(rivian.ErrUpstreamBreakerOpen).err()); got != "rivian" {
		t.Errorf("breaker: %q", got)
	}
	if got := planStage(errOwnerUnavailable); got != "owner" {
		t.Errorf("owner: %q", got)
	}
}
