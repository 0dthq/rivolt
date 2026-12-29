package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/forward"
)

type permitProbe struct{}

// primeFake stands in for the forwarder: held runs local under a fence token (this pod holds the group), soft runs local with none (the
// forwarder's fail-soft path), otherwise the canned reply comes back as the owner's.
type primeFake struct {
	held, soft bool
	res        forward.Result
	err        error
	calls      []forward.Call
}

func (f *primeFake) NoGroup(forward.Kind) bool { return true }

func (f *primeFake) Do(ctx context.Context, c forward.Call, local func(context.Context) (forward.Result, error)) (forward.Result, string, error) {
	f.calls = append(f.calls, c)
	switch {
	case f.held:
		r, err := local(context.WithValue(ctx, permitProbe{}, true))
		return r, "held", err
	case f.soft:
		r, err := local(ctx)
		return r, "local", err
	}
	return f.res, "ok", f.err
}

func newPrimeForward(fw StateForwarder, group string, ok bool) *primeForward {
	return &primeForward{fw: fw, groupOf: func(context.Context, string) (string, bool, error) { return group, ok, nil }}
}

var primeUser = uuid.MustParse("00000000-0000-0000-0000-0000000000a1")

// The owner answers: its count is the answer and this pod never runs the lookup (no call to Rivian from a pod without a permit).
func TestPrimeForwardOwnerAnswers(t *testing.T) {
	body, _ := json.Marshal(vehiclesPrimeWire{Count: 2})
	fw := &primeFake{res: forward.Result{Status: 200, Body: body}}
	local := 0
	n, handled, err := newPrimeForward(fw, "g1", true).prime(context.Background(), primeUser, func(context.Context) (int, error) { local++; return 99, nil })
	if n != 2 || !handled || err != nil || local != 0 {
		t.Fatalf("n=%d handled=%v err=%v local=%d, want 2 true nil 0", n, handled, err, local)
	}
	if len(fw.calls) != 1 || fw.calls[0].Kind != forward.KindVehiclesPrime || fw.calls[0].Group != "g1" || fw.calls[0].User != primeUser.String() {
		t.Fatalf("calls = %+v", fw.calls)
	}
	// An owner that found no vehicle is an answer too (0, nil), not a pending lookup.
	body, _ = json.Marshal(vehiclesPrimeWire{Count: 0})
	fw.res = forward.Result{Status: 200, Body: body}
	if n, handled, err = newPrimeForward(fw, "g1", true).prime(context.Background(), primeUser, nil); n != 0 || !handled || err != nil {
		t.Fatalf("empty account: n=%d handled=%v err=%v", n, handled, err)
	}
}

// The owner does not answer in time (the forwarder's 503), says it is not the owner, or sends a body that is not a count: pending, handled, and
// still no local lookup. An owner whose own lookup failed is a plain failure, not pending.
func TestPrimeForwardOwnerTimeout(t *testing.T) {
	for _, tc := range []struct {
		name    string
		res     forward.Result
		err     error
		pending bool
	}{
		{"timeout", forward.UnavailableResult(), nil, true},
		{"not the owner", forward.Result{Status: 503, Class: "not_owner", Body: json.RawMessage(`{}`)}, nil, true},
		{"not connected", forward.Result{Status: 404, Class: "not_connected"}, nil, true},
		{"forwarder error", forward.Result{}, errors.New("redis"), true},
		{"garbled body", forward.Result{Status: 200, Body: json.RawMessage(`nope`)}, nil, true},
		{"negative count", forward.Result{Status: 200, Body: json.RawMessage(`{"count":-1}`)}, nil, true},
		{"owner lookup failed", forward.Result{Status: 502, Class: primeFailedClass}, nil, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fw := &primeFake{res: tc.res, err: tc.err}
			local := 0
			n, handled, err := newPrimeForward(fw, "g1", true).prime(context.Background(), primeUser, func(context.Context) (int, error) { local++; return 1, nil })
			if !handled || err == nil || local != 0 || n != 0 {
				t.Fatalf("n=%d handled=%v err=%v local=%d, want 0 true error 0", n, handled, err, local)
			}
			if got := errors.Is(err, errPrimePending); got != tc.pending {
				t.Errorf("pending = %v, want %v (%v)", got, tc.pending, err)
			}
		})
	}
}

// This pod holds the group (the forwarder runs local with the group's permit on the context): the lookup runs here, once, and its result is used.
func TestPrimeForwardHeldLocally(t *testing.T) {
	fw := &primeFake{held: true}
	local := 0
	n, handled, err := newPrimeForward(fw, "g1", true).prime(context.Background(), primeUser, func(c context.Context) (int, error) {
		local++
		if c.Value(permitProbe{}) == nil {
			t.Error("the local lookup lost the group's permit")
		}
		return 3, nil
	})
	if n != 3 || !handled || err != nil || local != 1 {
		t.Fatalf("n=%d handled=%v err=%v local=%d, want 3 true nil 1", n, handled, err, local)
	}
	// The lookup's own failure comes back as the failure.
	boom := errors.New("rivian down")
	if _, handled, err = newPrimeForward(fw, "g1", true).prime(context.Background(), primeUser, func(context.Context) (int, error) { return 0, boom }); !handled || !errors.Is(err, boom) {
		t.Errorf("held failure: handled=%v err=%v", handled, err)
	}
}

// Nothing to ask: no forwarder, no group yet, a group read error, or the forwarder's no-owner fail-soft path (local without a permit). The
// caller keeps today's behaviour (handled false); the lookup here is never run by prime itself without a permit.
func TestPrimeForwardNothingToAsk(t *testing.T) {
	local := func(context.Context) (int, error) { t.Error("prime ran the lookup without a permit"); return 0, nil }
	var nilPF *primeForward
	for name, pf := range map[string]*primeForward{
		"nil":          nilPF,
		"no forwarder": {groupOf: func(context.Context, string) (string, bool, error) { return "g", true, nil }},
		"no group":     newPrimeForward(&primeFake{}, "", false),
		"group error":  {fw: &primeFake{}, groupOf: func(context.Context, string) (string, bool, error) { return "", false, errors.New("db") }},
		"no owner":     newPrimeForward(&primeFake{soft: true}, "g1", true),
	} {
		if _, handled, err := pf.prime(context.Background(), primeUser, local); handled || err != nil {
			t.Errorf("%s: handled=%v err=%v, want false nil", name, handled, err)
		}
	}
}

// The route mounts the hook as middleware; finishRivianConnect reads it from the request context. A handler behind withVehiclesPrime reaches
// the owner's count, and one without the middleware sees none.
func TestVehiclesPrimeReachesTheHandler(t *testing.T) {
	body, _ := json.Marshal(vehiclesPrimeWire{Count: 4})
	fw := &primeFake{res: forward.Result{Status: 200, Body: body}}
	var got int
	var handled bool
	h := withVehiclesPrime(newPrimeForward(fw, "g1", true))(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got, handled, _ = vehiclesPrimeFrom(r.Context()).prime(r.Context(), primeUser, nil)
	}))
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, "/", nil))
	if got != 4 || !handled || len(fw.calls) != 1 {
		t.Fatalf("got=%d handled=%v calls=%d", got, handled, len(fw.calls))
	}
	if vehiclesPrimeFrom(context.Background()) != nil {
		t.Error("a bare context carries a hook")
	}
}

// The admin mail says what happened: a lookup left to the owner is not reported as a failed one.
func TestConnectOutcomeText(t *testing.T) {
	for _, tc := range []struct {
		n       int
		owner   bool
		subject string
		want    string
	}{
		{2, false, "connected Rivian account", "start appearing"},
		{0, false, "no vehicles found", "NO vehicles"},
		{-1, true, "connected Rivian account", "owner\npod looks the user up shortly"},
		{-1, false, "connected Rivian account", "lookup failed right after sign-in"},
	} {
		subject, outcome := connectOutcomeText(tc.n, tc.owner)
		if !strings.Contains(subject, tc.subject) || !strings.Contains(outcome, tc.want) {
			t.Errorf("n=%d owner=%v: %q / %q, want %q and %q", tc.n, tc.owner, subject, outcome, tc.subject, tc.want)
		}
	}
	if _, outcome := connectOutcomeText(-1, true); strings.Contains(outcome, "failed") {
		t.Errorf("a lookup left to the owner reads as failed: %q", outcome)
	}
}

// ownerLater is a pod that serves nothing locally (the api role) asking about a group no pod holds yet: `no_local` until the lead pass gives it
// an owner, `missing` times in a row.
type ownerLater struct {
	primeFake
	missing int
}

func (f *ownerLater) Do(ctx context.Context, c forward.Call, local func(context.Context) (forward.Result, error)) (forward.Result, string, error) {
	if f.missing > 0 {
		f.missing--
		f.calls = append(f.calls, c)
		return forward.UnavailableResult(), "no_local", nil
	}
	return f.primeFake.Do(ctx, c, local)
}

// A first connect's group has no owner for a few seconds: the sign-in asks again until one answers, and gives up after a bounded wait.
func TestPrimeForwardWaitsForTheFirstOwner(t *testing.T) {
	body, _ := json.Marshal(vehiclesPrimeWire{Count: 1})
	for _, tc := range []struct {
		name            string
		missing, calls  int
		n               int
		pending, cancel bool
	}{
		{name: "owner appears", missing: 2, calls: 3, n: 1},
		{name: "owner never appears", missing: 100, pending: true},
		{name: "request ends while waiting", missing: 100, calls: 1, pending: true, cancel: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fw := &ownerLater{primeFake: primeFake{res: forward.Result{Status: 200, Body: body}}, missing: tc.missing}
			p := newPrimeForward(fw, "g1", true)
			p.every, p.wait = 20*time.Millisecond, 100*time.Millisecond
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			if tc.cancel {
				p.every = time.Hour
				cancel()
			}
			n, handled, err := p.prime(ctx, primeUser, nil)
			if !handled || n != tc.n || errors.Is(err, errPrimePending) != tc.pending || (tc.calls > 0 && len(fw.calls) != tc.calls) || len(fw.calls) > 6 {
				t.Fatalf("n=%d handled=%v err=%v calls=%d, want n=%d pending=%v calls=%d", n, handled, err, len(fw.calls), tc.n, tc.pending, tc.calls)
			}
		})
	}
}

// One slow ask (Redis down, a draining owner) uses up the wait: no second one, or the sign-in would pass its route deadline.
func TestPrimeForwardDoesNotStackSlowAsks(t *testing.T) {
	fw := &ownerLater{missing: 100}
	p := newPrimeForward(&slowAsk{fw, 60 * time.Millisecond}, "g1", true)
	p.every, p.wait = 20*time.Millisecond, 50*time.Millisecond
	if _, _, err := p.prime(context.Background(), primeUser, nil); !errors.Is(err, errPrimePending) || len(fw.calls) != 1 {
		t.Fatalf("err=%v asks=%d, want pending after 1", err, len(fw.calls))
	}
}

type slowAsk struct {
	*ownerLater
	d time.Duration
}

func (s *slowAsk) Do(ctx context.Context, c forward.Call, local func(context.Context) (forward.Result, error)) (forward.Result, string, error) {
	time.Sleep(s.d)
	return s.ownerLater.Do(ctx, c, local)
}

// The app or browser gave up while the sign-in waited: the session is stored, so what follows the lookup still runs.
func TestFinishRivianConnectOutlivesTheRequest(t *testing.T) {
	var nudged error = errors.New("not nudged")
	ctx := context.WithValue(context.Background(), signInNudgeKey{}, func(c context.Context, _ uuid.UUID) { nudged = c.Err() })
	ctx, cancel := context.WithCancel(ctx)
	cancel()
	finishRivianConnect(ctx, nil, nil, nil, nil, nil, primeUser, false, nil)
	if nudged != nil {
		t.Fatalf("nudge context: %v, want live", nudged)
	}
}
