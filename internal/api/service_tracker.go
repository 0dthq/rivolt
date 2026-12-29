package api

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/forward"
	"github.com/apohor/rivolt/internal/ledger"
	"github.com/apohor/rivolt/internal/rivian"
)

// The service tracker (flag service_tracker): what Rivian returns about the vehicle's service, read when its owner opens the page or taps
// Refresh and at no other time, and, after a visit that is over, whether the same kind of charging problem was recorded again. Read-only on
// Rivian's side (internal/rivian/service.go). Nothing Rivian returns here is stored, and the log gets only counts, error classes and codes.

// serviceInfoClassName marks an owner reply that carries a serviceFailure body.
const serviceInfoClassName = "service_error"

type serviceFailure struct {
	Kind  string   `json:"kind"`            // paused | needs_reauth | other
	Parts []string `json:"parts,omitempty"` // for the log: ServiceInfo.Problems
}

var errServiceRead = errors.New("service read failed")

type serviceTrackerAPI struct {
	source  func(uuid.UUID) rivian.ServiceSource
	forward func(uuid.UUID) *stateForward
	prep    *servicePrepAPI
	logger  *slog.Logger
}

type serviceTracker struct {
	*rivian.ServiceInfo
	// Problems hides the log lines of the same name in ServiceInfo.
	Problems any `json:"problems,omitempty"`
	// Since is nil without a completed visit in the history shown. SinceFailed: there was one, but the charges couldn't be read.
	Since       *ledger.ProblemsSince `json:"since"`
	SinceFailed bool                  `json:"since_failed,omitempty"`
}

func newServiceTrackerAPI(d Deps) *serviceTrackerAPI {
	return &serviceTrackerAPI{
		source: func(uid uuid.UUID) rivian.ServiceSource {
			src, _ := clientFor(d, uid).(rivian.ServiceSource)
			return src
		},
		forward: d.stateForward,
		prep:    newServicePrepAPI(d),
		logger:  d.Logger,
	}
}

func (a *serviceTrackerAPI) get(uid uuid.UUID, w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	ctx, id := r.Context(), chi.URLParam(r, "vehicleID")
	src := a.source(uid)
	if src == nil {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "not_connected"})
		return
	}
	info, err := a.forward(uid).serviceInfo(ctx, src, id, r.URL.Query().Get("refresh") == "1")
	if err != nil {
		status, code := http.StatusBadGateway, "unavailable"
		switch serviceFailureKind(err) {
		case "paused":
			status, code = http.StatusServiceUnavailable, "paused"
		case "needs_reauth":
			status, code = http.StatusConflict, "sign_in"
		}
		if errors.Is(err, errOwnerUnavailable) {
			status = http.StatusServiceUnavailable
			w.Header().Set("Retry-After", strconv.Itoa(forward.RetryAfterSeconds))
		}
		if a.logger != nil {
			a.logger.Warn("service tracker: read failed", "user_id", uid.String(), "code", code, "parts", strings.Join(failedParts(err), ", "))
		}
		writeJSON(w, status, map[string]string{"error": code})
		return
	}
	if len(info.Problems) > 0 && a.logger != nil {
		a.logger.Info("service tracker: parts without an answer", "user_id", uid.String(), "parts", strings.Join(info.Problems, ", "))
	}
	out := serviceTracker{ServiceInfo: info}
	if visit := lastVisit(info.Visits); visit != nil {
		in, ps, err := a.prep.problems(ctx, uid, id)
		switch {
		case err != nil:
			out.SinceFailed = true
		case visit.After(ps.From) && visit.Before(ps.To):
			s := ledger.SinceVisit(in, ps, *visit)
			out.Since = &s
		}
	}
	writeJSON(w, http.StatusOK, out)
}

// lastVisit is when the latest completed visit was completed.
func lastVisit(vs []rivian.ServiceVisit) *time.Time {
	var last *time.Time
	for _, v := range vs {
		if v.CompletedAt != nil && (last == nil || v.CompletedAt.After(*last)) {
			last = v.CompletedAt
		}
	}
	return last
}

func readServiceInfo(ctx context.Context, src rivian.ServiceSource, vehicleID string, fresh bool) (*rivian.ServiceInfo, error) {
	info, err := src.ServiceInfo(ctx, vehicleID, fresh)
	if err != nil && rivian.IsUnheld(src) {
		return nil, errOwnerUnavailable
	}
	return info, err
}

// serviceInfo reads through the vehicle's group owner when this pod does not hold the group, as forwardOTANotes does.
func (sf *stateForward) serviceInfo(ctx context.Context, src rivian.ServiceSource, vehicleID string, fresh bool) (*rivian.ServiceInfo, error) {
	if sf == nil || sf.fw == nil || sf.groupOf == nil || !sf.forwardable(src) {
		return readServiceInfo(ctx, src, vehicleID, fresh)
	}
	group, ok := sf.groupOf(vehicleID)
	if !ok {
		if !sf.fw.NoGroup(forward.KindServiceInfo) {
			return nil, errOwnerUnavailable
		}
		return readServiceInfo(ctx, src, vehicleID, fresh)
	}
	var (
		info *rivian.ServiceInfo
		lerr error
		ran  bool
	)
	res, _, err := sf.fw.Do(ctx, forward.Call{Kind: forward.KindServiceInfo, User: sf.user.String(), Group: group,
		Args: forward.ServiceInfoArgs{VehicleID: vehicleID, Fresh: fresh}},
		func(ctx context.Context) (forward.Result, error) {
			ran = true
			info, lerr = readServiceInfo(ctx, src, vehicleID, fresh)
			return forward.Result{Status: http.StatusOK}, nil
		})
	if ran {
		return info, lerr
	}
	if err != nil {
		return nil, err
	}
	return decodeServiceInfo(res)
}

func decodeServiceInfo(res forward.Result) (*rivian.ServiceInfo, error) {
	if res.Status == http.StatusOK {
		var info rivian.ServiceInfo
		if err := json.Unmarshal(res.Body, &info); err != nil || info.FetchedAt.IsZero() {
			return nil, errServiceRead
		}
		return &info, nil
	}
	if res.Class != serviceInfoClassName {
		return nil, errOwnerUnavailable
	}
	var f serviceFailure
	_ = json.Unmarshal(res.Body, &f) // no kind: the plain failure
	switch f.Kind {
	case "paused":
		return nil, rivian.ErrUpstreamPaused
	case "needs_reauth":
		return nil, rivian.ErrNeedsReauth
	}
	if len(f.Parts) > 0 {
		return nil, &rivian.NoServiceAnswerError{Parts: f.Parts}
	}
	return nil, errServiceRead
}

func failedParts(err error) []string {
	var none *rivian.NoServiceAnswerError
	if errors.As(err, &none) {
		return none.Parts
	}
	return nil
}

func serviceFailureKind(err error) string {
	switch {
	case errors.Is(err, rivian.ErrUpstreamPaused), errors.Is(err, rivian.ErrUpstreamBreakerOpen):
		return "paused"
	case errors.Is(err, rivian.ErrNeedsReauth), errors.Is(err, rivian.ErrNotAuthenticated):
		return "needs_reauth"
	}
	return "other"
}

// ServeServiceInfo is the owner's side of a forwarded service_info: the answer, or a failure kind with no text.
func ServeServiceInfo(ctx context.Context, c rivian.Client, vehicleID string, fresh bool) forward.Result {
	src, _ := c.(rivian.ServiceSource)
	err := errServiceRead
	if src != nil {
		var info *rivian.ServiceInfo
		if info, err = readServiceInfo(ctx, src, vehicleID, fresh); err == nil {
			raw, _ := json.Marshal(info)
			return forward.Result{Status: http.StatusOK, Body: raw}
		}
	}
	raw, _ := json.Marshal(serviceFailure{Kind: serviceFailureKind(err), Parts: failedParts(err)})
	return forward.Result{Status: http.StatusBadGateway, Class: serviceInfoClassName, Body: raw}
}
