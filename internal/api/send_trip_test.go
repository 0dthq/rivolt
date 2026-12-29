package api

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/alicebob/miniredis/v2"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"

	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/forward"
	"github.com/apohor/rivolt/internal/rivian"
)

// fakeSender is a live account that counts what it sends.
type fakeSender struct {
	rivian.Client
	mu     sync.Mutex
	out    rivian.SendTripOutcome
	reason string
	sent   []rivian.SendTripInput
}

func (f *fakeSender) CanSendTrip(context.Context, string) string { return f.reason }

func (f *fakeSender) SendTrip(_ context.Context, in rivian.SendTripInput) rivian.SendTripOutcome {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sent = append(f.sent, in)
	return f.out
}

func (f *fakeSender) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.sent)
}

func sendTripPods(t *testing.T, n int) (*miniredis.Miniredis, []*SendTripClaims) {
	t.Helper()
	mr := miniredis.RunT(t)
	var pods []*SendTripClaims
	for range n {
		rdb := redis.NewClient(&redis.Options{Addr: mr.Addr(), MaxRetries: -1})
		t.Cleanup(func() { _ = rdb.Close() })
		pods = append(pods, NewSendTripClaims(rdb, "rivolt"))
	}
	return mr, pods
}

const (
	tapID    = "11111111-2222-4333-8444-555555555555"
	tripBody = `{"send_id":"` + tapID + `","arrival_percent":20,"avoid_adapter_required":true,"route_preferences":{"avoid_tolls":true,"avoid_ferries":false,"avoid_highways":false},
		"stops":[{"name":" My\n place ","lat":1.5,"lon":-2.5},{"name":"Example Cafe","address":"1 Example St","place_id":"charger-1","lat":1.6,"lon":-2.6}]}`
)

func sendTripRouter(uid uuid.UUID, c rivian.Client, sf *stateForward, claims *SendTripClaims, logs *bytes.Buffer) http.Handler {
	a := &sendTripAPI{client: func(uuid.UUID) rivian.Client { return c }, forward: func(uuid.UUID) *stateForward { return sf },
		networks: func(context.Context, uuid.UUID) []string { return []string{"10027"} }, claims: claims, logger: slog.New(slog.NewTextHandler(logs, nil))}
	r := chi.NewRouter()
	r.Get("/send-to-truck/{vehicleID}", func(w http.ResponseWriter, r *http.Request) { a.check(uid, w, r) })
	r.Post("/send-to-truck/{vehicleID}", func(w http.ResponseWriter, r *http.Request) { a.send(uid, w, r) })
	return r
}

func postTrip(h http.Handler, body string) (int, rivian.SendTripOutcome) {
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/send-to-truck/v-1", strings.NewReader(body)))
	var out rivian.SendTripOutcome
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func TestSendTripOnce(t *testing.T) {
	_, pods := sendTripPods(t, 3)
	uid := uuid.New()
	var logs bytes.Buffer
	s := &fakeSender{out: rivian.SendTripOutcome{Result: rivian.TripSent}}
	// The same tap reaches every replica at once, twice.
	var wg sync.WaitGroup
	for i := range 6 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var l bytes.Buffer
			postTrip(sendTripRouter(uid, s, nil, pods[i%3], &l), tripBody)
		}()
	}
	wg.Wait()
	if s.count() != 1 {
		t.Fatalf("%d sends for one tap", s.count())
	}
	in := s.sent[0]
	if in.VehicleID != "v-1" || len(in.Stops) != 2 || in.Stops[0].Name != "My place" || in.Stops[1].Address != "1 Example St" || in.Stops[1].PlaceID != "charger-1" || in.Stops[1].Longitude != -2.6 ||
		*in.ArrivalPercent != 20 || len(in.NetworkIDs) != 1 || !in.AvoidAdapterRequired || !in.RoutePreferences.AvoidTolls {
		t.Errorf("sent %+v", in)
	}
	// Later it answers how that ended, from any replica; a new tap sends again, and another user's same id is another tap.
	h := sendTripRouter(uid, s, nil, pods[2], &logs)
	if code, out := postTrip(h, tripBody); code != 200 || out.Result != rivian.TripSent || s.count() != 1 {
		t.Errorf("repeat: %d %+v after %d sends", code, out, s.count())
	}
	postTrip(h, strings.Replace(tripBody, tapID, "11111111-2222-4333-8444-666666666666", 1))
	postTrip(sendTripRouter(uuid.New(), s, nil, pods[2], &logs), tripBody)
	if s.count() != 3 {
		t.Errorf("%d sends, want 3", s.count())
	}
	if l := logs.String(); !strings.Contains(l, "result=sent") || strings.Contains(l, "Example") || strings.Contains(l, "-2.6") || strings.Contains(l, "place") {
		t.Errorf("log: %s", l)
	}
	// An install without Redis is one pod.
	one := NewSendTripClaims(nil, "rivolt")
	for range 2 {
		postTrip(sendTripRouter(uid, s, nil, one, &logs), tripBody)
	}
	if s.count() != 4 {
		t.Errorf("%d sends, want 4", s.count())
	}
}

// Without the shared claim nobody can say the tap is new, so nothing is sent, and whether another pod sent it before is unknown.
func TestSendTripNoRedis(t *testing.T) {
	mr, pods := sendTripPods(t, 1)
	mr.Close()
	s := &fakeSender{out: rivian.SendTripOutcome{Result: rivian.TripSent}}
	var logs bytes.Buffer
	if _, out := postTrip(sendTripRouter(uuid.New(), s, nil, pods[0], &logs), tripBody); out.Result != rivian.TripUnknown || s.count() != 0 {
		t.Errorf("%+v after %d sends", out, s.count())
	}
}

func TestSendTripForwarded(t *testing.T) {
	uid := uuid.New()
	args := &forward.SendTripArgs{VehicleID: "v-1", SendID: tapID, Trip: &forward.SendTrip{}}
	body := func(o rivian.SendTripOutcome) forward.Result {
		raw, _ := json.Marshal(o)
		return forward.Result{Status: 200, Body: raw}
	}
	silent := forward.Result{Status: forward.StatusUnavailable, Class: forward.ClassUnavailable}
	for name, tc := range map[string]struct {
		res   forward.Result
		owner func(*SendTripClaims) // what the owner had done by then
		want  string
	}{
		"answered":                      {body(rivian.SendTripOutcome{Result: rivian.TripSent}), nil, rivian.TripSent},
		"silent, never got the message": {silent, nil, rivian.TripNotSent},
		"nonsense":                      {forward.Result{Status: 200, Body: []byte(`{}`)}, nil, rivian.TripNotSent},
		"silent, still sending": {silent, func(c *SendTripClaims) {
			_, _, _ = c.take(context.Background(), uid.String(), tapID)
		}, rivian.TripUnknown},
		"silent, its reply was lost": {silent, func(c *SendTripClaims) {
			ServeSendTrip(context.Background(), &fakeSender{out: rivian.SendTripOutcome{Result: rivian.TripRefused}}, c, uid.String(), args)
		}, rivian.TripRefused},
	} {
		_, pods := sendTripPods(t, 2)
		if tc.owner != nil {
			tc.owner(pods[1])
		}
		fw := &planForwarder{res: tc.res}
		sf := &stateForward{fw: fw, user: uid, groupOf: func(string) (string, bool) { return "g", true }}
		var logs bytes.Buffer
		_, out := postTrip(sendTripRouter(uid, rivian.NewLive(), sf, pods[0], &logs), tripBody)
		if out.Result != tc.want || fw.count() != 1 {
			t.Errorf("%s: %+v after %d forwards, want %s", name, out, fw.count(), tc.want)
		}
		// Whatever was answered, the owner can't send this tap any more once "not sent" was said.
		if tc.want == rivian.TripNotSent {
			late := &fakeSender{out: rivian.SendTripOutcome{Result: rivian.TripSent}}
			if ServeSendTrip(context.Background(), late, pods[1], uid.String(), args); late.count() != 0 {
				t.Errorf("%s: a late owner sent it", name)
			}
		}
	}
}

func TestSendTripRefusesBadRequests(t *testing.T) {
	s := &fakeSender{}
	var logs bytes.Buffer
	h := sendTripRouter(uuid.New(), s, nil, NewSendTripClaims(nil, ""), &logs)
	for name, body := range map[string]string{
		"not JSON":    `{`,
		"no send id":  strings.Replace(tripBody, tapID, "", 1),
		"one stop":    `{"send_id":"` + tapID + `","stops":[{"name":"A","lat":1,"lon":1}]}`,
		"no name":     strings.Replace(tripBody, "Example Cafe", " ", 1),
		"off the map": strings.Replace(tripBody, "1.6", "91", 1),
	} {
		if code, _ := postTrip(h, body); code != http.StatusBadRequest {
			t.Errorf("%s: %d", name, code)
		}
	}
	if s.count() != 0 {
		t.Errorf("%d sends", s.count())
	}
}

// An admin viewing as someone gets no button, and Rivian isn't asked with that person's session. A send of theirs is refused as every write is
// (impersonationMW).
func TestSendTripCheckViewingAs(t *testing.T) {
	var logs bytes.Buffer
	h := sendTripRouter(uuid.New(), panicSender{}, nil, NewSendTripClaims(nil, ""), &logs)
	r := httptest.NewRequest(http.MethodGet, "/send-to-truck/v-1", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r.WithContext(auth.WithImpersonation(r.Context(), uuid.New(), uuid.New())))
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"can_send":false`) {
		t.Errorf("%d %s", rec.Code, rec.Body)
	}
}

// panicSender can send, and must not be asked.
type panicSender struct {
	rivian.Client
	rivian.TripSender
}

// The button is offered only by an account that can send; sample, replay and signed-out accounts can't.
func TestSendTripCheck(t *testing.T) {
	for name, tc := range map[string]struct {
		c    rivian.Client
		want string
	}{
		"owner":    {&fakeSender{}, `"can_send":true`},
		"no role":  {&fakeSender{reason: rivian.TripReasonNoRole}, `"can_send":false`},
		"replay":   {&rivian.ReplayClient{}, `"can_send":false`},
		"unheld":   {rivian.NewUnheldClient(), `"can_send":false`},
		"no truck": {nil, `"can_send":false`},
	} {
		var logs bytes.Buffer
		h := sendTripRouter(uuid.New(), tc.c, nil, NewSendTripClaims(nil, ""), &logs)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/send-to-truck/v-1", nil))
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), tc.want) {
			t.Errorf("%s: %d %s", name, rec.Code, rec.Body)
		}
		if tc.want == `"can_send":false` && name != "no role" { // the fake sends regardless; the client checks the role (TestSendTripFailures)
			if _, out := postTrip(h, tripBody); out.Result != rivian.TripNotSent {
				t.Errorf("%s: sent: %+v", name, out)
			}
		}
	}
}
